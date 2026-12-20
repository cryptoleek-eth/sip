/**
 * [INPUT]: 自由舞台提供双语时间窗、未配对的完整单句、隐去的句尾标点、逐字起音和字幕安全区。
 * [OUTPUT]: updateHud 逐帧绘制双语字幕和进度。整句超限时先按两种语言共有的停顿和实测起音试排。
 * [POS]: video_stage_runtime.rs 嵌入离线舞台。逐镜缓存双语排版。加载字体后重测。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('zh', {granularity:'word'}) : null;
const letterCount = s => (s.match(/[\p{L}\p{N}]/gu) || []).length;
const emptyPart = { text: '', at: 0 };
let previousPrimary, previousTranslation, tokens = [], needsMeasure = true;
let captionLayouts = new WeakMap();
document.fonts?.addEventListener('loadingdone', () => {
  needsMeasure = true;
  captionLayouts = new WeakMap();
});

function tokenizeSubtitle(text) {
  const words = [];
  let offset = 0, prefix = '';
  function add(word) {
    const n = letterCount(word);
    if (!n) {
      if (words.length) words[words.length - 1].text += word;
      else prefix += word;
      return;
    }
    words.push({text:prefix + word, offset});
    prefix = '';
    offset += n;
  }
  // 日期和带单位的数字整组换行。标点与空格不占用独立的高亮时段。
  const chunks = text.split(/(\d{4}年(?:\d{1,2}月(?:\d{1,2}日)?)?|\d+(?:[.,:]\d+)*(?:[%％℃]|公里|微米|毫米|千米|千克)?)/gu);
  chunks.forEach((chunk, i) => {
    if (!chunk) return;
    if (i % 2) add(chunk);
    else if (segmenter) for (const {segment} of segmenter.segment(chunk)) add(segment);
    else for (const word of chunk.match(/[\p{Script=Han}]{1,2}|[A-Za-z]+|./gu) || []) add(word);
  });
  return words.length ? words : [{ text, offset:0 }];
}

function pickPhrase(parts, ratio) {
  if (!parts?.length) return { part:emptyPart, end:1 };
  let i = 0;
  while (i + 1 < parts.length && parts[i + 1].at <= ratio + 1e-8) i++;
  return { part:parts[i], end:parts[i + 1]?.at ?? 1 };
}

function renderKineticPrimary(el, part, end, ratio) {
  if (!el) return;
  if (previousPrimary !== part) {
    previousPrimary = part;
    needsMeasure = true;
    tokens = tokenizeSubtitle(part.text);
    el.textContent = '';
    for (const token of tokens) {
      const span = document.createElement('span');
      span.textContent = token.text;
      el.appendChild(span);
    }
  }
  const local = Math.max(0, (ratio - part.at) / Math.max(0.001, end - part.at));
  let active = Math.min(tokens.length - 1, Math.floor(local * tokens.length));
  if (part.marks?.length) {
    active = -1;
    for (let i = 0; i < tokens.length; i++) {
      if (part.marks[tokens[i].offset] <= ratio + 1e-8) active = i;
    }
  }
  tokens.forEach(({text}, i) => {
    const span = el.childNodes[i];
    const state = i === active ? 'now' : i < active ? 'past' : 'next';
    const name = 'sip-sw' + (text.length < 18 ? ' sip-unit' : '') + ' sip-sw-' + state;
    if (span.className !== name) span.className = name;
  });
}

// 只有原文和译文各有一个同类停顿才对齐。忽略时刻、数值范围和网址。
function singlePause(parts) {
  let found;
  for (const [i, {text, ending = ''}] of parts.entries()) {
    // 隐去的尾标点参与判断，不写回字幕，也不占用起音位置。
    for (const match of (text + ending).matchAll(/(?:…+|\.{3,}|—+|[：:；;])[’”」』）)\]]*/gu)) {
      const before = text.slice(0, match.index);
      const end = match.index + match[0].length;
      const after = text.slice(end);
      if ((/\d\s*$/u.test(before) && /^\s*\d/u.test(after)) || after.startsWith('//')) continue;
      if (found) return null;
      const mark = match[0][0];
      const kind = ({'.':'…', '：':':', '；':';'})[mark] ?? mark;
      found = {i, kind, left:text.slice(0, end).trim(), right:after.trim()};
    }
  }
  return found;
}

