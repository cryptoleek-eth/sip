/**
 * [INPUT]: video_captions 提供原话、字幕分段和起音比例。
 * [OUTPUT]: shot 定位当前镜头。time 定位任一镜的动作。track 跨镜插值。
 * [POS]: 自由画布与补画共用字幕时钟。跨镜动作独立于播放顺序。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
cues => {
  const clean = text => String(text ?? '').replace(/[^\p{L}\p{N}]/gu,'').toLowerCase();
  const scenes = cues.map(({id, startSec, endSec, parts, speech}, index) => {
    let words = '';
    const times = [];
    for (const [k, part] of parts.entries()) {
      const chars = Array.from(clean(part.text));
      const span = (parts[k+1]?.at ?? 1) - part.at;
      chars.forEach((ch, i) => {
        const ratio = part.marks?.[i] ?? (part.at + span * i / chars.length);
        // indexOf 以 UTF-16 码元定位，扩展汉字占两格但共用同一个起音。
        times[words.length] = startSec + ratio * speech;
        words += ch;
      });
    }
    const at = (phrase, occurrence = 1) => {
      const needle = clean(phrase);
      if (!needle || !Number.isInteger(occurrence) || occurrence < 1) return null;
      let pos = -needle.length;
      for (let i=0; i<occurrence; i++) {
        pos=words.indexOf(needle,pos+needle.length);
        if (pos<0) return null;
      }
      return times[pos] ?? null;
    };
    return {index,id,startSec,endSec,at};
  });
  const shot = t => {
    const scene=scenes.find(s=>t>=s.startSec && t<s.endSec)
      ?? (t===scenes.at(-1)?.endSec ? scenes.at(-1) : null);
    if(!scene) return null;
    return {...scene, progress:(t-scene.startSec)/Math.max(.001,scene.endSec-scene.startSec)};
  };

  // 先锁定口播中的词。缺词时使用作者指定的镜内进度，保留首帧的 0。
  const time = (index, progress = 0, phrase, occurrence = 1) => {
    if (!Number.isInteger(index)) return null;
    const s = scenes[index];
    if (!s) return null;
    const u = Number.isFinite(progress) ? Math.min(1, Math.max(0, progress)) : 0;
    return s.at(phrase, occurrence) ?? s.startSec + u * (s.endSec - s.startSec);
  };

  // 每行是 [绝对秒, ...属性]。建轨时计算切线，逐帧求值时不依赖上一帧。
  // 非均匀间隔的保形三次插值。跨过同向中间点时保持速度，折返或停留时减至零。
  const track = rows => {
    const keys = new Map();
    let size = 0;
    for (const row of Array.isArray(rows) ? rows : []) {
      if (!Array.isArray(row) || row.length < 2 || !row.every(Number.isFinite)) continue;
      if (!size) size = row.length;
      if (row.length === size) keys.set(row[0], row.slice(1));
    }
    const t = [...keys.keys()].sort((a,b) => a-b);
    if (!t.length) return () => [];
    const values = t.map(x => keys.get(x));
    const last = t.length-1;
    const slopes = values.map((v,i) => v.map((x,j) => {
      if (!i || i === last) return 0;
      const h0 = t[i]-t[i-1], h1 = t[i+1]-t[i];
      const left = (x-values[i-1][j])/h0, right = (values[i+1][j]-x)/h1;
      if (left*right <= 0) return 0;
      const w0 = 2*h1+h0, w1 = h1+2*h0;
      return (w0+w1)/(w0/left+w1/right);
    }));
    return now => {
      if (!Number.isFinite(now) || now <= t[0]) return values[0].slice();
      if (now >= t[last]) return values[last].slice();
      let i = 0, end = last;
      while (end-i > 1) {
        const mid = (i+end) >>> 1;
        if (now < t[mid]) end = mid;
        else i = mid;
      }
      const span = t[end]-t[i], p = (now-t[i])/span, q = 1-p;
      return values[i].map((v,j) =>
        v + (values[end][j]-v)*p*p*(1+2*q)
        + span*p*q*(q*slopes[i][j]-p*slopes[end][j]));
    };
  };
  return {shot, time, track};
}
