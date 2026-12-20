/**
 * [INPUT]: 原分镜、字词起音、本机图片、调色板和可选的待替换镜号。
 * [OUTPUT]: window.__sipVideoSeek 按原时序绘制需要补画的镜头。
 * [POS]: 仅在自由舞台缺失或局部取证失败时启用。普通镜头仍交给原作。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
({scenes, files, palette, selected, title, width, height}) => {
  const previous = window.__sipVideoSeek;
  const canvas = document.getElementById('sip-illustration');
  const g = canvas.getContext('2d', {alpha:false});
  const scale = Math.min(width, height) / 1000, W = width / scale, H = height / scale;
  const wide = W > H * 1.2, tall = H > W * 1.25;
  const ink = palette.fg, paper = palette.bg, gold = palette.accent;
  const serif = '"Songti SC", "STSong", Georgia, serif';
  const sans = '"PingFang SC", "Hiragino Sans GB", "Helvetica Neue", sans-serif';
  const pi = Math.PI, tau = pi * 2;
  const clamp = t => Math.max(0, Math.min(1, t));
  const smooth = t => clamp(t) ** 2 * (3 - 2 * clamp(t));
  const enter = t => 1 - (1 - clamp(t)) ** 4;
  const clean = value => String(value || '').replace(/https?:\/\/\S+/ig, '').replace(/\s+/g, ' ').trim();
  const segmenter = Intl.Segmenter && new Intl.Segmenter('zh', {granularity:'word'});
  const images = new Map();
  const loads = [window.__sipVideoReady];
  for (const [id, src] of Object.entries(files)) {
    const img = new Image();
    images.set(id, img);
    img.src = src;
    loads.push(img.decode());
  }
  window.__sipVideoReady = Promise.allSettled(loads);
  function layer(fn) {
    g.save();
    try { fn(); } finally { g.restore(); }
  }
  function line(x, y, x1, y1, color, weight = 2) {
    g.lineWidth = weight;
    g.strokeStyle = color;
    g.beginPath(); g.moveTo(x,y); g.lineTo(x1,y1); g.stroke();
  }
  function ring(x,y,r,color,stroke = 0, a = 0, b = tau) {
    g.beginPath(); g.arc(x,y,r,a,b);
    if (stroke) { g.strokeStyle = color; g.lineWidth = stroke; g.stroke(); }
    else { g.fillStyle = color; g.fill(); }
  }
  function label(text, x, y, size, max, color=ink, font=sans, weight=600, align='left') {
    if (!text) return;
    g.textAlign = align;
    g.font = weight + ' ' + size + 'px ' + font;
    const measured = g.measureText(text).width;
    if (measured > max) g.font = weight + ' ' + Math.max(1, size * max / measured) + 'px ' + font;
    g.fillStyle=color; g.fillText(text,x,y);
  }
  // 先在实际字体中测量，再按词均分行宽。避免单字独占末行。
  function lines(text, width, size, family) {
    g.font = '700 ' + size + 'px ' + family;
    const total = g.measureText(text).width;
    const n = Math.ceil(total / width);
    if (n < 2) return [text];
    const target = total / n;
    const out = [];
    let run = '';
    const words = segmenter ? Array.from(segmenter.segment(text),v=>v.segment)
      : (text.match(/[A-Za-z0-9]+|./gu) || []);
    for (const word of words) {
      const next = run + word;
      const w = g.measureText(next).width;
      if (run && !/^[，。？！、：；.,!?”）]/u.test(word) &&
          (w>width || (w>target && w-target>target-g.measureText(run).width && out.length<n-1))) {
        if(run.trim()) out.push(run.trim());
        run = '';
      }
      run += word;
    }
    if (run.trim()) out.push(run.trim());
    return out;
  }
  function paragraph(text,x,y,maxWidth,maxHeight,maxSize,color=ink,focus='',phase=1) {
    let size=maxSize, rows;
    do {
      rows = lines(text, maxWidth, size, serif);
      if (rows.length * size * 1.28 <= maxHeight) break;
      size *= .91;
    } while (size > 22);
    const at = focus ? text.indexOf(focus) : -1;
    let cursor=0;
    for (const [i,row] of rows.entries()) {
      const base = y + size * (.93 + 1.28 * i);
      const pos = text.indexOf(row,cursor);
      cursor = pos + row.length;
      if (at >= 0 && at < cursor && at+focus.length > pos) {
        g.font = '700 ' + size + 'px ' + serif;
        const u = g.measureText(row.slice(0,Math.max(0,at-pos))).width;
        const v = g.measureText(row.slice(0,at+focus.length-pos)).width;
        line(x+u,base+size*.15,x+u+(v-u)*phase,base+size*.15,gold,size*.08);
      }
      label(row,x,base,size,maxWidth,color,serif,700);
    }
  }
  function brass(y) {
    const shine=g.createLinearGradient(-100,y-100,110,y+185);
    ['#85532C','#F2BD74','#FFEDB6','#B47337','#FFE4A3'].forEach((c,i)=>shine.addColorStop(i/4,c));
    return shine;
  }
  function key(x,y,theta,z) {
    layer(()=>{
      g.translate(x,y); g.scale(z,z); g.rotate(theta);
      const color=brass(0);
      g.lineCap='round';
      ring(0,-42,64,color,23);
      ring(0,-42,69,'#FFF2CE',2);
      line(0,28,0,220,color,24);
      line(-5,31,-5,215,'#FFF0B9',3);
      for (const [k,len] of [[163,43],[196,28],[218,54]]) line(0,k,len,k,color,17);
      ring(0,40,18,color);
      line(-22,53,22,53,color,12);
    });
  }
  function keys(scene,t,p) {
    const pair = /两把|两枚/.test(scene.visualBeat);
    if (pair && /锁孔|鎖孔/.test(scene.visualBeat)) {
      const turn = smooth(p*2), locked = smooth((p-.44)*4);
      ring(0,0,142,ink+'46',3);
      ring(0,0,98,ink+'14');
      ring(0,-24,37,gold);
      line(0,-21,0,54,gold,39);
      const gap=335-turn*72;
      key(-gap,0,-pi/2,1);
      key(gap+85*locked,0,pi/2+locked*.35,1);
      if(locked>0)ring(0,0,142,gold,7,-pi/2,-pi/2+tau*locked);
      return;
    }
    const descending = /坠落|往下|掉下|下跌/.test(scene.visualBeat+scene.headline);
    const names=Array.from(scene.visualBeat.matchAll(/「([^」]{1,12})」/gu), m=>m[1]);
    const fall=descending?smooth(t/2.7):.7;
    for (let k=0;k<5;k++) line(-357,k*112-241,357,k*112-241,ink+'26',1.4);
    if (!pair) {
      key(0,-52+Math.sin(p*pi)*24,-.56+.5*smooth(p),1.56);
      return;
    }
    const y=-200+256*fall;
    key(-156,y-60,.14*Math.sin(p*6)-.17,1.12);
    key(139,30,-.1+.08*Math.sin(p*5),1.12);
    if (names.length>=2) {
      label(names[0],-144,y-203,36,300,ink,sans,600,'center');
      label(names[1],144,-111,36,300,ink,sans,600,'center');
    }
  }
  function aperture(date,p) {
    const y=-58,r=191;
    ring(0,y,259,ink+'36',2);
    ring(0,y,218,ink,3);
    for (let j=0;j<60;j++) {
      const a=tau*j/60, length=j%5?6:20;
      line(Math.cos(a)*239, y+Math.sin(a)*239, Math.cos(a)*(239+length),y+Math.sin(a)*(239+length),ink+'88',2);
    }
    layer(()=>{
      g.translate(0,y); g.rotate(smooth(p)*.6);
      g.beginPath(); g.arc(0,0,r,0,tau); g.clip();
      for(let i=0;i<8;i++){
        g.rotate(pi/4);
        const u=57+47*smooth(p*2.4);
        line(-262,u,33,u,ink,4);
      }
    });
    ring(0,y,41+16*smooth(p),gold);
    label(date,0,286,65,728,ink,serif,700,'center');
  }
  function beam(scene,p,local,shot) {
    // 方向与颜色须由同一镜的原话给出。不画推测的测量值或曲线刻度。
    const clauses=scene.narration.split(/[，。；、]/);
    const colors={'红光':'#DD6044','蓝光':'#367ADD','绿光':'#31864B','黄光':'#D89521'};
    const pick = re => Object.keys(colors).find(c=>clauses.some(s=>
      s.includes(c) && !/不|没|无法|难以|不会/.test(s) && re.test(s)));
    const through=pick(/直行|穿过|透过|直穿|通过/), spread=pick(/散开|散得|散射|扩散/);
    if (!through || !spread || through===spread) return false;
    ring(-331,0,34,gold);
    for(let i=0;i<35;i++){
      const x=-130+(i*41)%240,y=(i*77)%390-195;
      ring(x,y+Math.sin(i+p*4)*8,3+(i%5)*1.6,ink+'55');
    }
    function cue(word) {
      const offset=scene.narration.indexOf(word);
      const duration=scene.endSec-scene.startSec;
      const at=shot?.at(word) ?? scene.startSec+duration*offset/scene.narration.length;
      return enter((scene.startSec+local-at)/Math.min(.58,duration*.17));
    }
    const direct=cue(through), reflected=cue(spread);
    for(let i=-3;i<=3;i++) {
      const color=i?colors[spread]:colors[through];
      const y=i*6, length=i?reflected:direct;
      line(-300,y,-61,y,ink+'66',2.2);
      if(!length)continue;
      const bend=i*68*length;
      g.beginPath();g.moveTo(-61,y);
      g.bezierCurveTo(44*length,y,100*length,y+bend*.5,-61+395*length,y+bend);
      g.strokeStyle=color;g.lineWidth=i?4:9;g.stroke();
    }
    if(direct){
      g.fillStyle=paper; g.fillRect(107,-73,232,58);
      label(through,329,-28,42,190,colors[through],sans,700,'right');
    }
    if(reflected)label(spread,336,283,42,190,colors[spread],sans,700,'right');
    return true;
  }
  function visual(scene,t,p,focus,asset,date,shot) {
    const art = scene.visualBeat || '';
    if (asset) {
      const z=Math.min(676/asset.naturalWidth,522/asset.naturalHeight,1.72/scale);
      const w=asset.naturalWidth*z, h=asset.naturalHeight*z;
      layer(()=>{
        const zoom=.94+.06*smooth(p);
        g.scale(zoom,zoom);
        g.fillStyle='#F3EDD9';
        g.fillRect(-w/2-13,-h/2-36,w+26,h+26);
        g.drawImage(asset,-w/2,-h/2-23,w,h);
      });
      if(focus) label(focus,0,319,38,674,ink,sans,550,'center');
    } else if (scene.quoteExcerpt) {
      const quote=clean(scene.quoteExcerpt);
      label('“',-363,-122,190,182,gold,serif,700);
      paragraph(quote,-354,-110,710,349,58,ink,scene.highlightPhrase,smooth(p*2));
    } else if (date) {
      aperture(date,p);
    } else if (beam(scene,p,t,shot)) {
      return;
    } else if (/钥匙|鎖匙|鑰匙/.test(art)) {
      keys(scene,t,p);
    } else {
      const facts = [...new Set((scene.labels || []).concat((scene.beats || []).map(b=>b.phrase))
        .map(clean).filter(s=>s && s!==scene.headline && s.length<=29))].slice(0,3);
      const values = scene.values || [];
      const numeric = facts.length>1 && facts.length===values.length &&
        facts.every((word,i)=>word===scene.labels?.[i]) &&
        values.every(v=>Number.isFinite(v)&&v>=0) && Math.max(...values)>0;
      if (facts.length>=2) {
        if (!numeric) line(-304,-74*(facts.length-1),-304,74*(facts.length-1),ink+'50',2);
        for(const [i,word] of facts.entries()){
          const y=(i-(facts.length-1)/2)*148;
          const at = scene.beats?.find(b=>b.phrase===word)?.atSec;
          const tick = at ? at-scene.startSec : (scene.endSec-scene.startSec)*i*.65/facts.length;
          const a=enter((t-tick+.14)/.42);
          if(numeric){
            label(word,-319,y-13,39,370,ink);
            label(String(values[i])+clean(scene.unit),319,y-13,44,245,ink,sans,700,'right');
            line(-319,y+27,-319+638*values[i]/Math.max(...values)*a,y+27,gold,15);
          }else{
            ring(-304,y,14+a*4,a>.5?gold:paper,4);
            if(a>0) ring(-304,y,8*a,gold);
            label(word,-247,y+20,58,575,a>.5?ink:palette.muted,serif,700);
          }
        }
      } else {
        layer(()=>{
          g.rotate(-.3+.38*smooth(p));
          for (let j=0;j<18;j++) {
            const r=100+9*j;
            ring(0,0,r,j%3?ink+'52':gold,2+j%3,j*.24,j*.24+pi*(.7+p*.3));
          }
        });
        const accent=focus || facts[0];
        if(accent) {
          g.fillStyle=paper;g.fillRect(-345,-62,690,124);
          label(accent,0,22,62,670,ink,serif,700,'center');
        }
      }
    }
  }
  window.__sipVideoSeek = t => {
    let index=0;
    while(index+1<scenes.length && scenes[index+1].startSec<=t) index++;
    if (selected && !selected.includes(index)) {
      canvas.style.display='none';
      if (typeof previous==='function') previous(t);
      return;
    }
    canvas.style.display='block';
    const s=scenes[index] || {}, local=Math.max(0,t-(s.startSec||0));
    const p=clamp(local/Math.max(.1,s.endSec-s.startSec));
    const date = /日期|年份|纪念|拍摄|相机|快门|年历/.test(s.visualBeat) && (s.narration||'').match(/[12]\d{3}年(?:\d{1,2}月(?:\d{1,2}日)?)?/u)?.[0];
    const asset=(s.imageRefs||[]).map(id=>images.get(id)).find(img=>img?.naturalWidth>0);
    const focus=clean(s.highlightPhrase || s.beats?.at(-1)?.phrase);
    const dateHeading=date && clean(s.subtitlePrimary).includes(date)
      ? clean(s.subtitlePrimary).replace(date,'').replace(/^[、，,。·\s]+/,'') : '';
    const heading=dateHeading || clean(s.headline) || clean(title);
    const advisory=(s.visualBeat||'').match(/[「“](假设场景|假设示例|示意图|模拟画面|情景演示|示例数据)[」”]/u)?.[1];
    g.setTransform(scale,0,0,scale,0,0);
    g.fillStyle=paper; g.fillRect(0,0,W,H);
    const x=wide?W*.727:W*.5, y=wide?H*.447:tall?H*.539:H*.52;
    const z=wide?Math.min(.95,W*.47/756):tall?Math.min(1.12,H*.41/670):.68;
    const light=g.createRadialGradient(x,y,24,x,y,H*.53);
    light.addColorStop(0,gold+'20');light.addColorStop(1,gold+'00');
    g.fillStyle=light; g.fillRect(0,0,W,H);
    const left=W*.075, right=W-left;
    const top=H*(tall?.077:.091);
    if(!selected){
      const folio=String(index+1).padStart(2,'0')+'  /  '+String(scenes.length).padStart(2,'0');
      if (clean(title)!==heading) label(clean(title),left,top,30,W*.63,ink,sans,550);
      label(advisory||folio,right,top,advisory?37:27,W*.20,advisory?gold:ink,sans,600,'right');
      line(left,top+27,right,top+27,ink+'56',1.5);
      line(left,top+27,left+(right-left)*((index+p)/scenes.length),top+27,gold,4);
    }else if(advisory){
      label(advisory,right,top,37,W*.44,gold,sans,700,'right');
    }
    const hY=wide?H*.29:H*(tall?(selected?.103:.134):.16);
    const heightLimit=wide?H*.39:H*(tall?.155:.125);
    paragraph(heading,left,hY+17*(1-enter(local/.52)),W*(wide?.375:.85),heightLimit,
      wide?93:tall?(selected?82:100):78,ink,s.highlightPhrase,smooth(p*2.4));
    layer(()=>{
      g.translate(x,y+18*(1-enter(local/.65)));
      g.scale(z,z);
      visual(s,local,p,focus,asset,date,window.SipStage?.shot?.(t));
    });
  };
  window.__sipVideoSeek(0);
}