function pauseLayout(cue, whole) {
  const src = singlePause(cue.parts), dst = singlePause(whole);
  if (!src || src.kind !== dst?.kind) return null;
  const parts = cue.parts.slice();
  const p = parts[src.i], next = parts[src.i + 1];
  const n = letterCount(src.left);
  if (!n || p.marks?.length !== letterCount(p.text)) return null;
  // 缺实测起音、切点贴着相邻起音，或切完有一段来不及读，均保留原来的分段。
  const at = src.right ? p.marks[n] : next?.marks?.[0];
  if (!(at > 0 && at < 1) || at <= p.marks[n - 1]) return null;
  // 沿用 video_captions.rs 中分句的最短停留时长和阅读速度。
  const readable = (text, duration) => {
    const letters = letterCount(text);
    return letters >= 3 && duration * cue.speech >= Math.max(0.9, letters / 22);
  };
  if (!readable(dst.left, at) || !readable(dst.right, 1 - at)) return null;
  if (src.right) {
    if (Math.min(at - p.at, (next?.at ?? 1) - at) * cue.speech < 0.68) return null;
    parts.splice(src.i, 1,
      {text:src.left, at:p.at, marks:p.marks.slice(0, n)},
      {text:src.right, at, marks:p.marks.slice(n)});
  } else if (at !== next.at) {
    return null;
  }
  return {parts, translation:[{text:dst.left, at:0}, {text:dst.right, at}]};
}

function captionLayout(cue, primary, secondary) {
  if (!cue.wholeTranslation || !primary || !secondary || !(maxHeight > 0)) return cue;
  if (captionLayouts.has(cue)) return captionLayouts.get(cue);
  const pill = document.getElementById('sip-sub-pill');
  if (!pill) return cue;
  // 整句和对齐的分句都只在主字幕切点换译文。试排整镜后再恢复当前帧。
  previousTranslation = undefined;
  secondary.style.display = 'block';
  const lineHeight = parseFloat(getComputedStyle(secondary).lineHeight);
  const fits = ({parts, translation}) => lineHeight > 0 && parts.every(p => {
    renderKineticPrimary(primary, p, 1, p.at);
    const text = pickPhrase(translation, p.at).part.text;
    if (secondary.textContent !== text) secondary.textContent = text;
    return secondary.scrollHeight <= Math.ceil(2 * lineHeight) && pill.scrollHeight <= maxHeight;
  });
  const whole = {parts:cue.parts, translation:[{text:cue.wholeTranslation, at:0}]};
  let chosen = whole;
  if (!fits(whole)) {
    const split = pauseLayout(cue, whole.translation);
    chosen = split && fits(split) ? split : cue;
  }
  captionLayouts.set(cue, chosen);
  return chosen;
}

function updateHud(t) {
  const clamped = Math.max(0, Math.min(TOTAL, Number(t) || 0));
  const bar = document.getElementById('sip-progress-bar');
  if (bar && TOTAL > 0) bar.style.width = ((clamped / TOTAL) * 100).toFixed(3) + '%';
  const hud = document.getElementById('sip-sub-hud');
  if (!hud) return;
  const active = SHOW_SUBS && CUES.find(cue => clamped >= cue.startSec && clamped < cue.endSec);
  if (!active) { hud.style.opacity = '0'; return; }
  const ratio = Math.min(1, (clamped - active.startSec) / Math.max(0.1, active.speech));
  const line = document.getElementById('sip-sub-primary');
  const secondary = document.getElementById('sip-sub-secondary');
  const layout = captionLayout(active, line, secondary);
  const primary = pickPhrase(layout.parts, ratio);
  const translation = pickPhrase(layout.translation, ratio).part;
  if (!primary.part.text && !translation.text) { hud.style.opacity = '0'; return; }
  renderKineticPrimary(line, primary.part, primary.end, ratio);
  if (previousTranslation !== translation) {
    previousTranslation = translation;
    if (secondary) {
      secondary.textContent = translation.text;
      secondary.style.display = translation.text ? 'block' : 'none';
    }
    needsMeasure = true;
  }
  if (needsMeasure) {
    const pill = document.getElementById('sip-sub-pill');
    if (pill) {
      // 同镜只有一段译文时按实际字体预留高度。逆序定位也能得到相同基线。
      const reference = !translation.text && active.translation?.find(p => p.text);
      const secondary = reference && document.getElementById('sip-sub-secondary');
      if (secondary) {
        secondary.textContent = reference.text;
        secondary.style.display = 'block';
      }
      const h = pill.scrollHeight;
      if (secondary) {
        secondary.textContent = '';
        secondary.style.display = 'none';
      }
      const scale = maxHeight > 0 && h > maxHeight ? maxHeight / h : 1;
      pill.style.marginBottom = Math.max(0, h - pill.scrollHeight) * scale + 'px';
      pill.style.transform = 'scale(' + scale + ')';
    }
    needsMeasure = false;
  }
  // 镜头直接衔接，不在每个切点上下跳动或闪黑。只使用全片末尾的余量淡出。
  const fade = Math.min(0.20, Math.max(0, TOTAL - active.startSec - active.speech));
  hud.style.opacity = String(fade > 0 ? Math.min(1, (TOTAL - clamped) / fade) : 1);
}
