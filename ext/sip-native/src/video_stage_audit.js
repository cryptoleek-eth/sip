/**
 * [INPUT]: WebKit 提供画布字形、离屏贴图和实际字幕位置。Rust 提供采样时刻与字幕安全区。
 * [OUTPUT]: 返回文字、失败采样和布局问题。复核字幕遮挡和纹理灰底。三次采样确认角标配色。相邻镜头使用同一角标时复查转场。
 * [POS]: 只在独立预检窗口读取底色。角标只借用同一位置在其他镜头中清晰可读的字色。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
({ times, width, height, safe }) => {
  const issues = [], labels = [], failed = [], inks = [];
  let fatal = false;
  const result = () => JSON.stringify({ fatal, issues: issues.slice(0, 8), failed, labels, inks });
  if (window.__sipStageMissingSeek || typeof window.__sipVideoSeek !== "function") {
    fatal = true;
    issues.push("缺少时间轴函数 window.__sipVideoSeek(t)");
    return result();
  }
  delete window.__sipVideoSeek.previewInks;

  // 有些舞台先画入离屏画布，再把整帧拷贝到主画布。只传递实际合成的文字。
  const proto = window.CanvasRenderingContext2D?.prototype;
  const originals = new Map();
  let ink, boxes, tiles;
  const covered = new Map();
  const unit = Math.min(width, height);

  // 物体用透明贴图缓存。未裁切的混合纹理会把整块透明底染成等透明度的灰色噪点。
  // 仅预检时读缩略图，保留渲染原样。读不到像素时跳过。
  let probe, reads = 0, matteAt;
  const maxReads = 12;
  const sightings = new WeakMap();
  function hasTextureMatte(src) {
    const n = 32;
    if (!probe) {
      const thumb = document.createElement("canvas");
      thumb.width = thumb.height = n;
      probe = thumb.getContext("2d", { willReadFrequently: true });
      probe.imageSmoothingEnabled = false;
      probe.globalCompositeOperation = "copy";
    }
    originals.get("drawImage").call(probe, src, 0, 0, n, n);
    const data = probe.getImageData(0, 0, n, n).data;
    let opaque = 0, edge = 0, gray = 0, low = 255, high = 0, alpha;
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const i = 4 * (y * n + x);
      const r = data[i], g = data[i + 1], b = data[i + 2], a = data[i + 3];
      if (a >= 250) opaque++;
      if (Math.min(x, y, n - 1 - x, n - 1 - y) >= 3) continue;
      edge++;
      if (a < 64 || a > 240 || Math.max(r, g, b) - Math.min(r, g, b) > 10) continue;
      alpha ??= a;
      if (Math.abs(a - alpha) > 2) continue;
      gray++;
      low = Math.min(low, r);
      high = Math.max(high, r);
    }
    // 排除透明边、纯色衬板、渐隐阴影和全幅颗粒层。
    return opaque >= n * n * 0.12 && gray >= edge * 0.85 && high - low >= 50;
  }

  function inspectTile(ctx, args) {
    const dst = ctx.canvas;
    const [src, x, y] = args;
    if (matteAt !== undefined || reads >= maxReads || !dst.isConnected || args.length === 9 ||
        src?.localName !== "canvas" || src.isConnected || ctx.globalAlpha < 0.55 ||
        ctx.globalCompositeOperation !== "source-over" || !ctx.getTransform) return;
    const m = ctx.getTransform();
    if (m.b || m.c || m.a <= 0 || m.d <= 0) return;
    const left = x * m.a + m.e, top = y * m.d + m.f;
    const w = (args[3] ?? src.width) * m.a, h = (args[4] ?? src.height) * m.d;
    const area = w * h / (dst.width * dst.height);
    if (!(area >= 0.03 && area < 0.9) || left + w <= 0 || top + h <= 0 ||
        left >= dst.width || top >= dst.height) return;
    if (!tiles.has(dst)) tiles.set(dst, new Set());
    if (tiles.get(dst).size < maxReads) tiles.get(dst).add(src);
  }

  // ---- 固定角标 ----
  // 确认镜号与预检采样一一对应。故障复查会在末尾追加一个时刻。
  let cues = [];
  try {
    const list = JSON.parse(document.getElementById("sip-video-cues")?.textContent || "[]");
    if (Array.isArray(list) && list.length > 1 && list.length + 1 >= times.length &&
        list.every((c, i) => c.startSec <= times[i] && times[i] < c.endSec)) cues = list;
  } catch {}
  const corners = [], maxSamples = 64;
  let samples = 0, strokes;
  // 线性亮度加常数，商即为对比度。只读字形矩形，不把整张画布拷到 CPU。
  const linear = x => x <= 10 ? x / 3294.6 : ((x / 255 + .055) / 1.055) ** 2.4;
  const light = (r,g,b) => .05 + .2126 * linear(r) + .7152 * linear(g) + .0722 * linear(b);
  const ratio = (a,b) => Math.max(a/b, b/a);
  function sampleCorner(ctx, args, m, box) {
    const {width, height} = ctx.canvas;
    const {w, h, x, y} = box;
    const side = Math.min(width, height);
    const from = ctx.fillStyle;
    if (samples >= maxSamples || args.length !== 3 || args[0] !== box.text ||
        box.text.length > 48 || !/\p{L}.*\p{L}/u.test(box.text) || m.b || m.c ||
        ctx.globalAlpha !== 1 || !/^#[\da-f]{6}$/i.test(from) ||
        (ctx.filter && ctx.filter !== "none") || (ctx.shadowColor && ctx.shadowColor !== "rgba(0, 0, 0, 0)") ||
        h < .014 * side || h > .045 * side || w > .38 * width || y + h/2 > .12 * height ||
        (x - w/2 > .15 * width && x + w/2 < .85 * width)) return;
    const rgb = from.slice(1).match(/../g).map(v => parseInt(v,16));
    const fg = light(...rgb);
    // 保留强调色与中间调，只接受接近纸色或墨色的两端。
    if (Math.max(...rgb) - Math.min(...rgb) > 64 || (fg > .15 && fg < .75)) return;
    const l = Math.floor(x - w/2), t = Math.floor(y - h/2);
    const dx = Math.ceil(x + w/2) - l, dy = Math.ceil(y + h/2) - t;
    if (l < 0 || t < 0 || l+dx > width || t+dy > height || dx*dy > 65536) return;
    samples++;
    const data = ctx.getImageData(l, t, dx, dy).data;
    const bg = [];
    for (let j = 0; j < 6; j++) for (let i = 0; i < 20; i++) {
      const k = 4 * (Math.floor((j+.5)*dy/6)*dx + Math.floor((i+.5)*dx/20));
      if (data[k+3] !== 255) return;
      bg.push(light(data[k],data[k+1],data[k+2]));
    }
    const slot = {width, height, x:args[1]*m.a+m.e, y:args[2]*m.d+m.f, sx:m.a, sy:m.d,
      font:ctx.font, align:ctx.textAlign, baseline:ctx.textBaseline};
    return {slot, key:JSON.stringify(slot), text:box.text, from, fg, bg};
  }

  // 只量直绘的实字。离屏贴图经过裁切，不能沿用原坐标。
  function measure(ctx, args, text) {
    const canvas = ctx.canvas;
    if ((!safe && !cues.length) || !canvas.isConnected || !text || !ctx.getTransform || !ctx.measureText ||
        boxes.get(canvas)?.length >= 64 || ctx.globalCompositeOperation !== "source-over") return;
    const color = ctx.fillStyle;
    if (typeof color !== "string") return;
    const alpha = /^rgba\(.+,\s*([\d.]+)\)$/i.exec(color);
    if (ctx.globalAlpha * (alpha ? Number(alpha[1]) : 1) < 0.55) return;
    const [str, x, y, limit] = args;
    const m = ctx.getTransform();
    // 大幅旋转或倾斜的装饰字没有可靠的横排边界。
    if (!(m.a > 0 && m.d > 0) || Math.abs(m.b) > m.a * 0.18 || Math.abs(m.c) > m.d * 0.3) return;
    const glyph = ctx.measureText(str);
    const scale = limit === undefined ? 1 : Math.min(1, limit / glyph.width);
    const w = (glyph.actualBoundingBoxRight + glyph.actualBoundingBoxLeft) * scale;
    const h = glyph.actualBoundingBoxAscent + glyph.actualBoundingBoxDescent;
    if (!(w > 0 && h > 0)) return;
    const cx = Number(x) - glyph.actualBoundingBoxLeft * scale + w / 2;
    const cy = Number(y) - glyph.actualBoundingBoxAscent + h / 2;
    if (!boxes.has(canvas)) boxes.set(canvas, []);
    const box = {
      text, x: m.a * cx + m.c * cy + m.e, y: m.b * cx + m.d * cy + m.f,
      w: m.a * w, h: m.d * h,
    };
    boxes.get(canvas).push(box);
    if (cues.length) {
      try { box.corner = sampleCorner(ctx, args, m, box); } catch {}
    }
  }

  // 字形中心须落在当前字幕内。同一帧的描边和重影只算一次。
  function checkLabels(canvas, r, pill, index) {
    const sx = r.width / canvas.width, sy = r.height / canvas.height;
    for (const box of boxes.get(canvas) || []) {
      const w = box.w * sx, h = box.h * sy;
      const x = r.left + box.x * sx, y = r.top + box.y * sy;
      if (!(h >= unit * 0.015 && h < unit * 0.11 && w <= pill.width * 1.5 &&
          x > pill.left && x < pill.right && y > pill.top && y < pill.bottom)) continue;
      const hit = covered.get(box.text);
      if (!hit) covered.set(box.text, {first: index, repeated: false});
      else if (times[hit.first] !== times[index]) hit.repeated = true;
    }
  }

  function startFrame() {
    ink = new WeakMap();
    boxes = new WeakMap();
    tiles = new WeakMap();
    strokes = new WeakMap();
    window.__sipLastSeekError = "";
  }
  function fixedLabels(canvas) {
    if (!canvas.isConnected) return [];
    const list = (boxes.get(canvas) || []).flatMap(b => b.corner ? [b.corner] : []);
    return list.filter(a => !strokes.get(canvas)?.has(a.text) &&
      !list.some(b => b !== a && b.key === a.key));
  }
  // 底色混杂时不改。要求大部分区域明显获益，同时保护较难读的四分之一。
  function improves(a, next) {
    let low = 0, clear = 0, better = 0;
    for (const y of a.bg) {
      const before = ratio(y,a.fg), after = ratio(y,next);
      if (before < 2.7) low++;
      if (after >= 4.2) clear++;
      if (after >= 3 && after > before) better++;
    }
    return low > a.bg.length/2 && clear > a.bg.length/2 && better >= a.bg.length*.75;
  }
  function probeLabels(pending, t) {
    if (!pending.length || samples >= maxSamples) return [];
    startFrame();
    try { window.__sipVideoSeek(t); } catch { return []; }
    if (window.__sipLastSeekError) return [];
    return pending.filter(({a,other}) => fixedLabels(a.canvas).some(b =>
      b.key === a.key && b.text === a.text && b.from === a.from && improves(b,other.fg)));
  }
  const clearInk = a => a.bg.filter(y => ratio(y,a.fg) >= 4.2).length > a.bg.length/2;
  function confirmInks() {
    const joins = new Map();
    for (const [shot, cue] of cues.entries()) {
      if (samples >= maxSamples) break;
      let pending = [];
      for (const a of corners.filter(c => c.shot === shot)) {
        const other = corners.find(b => b.shot !== shot && b.canvas === a.canvas && b.key === a.key &&
          b.from !== a.from && clearInk(b) && improves(a,b.fg));
        if (other) pending.push({a, other});
      }
      // 只给候选镜头补采首尾。移动、描边、变色或脚本异常都保留原作。
      for (const phase of [.18,.88]) {
        pending = probeLabels(pending, cue.startSec + phase * (cue.endSec - cue.startSec));
      }
      for (const {a,other} of pending) {
        const rule = {shot, text:a.text, from:a.from, to:other.from, slot:a.slot};
        inks.push(rule);
        if (shot > 0 && Math.abs(cues[shot-1].endSec - cue.startSec) < .001 &&
            corners.some(b => b.shot === shot-1 && b.canvas === a.canvas && b.key === a.key &&
              b.text === a.text && b.from === a.from && clearInk(b))) {
          if (!joins.has(shot)) joins.set(shot, []);
          joins.get(shot).push({a,other,rule});
        }
      }
    }
    // 背景先于旁白切换时，用剩余预算回看上一镜。三次采样跨过半秒，均获益才提前换色。
    for (const [shot, labels] of joins) {
      let pending = labels;
      for (let i = 0; i < 5 && pending.length; i++) {
        const t = cues[shot].startSec - (.1 + i*.2);
        if (t <= times[shot-1] || t >= cues[shot-1].endSec) break;
        pending = probeLabels(pending,t);
        if (i >= 2) for (const {rule} of pending) rule.startSec = t;
      }
    }
    window.__sipLastSeekError = "";
  }
  try {
    if (proto) {
      for (const name of ["fillText", "strokeText", "drawImage", "clearRect"]) {
        const original = proto[name];
        if (typeof original !== "function") continue;
        originals.set(name, original);
        proto[name] = function (...args) {
          // 填字之前采样，避免把字色当成底色。
          if (name === "fillText" && this.globalAlpha >= .35) {
            measure(this, args, String(args[0]).trim().slice(0, 160));
          }
          const value = original.apply(this, args);
          const dst = this.canvas;
          if (!ink.has(dst)) ink.set(dst, new Set());
          const texts = ink.get(dst);
          if (name === "clearRect") {
            if (args[0] <= 0 && args[1] <= 0 && args[2] >= dst.width && args[3] >= dst.height) {
              texts.clear();
              boxes.delete(dst);
              tiles.delete(dst);
              strokes.delete(dst);
            }
          } else if (this.globalAlpha >= 0.35) {
            if (name === "drawImage") {
              inspectTile(this, args);
              for (const text of ink.get(args[0]) || []) {
                if (texts.size === 40) break;
                texts.add(text);
              }
            } else if (texts.size < 40) {
              const text = String(args[0]).trim().slice(0, 160);
              texts.add(text);
              if (name === "strokeText") {
                if (!strokes.has(dst)) strokes.set(dst, new Set());
                strokes.get(dst).add(text);
              }
            }
          }
          return value;
        };
      }
    }
    for (const [i, t] of times.entries()) {
      const prefix = "第 " + (i + 1) + " 镜 (" + t.toFixed(1) + "s) ";
      const words = new Set();
      labels.push([]);
      startFrame();
      try {
        window.__sipVideoSeek(t);
        if (window.__sipLastSeekError) throw new Error(window.__sipLastSeekError);
      } catch (e) {
        fatal = true;
        failed.push(i);
        issues.push(prefix + "脚本报错 " + String(e.message || e).slice(0, 160));
        continue;
      }
      let visuals = 0, overflow = false, overlap = false;
      const opacity = new WeakMap();
      const visible = el => {
        if (!el) return 1;
        if (!opacity.has(el)) {
          const st = getComputedStyle(el);
          opacity.set(el, st.display === "none" || st.visibility === "hidden"
            ? 0 : Number(st.opacity) * visible(el.parentElement));
        }
        return opacity.get(el);
      };
      const cut = document.getElementById("sip-illustration");
      const pill = safe > 0 && document.getElementById("sip-sub-pill");
      const subtitle = pill && pill.textContent?.trim() && visible(pill) >= 0.5 && pill.getBoundingClientRect();
      const elements = cut && visible(cut) === 1 ? [cut] : document.body.querySelectorAll("*");
      for (const el of elements) {
        if (el.closest("#sip-sub-hud,#sip-progress-track,#sip-grain-layer,defs,clipPath,mask")) continue;
        const tag = el.localName;
        const media = ["svg", "canvas", "img", "video"].includes(tag);
        const direct = Array.from(el.childNodes).filter(n => n.nodeType === 3)
          .map(n => n.nodeValue).join("").trim();
        if ((!media && !direct) || visible(el) < 0.08) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 4 || r.height < 4 || r.right <= 0 || r.left >= width || r.top >= height || r.bottom <= 0) continue;
        visuals++;
        if (visible(el) < 0.35) continue;
        if (tag === "canvas") {
          for (const text of ink.get(el) || []) if (text) words.add(text);
          if (subtitle && visible(el) >= 0.55) checkLabels(el, r, subtitle, i);
          if (i < cues.length && visible(el) === 1 && Math.abs(r.left) <= 1 && Math.abs(r.top) <= 1 &&
              Math.abs(r.width-width) <= 1 && Math.abs(r.height-height) <= 1) {
            for (const a of fixedLabels(el)) corners.push({...a, canvas:el, shot:i});
          }
          for (const src of tiles.get(el) || []) {
            if (matteAt !== undefined || reads >= maxReads || visible(el) < 0.55) break;
            if (sightings.get(src) === false || sightings.get(src) === t) continue;
            reads++;
            try {
              if (!hasTextureMatte(src)) sightings.set(src, false);
              else if (sightings.has(src)) matteAt = sightings.get(src);
              else sightings.set(src, t);
            } catch { probe = null; sightings.set(src, false); }
          }
        }
        if (!direct) continue;
        words.add(direct.slice(0, 160));
        if (parseFloat(getComputedStyle(el).fontSize) >= 120) continue;
        if (r.right > width + 28 || r.left < -28) overflow = true;
        if (safe > 0 && r.bottom > height - safe + 22 && r.top < height - 12) overlap = true;
      }
      labels[i] = [...words].slice(0, 40);
      if (!visuals) {
        fatal = true;
        failed.push(i);
        issues.push(prefix + "未渲染出可见的图文");
      }
      if (overflow) issues.push(prefix + "文字横向超出画布");
      if (overlap) issues.push(prefix + "文字侵入底部 " + safe + "px 字幕安全区");
    }
    if (!fatal && corners.length) confirmInks();
    if (inks.length) window.__sipVideoSeek.previewInks = inks;
  } finally {
    for (const [name, original] of originals) proto[name] = original;
  }
  // 单次经过字幕区不足以请求改稿。按第一次画出的顺序报告逐字排版。
  const hits = [...covered].filter(([, hit]) => hit.repeated);
  if (hits.length) {
    const sample = hits.slice(0, 6).map(([text]) => text.slice(0, 28)).join("、");
    const at = times[hits[0][1].first].toFixed(1);
    issues.push(at + "s 等处，字幕多次盖住画布标注中的「" + sample + "」。请让整组标注离开底部 " + safe + "px 字幕区，保留原字幕位置");
  }
  if (matteAt !== undefined) {
    issues.push(matteAt.toFixed(1) + "s 等处，离屏贴图边缘多次出现半透明灰色纹理矩形。检查透明底的材质叠加，让纹理裁在物体轮廓内，保留透明边缘和有意设计的背景");
  }
  return result();
}
