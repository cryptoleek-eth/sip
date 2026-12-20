/**
 * [INPUT]: video_studio.rs 提供镜头、双语时间窗和媒体。macos_video_layers.h 负责镜内图层。
 * [OUTPUT]: sip_studio_clip 保护竖图边界。用 AVAssetWriter 编码镜头，单独绘制封面。
 * [POS]: 原生合成入口。先分配标题与媒体区域，再由 CoreText 把双语字幕写入像素缓冲。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
#import "macos_video_canvas.h"
#import "macos_video_figure.h"

@interface SipStudioPlate:NSObject {
    NSDictionary *spec,*scene,*design;
    NSArray *labels,*values,*captions,*translations,*art;
    NSString *headline,*shot,*theme,*subject,*layoutName,*camera,*finishName,*highlightPhrase,*badgeText,*archetype,*issueTag,*chapterLabel,*sourceCredit;
    int width,height,fps,frames,idx;
    double w,h,p,seconds,canvasHeight,activeArtHeight;
    BOOL isLandscape,dark,glow,flat,film35,anamorphic,imax,variety,viral,artBackdrop,customArt,photo,coverFrame,diagram,titleVisible;
    Ink artBG;
    Ink bg,fg,muted,accent,second;
    NSMutableDictionary *textCache;
    CGImageRef paper,still;
    AVAssetReader *reader;
    AVAssetReaderTrackOutput *trackOutput;
    AVURLAsset *movie;
    CMSampleBufferRef sample;
    double sampleTime,mediaStart;
}
-(instancetype)initWith:(NSDictionary *)data;
-(void)frame:(Canvas)c index:(int)frame cover:(BOOL)cover;
@end

static NSMutableDictionary<NSString *, NSString *> *registeredFontMap(void){
    static NSMutableDictionary<NSString *, NSString *> *map;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ map=[NSMutableDictionary dictionary]; });
    return map;
}
bool sip_studio_register_font(const char *path_utf8){
    if(!path_utf8||!path_utf8[0])return false;
    @autoreleasepool{
        NSString *path=[NSString stringWithUTF8String:path_utf8];
        if(!path.length)return false;
        NSURL *url=[NSURL fileURLWithPath:path];
        CFErrorRef err=NULL;
        BOOL ok=CTFontManagerRegisterFontsForURL((__bridge CFURLRef)url,kCTFontManagerScopeProcess,&err);
        if(err)CFRelease(err);
        CFArrayRef descs=CTFontManagerCreateFontDescriptorsFromURL((__bridge CFURLRef)url);
        if(descs){
            @synchronized(registeredFontMap()){
                NSString *lower=path.lastPathComponent.lowercaseString;
                for(CFIndex i=0;i<CFArrayGetCount(descs);i++){
                    CTFontDescriptorRef d=(CTFontDescriptorRef)CFArrayGetValueAtIndex(descs,i);
                    NSString *ps=CFBridgingRelease(CTFontDescriptorCopyAttribute(d,kCTFontNameAttribute));
                    NSString *fam=CFBridgingRelease(CTFontDescriptorCopyAttribute(d,kCTFontFamilyNameAttribute));
                    if(ps.length){
                        if(lower.length&&!registeredFontMap()[lower])registeredFontMap()[lower]=ps;
                        if(fam.length){
                            NSString *fk=fam.lowercaseString;
                            if(!registeredFontMap()[fk])registeredFontMap()[fk]=ps;
                            if([fk containsString:@"wenkai"]&&!registeredFontMap()[@"wenkai"])registeredFontMap()[@"wenkai"]=ps;
                            if([fk containsString:@"noto serif"]&&!registeredFontMap()[@"serif"])registeredFontMap()[@"serif"]=ps;
                            if([fk containsString:@"noto sans"]&&!registeredFontMap()[@"sans"])registeredFontMap()[@"sans"]=ps;
                            if([fk containsString:@"smiley"]&&!registeredFontMap()[@"smiley"])registeredFontMap()[@"smiley"]=ps;
                        }
                    }
                }
            }
            CFRelease(descs);
        }
        return ok||descs!=NULL;
    }
}
static NSString *resolveRegisteredFace(NSArray<NSString *> *keys, NSArray<NSString *> *candidates, NSString *fallback){
    NSMutableDictionary<NSString *, NSString *> *map=registeredFontMap();
    @synchronized(map){
        for(NSString *k in keys){
            NSString *ps=map[k.lowercaseString];
            if(ps.length)return ps;
        }
    }
    for(NSString *cand in candidates){
        CTFontRef probe=CTFontCreateWithName((__bridge CFStringRef)cand,16.0,NULL);
        if(probe){
            NSString *actual=CFBridgingRelease(CTFontCopyPostScriptName(probe));
            CFRelease(probe);
            if([actual.lowercaseString containsString:[[cand componentsSeparatedByString:@"-"].firstObject lowercaseString]])return cand;
        }
    }
    return fallback;
}

@interface SipStudioPlate (Layers)
-(Box)customArtBounds;
-(void)visual:(Canvas)c;
-(void)media:(Canvas)c cover:(BOOL)cover titleEdge:(double)edge;
@end

@implementation SipStudioPlate
-(instancetype)initWith:(NSDictionary *)data{
    if(!(self=[super init]))return nil;
    spec=data;scene=data[@"scene"];
    design=[scene[@"design"] isKindOfClass:NSDictionary.class]?scene[@"design"]:@{};
    layoutName=str(design[@"layout"]);camera=str(design[@"camera"]);shot=str(scene[@"shot"]);theme=data[@"palette"];
    finishName=str(design[@"finish"]).lowercaseString;
    highlightPhrase=str(scene[@"highlightPhrase"]);
    badgeText=str(design[@"badge"]);
    archetype=str(data[@"archetype"]);
    issueTag=str(data[@"issueTag"]);
    chapterLabel=str(data[@"chapterLabel"]);
    sourceCredit=str(data[@"sourceCredit"]);
    labels=scene[@"labels"]?:@[];values=scene[@"values"]?:@[];
    art=[scene[@"art"] isKindOfClass:NSArray.class]?scene[@"art"]:@[];
    translations=data[@"translations"];captions=data[@"captions"];headline=str(scene[@"headline"]);
    if(!headline.length)headline=data[@"title"];
    subject=[NSString stringWithFormat:@"%@ %@ %@",headline,str(scene[@"narration"]),data[@"title"]];
    idx=[data[@"index"] intValue];
    width=[data[@"width"] intValue];height=[data[@"height"] intValue];
    fps=[data[@"fps"] intValue];frames=[data[@"frames"] intValue];
    double scale=1000./MIN(width,height);w=width*scale;h=height*scale;isLandscape=w>h;
    NSArray *colors=data[@"colors"];
    bg=color(colors[0],0x0B1026);
    fg=color(colors[2],0xF4F6FB);muted=color(colors[3],0xA4B2D1);
    accent=color(colors[4],0xFF6B4A);second=color(colors[5],0x38BDF8);
    dark=(bg>>16)<128;
    artBG=bg;
    canvasHeight=num(design[@"artHeight"]);
    double extent=0;
    for(id obj in art){
        if(![obj isKindOfClass:NSDictionary.class])continue;
        if([str(obj[@"kind"]) isEqual:@"rect"]&&num(obj[@"w"])>=980&&num(obj[@"h"])>=780&&num(obj[@"x"])<=5&&num(obj[@"y"])<=5&&str(obj[@"fill"]).length==7){
            artBackdrop=YES;artBG=color(obj[@"fill"],bg);
            if(!canvasHeight)canvasHeight=num(obj[@"h"]);
        }else if(str(obj[@"kind"]).length)customArt=YES;
        extent=fmax(extent,num(obj[@"y"]));
    }
    if(!canvasHeight)canvasHeight=extent>950?1778:800;
    BOOL chart=values.count&&[@[@"trend",@"bars",@"metric",@"compare"] containsObject:shot];
    photo=[str(data[@"media"]) length]>0&&!chart&&![shot isEqual:@"quote"];
    customArt=customArt&&!photo&&!chart&&![shot isEqual:@"quote"];
    if(photo)diagram=[str(data[@"caption"]) rangeOfString:@"map|diagram|chart|graphical|infographic|tide|global surface|crew|portrait|group|地图|图解|示意|合影|多镜头" options:NSRegularExpressionSearch|NSCaseInsensitiveSearch].length;
    if([layoutName isEqual:@"fit"] || (isLandscape && [layoutName isEqual:@"type"]))diagram=YES;
    if([layoutName isEqual:@"bleed"])diagram=NO;
    flat=[finishName isEqual:@"flat"];
    glow=[finishName isEqual:@"glow"];
    film35=[finishName isEqual:@"film35"];
    anamorphic=[finishName isEqual:@"anamorphic"];
    imax=[finishName isEqual:@"imax"];
    variety=[finishName isEqual:@"variety"];
    viral=[finishName isEqual:@"viral"];
    if(!finishName.length){
        variety=[archetype rangeOfString:@"综艺|花字|variety" options:NSRegularExpressionSearch|NSCaseInsensitiveSearch].length>0;
        viral=[archetype rangeOfString:@"抖音|TikTok|爆款|viral" options:NSRegularExpressionSearch|NSCaseInsensitiveSearch].length>0;
    }
    bg=color(design[@"bg"],customArt&&artBackdrop?artBG:bg);
    dark=luminance(bg)<.179;
    fg=readable(color(design[@"fg"],fg),bg,3);
    accent=color(design[@"accent"],accent);
    second=color(design[@"second"],design[@"accent"]?mix(accent,fg,.42):second);
    muted=readable(mix(fg,bg,.23),bg,4.5);
    textCache=[NSMutableDictionary dictionary];
    NSString *path=data[@"media"];
    if(path.length>0){
        NSURL *url=[NSURL fileURLWithPath:path];
        if([@[@"mp4",@"mov",@"m4v"] containsObject:path.pathExtension.lowercaseString]){
            movie=[AVURLAsset URLAssetWithURL:url options:nil];
            double duration=CMTimeGetSeconds(movie.duration);
            mediaStart=duration>0?fmod(num(data[@"mediaStart"]),duration):0;
            [self startMovieAt:mediaStart];
        }else{
            CGImageSourceRef source=CGImageSourceCreateWithURL((__bridge CFURLRef)url,NULL);
            if(source){
                NSDictionary *options=@{(id)kCGImageSourceCreateThumbnailFromImageAlways:@YES,
                    (id)kCGImageSourceThumbnailMaxPixelSize:@(MAX(width,height)*1.4),
                    (id)kCGImageSourceCreateThumbnailWithTransform:@YES,(id)kCGImageSourceShouldCacheImmediately:@YES};
                still=CGImageSourceCreateThumbnailAtIndex(source,0,(__bridge CFDictionaryRef)options);
                CFRelease(source);
            }
        }
    }
    if(photo&&!still){
        if(!trackOutput)return nil;
        [self advanceMovie];
        if(!sample)return nil;
    }
    // 铺满需丢掉一半以上画面时，保留跨画幅原图。明确的满幅和特写仍按导演要求。
    if(photo&&still&&![layoutName isEqual:@"bleed"]&&![shot isEqual:@"spotlight"]){
        double sourceRatio=CGImageGetWidth(still)/(double)CGImageGetHeight(still);
        double coverage=MIN(sourceRatio*h/w,w/(h*sourceRatio));
        if([data[@"keepWhole"] boolValue]||((sourceRatio>1)!=isLandscape&&coverage<.5))diagram=YES;
    }
    if(!photo||diagram)[self makePaper];
    return self;
}
-(void)dealloc{
    if(still)CGImageRelease(still);
    if(paper)CGImageRelease(paper);
    if(sample)CFRelease(sample);
    [reader cancelReading];
}
-(void)startMovieAt:(double)offset{
    [reader cancelReading];reader=nil;trackOutput=nil;
    __block AVAssetTrack *track=nil;
    dispatch_semaphore_t done=dispatch_semaphore_create(0);
    [movie loadTracksWithMediaType:AVMediaTypeVideo completionHandler:^(NSArray<AVAssetTrack*> *tracks,NSError *err){
        track=tracks.firstObject;dispatch_semaphore_signal(done);
    }];
    if(dispatch_semaphore_wait(done,dispatch_time(DISPATCH_TIME_NOW,6*NSEC_PER_SEC)))return;
    if(!track)return;
    reader=[[AVAssetReader alloc]initWithAsset:movie error:nil];
    if(offset>0&&CMTimeGetSeconds(movie.duration)>offset+.1){
        CMTime first=CMTimeMakeWithSeconds(offset,600);
        reader.timeRange=CMTimeRangeFromTimeToTime(first,movie.duration);
    }
    trackOutput=[[AVAssetReaderTrackOutput alloc]initWithTrack:track outputSettings:@{(id)kCVPixelBufferPixelFormatTypeKey:@(kCVPixelFormatType_32BGRA)}];
    trackOutput.alwaysCopiesSampleData=NO;
    if([reader canAddOutput:trackOutput]){
        [reader addOutput:trackOutput];if([reader startReading])return;
    }
    trackOutput=nil;
}
-(void)advanceMovie{
    if(!trackOutput)return;
    double duration=CMTimeGetSeconds(movie.duration);
    double target=duration>0?fmod(seconds+mediaStart,duration):seconds;
    if((sample&&target<sampleTime-.15)||(!sample&&coverFrame&&target>mediaStart+1)||(!sample&&target<mediaStart-.15)){
        if(sample)CFRelease(sample);sample=NULL;[self startMovieAt:target];
    }
    for(int i=0;i<128&&(!sample||sampleTime<target-0.002);i++){
        CMSampleBufferRef next=[trackOutput copyNextSampleBuffer];if(!next)break;
        if(sample)CFRelease(sample);
        sample=next;sampleTime=CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(sample));
    }
}
-(void)makePaper{
    Canvas c=bitmap(NULL,width,height,0);if(!c)return;
    // 微颗粒与电影光学光晕合并一次。每帧只拷贝底片。
    uint32_t seed=381+idx;
    for(int y=0;y<height;y++){
        uint32_t *row=(uint32_t*)((uint8_t*)CGBitmapContextGetData(c)+y*CGBitmapContextGetBytesPerRow(c));
        double dy=(double)y/height;
        for(int x=0;x<width;x++){
            double dx=(double)x/width;
            double rad=hypot((dx-.5)*1.12,(dy-.46)*1.08);
            double d=(glow||film35||anamorphic||imax)?fmax(0,1-hypot((dx-.64)*.95,(dy-.62)*1.32)):0;
            Ink tint=mix(bg,second,d*d*(dark?(imax?.12:.20):.08));
            if(glow||film35)tint=mix(tint,accent,clamp(.68-dx)*dy*(film35?.11:.16));
            if(film35||anamorphic||imax){
                double vig=pow(clamp((rad-.34)/.72),1.7)*(imax?.26:.20);
                tint=mix(tint,0x050608,vig);
            }
            int grainAmp=flat?0:imax?3:film35?11:(variety||viral)?4:8;
            int noise=grainAmp>0?(int)(rnd(&seed)*grainAmp)-(grainAmp/2):0;
            row[x]=0xff000000|MIN(255,MAX(0,(int)(tint>>16)+noise))<<16|
                MIN(255,MAX(0,(int)((tint>>8)&255)+noise))<<8|MIN(255,MAX(0,(int)(tint&255)+noise));
        }
    }
    if(glow&&customArt){
        light(c,accent,.15,width*.43,height*.48,0,0,width*.62);
        light(c,second,.08,width*.66,height*.53,0,0,width*.43);
    }
    if(film35){
        // Soft warm halation bloom on upper key-light zone
        light(c,0xFFB469,.11,width*.52,height*.28,0,0,width*.56);
    }
    if(anamorphic){
        // Subtle horizontal 2x anamorphic streak flare
        CGContextSaveGState(c);
        CGContextTranslateCTM(c,width*.50,height*.30);
        CGContextScaleCTM(c,1.0,0.085);
        light(c,second,.24,0,0,0,0,width*.52);
        light(c,accent,.14,0,0,0,0,width*.28);
        CGContextRestoreGState(c);
    }
    paper=CGBitmapContextCreateImage(c);CGContextRelease(c);
}
static void softShadow(Canvas c, double offsetY, double blur, double alpha) {
    CGColorRef sh = CGColorCreateSRGB(0, 0, 0, alpha);
    CGContextSetShadowWithColor(c, CGSizeMake(0, -offsetY), blur, sh);
    CGColorRelease(sh);
}
static void clearShadow(Canvas c) {
    CGContextSetShadowWithColor(c, CGSizeZero, 0, NULL);
}
// CoreText 的断行结果跨帧复用。严格约束行数、实际宽度和总高度。
-(NSArray *)layoutForText:(NSString *)text in:(Box)b size:(CGFloat)maxSize font:(NSString *)face lines:(int)limit
                    color:(Ink)ink highlight:(NSString *)hl hlInk:(Ink)hlInk {
    if(!text.length||b.size.width<=0||b.size.height<=0)return nil;
    if(limit>=2&&maxSize>=90&&text.length>8){
        NSRange mark=[text rangeOfCharacterFromSet:[NSCharacterSet characterSetWithCharactersInString:@"，：；"]];
        if(mark.location!=NSNotFound&&mark.location>=3&&text.length-mark.location>3&&MAX(mark.location,text.length-mark.location)<=11){
            text=[text stringByReplacingCharactersInRange:mark withString:@"\n"];
        }
    }
    NSString *key=[NSString stringWithFormat:@"%@/%g/%g/%g/%d/%@/%x/%x/%@",face,maxSize,b.size.width,b.size.height,limit,text,ink,hlInk,hl?:@""];
    NSArray *layout=textCache[key];
    if(!layout){
        double size=MIN(maxSize,b.size.height*.89);
        for(int pass=0;pass<44;pass++,size*=.935){
            CTFontRef font=CTFontCreateWithName((__bridge CFStringRef)face,size,NULL);
            CGColorRef baseCol=CGColorCreateSRGB((ink>>16)/255.,((ink>>8)&255)/255.,(ink&255)/255.,1.0);
            NSMutableAttributedString *s=[[NSMutableAttributedString alloc]initWithString:text attributes:@{
                (id)kCTFontAttributeName:(__bridge id)font,
                (id)kCTForegroundColorAttributeName:(__bridge id)baseCol
            }];
            CGColorRelease(baseCol);
            if(hl.length>=2){
                CGColorRef hiCol=CGColorCreateSRGB((hlInk>>16)/255.,((hlInk>>8)&255)/255.,(hlInk&255)/255.,1.0);
                NSRange found=[text rangeOfString:hl options:NSCaseInsensitiveSearch];
                if(found.location!=NSNotFound){
                    [s addAttribute:(id)kCTForegroundColorAttributeName value:(__bridge id)hiCol range:found];
                }
                CGColorRelease(hiCol);
            }
            if(hlInk!=ink&&(variety||viral)){
                NSRegularExpression *numRe=[NSRegularExpression regularExpressionWithPattern:@"[0-9]+(?:\\.[0-9]+)?%?" options:0 error:nil];
                CGColorRef numCol=CGColorCreateSRGB((hlInk>>16)/255.,((hlInk>>8)&255)/255.,(hlInk&255)/255.,1.0);
                for(NSTextCheckingResult *m in [numRe matchesInString:text options:0 range:NSMakeRange(0,text.length)]){
                    [s addAttribute:(id)kCTForegroundColorAttributeName value:(__bridge id)numCol range:m.range];
                }
                CGColorRelease(numCol);
            }
            CTTypesetterRef setter=CTTypesetterCreateWithAttributedString((__bridge CFAttributedStringRef)s);
            CFRelease(font);
            CTLineRef full=CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)s);
            double total=CTLineGetTypographicBounds(full,NULL,NULL,NULL);
            CFRelease(full);
            NSMutableArray *rows=[NSMutableArray array];CFIndex pos=0;
            double balanced=[text containsString:@"\n"]?b.size.width:total>b.size.width ? MIN(b.size.width,total/ceil(total/b.size.width)+size*.45):b.size.width;
            if(total>b.size.width&&total<=b.size.width*1.33&&limit>=2&&size>maxSize*.76){
                CFRelease(setter);continue;
            }
            double maxRowW=0;
            while(pos<s.length && rows.count<limit){
                CFIndex n=CTTypesetterSuggestLineBreak(setter,pos,rows.count+1==limit?b.size.width:balanced);
                if(n<1)break;
                if(pos+n<s.length){
                    NSUInteger boundary=pos+n;
                    NSCharacterSet *letters=[NSCharacterSet letterCharacterSet];
                    if([letters characterIsMember:[text characterAtIndex:boundary-1]]&&[letters characterIsMember:[text characterAtIndex:boundary]]){
                        __block NSRange word=NSMakeRange(NSNotFound,0);
                        [text enumerateSubstringsInRange:NSMakeRange(pos,n+1) options:NSStringEnumerationByWords|NSStringEnumerationSubstringNotRequired usingBlock:^(NSString *part, NSRange span, NSRange outer, BOOL *stop){
                            if(span.location<boundary&&NSMaxRange(span)>boundary){word=span;*stop=YES;}
                        }];
                        if(word.location!=NSNotFound&&word.location>pos&&word.location-pos>=n*.66)n=word.location-pos;
                    }
                }
                if(pos+n<s.length&&s.length-pos-n<=2&&limit>1&&n>=6){
                    NSRange before=[text rangeOfComposedCharacterSequenceAtIndex:pos+n-2];
                    if([text characterAtIndex:pos+n-1]>=0x3000)n=before.location-pos;
                }
                CTLineRef row=CTTypesetterCreateLine(setter,CFRangeMake(pos,n));
                double len=CTLineGetTypographicBounds(row,NULL,NULL,NULL);
                if(len>b.size.width+1){CFRelease(row);break;}
                if(len>maxRowW)maxRowW=len;
                [rows addObject:@[CFBridgingRelease(row),@(len)]];pos+=n;
            }
            CFRelease(setter);
            double totalH=rows.count*size*1.18;
            if(pos==s.length&&totalH<=b.size.height){
                layout=@[@(size),rows,@(maxRowW),@(totalH)];textCache[key]=layout;break;
            }
        }
    }
    return layout;
}
-(double)measureTextWidth:(NSString *)text size:(CGFloat)fontSize font:(NSString *)face {
    if(!text.length)return 0;
    CTFontRef font=CTFontCreateWithName((__bridge CFStringRef)face,fontSize,NULL);
    NSDictionary *attrs=@{(id)kCTFontAttributeName:(__bridge id)font};
    NSAttributedString *s=[[NSAttributedString alloc]initWithString:text attributes:attrs];
    CTLineRef line=CTLineCreateWithAttributedString((__bridge CFAttributedStringRef)s);
    double tw=CTLineGetTypographicBounds(line,NULL,NULL,NULL);
    CFRelease(line);
    CFRelease(font);
    return tw;
}
-(void)styledText:(NSString *)text in:(Box)b size:(CGFloat)maxSize font:(NSString *)face lines:(int)limit
             left:(int)left color:(Ink)ink alpha:(double)a strokeInk:(Ink)strokeInk strokeRatio:(double)strokeRatio
        highlight:(NSString *)hl hlInk:(Ink)hlInk shadow:(BOOL)shadow canvas:(Canvas)c{
    if(!text.length||a<=0||b.size.width<=0||b.size.height<=0)return;
    NSArray *layout=[self layoutForText:text in:b size:maxSize font:face lines:limit color:ink highlight:hl hlInk:hlInk];
    if(!layout)return;
    double size=[layout[0] doubleValue];NSArray *rows=layout[1];
    double y=CGRectGetMidY(b)-(rows.count-1)*size*.59+size*.36;
    CGContextSaveGState(c);
    CGContextSetAlpha(c,clamp(a));
    CGContextSetTextMatrix(c,CGAffineTransformMakeScale(1,-1));
    if(shadow){
        CGColorRef shCol=CGColorCreateSRGB(0,0,0,0.62);
        CGContextSetShadowWithColor(c,CGSizeMake(0,-MAX(2.5,size*0.07)),MAX(3.0,size*0.06),shCol);
        CGColorRelease(shCol);
    }
    for(NSArray *row in rows){
        double start=left==2?CGRectGetMaxX(b)-[row[1] doubleValue]:left?b.origin.x:CGRectGetMidX(b)-[row[1] doubleValue]/2;
        if(strokeRatio>0){
            CGContextSaveGState(c);
            CGContextSetLineJoin(c,kCGLineJoinRound);
            CGContextSetLineWidth(c,MAX(3.0,size*strokeRatio));
            paint(c,strokeInk,1.0);
            CGContextSetTextDrawingMode(c,kCGTextStroke);
            CGContextSetTextPosition(c,start,y);
            CTLineDraw((__bridge CTLineRef)row[0],c);
            CGContextRestoreGState(c);
        }
        CGContextSetTextDrawingMode(c,kCGTextFill);
        CGContextSetTextPosition(c,start,y);
        CTLineDraw((__bridge CTLineRef)row[0],c);
        y+=size*1.18;
    }
    CGContextRestoreGState(c);
}
-(void)text:(NSString *)text in:(Box)b size:(CGFloat)maxSize font:(NSString *)face lines:(int)limit
       left:(int)left color:(Ink)ink alpha:(double)a canvas:(Canvas)c{
    [self styledText:text in:b size:maxSize font:face lines:limit left:left color:ink alpha:a strokeInk:0 strokeRatio:0 highlight:nil hlInk:ink shadow:NO canvas:c];
}
#define TXT(t,b,s,f,l,a,k,v) [self text:(t) in:(b) size:(s) font:(f) lines:(l) left:(a) color:(k) alpha:(v) canvas:c]
#define B CGRectMake
#define HEAVY resolveRegisteredFace(@[@"sans",@"notosans.otf"],@[@"NotoSansSC-Bold",@"PingFangSC-Semibold"],@"PingFangSC-Semibold")
#define SANS resolveRegisteredFace(@[@"sans",@"notosans.otf"],@[@"NotoSansSC-Medium",@"PingFangSC-Medium"],@"PingFangSC-Medium")
#define WENKAI resolveRegisteredFace(@[@"wenkai",@"wenkai.ttf"],@[@"LXGWWenKai-Regular",@"LXGW WenKai"],HEAVY)
#define SERIF resolveRegisteredFace(@[@"serif",@"notoserif.otf"],@[@"NotoSerifSC-Bold",@"Noto Serif SC"],WENKAI)
#define SMILEY resolveRegisteredFace(@[@"smiley",@"smiley.ttf"],@[@"SmileySans-Oblique",@"Smiley Sans"],HEAVY)
#define MONO @"Menlo-Bold"
#define NUM @"AvenirNext-DemiBold"
-(NSString *)face:(NSString *)title{
    NSString *requested=str(design[@"font"]).lowercaseString;
    BOOL asciiOnly=[title rangeOfString:@"^[A-Za-z0-9 .,?!’'-]+$" options:NSRegularExpressionSearch].length>0;
    NSString *face=nil;
    if([requested isEqual:@"wenkai"])face=WENKAI;
    else if([requested isEqual:@"serif"])face=asciiOnly?@"Baskerville-SemiBold":SERIF;
    else if([requested isEqual:@"heavy"])face=HEAVY;
    else if([requested isEqual:@"sans"])face=SANS;
    else if([requested isEqual:@"mono"])face=MONO;
    else if([requested isEqual:@"hand"])face=asciiOnly?@"Noteworthy-Bold":WENKAI;
    else if([requested isEqual:@"condensed"])face=asciiOnly?@"AvenirNextCondensed-Bold":SMILEY;
    if(!face){
        if(variety||viral)face=asciiOnly?@"AvenirNextCondensed-Bold":SMILEY;
        else if([theme isEqual:@"noir-cinema"]||[theme isEqual:@"ink-jade"]||[theme isEqual:@"warm-editorial"])face=asciiOnly?@"Baskerville-SemiBold":WENKAI;
        else face=HEAVY;
    }
    return face;
}
-(void)frame:(Canvas)c index:(int)frame cover:(BOOL)cover{
    p=frame/(double)MAX(1,frames-1);seconds=frame/(double)fps;
    coverFrame=cover;[self advanceMovie];
    CGContextScaleCTM(c,width/w,height/h);
    if(paper)CGContextDrawImage(c,B(0,0,w,h),paper);
    CGContextTranslateCTM(c,0,h);CGContextScaleCTM(c,1,-1);
    BOOL opening=idx==0||[shot isEqual:@"opener"]||[shot isEqual:@"finale"];
    BOOL quiet=[layoutName isEqual:@"quiet"]||(design[@"titleSize"]&&num(design[@"titleSize"])==0);
    BOOL quote=[shot isEqual:@"quote"];
    BOOL atlas=[layoutName isEqual:@"atlas"];
    BOOL type=[layoutName isEqual:@"type"];
    BOOL end=[shot isEqual:@"finale"];
    BOOL textArt=NO;
    for(id item in art)if([item isKindOfClass:NSDictionary.class]&&[item[@"kind"] isEqual:@"text"])textArt=YES;
    NSString *title=cover?spec[@"title"]:headline;
    NSString *face=[self face:title];
    int alignment=[design[@"align"] isEqual:@"right"]?2:[design[@"align"] isEqual:@"left"]?1:[design[@"align"] isEqual:@"center"]?0:(photo||opening||cover?1:0);
    double margin=isLandscape?96:74;
    double entrance=cover?1:(variety||viral?springEase(seconds/.38):ease(seconds/.26));
    BOOL visible=cover||(!quiet&&!quote&&(!photo||idx==0||type||variety||viral));
    if(isLandscape&&photo&&diagram&&!quiet&&!cover&&headline.length>0&&!(design[@"titleSize"]&&num(design[@"titleSize"])==0)){
        visible=YES;
    }
    if(textArt&&customArt&&!cover)visible=NO;
    titleVisible=visible;
    BOOL splitLandscape=isLandscape&&visible&&!photo;
    double titleH=h*(cover?.30:type?.34:opening?.23:.165);
    double titleTop=h*(cover?.105:end?.46:opening?.118:.108);
    double titleSize=cover?146:type?158:opening?132:photo?74:84;
    if(!cover&&num(design[@"titleSize"])>0)titleSize=MIN(180,MAX(44,num(design[@"titleSize"])));
    if(!cover&&design[@"titleY"]){
        titleTop=h*fmin(.58,fmax(.06,num(design[@"titleY"])));
        titleH=fmin(h*.66-titleTop,fmax(titleH,2.39*titleSize));
    }
    if(isLandscape&&visible){
        titleTop=h*.235;
        titleH=h*.44;
        alignment=1;
        if(!cover&&titleSize<64)titleSize=64;
    }
    double titleW=isLandscape?w*.36:w-2*margin;
    double zoom=[camera isEqual:@"still"]?1:[camera isEqual:@"pull"]?1.08-.08*p:[camera isEqual:@"crashZoom"]?1+.28*(1-pow(1-clamp(p/.30),3.2)):[camera isEqual:@"dollyZoom"]?.95+.10*p:[camera isEqual:@"punch"]?(p>=.46?1.16:1.0):1+.05*p;
    double artHeight=fmin(2700,fmax(500,canvasHeight));
    activeArtHeight=artHeight;
    BOOL full=customArt&&artHeight>900;
    double scale,artX,artY;
    double pivotX=500,pivotY=artHeight/2;
    if(isLandscape){
        if(splitLandscape){
            scale=MIN((w*.48)/1000,(cover?h*.66:h*.62)/800);
            artX=w*.71;artY=h*.455;
        }else{
            double maxW=w*.84;
            double maxH=cover?h*.72:(captions.count?h*.64:h*.76);
            scale=MIN(maxW/1000,maxH/800);
            artX=w*.50;artY=cover?h*.52:(captions.count?h*.445:h*.50);
        }
    }else{
        scale=MIN((w*.90)/1000,(cover?h*.52:h*.48)/800);
        artX=w*.5;artY=h*(cover?.61:quote?.415:end?.305:visible?.472:.415);
    }
    BOOL autoCenteredArt=NO;
    if(customArt&&!full){
        Box bounds=[self customArtBounds];
        if(bounds.size.width>=120&&bounds.size.height>=80){
            double padW=bounds.size.width+48;
            double padH=bounds.size.height+48;
            if(isLandscape){
                if(splitLandscape){
                    double maxW=w*.46,maxH=h*.60;
                    scale=fmin(1.12,fmax(0.60,MIN(maxW/padW,maxH/padH)));
                }else{
                    double maxW=w*.78,maxH=cover?h*.68:(captions.count?h*.60:h*.72);
                    scale=fmin(1.22,fmax(0.76,MIN(maxW/padW,maxH/padH)));
                }
            }else{
                double maxW=w*.88,maxH=h*.48;
                scale=fmin(1.15,fmax(0.68,MIN(maxW/padW,maxH/padH)));
            }
            pivotX=CGRectGetMidX(bounds);
            pivotY=CGRectGetMidY(bounds);
            autoCenteredArt=YES;
        }
    }
    if(!cover&&!isLandscape&&(customArt||values.count)){
        if(!full&&titleTop>h*.22)titleTop=h*.106;
        titleH=fmin(titleH,fmax(.08*h,h*.252-titleTop));
        if(visible&&!full)artY=h*.468;
    }
    if(photo)[self media:c cover:cover titleEdge:margin+titleW];
    else{
        if(customArt&&!textArt&&!full&&!visible&&!isLandscape&&!autoCenteredArt)scale*=1.04;
        if(full){
            double safeHeight=h*(cover?.70:captions.count?.665:.88);
            scale=MIN((isLandscape?(splitLandscape?w*.48:w*.86):w)/1000,safeHeight/artHeight);
            artX=w*(splitLandscape?.71:.50);artY=cover?h*.54:(safeHeight*.5+h*.04);
            pivotX=500;pivotY=artHeight/2;
        }
        if(!textArt&&!full&&![camera isEqual:@"still"]){
            scale*=autoCenteredArt?(1.0+(zoom-1.0)*0.45):zoom;
        }
        artX+=direction(camera,NO)*w*.12*(.5-p);
        artY+=direction(camera,YES)*h*.08*(.5-p);
        if([camera isEqual:@"drift"])artX+=w*.04*(p-.5);
        if([camera isEqual:@"whipPan"])artX+=(1-ease(p/.20))*w*.20;
        if([camera isEqual:@"handheld"]){artX+=sin(p*M_PI*2.2)*w*.009;artY+=cos(p*M_PI*3.7)*h*.007;}
        double stageAlpha=cover?1:ease(seconds/.20);
        double settleScale=cover?1:(0.985+0.015*entrance);
        CGContextSaveGState(c);
        CGContextSetAlpha(c,clamp(0.35+0.65*stageAlpha));
        CGContextTranslateCTM(c,artX,artY);
        CGContextScaleCTM(c,scale*settleScale,scale*settleScale);
        CGContextTranslateCTM(c,-pivotX,-pivotY);
        [self visual:c];
        CGContextRestoreGState(c);
    }
    // 封面仅显示读者可见的章节或期号。导演的风格说明留在分镜稿。
    if(cover){
        NSString *chip=chapterLabel.length?chapterLabel:issueTag;
        if(chip.length>14 || [chip isEqual:title])chip=@"";
        if(chip.length){
            double cw=MIN(w*.58,MAX(160,[self measureTextWidth:chip size:28 font:HEAVY]+54)),cx=isLandscape?margin:(alignment==0?(w-cw)/2:margin),cy=MAX(48,titleTop-86);
            roundRect(c,B(cx,cy,cw,54),27,accent,0.94,0xFFFFFF,0.35,1.5);
            TXT(chip,B(cx+16,cy+4,cw-32,46),28,HEAVY,1,NO,0xFFFFFF,1);
        }
    }
    // Subtle editorial running header pill (issueTag · chapterLabel) & translucent source credit pill (zero left vertical bar)
    if(!cover&&(issueTag.length||chapterLabel.length||sourceCredit.length)){
        double pillY=isLandscape?h*.044:h*.074;
        double pillH=40;
        Ink pillBg=(dark||(photo&&!diagram))?0x0B0E17:0xFFFFFF;
        double pillBgA=(dark||(photo&&!diagram))?0.60:0.82;
        Ink pillFg=(dark||(photo&&!diagram))?0xF4F6FB:0x1A1D24;
        Ink pillBorder=(dark||(photo&&!diagram))?0xFFFFFF:0x1A1D24;
        double pillBorderA=(dark||(photo&&!diagram))?0.18:0.12;
        if(issueTag.length||chapterLabel.length){
            NSString *headerText=(issueTag.length&&chapterLabel.length)
                ?[NSString stringWithFormat:@"%@ · %@",issueTag,chapterLabel]
                :(issueTag.length?issueTag:chapterLabel);
            if(headerText.length>28)headerText=[headerText substringToIndex:28];
            double measured=[self measureTextWidth:headerText size:21 font:SANS];
            double hw=MIN(w*(isLandscape?.52:.62),MAX(132,measured+38));
            roundRect(c,B(margin,pillY,hw,pillH),20,pillBg,pillBgA,pillBorder,pillBorderA,1.0);
            TXT(headerText,B(margin+14,pillY+6,hw-28,pillH-12),21,SANS,1,NO,pillFg,0.92);
        }
        if(sourceCredit.length){
            NSString *credit=sourceCredit.length>26?[sourceCredit substringToIndex:26]:sourceCredit;
            double measured=[self measureTextWidth:credit size:20 font:SANS];
            double cw=MIN(w*.44,MAX(116,measured+34));
            double cx=w-margin-cw;
            double cy=badgeText.length?(isLandscape?h*.665:h*.615):pillY;
            roundRect(c,B(cx,cy,cw,pillH),20,pillBg,pillBgA,pillBorder,pillBorderA,1.0);
            TXT(credit,B(cx+12,cy+6,cw-24,pillH-12),20,SANS,1,NO,pillFg,0.88);
        }
    }
    // Optional Variety-Show reaction OS sticker / suspense badge (design.badge)
    if(!cover&&badgeText.length){
        double bp=springEase(seconds/.34);
        NSString *btxt=badgeText.length>10?[badgeText substringToIndex:10]:badgeText;
        double bw=MIN(w*.44,MAX(148,[self measureTextWidth:btxt size:34 font:(variety?SMILEY:HEAVY)]+54)),bh=64;
        double bx=w-bw-margin,by=titleTop+6;
        CGContextSaveGState(c);
        CGContextTranslateCTM(c,bx+bw/2,by+bh/2);
        CGContextScaleCTM(c,0.72+0.28*bp,0.72+0.28*bp);
        if(variety)CGContextRotateCTM(c,-0.075);
        roundRect(c,B(-bw/2,-bh/2,bw,bh),variety?18:32,variety?0xFFE600:accent,0.96,variety?0x111111:0xFFFFFF,variety?0.95:0.4,variety?4.5:1.5);
        TXT(btxt,B(-bw/2+14,-bh/2+6,bw-28,bh-12),34,variety?SMILEY:HEAVY,1,NO,variety?0x111111:0xFFFFFF,1);
        CGContextRestoreGState(c);
    }
    if(visible){
        double fade=cover||type||end||(isLandscape&&photo&&diagram)?1:1-ease((p-(opening?.82:.74))/.22);
        if(photo&&titleTop>h*.42&&!design[@"titleY"])titleTop=h*.112;
        if(photo&&diagram&&!isLandscape){titleTop=h*.095;titleH=h*(cover?.28:.165);}
        BOOL overPhoto=photo&&!diagram;
        if(fade>0&&((overPhoto&&!isLandscape)||full)&&titleTop>h*.18)
            light(c,overPhoto?0x080A0F:bg,.8*fade,alignment==2?w*.7:alignment==1?w*.3:w/2,titleTop+titleH*.5,0,0,w*.41);
        if(atlas&&!cover)titleSize=fmin(titleSize,72);
        if(type&&!cover&&!design[@"titleSize"])titleSize=fmin(titleSize,106);
        Ink baseInk=(overPhoto&&!isLandscape)?0x080a0f:bg;
        Ink titleFg=readable((overPhoto&&!isLandscape)?0xffffff:fg,baseInk,4.5);
        Ink titleAccent=readable(accent,baseInk,3.2);
        if(isLandscape&&!(variety||viral)){
            NSArray *tLayout=[self layoutForText:title in:B(margin,titleTop,titleW,titleH) size:titleSize font:face lines:4 color:titleFg highlight:highlightPhrase hlInk:titleAccent];
            double actualH=tLayout?[tLayout[3] doubleValue]:titleSize*1.4;
            double visualTop=titleTop+(titleH-actualH)*0.5;
            // Sleek horizontal accent bar anchored cleanly 22px above actual headline text (NO left vertical bar!)
            roundRect(c,B(margin,visualTop-22+14*(1-entrance),56*entrance,4),2,accent,0.92*fade,0,0,0);
        }
        if(variety||viral){
            [self styledText:title in:B(margin,titleTop+16*(1-entrance),titleW,titleH) size:titleSize font:face lines:(cover||isLandscape?4:3) left:alignment color:0xFFFFFF alpha:fade*(.80+.20*clamp(entrance)) strokeInk:0x0B0C10 strokeRatio:(variety?0.13:0.09) highlight:highlightPhrase hlInk:0xFFE600 shadow:YES canvas:c];
        }else{
            [self styledText:title in:B(margin,titleTop+14*(1-entrance),titleW,titleH) size:titleSize font:face lines:(cover||isLandscape?4:3) left:alignment color:titleFg alpha:fade*(.76+.24*clamp(entrance)) strokeInk:0 strokeRatio:0 highlight:highlightPhrase hlInk:titleAccent shadow:(overPhoto&&!isLandscape) canvas:c];
        }
    }
    if(!cover&&captions.count){
        double speech=clamp(seconds/fmax(.4,frames/(double)fps-num(spec[@"pause"])));
        NSDictionary *caption=captions[0];
        for(NSDictionary *part in captions)if(num(part[@"at"])<=speech)caption=part;
        NSString *translation=@"";
        for(NSDictionary *part in translations)if(num(part[@"at"])<=speech)translation=str(part[@"text"]);
        double localT=(speech-num(caption[@"at"]))*.8*frames/fps*9;
        double a=(variety||viral)?springEase(localT*1.1):ease(localT);
        double y=isLandscape?h*(translations.count?.765:.815):h*(translations.count?.665:.706);
        double bounceOffset=(variety||viral)?(1-clamp(a))*12:(1-a)*6;
        double x=isLandscape?w*.10:78,span=w-2*x;
        double boxH=h*(isLandscape?.076:.074);
        NSString *capText=str(caption[@"text"]);
        BOOL needPill=((photo&&!diagram)||full)&&!(variety||viral);
        if(needPill){
            double capFs=isLandscape?50:48;
            double subFs=isLandscape?30:28;
            NSArray *pLayout=[self layoutForText:capText in:B(x,y,span,boxH) size:capFs font:SANS lines:2 color:0xFFFFFF highlight:highlightPhrase hlInk:accent];
            double maxLW=pLayout?[pLayout[2] doubleValue]:span*0.6;
            double contentH=pLayout?[pLayout[3] doubleValue]:boxH;
            if(translation.length){
                NSArray *tLayout=[self layoutForText:translation in:B(x,y+boxH,span,h*.058) size:subFs font:SANS lines:2 color:0xEAEFF7 highlight:nil hlInk:0xEAEFF7];
                if(tLayout){
                    maxLW=fmax(maxLW,[tLayout[2] doubleValue]);
                    contentH+=[tLayout[3] doubleValue]+8;
                }
            }
            double pillW=MIN(span+40,maxLW+58);
            double pillH=contentH+22;
            double pillX=(w-pillW)*0.5;
            double pillY=y+(boxH-contentH)*0.5-11+bounceOffset;
            if(translation.length)pillY=y-10+bounceOffset;
            roundRect(c,B(pillX,pillY,pillW,pillH),16,0x0B0D14,0.74,0xFFFFFF,0.14,1.1);
        }
        if(variety||viral){
            CGContextSaveGState(c);
            double popScale=0.92+0.08*clamp(a);
            if(a>0.01&&a<0.98)popScale=0.92+0.08*a;
            CGContextTranslateCTM(c,x+span/2,y+boxH/2+bounceOffset);
            CGContextScaleCTM(c,popScale,popScale);
            [self styledText:capText in:B(-span/2,-boxH/2,span,boxH) size:(isLandscape?56:54) font:SMILEY lines:2 left:NO color:0xFFFFFF alpha:clamp(0.86+0.14*a) strokeInk:0x0A0A0D strokeRatio:(variety?0.15:0.11) highlight:highlightPhrase hlInk:0xFFE600 shadow:YES canvas:c];
            CGContextRestoreGState(c);
        }else{
            Ink capColor=needPill?0xFFFFFF:readable(fg,bg,4.5);
            [self styledText:capText in:B(x,y+bounceOffset,span,boxH) size:(isLandscape?50:48) font:SANS lines:2 left:NO color:capColor alpha:(.84+.16*clamp(a)) strokeInk:0x0A0A0D strokeRatio:((photo&&!diagram)?0.03:0) highlight:highlightPhrase hlInk:readable(accent,needPill?0x0B0D14:bg,4.5) shadow:(photo&&!diagram) canvas:c];
        }
        if(translation.length){
            double ty=isLandscape?h*.846:h*.746;
            Ink subCol=(needPill||variety||viral)?0xEAEFF7:muted;
            [self styledText:translation in:B(x,ty,span,h*.058) size:(isLandscape?30:28) font:SANS lines:2 left:NO color:subCol alpha:.95 strokeInk:0x0A0A0D strokeRatio:(((photo&&!diagram)||variety||viral)?0.05:0) highlight:nil hlInk:subCol shadow:((photo&&!diagram)||variety||viral) canvas:c];
        }
    }
}
@end

#import "macos_video_layers.h"

static NSString *writeClip(NSDictionary *data,FrameTick tick,const void *context){
    size_t width=[data[@"width"] unsignedIntegerValue],height=[data[@"height"] unsignedIntegerValue];
    int fps=[data[@"fps"] intValue],frames=[data[@"frames"] intValue];
    SipStudioPlate *plate=[[SipStudioPlate alloc]initWith:data];
    if(!plate)return @"镜头素材无法解码，请换一张图片或视频";
    NSString *poster=data[@"poster"];
    if(poster.length){
        Canvas c=bitmap(NULL,width,height,0);if(!c)return @"创建封面失败";
        [plate frame:c index:frames/2 cover:YES];
        CGImageRef img=CGBitmapContextCreateImage(c);CGContextRelease(c);
        NSURL *url=[NSURL fileURLWithPath:poster];
        CGImageDestinationRef dest=CGImageDestinationCreateWithURL((__bridge CFURLRef)url,CFSTR("public.jpeg"),1,NULL);
        if(!dest){CGImageRelease(img);return @"创建封面文件失败";}
        CGImageDestinationAddImage(dest,img,(__bridge CFDictionaryRef)@{(id)kCGImageDestinationLossyCompressionQuality:@.94});
        BOOL ok=CGImageDestinationFinalize(dest);CFRelease(dest);CGImageRelease(img);
        if(!ok)return @"保存封面失败";
        if([data[@"posterOnly"] boolValue])return nil;
    }
    NSError *err=nil;
    AVAssetWriter *writer=[[AVAssetWriter alloc]initWithURL:[NSURL fileURLWithPath:data[@"path"]] fileType:AVFileTypeMPEG4 error:&err];
    if(!writer)return err.localizedDescription?:@"创建编码器失败";
    NSDictionary *compression=@{AVVideoAverageBitRateKey:@(MAX(6800000,width*height*7)),AVVideoMaxKeyFrameIntervalKey:@(fps),
        AVVideoExpectedSourceFrameRateKey:@(fps),AVVideoAllowFrameReorderingKey:@NO,AVVideoProfileLevelKey:AVVideoProfileLevelH264HighAutoLevel};
    NSDictionary *settings=@{AVVideoCodecKey:AVVideoCodecTypeH264,AVVideoWidthKey:@(width),AVVideoHeightKey:@(height),
        AVVideoCompressionPropertiesKey:compression,AVVideoColorPropertiesKey:@{AVVideoColorPrimariesKey:AVVideoColorPrimaries_ITU_R_709_2,
        AVVideoTransferFunctionKey:AVVideoTransferFunction_ITU_R_709_2,AVVideoYCbCrMatrixKey:AVVideoYCbCrMatrix_ITU_R_709_2}};
    AVAssetWriterInput *input=[AVAssetWriterInput assetWriterInputWithMediaType:AVMediaTypeVideo outputSettings:settings];
    input.mediaTimeScale=fps*100;
    NSDictionary *format=@{(id)kCVPixelBufferPixelFormatTypeKey:@(kCVPixelFormatType_32BGRA),
        (id)kCVPixelBufferWidthKey:@(width),(id)kCVPixelBufferHeightKey:@(height),(id)kCVPixelBufferIOSurfacePropertiesKey:@{}};
    AVAssetWriterInputPixelBufferAdaptor *sink=[AVAssetWriterInputPixelBufferAdaptor assetWriterInputPixelBufferAdaptorWithAssetWriterInput:input sourcePixelBufferAttributes:format];
    if(![writer canAddInput:input])return @"不支持当前编码参数";
    [writer addInput:input];
    if(![writer startWriting])return writer.error.localizedDescription?:@"编码启动失败";
    [writer startSessionAtSourceTime:kCMTimeZero];
    if(!sink.pixelBufferPool){[writer cancelWriting];return @"创建帧缓冲池失败";}
    for(int i=0;i<frames;i++)@autoreleasepool{
        int retries=0;
        while(!input.readyForMoreMediaData && writer.status==AVAssetWriterStatusWriting && tick(context,0)&&retries++<15000)usleep(1000);
        if(!tick(context,0)||!input.readyForMoreMediaData){
            NSString *message=writer.error.localizedDescription?:@"编码超时或已取消";
            [writer cancelWriting];return message;
        }
        CVPixelBufferRef pixel=NULL;
        if(CVPixelBufferPoolCreatePixelBuffer(NULL,sink.pixelBufferPool,&pixel)!=kCVReturnSuccess||
           CVPixelBufferLockBaseAddress(pixel,0)!=kCVReturnSuccess){
            if(pixel)CVPixelBufferRelease(pixel);[writer cancelWriting];return @"获取帧缓冲失败";
        }
        Canvas c=bitmap(CVPixelBufferGetBaseAddress(pixel),width,height,CVPixelBufferGetBytesPerRow(pixel));
        if(c){[plate frame:c index:i cover:NO];CGContextRelease(c);}
        CVPixelBufferUnlockBaseAddress(pixel,0);
        BOOL ok=c&&[sink appendPixelBuffer:pixel withPresentationTime:CMTimeMake(i,fps)];
        CVPixelBufferRelease(pixel);
        if(!ok||!tick(context,1)){
            NSString *message=writer.error.localizedDescription?:@"写入视频帧失败或已取消";
            [writer cancelWriting];return message;
        }
    }
    [writer endSessionAtSourceTime:CMTimeMake(frames,fps)];
    [input markAsFinished];
    dispatch_semaphore_t end=dispatch_semaphore_create(0);
    [writer finishWritingWithCompletionHandler:^{dispatch_semaphore_signal(end);}];
    if(dispatch_semaphore_wait(end,dispatch_time(DISPATCH_TIME_NOW,30*NSEC_PER_SEC))!=0)return @"分镜编码收尾超时";
    return writer.status==AVAssetWriterStatusCompleted?nil:writer.error.localizedDescription?:@"封装分镜失败";
}

bool sip_studio_clip(const char *json,FrameTick tick,const void *context,char *error,size_t capacity){
    @autoreleasepool{
        @try{
            NSData *data=[NSData dataWithBytes:json length:strlen(json)];
            NSDictionary *spec=[NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
            NSString *message=spec?writeClip(spec,tick,context):@"分镜 JSON 无效";
            if(!message)return true;
            snprintf(error,capacity,"%s",message.UTF8String);
        }@catch(NSException *exception){
            snprintf(error,capacity,"%s",exception.reason.UTF8String);
        }
        return false;
    }
}
