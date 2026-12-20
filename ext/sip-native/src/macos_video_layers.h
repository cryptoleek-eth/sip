/**
 * [INPUT]: SipStudioPlate 提供分镜与字形缓存。macos_video_canvas.h 提供照片取景边界。
 * [OUTPUT]: Layers 依次绘制矢量图层、图表或本机照片和视频。
 * [POS]: macos_video_studio.m 在标题和字幕之前调用。插图给横屏标题留出独立栏。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
#pragma once

static BOOL segmentIntersectsRect(double x1, double y1, double x2, double y2, Box r) {
    double minX = fmin(x1, x2), maxX = fmax(x1, x2);
    double minY = fmin(y1, y2), maxY = fmax(y1, y2);
    if (maxX < r.origin.x || minX > CGRectGetMaxX(r) || maxY < r.origin.y || minY > CGRectGetMaxY(r)) return NO;
    // Axis-aligned fast paths (covers most spine/grid/divider lines)
    if (fabs(x1 - x2) < 1.5 || fabs(y1 - y2) < 1.5) return YES;
    double dx = x2 - x1, dy = y2 - y1;
    double t0 = 0.0, t1 = 1.0;
    double pArr[4] = {-dx, dx, -dy, dy};
    double qArr[4] = {x1 - r.origin.x, CGRectGetMaxX(r) - x1, y1 - r.origin.y, CGRectGetMaxY(r) - y1};
    for (int i = 0; i < 4; i++) {
        if (fabs(pArr[i]) < 1e-9) {
            if (qArr[i] < 0) return NO;
        } else {
            double t = qArr[i] / pArr[i];
            if (pArr[i] < 0) { if (t > t1) return NO; if (t > t0) t0 = t; }
            else { if (t < t0) return NO; if (t < t1) t1 = t; }
        }
    }
    return t0 <= t1;
}
static Ink sampleLocalBackground(Canvas c, Box tb, Ink fallback) {
    double cx = CGRectGetMidX(tb), cy = CGRectGetMidY(tb);
    double lx = fmax(tb.origin.x + 2, tb.origin.x + tb.size.width * 0.12);
    double rx = fmin(CGRectGetMaxX(tb) - 2, tb.origin.x + tb.size.width * 0.88);
    double ty = fmax(tb.origin.y + 2, tb.origin.y + tb.size.height * 0.18);
    double by = fmin(CGRectGetMaxY(tb) - 2, tb.origin.y + tb.size.height * 0.82);
    Ink samples[5] = {
        sampleCanvasPixel(c, lx, ty, fallback),
        sampleCanvasPixel(c, rx, ty, fallback),
        sampleCanvasPixel(c, lx, by, fallback),
        sampleCanvasPixel(c, rx, by, fallback),
        sampleCanvasPixel(c, cx, cy, fallback),
    };
    int darkCount = 0;
    for (int i = 0; i < 5; i++) if (luminance(samples[i]) < 0.22) darkCount++;
    BOOL wantDark = darkCount >= 3;
    for (int i = 0; i < 5; i++) {
        if ((luminance(samples[i]) < 0.22) == wantDark) return samples[i];
    }
    return fallback;
}

@implementation SipStudioPlate (Layers)
-(Box)customArtBounds{
    double minX=1e9,minY=1e9,maxX=-1e9,maxY=-1e9;
    BOOL found=NO;
    for(id item in art){
        if(![item isKindOfClass:NSDictionary.class])continue;
        NSDictionary *obj=item;
        NSString *kind=str(obj[@"kind"]);
        double x=num(obj[@"x"]),y=num(obj[@"y"]),a=num(obj[@"w"]),b=num(obj[@"h"]);
        if([kind isEqual:@"circle"])b=a;
        if(artBackdrop&&[kind isEqual:@"rect"]&&a>=980&&b>=780&&x<=5&&y<=5)continue;
        BOOL ellipse=[kind isEqual:@"ellipse"]||[kind isEqual:@"circle"];
        double ix0=0,iy0=0,ix1=0,iy1=0;
        BOOL ok=NO;
        if([kind isEqual:@"rect"]){
            ix0=fmin(x,x+a);ix1=fmax(x,x+a);iy0=fmin(y,y+b);iy1=fmax(y,y+b);ok=(a!=0||b!=0);
        }else if(ellipse){
            ix0=x-fabs(a)*0.5;ix1=x+fabs(a)*0.5;iy0=y-fabs(b)*0.5;iy1=y+fabs(b)*0.5;ok=(a!=0||b!=0);
        }else if([kind isEqual:@"line"]){
            ix0=fmin(x,x+a);ix1=fmax(x,x+a);iy0=fmin(y,y+b);iy1=fmax(y,y+b);ok=YES;
        }else if([kind isEqual:@"figure"]){
            double fh=fabs(b)>1?fabs(b):100;
            ix0=x-fh*0.35;ix1=x+fh*0.35;iy0=y-fh*1.05;iy1=y+fh*0.05;ok=YES;
        }else if([kind isEqual:@"scatter"]){
            ix0=x;ix1=x+a;iy0=y;iy1=y+b;ok=(a>0&&b>0);
        }else if([kind isEqual:@"text"]){
            if(coverFrame)continue;
            NSString *txt=str(obj[@"text"]);
            if(!txt.length)continue;
            double sz=fmax(20,fmin(140,num(obj[@"size"])?:44));
            double tx=fmax(20,fmin(x,900));
            double maxSpan=fmin(980-tx,a>0?a:980-tx);
            double estW=fmin(maxSpan,[self measureTextWidth:txt size:sz font:[self face:txt]]);
            if(a>0){
                ix0=tx;ix1=tx+estW;
                // Centered inside explicit box when a > 0
                if(estW<a){double pad=(a-estW)*0.5;ix0=tx+pad;ix1=ix0+estW;}
            }else{
                ix0=tx;ix1=tx+estW;
            }
            if(b>0){iy0=y;iy1=y+b;}
            else{iy0=fmax(8,y-sz*0.88);iy1=iy0+sz*1.24;}
            ok=YES;
        }else if([kind isEqual:@"path"]||[kind isEqual:@"polygon"]){
            NSScanner *scan=[NSScanner scannerWithString:str(obj[@"d"])];
            scan.charactersToBeSkipped=[NSCharacterSet characterSetWithCharactersInString:@" ,\n\t\r"];
            NSCharacterSet *cmd=[NSCharacterSet characterSetWithCharactersInString:@"MLQCZ"];
            for(int op=0;op<180;op++){
                NSString *tag=nil;if(![scan scanCharactersFromSet:cmd intoString:&tag])break;
                if([tag isEqual:@"Z"])continue;
                int n=[tag isEqual:@"C"]?6:[tag isEqual:@"Q"]?4:2;
                double coords[6];BOOL valid=YES;
                for(int k=0;k<n;k++)if(![scan scanDouble:&coords[k]]||!isfinite(coords[k])||fabs(coords[k])>5000){valid=NO;break;}
                if(!valid)break;
                for(int k=0;k<n;k+=2){
                    if(!ok){ix0=ix1=coords[k];iy0=iy1=coords[k+1];ok=YES;}
                    else{ix0=fmin(ix0,coords[k]);ix1=fmax(ix1,coords[k]);iy0=fmin(iy0,coords[k+1]);iy1=fmax(iy1,coords[k+1]);}
                }
            }
        }
        if(ok){
            if(!found){minX=ix0;minY=iy0;maxX=ix1;maxY=iy1;found=YES;}
            else{minX=fmin(minX,ix0);minY=fmin(minY,iy0);maxX=fmax(maxX,ix1);maxY=fmax(maxY,iy1);}
        }
    }
    if(!found||maxX<=minX||maxY<=minY)return CGRectZero;
    return B(minX,minY,maxX-minX,maxY-minY);
}
-(BOOL)custom:(Canvas)c{
    int drawn=0;
    double smoothP=.5-.5*cos(clamp(p)*M_PI);
    NSMutableArray<NSDictionary *> *textItems=[NSMutableArray array];
    NSMutableArray<NSArray<NSNumber *> *> *lineSegs=[NSMutableArray array];
    // Pass 1: Draw all non-text shapes and collect line/divider segments for knockout checks.
    for(id item in art){
        if(![item isKindOfClass:NSDictionary.class]||drawn>=32)continue;
        NSDictionary *obj=item;
        NSString *kind=str(obj[@"kind"]);
        double x=num(obj[@"x"]),y=num(obj[@"y"]),a=num(obj[@"w"]),b=num(obj[@"h"]);
        if([kind isEqual:@"circle"])b=a;
        BOOL ellipse=[kind isEqual:@"ellipse"]||[kind isEqual:@"circle"];
        if(![@[@"line",@"rect",@"text",@"path",@"polygon",@"figure",@"scatter"] containsObject:kind]&&!ellipse)continue;
        if(artBackdrop&&[kind isEqual:@"rect"]&&a>=980&&b>=780&&x<=5&&y<=5)continue;
        if([kind isEqual:@"text"]){
            [textItems addObject:obj];
            drawn++;
            continue;
        }
        double delay=fmin(.42,clamp(num(obj[@"delay"])));
        if(!drawn)delay=0;
        if(coverFrame)delay=0;
        double alpha=delay>0?ease((p-delay)/.16):1;
        double ox=x+(ellipse?0:a*.5),oy=y+(ellipse?0:b*.5);
        if([kind isEqual:@"path"]||[kind isEqual:@"polygon"]){ox=500;oy=400;}
        if(obj[@"pivotX"])ox=num(obj[@"pivotX"]);
        if(obj[@"pivotY"])oy=num(obj[@"pivotY"]);
        double cycles=fmin(10,fmax(0,num(obj[@"swing"])));
        double turn=cycles?sin(p*cycles*2*M_PI):smoothP;
        double tx=smoothP*num(obj[@"dx"]);
        double ty=smoothP*num(obj[@"dy"])+14*(1-alpha);
        CGContextSaveGState(c);
        CGContextSetLineCap(c,kCGLineCapRound);
        CGContextSetLineJoin(c,kCGLineJoinRound);
        CGContextTranslateCTM(c,ox+tx,oy+ty);
        CGContextRotateCTM(c,num(obj[@"rotate"])*turn*M_PI/180);
        CGContextTranslateCTM(c,-ox,-oy);
        Ink fill=color(obj[@"fill"],fg),stroke=color(obj[@"stroke"],accent);
        if([kind isEqual:@"line"]){
            [lineSegs addObject:@[@(x+tx),@(y+ty),@(x+a+tx),@(y+b+ty)]];
        }
        if(ellipse&&glow&&a>18&&a<175&&MAX(((fill>>8)&255),(fill>>16))>90&&![str(obj[@"fill"]) isEqual:@"none"]){
            light(c,fill,.66*alpha,x,y,0,0,a*(1.66+.23*sin(p*M_PI*2)));
            if(a>65)light(c,fill,.37*alpha,x,y,0,0,a*3.45);
        }
        if([kind isEqual:@"figure"]){
            figureOnPaper(c,obj,p,color(obj[@"stroke"],fill),alpha,bg,fg);
        }else if([kind isEqual:@"scatter"]){
            uint32_t seed=432+drawn;
            int count=fmin(280,fmax(1,num(obj[@"count"])?:60));
            for(int i=0;i<count;i++){
                double r=(num(obj[@"size"])?:4)*(.28+.72*rnd(&seed));
                double px=x+a*rnd(&seed)+3*sin(seconds+i),py=y+b*rnd(&seed)+5*cos(seconds*.65+i);
                oval(c,px,py,r,r,fill,alpha*(.25+.75*rnd(&seed)),0);
            }
        }else{
            BOOL shouldFill=!([kind isEqual:@"path"]&&!obj[@"fill"]&&obj[@"stroke"])&&![kind isEqual:@"line"]&&![str(obj[@"fill"]) isEqual:@"none"];
            BOOL shouldStroke=(!shouldFill||str(obj[@"stroke"]).length>0)&&![str(obj[@"stroke"]) isEqual:@"none"];
            CGContextBeginPath(c);
            if(ellipse){
                CGContextAddEllipseInRect(c,B(x-a/2,y-b/2,a,b));
            }else if([kind isEqual:@"rect"]){
                double sw=fmin(60,fmax(1,num(obj[@"width"])?:4));
                if(shouldStroke&&!shouldFill&&sw<=4.5&&a>=40&&b>=40){
                    // Track perimeter edges of thin framed boxes so overlapping text gets clean matte knockout
                    [lineSegs addObject:@[@(x+tx),@(y+ty),@(x+a+tx),@(y+ty)]];
                    [lineSegs addObject:@[@(x+tx),@(y+b+ty),@(x+a+tx),@(y+b+ty)]];
                    [lineSegs addObject:@[@(x+tx),@(y+ty),@(x+tx),@(y+b+ty)]];
                    [lineSegs addObject:@[@(x+a+tx),@(y+ty),@(x+a+tx),@(y+b+ty)]];
                }
                if(a>=40&&b>=40){
                    double rad=fmin(10,fmin(a,b)*0.08);
                    CGPathRef rp=CGPathCreateWithRoundedRect(B(x,y,a,b),rad,rad,NULL);
                    CGContextAddPath(c,rp);
                    CGPathRelease(rp);
                }else{
                    CGContextAddRect(c,B(x,y,a,b));
                }
            }else if([kind isEqual:@"line"]){
                CGContextMoveToPoint(c,x,y);CGContextAddLineToPoint(c,x+a,y+b);
            }else{
                NSScanner *scan=[NSScanner scannerWithString:str(obj[@"d"])];
                scan.charactersToBeSkipped=[NSCharacterSet characterSetWithCharactersInString:@" ,\n\t\r"];
                NSCharacterSet *cmd=[NSCharacterSet characterSetWithCharactersInString:@"MLQCZ"];
                for(int op=0;op<180;op++){
                    NSString *tag=nil;if(![scan scanCharactersFromSet:cmd intoString:&tag])break;
                    if([tag isEqual:@"Z"]){CGContextClosePath(c);continue;}
                    int n=[tag isEqual:@"C"]?6:[tag isEqual:@"Q"]?4:2;
                    double coords[6];BOOL valid=YES;
                    for(int k=0;k<n;k++)if(![scan scanDouble:&coords[k]]||!isfinite(coords[k])||fabs(coords[k])>5000){valid=NO;break;}
                    if(!valid)break;
                    if([tag isEqual:@"M"])CGContextMoveToPoint(c,coords[0],coords[1]);
                    else if(n==2)CGContextAddLineToPoint(c,coords[0],coords[1]);
                    else if(n==4)CGContextAddQuadCurveToPoint(c,coords[0],coords[1],coords[2],coords[3]);
                    else CGContextAddCurveToPoint(c,coords[0],coords[1],coords[2],coords[3],coords[4],coords[5]);
                }
            }
            CGContextSetRGBFillColor(c,(fill>>16)/255.,((fill>>8)&255)/255.,(fill&255)/255.,alpha);
            CGContextSetRGBStrokeColor(c,(stroke>>16)/255.,((stroke>>8)&255)/255.,(stroke&255)/255.,alpha);
            CGContextSetLineWidth(c,fmin(60,fmax(1,num(obj[@"width"])?:4)));
            if(!CGContextIsPathEmpty(c)){
                if(shouldFill&&[kind isEqual:@"rect"]&&a>=40&&b>=40&&a<920&&b<680&&fill!=bg){
                    softShadow(c, 6, 14, dark ? 0.24 : 0.08);
                }
                if(shouldStroke&&glow){
                    CGContextSetLineJoin(c,kCGLineJoinRound);CGContextSetLineCap(c,kCGLineCapRound);
                    CGPathRef path=CGContextCopyPath(c);
                    double sw=fmin(60,fmax(1,num(obj[@"width"])?:4));
                    if(ellipse||[kind isEqual:@"path"]||[kind isEqual:@"line"]){
                        for(int step=3;step>0;step--){
                            CGContextSetRGBStrokeColor(c,(stroke>>16)/255.,((stroke>>8)&255)/255.,(stroke&255)/255.,alpha*.067);
                            CGContextSetLineWidth(c,sw*(1+step*1.72));CGContextStrokePath(c);CGContextAddPath(c,path);
                        }
                        CGContextSetRGBStrokeColor(c,(stroke>>16)/255.,((stroke>>8)&255)/255.,(stroke&255)/255.,alpha);
                        CGContextSetLineWidth(c,sw);
                    }
                    if(!shouldFill&&!coverFrame&&!ellipse&&([kind isEqual:@"path"]||[kind isEqual:@"line"])){
                        CGFloat dashes[]={48,248};
                        CGContextSetLineDash(c,-seconds*89,dashes,2);
                        CGContextSetRGBStrokeColor(c,1,1,1,.74*alpha);
                        CGContextSetLineWidth(c,sw*.55);
                        CGContextStrokePath(c);CGContextAddPath(c,path);CGContextSetLineDash(c,0,NULL,0);
                        CGContextSetLineWidth(c,sw);CGContextSetRGBStrokeColor(c,(stroke>>16)/255.,((stroke>>8)&255)/255.,(stroke&255)/255.,alpha*.72);
                    }
                    CGPathRelease(path);
                }
                if(shouldFill&&shouldStroke){
                    CGContextFillPath(c);
                    clearShadow(c);
                    // Re-add clean rounded rect path or skip double-stroke artifact if needed
                    if([kind isEqual:@"rect"]&&a>=40&&b>=40){
                        double rad=fmin(10,fmin(a,b)*0.08);
                        CGPathRef rp=CGPathCreateWithRoundedRect(B(x,y,a,b),rad,rad,NULL);
                        CGContextAddPath(c,rp);CGPathRelease(rp);
                    }else if([kind isEqual:@"rect"]){
                        CGContextAddRect(c,B(x,y,a,b));
                    }else if(ellipse){
                        CGContextAddEllipseInRect(c,B(x-a/2,y-b/2,a,b));
                    }else{
                        NSScanner *scan=[NSScanner scannerWithString:str(obj[@"d"])];
                        scan.charactersToBeSkipped=[NSCharacterSet characterSetWithCharactersInString:@" ,\n\t\r"];
                        NSCharacterSet *cmd=[NSCharacterSet characterSetWithCharactersInString:@"MLQCZ"];
                        for(int op=0;op<180;op++){
                            NSString *tag=nil;if(![scan scanCharactersFromSet:cmd intoString:&tag])break;
                            if([tag isEqual:@"Z"]){CGContextClosePath(c);continue;}
                            int n=[tag isEqual:@"C"]?6:[tag isEqual:@"Q"]?4:2;
                            double coords[6];BOOL valid=YES;
                            for(int k=0;k<n;k++)if(![scan scanDouble:&coords[k]]||!isfinite(coords[k])||fabs(coords[k])>5000){valid=NO;break;}
                            if(!valid)break;
                            if([tag isEqual:@"M"])CGContextMoveToPoint(c,coords[0],coords[1]);
                            else if(n==2)CGContextAddLineToPoint(c,coords[0],coords[1]);
                            else if(n==4)CGContextAddQuadCurveToPoint(c,coords[0],coords[1],coords[2],coords[3]);
                            else CGContextAddCurveToPoint(c,coords[0],coords[1],coords[2],coords[3],coords[4],coords[5]);
                        }
                    }
                    CGContextStrokePath(c);
                }else{
                    CGContextDrawPath(c,shouldFill?kCGPathFill:kCGPathStroke);
                    clearShadow(c);
                }
            }else drawn--;
        }
        CGContextRestoreGState(c);drawn++;
    }
    // Pass 2: Draw text strictly on top with SVG baseline semantics, local contrast sampling,
    // text-vs-text de-overlap, and rounded matte knockout over crossing lines.
    if(!coverFrame&&textItems.count>0){
        double artH=activeArtHeight>100?activeArtHeight:800;
        NSMutableArray<NSValue *> *placed=[NSMutableArray array];
        int textIdx=0;
        for(NSDictionary *obj in textItems){
            NSString *txt=str(obj[@"text"]);
            if(!txt.length){textIdx++;continue;}
            double x=num(obj[@"x"]),y=num(obj[@"y"]),a=num(obj[@"w"]),b=num(obj[@"h"]);
            double delay=fmin(.42,clamp(num(obj[@"delay"])));
            double alpha=delay>0?ease((p-delay)/.16):1;
            double tx=smoothP*num(obj[@"dx"]),ty=smoothP*num(obj[@"dy"])+12*(1-alpha);
            double size=fmax(20,fmin(140,num(obj[@"size"])?:44));
            x=fmax(20,fmin(x+tx,900));
            double span=fmin(980-x,a>0?a:980-x);
            int maxLines=1;
            Box tb;
            if(b>0){
                tb=B(x,y+ty,span,b);
                maxLines=3;
            }else{
                // SVG baseline semantics: glyphs sit above baseline y
                double topY=fmax(8,y+ty-size*0.88);
                tb=B(x,topY,span,size*1.24);
                maxLines=1;
            }
            for(int pass=0;pass<3;pass++){
                BOOL moved=NO;
                for(NSValue *v in placed){
                    Box prev=CGRectZero;
                    [v getValue:&prev];
                    double ox=fmin(CGRectGetMaxX(tb),CGRectGetMaxX(prev))-fmax(tb.origin.x,prev.origin.x);
                    double oy=fmin(CGRectGetMaxY(tb),CGRectGetMaxY(prev))-fmax(tb.origin.y,prev.origin.y);
                    if(ox>12&&oy>4){
                        double nextY=CGRectGetMaxY(prev)+6;
                        if(nextY+tb.size.height<=artH-8){
                            tb.origin.y=nextY;
                            moved=YES;
                        }
                    }
                }
                if(!moved)break;
            }
            int align=a<=0?1:0;
            NSString *face=[self face:txt];
            Ink rawFill=color(obj[@"fill"],fg);
            Ink localBg=sampleLocalBackground(c,tb,bg);
            Ink finalFill=readable(rawFill,localBg,3.0);
            NSArray *layout=[self layoutForText:txt in:tb size:size font:face lines:maxLines color:finalFill highlight:nil hlInk:finalFill];
            if(layout){
                double maxRowW=[layout[2] doubleValue];
                double totalH=[layout[3] doubleValue];
                double bx=align==1?tb.origin.x:(CGRectGetMidX(tb)-maxRowW*0.5);
                double by=CGRectGetMidY(tb)-totalH*0.5;
                Box tight=B(bx-10,by-4,maxRowW+20,totalH+8);
                BOOL hitLine=NO;
                for(NSArray<NSNumber *> *seg in lineSegs){
                    if(segmentIntersectsRect(seg[0].doubleValue,seg[1].doubleValue,seg[2].doubleValue,seg[3].doubleValue,tight)){
                        hitLine=YES;break;
                    }
                }
                if(hitLine){
                    Ink matteBg=sampleLocalBackground(c,tight,localBg);
                    roundRect(c,tight,6,matteBg,0.96*alpha,0,0,0);
                }
                [placed addObject:[NSValue valueWithBytes:&tight objCType:@encode(CGRect)]];
            }
            CGContextSaveGState(c);
            double ox=CGRectGetMidX(tb),oy=CGRectGetMidY(tb);
            double cycles=fmin(10,fmax(0,num(obj[@"swing"])));
            double turn=cycles?sin(p*cycles*2*M_PI):smoothP;
            double rot=num(obj[@"rotate"])*turn*M_PI/180;
            if(fabs(rot)>0.0001){
                CGContextTranslateCTM(c,ox,oy);
                CGContextRotateCTM(c,rot);
                CGContextTranslateCTM(c,-ox,-oy);
            }
            TXT(txt,tb,size,face,maxLines,align,finalFill,alpha);
            CGContextRestoreGState(c);
            textIdx++;
        }
    }
    return drawn>0;
}
// 每个图解在 1000 × 800 的局部画布上绘制。数值只取导演给出的实数。
-(void)graph:(Canvas)c{
    NSInteger n=MIN(5,MIN(labels.count,values.count));
    double lo=0,hi=0;
    for(int i=0;i<n;i++){double v=[values[i] doubleValue];hi=fmax(v,hi);lo=fmin(v,lo);}
    double span=hi-lo;if(span<1e-10)span=1;
    for(int j=0;j<=4;j++)line(c,48,160+j*115,952,160+j*115,1.2,muted,.15);
    double zero=160+hi/span*460;
    line(c,48,zero,952,zero,2,muted,.42);
    BOOL trend=[shot isEqual:@"trend"]&&n>1;
    double lastX=0,lastY=0;
    if(trend&&n>1){
        CGMutablePathRef area=CGPathCreateMutable();
        double maxDraw=0;
        for(int i=0;i<n;i++){
            double value=[values[i] doubleValue],dx=904./n,x=48+dx*(i+.5),t=ease((p-i*.20/n)/.30);
            double y=zero-value/span*460*t;
            if(!i){CGPathMoveToPoint(area,NULL,x,zero);CGPathAddLineToPoint(area,NULL,x,y);}
            else CGPathAddLineToPoint(area,NULL,x,y);
            maxDraw=x;
        }
        CGPathAddLineToPoint(area,NULL,maxDraw,zero);
        CGPathCloseSubpath(area);
        CGContextSaveGState(c);
        CGContextAddPath(c,area);CGContextClip(c);
        CGFloat gr=((accent>>16)&255)/255.,gg=((accent>>8)&255)/255.,gb=(accent&255)/255.;
        CGFloat comps[]={gr,gg,gb,0.24,gr,gg,gb,0.01};
        CGFloat stops[]={0,1};
        CGGradientRef gRef=CGGradientCreateWithColorComponents(rgb(),comps,stops,2);
        CGContextDrawLinearGradient(c,gRef,CGPointMake(0,160),CGPointMake(0,zero),0);
        CGGradientRelease(gRef);
        CGContextRestoreGState(c);
        CGPathRelease(area);
    }
    for(int i=0;i<n;i++){
        double value=[values[i] doubleValue],dx=904./n,x=48+dx*(i+.5),t=ease((p-i*.20/n)/.30);
        double y=zero-value/span*460*t;
        Ink tint=i==n-1?accent:mix(second,fg,.18);
        if(trend){
            if(i)line(c,lastX,lastY,x,y,7.5,tint,t);
            if(i==n-1)oval(c,x,y,32+6*sin(p*M_PI*4),32+6*sin(p*M_PI*4),accent,t*.18,0);
            oval(c,x,y,20,20,tint,t*.22,0);oval(c,x,y,10.5,10.5,tint,t,0);
            lastX=x;lastY=y;
        }else{
            double bw=MIN(176,dx*.56);
            double barH=fabs(zero-y);
            CGContextSaveGState(c);
            if(barH>6)softShadow(c, 8, 16, dark ? 0.25 : 0.10);
            roundRect(c,B(x-bw/2,MIN(zero,y),bw,barH),14,tint,0.96,0,0,0);
            CGContextRestoreGState(c);
        }
        NSString *numStr=[NSString stringWithFormat:@"%@%@",values[i],str(scene[@"unit"])];
        if(trend)continue;
        double numY=value>=0?fmax(16,y-92):(y+18);
        TXT(numStr,B(x-dx*.48,numY,dx*.96,72),60,NUM,1,NO,i==n-1?accent:fg,t);
        TXT(labels[i],B(x-dx*.46,668,dx*.92,96),36,SANS,2,NO,fg,0.92);
    }
    if(trend)for(int i=0;i<n;i++){
        NSString *number=[NSString stringWithFormat:@"%@%@",values[i],str(scene[@"unit"])];
        double dx=904./n,x=48+dx*(i+.5);
        TXT(number,B(x-dx*.48,38,dx*.96,82),58,NUM,1,NO,i==n-1?accent:fg,ease((p-i*.24/n)/.31));
        TXT(labels[i],B(x-dx*.46,664,dx*.92,96),36,SANS,2,NO,fg,0.92);
    }
}
-(void)sequence:(Canvas)c{
    int n=(int)MIN(4,labels.count);
    double gap=22;
    double cardH=fmin(144,(680.-gap*(n-1))/n);
    double totalH=n*cardH+(n-1)*gap;
    double startY=(800.-totalH)*0.5;
    BOOL dated=[shot isEqual:@"timeline"]&&values.count==n;
    Ink cardBg=dark?mix(bg,0xFFFFFF,.07):0xFFFFFF;
    for(int i=0;i<n;i++){
        double t=ease((p-.34*i/n)/.24);
        BOOL focus=coverFrame?(i==n-1):(MIN(n-1,(int)(p*n))==i);
        double cy=startY+i*(cardH+gap)+16*(1-t);
        Box card=B(44,cy,912,cardH);
        CGContextSaveGState(c);
        CGContextSetAlpha(c,clamp(t));
        softShadow(c, focus?10:6, focus?22:14, dark?(focus?.32:.18):(focus?.12:.06));
        roundRect(c,card,22,cardBg,dark?(focus?.92:.68):(focus?.98:.86),focus?accent:fg,focus?.55:.10,focus?2.2:1.2);
        CGContextRestoreGState(c);
        double tx=card.origin.x+32;
        if(dated){
            NSString *valStr=[values[i] respondsToSelector:@selector(stringValue)]?[values[i] stringValue]:str(values[i]);
            TXT(valStr,B(tx,cy+14,176,cardH-28),48,NUM,1,1,focus?accent:muted,t);
            tx+=192;
        }else{
            double bx=tx+28,by=cy+cardH*0.5;
            oval(c,bx,by,26,26,focus?accent:mix(muted,bg,.45),t,0);
            NSString *stepIdx=[NSString stringWithFormat:@"%d",i+1];
            TXT(stepIdx,B(bx-26,by-24,52,48),28,NUM,1,0,focus?0xFFFFFF:fg,t);
            tx+=78;
        }
        double textW=CGRectGetMaxX(card)-32-tx;
        TXT(labels[i],B(tx,cy+16,textW,cardH-32),focus?46:40,focus?SERIF:SANS,2,1,focus?fg:muted,t*(focus?1:.82));
    }
}
-(void)compare:(Canvas)c{
    Ink leftBg=dark?mix(bg,0xFFFFFF,.06):mix(bg,0x000000,.035);
    Ink rightBg=dark?mix(bg,accent,.12):0xFFFFFF;
    if(isLandscape&&!titleVisible){
        // Side-by-side editorial contrast cards on wide canvas
        double cardW=432,cardH=540,gap=48;
        double startX=(1000.-cardW*2-gap)*0.5,startY=130;
        for(int i=0;i<2;i++){
            double t=ease((p-.16*i)/.28);
            double x=startX+i*(cardW+gap)+(i?22:-22)*(1-t);
            Box card=B(x,startY,cardW,cardH);
            CGContextSaveGState(c);
            CGContextSetAlpha(c,clamp(t));
            softShadow(c, i?14:8, i?28:18, dark?(i?.36:.20):(i?.14:.07));
            roundRect(c,card,28,i?rightBg:leftBg,i?.96:.90,i?accent:fg,i?.62:.12,i?2.5:1.4);
            CGContextRestoreGState(c);
            NSString *tag=i?@"转变 / 真相":@"过去 / 误区";
            TXT(tag,B(x+38,startY+44,cardW-76,40),24,HEAVY,1,1,i?accent:muted,t*.92);
            if(values.count>=2){
                NSString *number=[NSString stringWithFormat:@"%@%@",values[i],str(scene[@"unit"])];
                TXT(number,B(x+38,startY+124,cardW-76,148),116,NUM,1,1,i?accent:fg,t);
                TXT(labels[i],B(x+38,startY+300,cardW-76,196),44,WENKAI,3,1,fg,t);
            }else{
                TXT(labels[i],B(x+38,startY+126,cardW-76,340),64,SERIF,4,1,i?fg:muted,t);
            }
        }
    }else{
        // Stacked cards for narrow/split column or portrait
        double cardW=904,cardH=296,gap=36;
        double startY=(800.-cardH*2-gap)*0.5;
        for(int i=0;i<2;i++){
            double t=ease((p-.16*i)/.28);
            double y=startY+i*(cardH+gap)+20*(1-t);
            Box card=B(48,y,cardW,cardH);
            CGContextSaveGState(c);
            CGContextSetAlpha(c,clamp(t));
            softShadow(c, i?12:8, i?24:16, dark?(i?.32:.18):(i?.13:.07));
            roundRect(c,card,26,i?rightBg:leftBg,i?.96:.90,i?accent:fg,i?.60:.12,i?2.4:1.3);
            CGContextRestoreGState(c);
            if(values.count>=2){
                NSString *number=[NSString stringWithFormat:@"%@%@",values[i],str(scene[@"unit"])];
                TXT(number,B(84,y+30,cardW-72,116),104,NUM,1,1,i?accent:fg,t);
                TXT(labels[i],B(84,y+154,cardW-72,112),46,WENKAI,2,1,fg,t);
            }else{
                TXT(labels[i],B(84,y+38,cardW-72,220),68,SERIF,3,1,i?fg:muted,t);
            }
        }
    }
}
-(void)illustrate:(Canvas)c{
    double settle=coverFrame?1:ease(seconds/.35);
    // Restrained ambient editorial backdrop (zero messy spirographs or dot grids)
    light(c,accent,dark?.14:.075,680,290,0,0,460);
    light(c,second,dark?.10:.055,280,560,0,0,380);
    uint32_t seed=381+idx*97;
    for(int i=0;i<18;i++){
        double mx=80+rnd(&seed)*840+sin(p*2.4+i)*22;
        double my=90+rnd(&seed)*620+cos(p*1.9+i*1.3)*18;
        double mr=2+rnd(&seed)*4;
        oval(c,mx,my,mr,mr,i%3==0?accent:fg,(dark?.14:.07)*(.5+.5*sin(p*3.5+i)),0);
    }
    if(titleVisible){
        // Left column already carries the headline; keep right side calm and architectural.
        double ruleW=220*settle;
        line(c,500-ruleW*.5,400,500+ruleW*.5,400,3.5,accent,.72);
        oval(c,500,400,148,148,fg,.10,1.5);
        oval(c,500,400,232,232,accent,.12,1.2);
        if(chapterLabel.length){
            TXT(chapterLabel,B(160,318,680,68),32,SANS,1,0,muted,.86*settle);
        }
        return;
    }
    // Commanding Editorial Typography Plate when no headline column is drawn
    double ruleW=120*settle;
    if(chapterLabel.length){
        double cw=MIN(420,MAX(140,[self measureTextWidth:chapterLabel size:26 font:SANS]+56));
        roundRect(c,B(500-cw*.5,190,cw,50),25,accent,dark?.22:.12,accent,.35,1.2);
        TXT(chapterLabel,B(500-cw*.5+16,194,cw-32,42),26,HEAVY,1,0,accent,settle);
    }
    line(c,500-ruleW*.5,274,500+ruleW*.5,274,4,accent,.92);
    NSString *display=headline.length?headline:str(spec[@"title"]);
    if(display.length){
        [self styledText:display in:B(64,300,872,276) size:(display.length>10?78:98) font:[self face:display] lines:3 left:0 color:fg alpha:settle strokeInk:0 strokeRatio:0 highlight:highlightPhrase hlInk:accent shadow:NO canvas:c];
    }
    NSString *sub=str(scene[@"subtitlePrimary"]);
    if(sub.length&&![sub isEqualToString:display]&&![sub isEqualToString:str(scene[@"narration"])]&&captions.count==0){
        TXT(sub,B(120,596,760,78),36,SANS,2,0,muted,.85*settle);
    }
}
-(void)visual:(Canvas)c{
    if(customArt){
        if(glow&&artBackdrop){
            uint32_t seed=93045;
            for(int i=0;i<175;i++){
                double x=rnd(&seed)*1000+25*sin(seconds*.6+i),y=rnd(&seed)*800+17*cos(i*.32+seconds*.57),r=.58+rnd(&seed)*2.3;
                oval(c,x,y,r,r,second,.17+.14*sin(seconds+i*1.7),0);
            }
        }
        if([self custom:c])return;
    }
    if([shot isEqual:@"metric"]&&values.count){
        double roll=coverFrame?1:ease(p/.48);
        double cx=500,cy=322,radius=232;
        CGContextSaveGState(c);
        CGContextSetLineCap(c,kCGLineCapRound);
        CGContextSetLineWidth(c,18);
        paint(c,muted,dark?.22:.16);
        CGContextAddArc(c,cx,cy,radius,0,M_PI*2,0);
        CGContextStrokePath(c);
        if(roll>0.005){
            double startA=-M_PI*0.5;
            double endA=startA+M_PI*2*roll;
            paint(c,accent,0.96);
            CGContextAddArc(c,cx,cy,radius,startA,endA,0);
            CGContextStrokePath(c);
            double tipX=cx+cos(endA)*radius,tipY=cy+sin(endA)*radius;
            oval(c,tipX,tipY,17,17,accent,.26,0);
            oval(c,tipX,tipY,8.5,8.5,0xFFFFFF,1,0);
        }
        CGContextRestoreGState(c);
        double target=[values[0] doubleValue];
        BOOL hasDecimal=fabs(target-round(target))>0.01;
        double current=coverFrame?target:(target*roll);
        NSString *formatted=hasDecimal?[NSString stringWithFormat:@"%.1f",current]:[NSString stringWithFormat:@"%.0f",round(current)];
        NSString *n=[NSString stringWithFormat:@"%@%@",formatted,str(scene[@"unit"])];
        TXT(n,B(cx-190,cy-96,380,192),156,NUM,1,NO,variety||viral?0xFFE600:fg,1);
        TXT(str(labels.firstObject),B(90,602,820,104),40,SANS,2,NO,fg,.92);
    }else if(( [shot isEqual:@"trend"]||[shot isEqual:@"bars"])&&labels.count&&values.count){
        [self graph:c];
    }else if([shot isEqual:@"compare"]&&labels.count>=2){
        [self compare:c];
    }else if(([shot isEqual:@"timeline"]||[shot isEqual:@"process"])&&labels.count>=2){
        [self sequence:c];
    }else if([shot isEqual:@"quote"]&&str(scene[@"quoteExcerpt"]).length){
        NSString *q=scene[@"quoteExcerpt"];
        BOOL latin=[q rangeOfString:@"[a-zA-Z]{2}" options:NSRegularExpressionSearch].length;
        // Soft rounded editorial quote card — ZERO left vertical bar!
        CGContextSaveGState(c);
        softShadow(c, 18, 40, dark ? 0.44 : 0.12);
        roundRect(c,B(20,74,960,660),32,dark?0x222838:0xFFFFFF,dark?0.88:0.94,fg,dark?0.22:0.10,1.6);
        CGContextRestoreGState(c);
        TXT(@"“",B(64,12,260,260),280,@"Baskerville-Bold",1,YES,accent,.88);
        [self styledText:q in:B(88,162,824,486) size:96 font:(latin?@"Baskerville-Italic":WENKAI) lines:6 left:YES color:fg alpha:1 strokeInk:0 strokeRatio:0 highlight:highlightPhrase hlInk:accent shadow:NO canvas:c];
    }else [self illustrate:c];
}
-(void)picture:(Canvas)c box:(Box)view{
        if(still)drawImage(c,still,view,design,camera.length?camera:@"push",p,diagram);
        if(sample){
            CVImageBufferRef image=CMSampleBufferGetImageBuffer(sample);
            if(image&&CVPixelBufferLockBaseAddress(image,kCVPixelBufferLock_ReadOnly)==kCVReturnSuccess){
                Canvas source=bitmap(CVPixelBufferGetBaseAddress(image),CVPixelBufferGetWidth(image),CVPixelBufferGetHeight(image),CVPixelBufferGetBytesPerRow(image));
                if(source){
                    CGImageRef img=CGBitmapContextCreateImage(source);
                    drawImage(c,img,view,design,camera,p,diagram);CGImageRelease(img);CGContextRelease(source);
                }
                CVPixelBufferUnlockBaseAddress(image,kCVPixelBufferLock_ReadOnly);
            }
        }
}
// 让实拍在纵向占到画布中央。顶部和底部的渐隐区留给标题与字幕。
-(void)media:(Canvas)c cover:(BOOL)cover titleEdge:(double)edge{
    if(!(still||sample))return;
    if(diagram){
        double aspect=still?CGImageGetWidth(still)/(double)CGImageGetHeight(still):16./9;
        Box frameBox=studioPhotoBox(w,h,aspect,titleVisible?edge:0,cover);
        double centerX=CGRectGetMidX(frameBox),centerY=CGRectGetMidY(frameBox);
        double settle=cover?1:ease(seconds/.24);
        double move=[camera isEqual:@"pull"]?1-p:p;
        double s=cover||[camera isEqual:@"still"]?1.0:0.97+0.03*(.5-.5*cos(M_PI*move));
        CGContextSaveGState(c);
        CGContextSetAlpha(c,clamp(0.45+0.55*settle));
        CGContextTranslateCTM(c,centerX,centerY);
        CGContextScaleCTM(c,s,s);
        CGContextTranslateCTM(c,-centerX,-centerY);
        // Editorial rounded drop shadow + clipped photo plate + subtle hairline border
        softShadow(c, 14, 34, dark ? 0.42 : 0.18);
        roundRect(c,frameBox,18,dark?0x111319:0xFFFFFF,1.0,0,0,0);
        clearShadow(c);
        CGContextSaveGState(c);
        CGPathRef clip=CGPathCreateWithRoundedRect(frameBox,18,18,NULL);
        CGContextAddPath(c,clip);
        CGContextClip(c);
        CGPathRelease(clip);
        [self picture:c box:frameBox];
        CGContextRestoreGState(c);
        roundRect(c,frameBox,18,0,0,fg,dark?0.18:0.11,1.3);
        CGContextRestoreGState(c);
        return;
    }
    rect(c,B(0,0,w,h),bg,1);
    [self picture:c box:B(0,0,w,h)];
    if([shot isEqual:@"spotlight"]&&!cover){
        double fx=(design[@"focusX"]?clamp(num(design[@"focusX"])):.5)*w;
        double fy=(design[@"focusY"]?clamp(num(design[@"focusY"])):.42)*h;
        double spotR=MIN(w,h)*.34;
        CGContextSaveGState(c);
        CGColorRef dimCols[]={CGColorCreateSRGB(0,0,0,0.0),CGColorCreateSRGB(0,0,0,0.52)};
        CGFloat stops[]={0.35,1.0};
        CFArrayRef arr=CFArrayCreate(NULL,(const void**)dimCols,2,&kCFTypeArrayCallBacks);
        CGGradientRef g=CGGradientCreateWithColors(rgb(),arr,stops);
        CGContextDrawRadialGradient(c,g,CGPointMake(fx,fy),spotR*.45,CGPointMake(fx,fy),spotR*1.55,kCGGradientDrawsAfterEndLocation);
        CGGradientRelease(g);CFRelease(arr);CGColorRelease(dimCols[0]);CGColorRelease(dimCols[1]);
        oval(c,fx,fy,spotR*.72,spotR*.72,accent,0.85,4.5);
        NSString *tag=highlightPhrase.length?highlightPhrase:str(labels.firstObject);
        if(tag.length){
            double bw=MIN(w*.6,MAX(180,[self measureTextWidth:tag size:34 font:HEAVY]+64));
            roundRect(c,B(fmax(48,fmin(w-bw-48,fx-bw/2)),fmax(h*.14,fy-spotR*.72-84),bw,66),33,accent,0.94,0xFFFFFF,0.8,2.0);
            TXT(tag,B(fmax(48,fmin(w-bw-48,fx-bw/2))+16,fmax(h*.14,fy-spotR*.72-84)+4,bw-32,58),34,HEAVY,1,NO,0xFFFFFF,1);
        }
        CGContextRestoreGState(c);
    }
    // Crisp top & bottom cinema scrims; left wash ONLY when a left title column is actually rendered
    light(c,0x090B10,.52,0,0,0,h*.24,0);
    if(!cover)light(c,0x090B10,.86,0,h,0,-h*.38,0);
    if(isLandscape&&titleVisible)studioTitleWash(c,bg,edge,w);
}
@end
