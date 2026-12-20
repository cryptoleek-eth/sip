/**
 * [INPUT]: macos_video_canvas.h 的绘图函数、导演指定的姿态与脚底锚点、镜头进度。
 * [OUTPUT]: drawFigure 在当前画布绘制一名线描人物。上层负责整体移动与转场。
 * [POS]: 原生分镜的角色图层。按落脚点反解膝关节，以同一节拍驱动肩背和手臂。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
#pragma once
#import "macos_video_canvas.h"

// 坐标以身高 100 为单位。关节从两根等长骨骼的交点取解，膝盖朝前、手肘朝后。
static CGPoint figureJoint(CGPoint base, CGPoint tip, double bone, double bend) {
    double dx = tip.x - base.x, dy = tip.y - base.y;
    double length = fmax(.001, hypot(dx, dy));
    double depth = bend * sqrt(fmax(0, bone * bone - length * length * .25)) / length;
    return CGPointMake((base.x + tip.x) * .5 + dy * depth, (base.y + tip.y) * .5 - dx * depth);
}

static void figureStroke(Canvas c, CGPoint a, CGPoint b, CGPoint d, double weight, Ink ink, double alpha) {
    paint(c, ink, alpha);
    CGContextSetLineWidth(c, weight);
    CGContextMoveToPoint(c, a.x, a.y);
    CGContextAddLineToPoint(c, b.x, b.y);
    CGContextAddLineToPoint(c, d.x, d.y);
    CGContextStrokePath(c);
}

static void drawFigure(Canvas c, NSDictionary *obj, double p, Ink ink, double alpha) {
    const double height = num(obj[@"h"]);
    if (height <= 0 || alpha <= 0) return;
    NSString *pose = str(obj[@"pose"]);
    BOOL run = [pose isEqual:@"run"], stride = run || [pose isEqual:@"walk"];
    BOOL point = [pose isEqual:@"point"], reach = [pose isEqual:@"reach"], look = [pose isEqual:@"look"];
    BOOL flip = [obj[@"flip"] respondsToSelector:@selector(boolValue)] && [obj[@"flip"] boolValue];
    CGContextSaveGState(c);
    CGContextTranslateCTM(c, num(obj[@"x"]), num(obj[@"y"]));
    CGContextScaleCTM(c, (flip ? -1 : 1) * height / 100., height / 100.);
    CGContextSetLineCap(c, kCGLineCapRound);
    CGContextSetLineJoin(c, kCGLineJoinRound);

    p = clamp(p);
    const double breath = sin(4 * M_PI * p);
    const double gesture = .5 - .5 * cos(clamp(p / .29) * M_PI);
    double travel = fabs(num(obj[@"dx"])) / height;
    double support = run ? .35 : .54;
    double cycles = travel > .48 ? fmin(14, travel / (run ? 1.12 : .68)) : (run ? 6 : 4);
    double step = (run ? 19.6 : 18.36);
    double phase = p * cycles;
    double beat = cos(4 * M_PI * (phase - support * .5));
    double lift = run ? 3.2 * (1 - beat) : .91 * (1 + beat);
    CGPoint hip = CGPointMake(0, stride ? -(run ? 37.5 : 42) - lift : -44);
    double lean = run ? .31 : stride ? .09 : reach ? .16 * gesture : look ? -.06 * gesture : .012;
    CGPoint shoulder = CGPointMake(hip.x + sin(lean) * 26, hip.y - cos(lean) * 26 - .54 * breath);
    CGPoint neck = CGPointMake(shoulder.x + sin(lean) * 7, shoulder.y - 7);
    CGPoint head = CGPointMake(neck.x + (look ? 2 * gesture : 1.1), neck.y - 10.2);
    double stroke = 3.05;
    if (num(obj[@"width"]) > 0) stroke = fmax(1.75, fmin(5.2, 100 * num(obj[@"width"]) / height));

    // 着地时脚相对躯干匀速后移。摆动时先屈膝提踵，再将脚落到前方。
    oval(c, 0, .7, stride ? 22 : 18, 1.35, ink, alpha * (run ? .085 : .12), 0);
    for (int side = 0; side < 2; side++) {
        double sign = side ? 1 : -1, opacity = alpha * (side ? 1 : .72);
        double t = fmod(phase + .5 * side, 1.);
        double swing = clamp((t - support) / (1 - support));
        double arc = sin(M_PI * swing);
        double footX = step * (t < support ? 1 - 2 * t / support : -cos(M_PI * swing));
        double footY = -stroke * .5 - arc * (run ? 20 : 8.2) * (1 + .28 * cos(M_PI * swing));
        CGPoint ankle = stride ? CGPointMake(footX, footY) : CGPointMake(sign * 12.4, -stroke * .5);
        CGPoint knee = figureJoint(hip, ankle, 22.45, stride ? 1 : sign * .53);
        figureStroke(c, hip, knee, ankle, stroke, ink, opacity);
        double toe = stride ? 5.4 : 4.3 * sign;
        line(c, ankle.x, ankle.y, ankle.x + toe, ankle.y + (stride ? arc * 2.2 : 0), stroke * .86, ink, opacity);

        // 同侧手脚反相。行走时手臂自然下垂，跑动时维持接近直角的肘部。
        double angle = stride ? -.69 * cos(2 * M_PI * t) - (run ? .45 : .06) : sign * (.34 + .026 * breath);
        CGPoint elbow = CGPointMake(shoulder.x + 16 * sin(angle), shoulder.y + 16 * cos(angle));
        angle += stride ? (run ? 1.51 : .31) : sign * .12;
        CGPoint hand = CGPointMake(elbow.x + 16 * sin(angle), elbow.y + 16 * cos(angle));
        if (side && (look || reach || point)) {
            double aim = point ? -.15 : reach ? -1.14 : -1.31;
            double a = 1.12 + (aim - 1.12) * gesture + .018 * breath;
            double length = 30.6 + (point ? 1.25 : 0) * gesture;
            hand = CGPointMake(shoulder.x + length * cos(a), shoulder.y + length * sin(a));
            elbow = figureJoint(shoulder, hand, 16, -1);
            if (look) elbow.x += 3.4 * gesture;
        }
        figureStroke(c, shoulder, elbow, hand, stroke * .88, ink, opacity);
    }
    figureStroke(c, hip, shoulder, neck, stroke * 1.08, ink, alpha);
    oval(c, head.x, head.y, 9.85, 9.85, ink, alpha, stroke * .91);
    CGContextRestoreGState(c);
}

// 图形跨越深浅色块时，按已经画好的底片分段选墨色。只在墨色切换处增加一次绘制。
static void figureOnPaper(Canvas c, NSDictionary *obj, double p, Ink ink, double alpha, Ink paper, Ink text) {
    double x=num(obj[@"x"]),h=num(obj[@"h"]),bottom=num(obj[@"y"])+h*.05;
    if(h<=0)return;
    const size_t w=CGBitmapContextGetWidth(c),rows=CGBitmapContextGetHeight(c);
    uint8_t *pixels=CGBitmapContextGetData(c);
    Ink last=ink;
    double start=bottom-h*1.12;
    for(int i=0;i<=48;i++){
        double y=bottom-h*1.12*(48-i)/48.;
        CGPoint pt=CGContextConvertPointToDeviceSpace(c,CGPointMake(x,y));
        Ink background=paper;
        if(pixels&&pt.x>=0&&pt.x<w&&pt.y>=0&&pt.y<rows){
            size_t row=(size_t)pt.y;
            background=((uint32_t*)(pixels+row*CGBitmapContextGetBytesPerRow(c)))[(size_t)pt.x]&0xFFFFFF;
        }
        Ink next=readable(ink,background,2.35)==ink?ink:readable(text,background,3);
        if(i==0)last=next;
        if(last==next&&i!=48)continue;
        CGContextSaveGState(c);
        CGContextClipToRect(c,CGRectMake(x-h,start,2*h,y-start+.4));
        drawFigure(c,obj,p,last,alpha);
        CGContextRestoreGState(c);
        start=y;last=next;
    }
}
