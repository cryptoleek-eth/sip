/**
 * [INPUT]: macOS AppKit (NSWindow, NSImage, NSBitmapImageRep), WebKit (WKWebView, WKSnapshotConfiguration, WKNavigationDelegate), CoreGraphics (sRGB + High interpolation), Foundation (NSProcessInfo App Nap guard)
 * [OUTPUT]: 等候换镜素材后回传 RGBA 和重采样标记。异常携带实际帧号。
 * [POS]: 主队列只驱动 WebKit。后台队列光栅化，Rust 按顺序编码。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
#import <AppKit/AppKit.h>
#import <CoreGraphics/CoreGraphics.h>
#import <Foundation/Foundation.h>
#import <WebKit/WebKit.h>
#include <limits.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

// 首次定位前等待字体和舞台。每次定位后只等待仍在解码的本地图片。
static void sip_stage_eval(WKWebView *view, NSString *expression, BOOL frame, void (^done)(id, NSError *)) {
    if (@available(macOS 11.0, *)) {
        NSString *wait = @"if(ready.length)await Promise.race([Promise.allSettled(ready),new Promise(r=>setTimeout(r,3500))]);";
        NSString *source = frame
            ? [NSString stringWithFormat:@"const result=(%@);const ready=[];"
                @"for(const im of document.images)if(!im.complete&&im.src.startsWith('file:'))ready.push(im.decode());"
                @"%@if(ready.length)window.__sipRefitImages?.();return result;", expression, wait]
            : [NSString stringWithFormat:@"const ready=[document.fonts?.ready,window.__sipVideoReady,"
                @"...Array.from(document.images,im=>im.decode?.())];%@return %@;",wait,expression];
        [view callAsyncJavaScript:source arguments:@{} inFrame:nil
            inContentWorld:WKContentWorld.pageWorld completionHandler:done];
    } else {
        [view evaluateJavaScript:expression completionHandler:done];
    }
}

typedef int (*SipVideoFrameCallback)(
    int frame_index,
    int total_frames,
    int adjusted,
    const unsigned char *rgba_bytes,
    size_t byte_len,
    void *user_data
);

@interface SipVideoFrameRenderer : NSObject <WKNavigationDelegate>
@property (nonatomic, strong) NSWindow *window;
@property (nonatomic, strong) WKWebView *webView;
@property (nonatomic, copy) NSString *htmlPath;
@property (nonatomic, copy) NSString *baseDir;
@property (nonatomic, copy) NSString *posterPath;
@property (nonatomic, assign) int width;
@property (nonatomic, assign) int height;
@property (nonatomic, assign) int fps;
@property (nonatomic, assign) int totalFrames;
@property (nonatomic, assign) int currentFrame;
@property (nonatomic, assign) int posterFrame;
@property (nonatomic, assign) double durationSec;
@property (nonatomic, assign) SipVideoFrameCallback frameCb;
@property (nonatomic, assign) void *userData;
@property (nonatomic, assign) dispatch_semaphore_t sem;
@property (nonatomic, assign) BOOL started;
@property (nonatomic, assign) BOOL finished;
@property (nonatomic, assign) char *errorOut;
@property (nonatomic, assign) unsigned char *rgbaBuf;
@property (nonatomic, assign) size_t rgbaBufLen;
@property (nonatomic, assign) CGContextRef bitmapCtx;
@property (nonatomic, strong) WKSnapshotConfiguration *snapCfg;
@property (nonatomic, strong) dispatch_queue_t encodeQueue;
@property (nonatomic, strong) dispatch_group_t encodeGroup;
@property (nonatomic, assign) int queued;
@property (nonatomic, assign) int lane;
@property (nonatomic, assign) int lanes;
@property (nonatomic, strong) id<NSObject> processActivity;
@property (nonatomic, assign) int frameRetryCount;
@property (nonatomic, assign) int recoveryCount;
@property (nonatomic, assign) BOOL recovering;
@property (nonatomic, assign) uint64_t captureGeneration;
@property (nonatomic, assign) CFAbsoluteTime lastProgressAt;
@property (nonatomic, assign) BOOL finishing;
@property (nonatomic, assign) BOOL aborted;
- (void)start;
- (void)abortWithError:(NSString *)reason;
- (void)triggerStallRecovery;
@end

@implementation SipVideoFrameRenderer

- (void)dealloc {
    if (self.bitmapCtx) {
        CGContextRelease(self.bitmapCtx);
        self.bitmapCtx = NULL;
    }
    if (self.rgbaBuf) {
        free(self.rgbaBuf);
        self.rgbaBuf = NULL;
    }
}

- (void)finalizeOnMainWithError:(NSString *)errMsg {
    // Must execute strictly on main queue after encodeQueue has drained.
    if (self.finished) return;
    self.finished = YES;

    if (errMsg != nil && self.errorOut == NULL) {
        const char *utf8 = [errMsg UTF8String];
        self.errorOut = utf8 ? strdup(utf8) : strdup("视频帧渲染失败");
    }

    if (self.webView) {
        self.webView.navigationDelegate = nil;
    }
    if (self.window) {
        [self.window setContentView:nil];
        [self.window orderOut:nil];
        [self.window close];
    }
    self.webView = nil;
    self.window = nil;

    if (self.processActivity) {
        [[NSProcessInfo processInfo] endActivity:self.processActivity];
        self.processActivity = nil;
    }

    if (self.sem) {
        dispatch_semaphore_signal(self.sem);
    }
}

- (void)finishWithError:(NSString *)errMsg {
    // Must execute strictly on main queue.
    if (errMsg != nil) {
        self.aborted = YES;
        if (self.errorOut == NULL) {
            const char *utf8 = [errMsg UTF8String];
            self.errorOut = utf8 ? strdup(utf8) : strdup("视频帧渲染失败");
        }
    }
    if (self.finishing || self.finished) return;
    self.finishing = YES;

    if (self.encodeGroup) {
        __weak typeof(self) weakSelf = self;
        dispatch_group_notify(self.encodeGroup, dispatch_get_main_queue(), ^{
            __strong typeof(self) s = weakSelf;
            if (!s) return;
            [s finalizeOnMainWithError:errMsg];
        });
    } else {
        [self finalizeOnMainWithError:errMsg];
    }
}

- (void)abortWithError:(NSString *)reason {
    if ([NSThread isMainThread]) {
        [self finishWithError:reason];
    } else {
        dispatch_async(dispatch_get_main_queue(), ^{
            [self finishWithError:reason];
        });
    }
}

- (void)rebuildWebViewAndLoad {
    if (self.finishing || self.finished || !self.window) return;
    self.captureGeneration += 1;
    self.started = NO;
    self.frameRetryCount = 0;
    self.lastProgressAt = CFAbsoluteTimeGetCurrent();

    if (self.webView) {
        self.webView.navigationDelegate = nil;
        [self.webView stopLoading];
        [self.window setContentView:nil];
        self.webView = nil;
    }

    WKWebViewConfiguration *cfg = [[WKWebViewConfiguration alloc] init];
    cfg.websiteDataStore = [WKWebsiteDataStore nonPersistentDataStore];
    if ([cfg respondsToSelector:@selector(defaultWebpagePreferences)]) {
        cfg.defaultWebpagePreferences.allowsContentJavaScript = YES;
    }

    WKWebView *wv = [[WKWebView alloc] initWithFrame:NSMakeRect(0, 0, (CGFloat)self.width, (CGFloat)self.height)
                                       configuration:cfg];
    wv.navigationDelegate = self;
    [self.window setContentView:wv];
    // Order out of sight while keeping WindowServer backing active for snapshots.
    [self.window orderBack:nil];
    self.webView = wv;

    NSURL *htmlURL = [NSURL fileURLWithPath:self.htmlPath];
    NSURL *baseURL = [NSURL fileURLWithPath:self.baseDir isDirectory:YES];
    if (!htmlURL || !baseURL) {
        [self finishWithError:@"无效的 HTML 舞台路径"];
        return;
    }
    [wv loadFileURL:htmlURL allowingReadAccessToURL:baseURL];
}

- (void)recoverWebViewWithReason:(NSString *)reason {
    if (self.finishing || self.finished) return;
    if (self.recovering) return;
    if (self.recoveryCount >= 2) {
        [self finishWithError:reason ?: @"视频帧渲染多次重试失败"];
        return;
    }
    self.recovering = YES;
    self.recoveryCount += 1;
    self.lastProgressAt = CFAbsoluteTimeGetCurrent();
    __weak typeof(self) weakSelf = self;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(350 * NSEC_PER_MSEC)),
                   dispatch_get_main_queue(), ^{
        __strong typeof(self) s = weakSelf;
        if (!s || s.finishing || s.finished) return;
        s.recovering = NO;
        [s rebuildWebViewAndLoad];
    });
}

- (void)triggerStallRecovery {
    dispatch_async(dispatch_get_main_queue(), ^{
        if (self.finishing || self.finished) return;
        if (self.recoveryCount < 2) {
            [self recoverWebViewWithReason:@"视频离屏渲染卡顿超时"];
        } else {
            [self finishWithError:@"视频离屏渲染超时"];
        }
    });
}

- (void)start {
    // Prevent macOS App Nap and idle sleep from throttling offscreen WKWebView snapshots.
    self.processActivity = [[NSProcessInfo processInfo]
        beginActivityWithOptions:(NSActivityUserInitiated | NSActivityLatencyCritical)
                          reason:@"Sip offscreen video rendering"];
    self.lastProgressAt = CFAbsoluteTimeGetCurrent();

    NSRect frame = NSMakeRect(-16000, -16000, (CGFloat)self.width, (CGFloat)self.height);
    NSWindow *win = [[NSWindow alloc] initWithContentRect:frame
                                                styleMask:NSWindowStyleMaskBorderless
                                                  backing:NSBackingStoreBuffered
                                                    defer:NO];
    [win setReleasedWhenClosed:NO];
    [win setOpaque:YES];
    [win setBackgroundColor:[NSColor blackColor]];
    self.window = win;

    [self rebuildWebViewAndLoad];
}

- (BOOL)rasterizeImage:(NSImage *)image intoRGBA:(unsigned char *)dst width:(int)w height:(int)h {
    if (!image || !dst || w <= 0 || h <= 0) return NO;
    NSRect rect = NSMakeRect(0, 0, (CGFloat)w, (CGFloat)h);
    CGImageRef cgImg = [image CGImageForProposedRect:&rect context:nil hints:nil];
    if (!cgImg) return NO;

    CGContextRef ctx = self.bitmapCtx;
    if (!ctx) {
        CGColorSpaceRef cs = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
        if (!cs) cs = CGColorSpaceCreateDeviceRGB();
        if (!cs) return NO;
        CGBitmapInfo bitmapInfo = (CGBitmapInfo)kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big;
        ctx = CGBitmapContextCreate(dst, (size_t)w, (size_t)h, 8, (size_t)w * 4, cs, bitmapInfo);
        CGColorSpaceRelease(cs);
        if (!ctx) return NO;
        CGContextSetInterpolationQuality(ctx, kCGInterpolationHigh);
        self.bitmapCtx = ctx;
    }

    // Fill opaque dark background first to prevent uninitialized alpha artifacts.
    CGContextSetRGBFillColor(ctx, 0.04, 0.04, 0.05, 1.0);
    CGContextFillRect(ctx, CGRectMake(0, 0, (CGFloat)w, (CGFloat)h));
    CGContextDrawImage(ctx, CGRectMake(0, 0, (CGFloat)w, (CGFloat)h), cgImg);
    return YES;
}

- (void)savePosterImage:(NSImage *)image {
    if (!image || self.posterPath.length == 0) return;
    NSRect rect = NSMakeRect(0, 0, (CGFloat)self.width, (CGFloat)self.height);
    CGImageRef cgImg = [image CGImageForProposedRect:&rect context:nil hints:nil];
    if (!cgImg) return;
    NSBitmapImageRep *rep = [[NSBitmapImageRep alloc] initWithCGImage:cgImg];
    NSData *jpeg = [rep representationUsingType:NSBitmapImageFileTypeJPEG
                                     properties:@{ NSImageCompressionFactor: @(0.90) }];
    if (jpeg.length > 0) {
        [jpeg writeToFile:self.posterPath atomically:YES];
    }
}

- (void)captureNextFrame {
    if (self.finishing || self.finished || self.recovering || !self.webView || self.queued >= 2) return;
    if (self.currentFrame >= self.totalFrames) {
        [self finishWithError:nil];
        return;
    }

    int idx = self.currentFrame;
    uint64_t gen = self.captureGeneration;
    // 所有窗口按同样的顺序推进画布，只有截图分工。避免路径和字形缓存出现帧间差异。
    int from = idx;
    while (from > 0 && (from - 1) % self.lanes != self.lane && (from - 1) % self.fps != 0) from--;
    NSString *js = [NSString stringWithFormat:
        @"(function(){window.__sipLastSeekError='';"
         "if(window.__sipStageMissingSeek || typeof window.__sipVideoSeek!=='function') return '缺少时间轴函数';"
         "const fps=%d;let adjusted=false;for(let f=%d;f<=%d;f++){"
         "adjusted=window.__sipVideoSeek(Number((f/fps).toFixed(6)),fps);"
         "if(window.__sipLastSeekError)return 'SIP_SEEK/'+f+'/'+String(window.__sipLastSeekError).slice(0,160);}"
         "void document.body.offsetHeight;return adjusted===true?'adjusted':'';})()", self.fps, from, idx];

    __weak typeof(self) weakSelf = self;
    sip_stage_eval(self.webView, js, YES, ^(id _Nullable _res, NSError * _Nullable _err) {
        __strong typeof(self) s2 = weakSelf;
        if (!s2 || s2.finishing || s2.finished || s2.recovering || !s2.webView || s2.captureGeneration != gen) return;
        // 转场中间帧的脚本错误不会出现在镜头抽帧中。
        BOOL adjusted = [_res isEqual:@"adjusted"];
        if (_err || ![_res isKindOfClass:[NSString class]] || (!adjusted && [(NSString *)_res length])) {
            if ([_err.domain isEqualToString:WKErrorDomain] && _err.code == WKErrorWebContentProcessTerminated) {
                [s2 recoverWebViewWithReason:@"视频渲染内核进程异常终止"];
                return;
            }
            if ([_res isKindOfClass:[NSString class]] && [_res hasPrefix:@"SIP_SEEK/"]) [s2 finishWithError:_res];
            else [s2 finishWithError:[NSString stringWithFormat:@"舞台脚本异常（%.3f 秒）：%@", (double)idx / s2.fps, _err.localizedDescription ?: _res ?: @"无法定位镜头"]];
            return;
        }

        [s2.webView takeSnapshotWithConfiguration:s2.snapCfg
                                completionHandler:^(NSImage * _Nullable img, NSError * _Nullable snapErr) {
            __strong typeof(self) s3 = weakSelf;
            if (!s3 || s3.finishing || s3.finished || s3.recovering || s3.captureGeneration != gen) return;
            if (snapErr || !img) {
                NSString *msg = snapErr ? snapErr.localizedDescription : @"截帧返回空图像";
                if (s3.frameRetryCount < 3) {
                    s3.frameRetryCount += 1;
                    s3.lastProgressAt = CFAbsoluteTimeGetCurrent();
                    int64_t delayMs = s3.frameRetryCount == 1 ? 120 : (s3.frameRetryCount == 2 ? 300 : 600);
                    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, delayMs * NSEC_PER_MSEC),
                                   dispatch_get_main_queue(), ^{
                        __strong typeof(self) sr = weakSelf;
                        if (!sr || sr.finishing || sr.finished || sr.captureGeneration != gen) return;
                        [sr captureNextFrame];
                    });
                    return;
                }
                if (s3.recoveryCount < 2) {
                    [s3 recoverWebViewWithReason:[NSString stringWithFormat:@"第 %d 帧渲染失败：%@", idx, msg]];
                    return;
                }
                [s3 finishWithError:[NSString stringWithFormat:@"第 %d 帧渲染失败：%@", idx, msg]];
                return;
            }

            s3.frameRetryCount = 0;
            s3.lastProgressAt = CFAbsoluteTimeGetCurrent();

            // 一个窗口最多两张在途截图。等待顺序写入时让主队列继续驱动其他窗口。
            s3.queued++;
            dispatch_group_enter(s3.encodeGroup);
            dispatch_async(s3.encodeQueue, ^{
                @autoreleasepool {
                    if (!s3.aborted && !s3.finished) {
                        if (idx == s3.posterFrame && idx % s3.lanes == s3.lane) {
                            [s3 savePosterImage:img];
                        }
                        if (![s3 rasterizeImage:img intoRGBA:s3.rgbaBuf width:s3.width height:s3.height]) {
                            [s3 abortWithError:[NSString stringWithFormat:@"第 %d 帧像素光栅化失败", idx]];
                        } else if (s3.frameCb) {
                            int cbStatus = s3.frameCb(idx, s3.totalFrames, adjusted, s3.rgbaBuf, s3.rgbaBufLen, s3.userData);
                            if (cbStatus != 0) {
                                [s3 abortWithError:(cbStatus == 2 ? @"已取消视频生成" : @"视频编码管道写入失败")];
                            }
                        }
                    }
                }
                dispatch_async(dispatch_get_main_queue(), ^{
                    if (s3.queued-- == 2 && s3.captureGeneration == gen) [s3 captureNextFrame];
                });
                dispatch_group_leave(s3.encodeGroup);
            });

            int next = idx + 1;
            while (next < s3.totalFrames - 1 && next % s3.lanes != s3.lane && next % s3.fps != 0) next++;
            s3.currentFrame = next;
            [s3 captureNextFrame];
        }];
    });
}

- (void)waitForAssetsAndStartCapture {
    if (self.finished || self.finishing || self.started || !self.webView) return;
    self.started = YES;
    self.lastProgressAt = CFAbsoluteTimeGetCurrent();
    uint64_t gen = self.captureGeneration;
    double resumeTime = (double)self.currentFrame / (double)MAX(1, self.fps);
    if (resumeTime > self.durationSec) resumeTime = self.durationSec;

    NSString *readyJs = [NSString stringWithFormat:
        @"(window.__sipVideoSeek?.(%.6f), 1)", resumeTime];
    __weak typeof(self) weakSelf = self;
    sip_stage_eval(self.webView, readyJs, NO, ^(id _res, NSError *_err) {
        __strong typeof(self) s = weakSelf;
        if (!s || s.finished || s.finishing || s.captureGeneration != gen) return;
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(80 * NSEC_PER_MSEC)),
                       dispatch_get_main_queue(), ^{
            __strong typeof(self) s2 = weakSelf;
            if (!s2 || s2.finished || s2.finishing || s2.captureGeneration != gen) return;
            [s2 captureNextFrame];
        });
    });
}

- (void)webView:(WKWebView *)webView didFinishNavigation:(WKNavigation *)navigation {
    (void)webView;
    (void)navigation;
    [self waitForAssetsAndStartCapture];
}

- (void)webViewWebContentProcessDidTerminate:(WKWebView *)webView {
    (void)webView;
    if (self.finishing || self.finished) return;
    [self recoverWebViewWithReason:@"视频渲染内核进程异常终止"];
}

- (void)webView:(WKWebView *)webView
didFailNavigation:(WKNavigation *)navigation
      withError:(NSError *)error {
    (void)webView;
    (void)navigation;
    if (self.recovering) return;
    [self finishWithError:error.localizedDescription ?: @"视频舞台加载失败"];
}

- (void)webView:(WKWebView *)webView
didFailProvisionalNavigation:(WKNavigation *)navigation
                   withError:(NSError *)error {
    (void)webView;
    (void)navigation;
    if (self.recovering) return;
    [self finishWithError:error.localizedDescription ?: @"视频舞台初始化失败"];
}

@end

int sip_video_render_workers(void) {
    NSProcessInfo *p = NSProcessInfo.processInfo;
    if (@available(macOS 12.0, *)) { if (p.lowPowerModeEnabled) return 1; }
    if (p.thermalState >= NSProcessInfoThermalStateSerious) return 1;
    NSUInteger gib = p.physicalMemory >> 30, cpu = p.activeProcessorCount;
    double load = 0;
    if (getloadavg(&load, 1) == 1 && load >= 1.5 * cpu) return 1;
    if (gib >= 32 && cpu >= 12) return 3;
    return gib >= 16 && cpu >= 8 ? 2 : 1;
}

char *sip_render_html_video_frames(
    const char *html_path_utf8,
    const char *base_dir_utf8,
    int width,
    int height,
    int fps,
    double duration_sec,
    double poster_time_sec,
    const char *poster_path_utf8,
    int lane, int lanes,
    SipVideoFrameCallback frame_cb,
    void *user_data
) {
    if (!html_path_utf8 || !base_dir_utf8 || width <= 0 || height <= 0 || fps <= 0 || duration_sec <= 0.1 || lane < 0 || lane >= lanes) {
        return strdup("视频渲染参数无效");
    }
    if ([NSThread isMainThread]) {
        return strdup("视频渲染必须在后台线程调用");
    }

    // 逐帧输出，内存占用不随时长增加。长片不能截断到固定帧数。
    double frameCount = ceil(duration_sec * (double)fps);
    if (!isfinite(frameCount) || frameCount < 1 || frameCount > INT_MAX) return strdup("视频帧数无效");
    int totalFrames = (int)frameCount;

    size_t rgbaLen = (size_t)width * (size_t)height * 4;
    unsigned char *rgbaBuf = (unsigned char *)malloc(rgbaLen);
    if (!rgbaBuf) {
        return strdup("无法分配视频帧像素缓冲区");
    }

    @autoreleasepool {
        SipVideoFrameRenderer *renderer = [[SipVideoFrameRenderer alloc] init];
        renderer.htmlPath = [NSString stringWithUTF8String:html_path_utf8] ?: @"";
        renderer.baseDir = [NSString stringWithUTF8String:base_dir_utf8] ?: @"";
        renderer.posterPath = poster_path_utf8 ? ([NSString stringWithUTF8String:poster_path_utf8] ?: @"") : @"";
        renderer.width = width;
        renderer.height = height;
        renderer.fps = fps;
        renderer.durationSec = duration_sec;
        renderer.totalFrames = totalFrames;
        renderer.currentFrame = 0;
        int chosenPoster = (poster_time_sec > 0.05)
            ? (int)llround(poster_time_sec * (double)fps)
            : (totalFrames > fps ? fps : (totalFrames / 2));
        if (chosenPoster < 0) chosenPoster = 0;
        if (chosenPoster >= totalFrames) chosenPoster = totalFrames - 1;
        renderer.posterFrame = chosenPoster;
        renderer.frameCb = frame_cb;
        renderer.userData = user_data;
        renderer.rgbaBuf = rgbaBuf;
        renderer.rgbaBufLen = rgbaLen;
        renderer.lastProgressAt = CFAbsoluteTimeGetCurrent();

        WKSnapshotConfiguration *snapCfg = [[WKSnapshotConfiguration alloc] init];
        snapCfg.rect = CGRectMake(0, 0, (CGFloat)width, (CGFloat)height);
        snapCfg.snapshotWidth = @(width);
        if (@available(macOS 10.15, *)) {
            snapCfg.afterScreenUpdates = YES;
        }
        renderer.snapCfg = snapCfg;
        renderer.encodeQueue = dispatch_queue_create("ai.qiaomu.sip.video.pipe", DISPATCH_QUEUE_SERIAL);
        renderer.encodeGroup = dispatch_group_create();
        renderer.lane = lane;
        renderer.lanes = lanes;

        dispatch_semaphore_t sem = dispatch_semaphore_create(0);
        renderer.sem = sem;

        dispatch_async(dispatch_get_main_queue(), ^{
            [renderer start];
        });

        // 总时限覆盖长片。45 秒无进展时仍触发恢复。
        double maxTotalSec = fmax(240.0, (double)totalFrames * 0.25 + 90.0);
        CFAbsoluteTime startedAt = CFAbsoluteTimeGetCurrent();
        while (YES) {
            dispatch_time_t slice = dispatch_time(DISPATCH_TIME_NOW, (int64_t)(5 * NSEC_PER_SEC));
            if (dispatch_semaphore_wait(sem, slice) == 0) {
                break;
            }
            CFAbsoluteTime now = CFAbsoluteTimeGetCurrent();
            if (now - startedAt > maxTotalSec) {
                [renderer abortWithError:@"视频离屏渲染超时"];
                // Rust 等所有帧回调退出后才能释放 userData。
                dispatch_semaphore_wait(sem, DISPATCH_TIME_FOREVER);
                break;
            }
            if (now - renderer.lastProgressAt > 45.0) {
                [renderer triggerStallRecovery];
            }
        }

        return renderer.errorOut;
    }
}

@interface SipVideoStageAuditor : NSObject <WKNavigationDelegate>
@property (nonatomic, strong) NSWindow *window;
@property (nonatomic, strong) WKWebView *webView;
@property (nonatomic, copy) NSString *htmlPath;
@property (nonatomic, copy) NSString *baseDir;
@property (nonatomic, copy) NSString *auditJS;
@property (nonatomic, copy) NSString *contactSheetPath;
@property (nonatomic, strong) NSArray<NSNumber *> *sampleTimes;
@property (nonatomic, strong) NSArray<NSNumber *> *sheetIndices;
@property (nonatomic, strong) NSMutableArray<NSImage *> *capturedFrames;
@property (nonatomic, copy) NSString *pendingResultJson;
@property (nonatomic, assign) int width;
@property (nonatomic, assign) int height;
@property (nonatomic, strong) dispatch_semaphore_t sem;
@property (nonatomic, assign) BOOL finished;
@property (nonatomic, assign) char *resultJson;
@end

@implementation SipVideoStageAuditor

- (void)finishWithJson:(NSString *)jsonStr {
    if (self.finished) return;
    self.finished = YES;
    const char *utf8 = [jsonStr UTF8String];
    self.resultJson = utf8 ? strdup(utf8) : strdup("null");
    if (self.webView) self.webView.navigationDelegate = nil;
    if (self.window) {
        [self.window setContentView:nil];
        [self.window orderOut:nil];
        [self.window close];
    }
    self.webView = nil;
    self.window = nil;
    if (self.sem) dispatch_semaphore_signal(self.sem);
}

- (void)start {
    WKWebViewConfiguration *cfg = [[WKWebViewConfiguration alloc] init];
    cfg.websiteDataStore = [WKWebsiteDataStore nonPersistentDataStore];
    if ([cfg respondsToSelector:@selector(defaultWebpagePreferences)]) {
        cfg.defaultWebpagePreferences.allowsContentJavaScript = YES;
    }
    NSRect frame = NSMakeRect(-16000, -16000, (CGFloat)self.width, (CGFloat)self.height);
    NSWindow *win = [[NSWindow alloc] initWithContentRect:frame
                                                styleMask:NSWindowStyleMaskBorderless
                                                  backing:NSBackingStoreBuffered
                                                    defer:NO];
    [win setReleasedWhenClosed:NO];
    WKWebView *wv = [[WKWebView alloc] initWithFrame:NSMakeRect(0, 0, (CGFloat)self.width, (CGFloat)self.height)
                                       configuration:cfg];
    wv.navigationDelegate = self;
    [win setContentView:wv];
    [win orderBack:nil];
    self.window = win;
    self.webView = wv;
    NSURL *htmlURL = [NSURL fileURLWithPath:self.htmlPath];
    NSURL *baseURL = [NSURL fileURLWithPath:self.baseDir isDirectory:YES];
    [wv loadFileURL:htmlURL allowingReadAccessToURL:baseURL];
}

- (void)webView:(WKWebView *)webView didFinishNavigation:(WKNavigation *)navigation {
    (void)webView; (void)navigation;
    __weak typeof(self) weakSelf = self;
    sip_stage_eval(webView, self.auditJS, NO, ^(id res, NSError *err) {
        __strong typeof(self) s = weakSelf;
        if (!s || s.finished) return;
        NSString *jsonOut = (err || ![res isKindOfClass:[NSString class]])
            ? @"null"
            : (NSString *)res;
        if (s.contactSheetPath.length > 0 && s.sheetIndices.count > 0) {
            s.pendingResultJson = jsonOut;
            s.capturedFrames = [NSMutableArray arrayWithCapacity:s.sheetIndices.count];
            [s captureContactFrameAtIndex:0];
        } else {
            [s finishWithJson:jsonOut];
        }
    });
}

- (void)captureContactFrameAtIndex:(NSUInteger)idx {
    if (self.finished || !self.webView) return;
    if (idx >= self.sheetIndices.count) {
        [self writeContactSheet];
        [self finishWithJson:self.pendingResultJson ?: @"null"];
        return;
    }
    double t = self.sampleTimes[self.sheetIndices[idx].unsignedIntegerValue].doubleValue;
    NSString *seekJs = [NSString stringWithFormat:
        @"(window.__sipVideoSeek?.(%.6f),1)", t];
    __weak typeof(self) weakSelf = self;
    sip_stage_eval(self.webView, seekJs, YES, ^(id _Nullable _r, NSError * _Nullable _e) {
        __strong typeof(self) s = weakSelf;
        if (!s || s.finished || !s.webView) return;
        WKSnapshotConfiguration *cfg = [[WKSnapshotConfiguration alloc] init];
        cfg.rect = CGRectMake(0, 0, (CGFloat)s.width, (CGFloat)s.height);
        cfg.snapshotWidth = @(360);
        if (@available(macOS 10.15, *)) {
            cfg.afterScreenUpdates = YES;
        }
        [s.webView takeSnapshotWithConfiguration:cfg completionHandler:^(NSImage * _Nullable img, NSError * _Nullable snapErr) {
            __strong typeof(self) s2 = weakSelf;
            if (!s2 || s2.finished) return;
            if (!snapErr && img) {
                [s2.capturedFrames addObject:img];
            } else {
                [s2.capturedFrames addObject:[[NSImage alloc] initWithSize:NSMakeSize(360, 200)]];
            }
            [s2 captureContactFrameAtIndex:idx + 1];
        }];
    });
}

- (void)writeContactSheet {
    NSUInteger count = self.capturedFrames.count;
    if (count == 0 || self.contactSheetPath.length == 0 || self.width <= 0 || self.height <= 0) return;

    int cols = count <= 2 ? (int)count : (count <= 4 ? 2 : 3);
    int rows = (int)((count + (NSUInteger)cols - 1) / (NSUInteger)cols);
    int pad = 12;
    int cellW = 360;
    int cellH = MAX(160, (int)llround((double)cellW * (double)self.height / (double)self.width));
    int sheetW = cols * cellW + (cols + 1) * pad;
    int sheetH = rows * cellH + (rows + 1) * pad;

    NSBitmapImageRep *rep = [[NSBitmapImageRep alloc]
        initWithBitmapDataPlanes:NULL
                      pixelsWide:sheetW
                      pixelsHigh:sheetH
                   bitsPerSample:8
                 samplesPerPixel:4
                        hasAlpha:YES
                        isPlanar:NO
                  colorSpaceName:NSCalibratedRGBColorSpace
                     bytesPerRow:0
                    bitsPerPixel:0];
    if (!rep) return;

    NSGraphicsContext *ctx = [NSGraphicsContext graphicsContextWithBitmapImageRep:rep];
    if (!ctx) return;
    [NSGraphicsContext saveGraphicsState];
    [NSGraphicsContext setCurrentContext:ctx];

    [[NSColor colorWithCalibratedRed:0.10 green:0.10 blue:0.12 alpha:1.0] setFill];
    NSRectFill(NSMakeRect(0, 0, sheetW, sheetH));

    NSDictionary *labelAttrs = @{
        NSFontAttributeName: [NSFont boldSystemFontOfSize:14.0],
        NSForegroundColorAttributeName: [NSColor whiteColor],
    };

    for (NSUInteger i = 0; i < count; i++) {
        int col = (int)(i % (NSUInteger)cols);
        int row = (int)(i / (NSUInteger)cols);
        int x = pad + col * (cellW + pad);
        int y = sheetH - pad - (row + 1) * cellH - row * pad;
        NSRect cellRect = NSMakeRect(x, y, cellW, cellH);

        NSImage *frameImg = self.capturedFrames[i];
        [frameImg drawInRect:cellRect
                    fromRect:NSZeroRect
                   operation:NSCompositingOperationSourceOver
                    fraction:1.0];

        NSUInteger scene = self.sheetIndices[i].unsignedIntegerValue;
        double t = self.sampleTimes[scene].doubleValue;
        NSString *badge = [NSString stringWithFormat:@" #%lu (%.1fs) ", (unsigned long)(scene + 1), t];
        NSSize bSize = [badge sizeWithAttributes:labelAttrs];
        NSRect badgeRect = NSMakeRect(x + 6, y + cellH - bSize.height - 10, bSize.width + 6, bSize.height + 4);
        [[NSColor colorWithCalibratedRed:0.0 green:0.0 blue:0.0 alpha:0.72] setFill];
        NSRectFillUsingOperation(badgeRect, NSCompositingOperationSourceOver);
        [badge drawAtPoint:NSMakePoint(badgeRect.origin.x + 3, badgeRect.origin.y + 2) withAttributes:labelAttrs];
    }

    [NSGraphicsContext restoreGraphicsState];
    NSData *jpegData = [rep representationUsingType:NSBitmapImageFileTypeJPEG
                                         properties:@{NSImageCompressionFactor: @(0.78)}];
    if (jpegData) {
        [jpegData writeToFile:self.contactSheetPath atomically:YES];
    }
}

- (void)webView:(WKWebView *)webView didFailNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    (void)webView; (void)navigation; (void)error;
    [self finishWithJson:@"null"];
}

- (void)webView:(WKWebView *)webView didFailProvisionalNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    (void)webView; (void)navigation; (void)error;
    [self finishWithJson:@"null"];
}

@end

char *sip_audit_html_video_stage(
    const char *html_path_utf8,
    const char *base_dir_utf8,
    int width,
    int height,
    const double *sample_times,
    int sample_count,
    const size_t *sheet_indices,
    size_t sheet_count,
    int bottom_safe_px,
    const char *audit_js_utf8,
    const char *contact_sheet_path_utf8
) {
    if (!html_path_utf8 || !base_dir_utf8 || !audit_js_utf8 || !sample_times || sample_count <= 0 || [NSThread isMainThread]) {
        return strdup("null");
    }
    NSMutableArray<NSNumber *> *arr = [NSMutableArray arrayWithCapacity:(NSUInteger)sample_count];
    for (int i = 0; i < sample_count; i++) {
        [arr addObject:@(sample_times[i])];
    }
    NSData *jsonData = [NSJSONSerialization dataWithJSONObject:arr options:0 error:nil];
    NSString *timesJson = jsonData ? [[NSString alloc] initWithData:jsonData encoding:NSUTF8StringEncoding] : @"[]";

    @autoreleasepool {
        SipVideoStageAuditor *auditor = [[SipVideoStageAuditor alloc] init];
        auditor.htmlPath = [NSString stringWithUTF8String:html_path_utf8] ?: @"";
        auditor.baseDir = [NSString stringWithUTF8String:base_dir_utf8] ?: @"";
        auditor.auditJS = [NSString stringWithFormat:
            @"(%@)({times:%@,width:%d,height:%d,safe:%d})",
            [NSString stringWithUTF8String:audit_js_utf8], timesJson, width, height, bottom_safe_px];
        auditor.sampleTimes = arr;
        NSMutableArray *indices = [NSMutableArray array];
        for (size_t i = 0; sheet_indices && i < sheet_count; i++) {
            if (sheet_indices[i] < arr.count) [indices addObject:@(sheet_indices[i])];
        }
        auditor.sheetIndices = indices;
        auditor.contactSheetPath = contact_sheet_path_utf8
            ? ([NSString stringWithUTF8String:contact_sheet_path_utf8] ?: @"")
            : @"";
        auditor.width = width;
        auditor.height = height;
        dispatch_semaphore_t sem = dispatch_semaphore_create(0);
        auditor.sem = sem;

        dispatch_async(dispatch_get_main_queue(), ^{
            [auditor start];
        });
        dispatch_time_t timeout = dispatch_time(DISPATCH_TIME_NOW, (int64_t)(18 * NSEC_PER_SEC));
        if (dispatch_semaphore_wait(sem, timeout) != 0) {
            dispatch_async(dispatch_get_main_queue(), ^{
                [auditor finishWithJson:@"null"];
            });
            dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(1 * NSEC_PER_SEC)));
        }
        return auditor.resultJson ?: strdup("null");
    }
}
