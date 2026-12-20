/**
 * [INPUT]: depends on pdfjs-dist PDFPageProxy & Util
 * [OUTPUT]: exports extractPdfPageBlocks(page, pageNum, textContent) producing column-ordered structured blocks (title/paragraph/caption/formula/table/header/footer) with stable blockIds
 * [POS]: Fast zero-latency local PDF layout analyzer in book-engine/src/ backing Original/Split/Reflow/Translation 4-view reading
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Util } from "pdfjs-dist/legacy/build/pdf.mjs";

const MATH_SYMBOL_RE = /[=∑∏∫∂∇≈≠≤≥±×÷∞αβγδεζηθλμνξπρστυφχψωΔΣΠΩ√∈∉⊂⊃∪∩→←⇒⇔]/g;
const CAPTION_RE = /^(?:Fig(?:ure)?\.?\s*\d+|Table\s*\d+|Algorithm\s*\d+|图\s*\d+|表\s*\d+|算法\s*\d+)/i;
const EQUATION_NUM_RE = /^\(\s*[A-Za-z0-9]+(?:[.\-][A-Za-z0-9]+)*\s*\)$/;

function joinHyphenatedLines(lines) {
  let out = "";
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].text.trim();
    if (!raw) continue;
    if (!out) {
      out = raw;
      continue;
    }
    if (/[a-zA-Z]-$/.test(out) && /^[a-z]/.test(raw)) {
      out = out.slice(0, -1) + raw;
    } else if (/[\u4e00-\u9fff]$/.test(out) && /^[\u4e00-\u9fff]/.test(raw)) {
      out += raw;
    } else {
      out += " " + raw;
    }
  }
  return out.replace(/\s+/g, " ").trim();
}

/**
 * Group PDF text items into visual lines, detect 1-col vs 2-col layout, filter headers/footers,
 * and emit ordered semantic blocks with normalized [0..1] bounding boxes.
 */
export function extractPdfPageBlocks(page, pageNum, textContent) {
  const vp = page.getViewport({ scale: 1 });
  const pageW = Math.max(1, vp.width);
  const pageH = Math.max(1, vp.height);

  // 1. Project every non-empty glyph run into viewport coordinates
  const runs = [];
  for (const item of textContent?.items || []) {
    const str = String(item.str || "");
    if (!str.trim()) continue;
    const tx = Util.transform(vp.transform, item.transform);
    const fontH = Math.max(5, Math.hypot(tx[2], tx[3]));
    const x = tx[4];
    const y = tx[5] - fontH;
    const w = Math.max(2, item.width || str.length * fontH * 0.48);
    runs.push({ str, x, y, w, h: fontH, cx: x + w / 2, cy: y + fontH / 2 });
  }
  if (!runs.length) return [];

  // Median body font height for heading detection
  const heights = runs.map((r) => r.h).sort((a, b) => a - b);
  const bodyFontH = heights[Math.floor(heights.length * 0.5)] || 10;

  // 2. Detect two-column layout: if significant runs stay strictly left (<48%) and right (>52%) of center
  let leftOnly = 0;
  let rightOnly = 0;
  let spanning = 0;
  const midX = pageW * 0.5;
  for (const r of runs) {
    if (r.y < pageH * 0.08 || r.y > pageH * 0.92) continue;
    if (r.x + r.w < midX - pageW * 0.01) leftOnly++;
    else if (r.x > midX + pageW * 0.01) rightOnly++;
    else if (r.w > pageW * 0.35) spanning++;
  }
  const isTwoCol = leftOnly >= 12 && rightOnly >= 12 && spanning < Math.min(leftOnly, rightOnly) * 0.45;

  // Assign column bucket: 0 = full-width/header, 1 = left col, 2 = right col
  const bucketed = runs.map((r) => {
    let col = 0;
    if (isTwoCol) {
      if (r.x + r.w < midX + pageW * 0.015) col = 1;
      else if (r.x > midX - pageW * 0.015) col = 2;
      else col = 0;
    }
    return { ...r, col };
  });

  // 3. Merge runs into visual lines within each column
  const buildLines = (list) => {
    const sorted = [...list].sort((a, b) => a.y - b.y || a.x - b.x);
    const lines = [];
    for (const r of sorted) {
      const prev = lines[lines.length - 1];
      if (prev && Math.abs(prev.y - r.y) <= Math.max(prev.h, r.h) * 0.52) {
        prev.runs.push(r);
        prev.x0 = Math.min(prev.x0, r.x);
        prev.x1 = Math.max(prev.x1, r.x + r.w);
        prev.y0 = Math.min(prev.y0, r.y);
        prev.y1 = Math.max(prev.y1, r.y + r.h);
        prev.h = Math.max(prev.h, r.h);
      } else {
        lines.push({
          y: r.y,
          x0: r.x,
          x1: r.x + r.w,
          y0: r.y,
          y1: r.y + r.h,
          h: r.h,
          col: r.col,
          runs: [r],
        });
      }
    }
    return lines.map((l) => {
      l.runs.sort((a, b) => a.x - b.x);
      let text = "";
      let prevRight = null;
      for (const r of l.runs) {
        if (prevRight !== null && r.x - prevRight > r.h * 0.22 && !text.endsWith(" ") && !r.str.startsWith(" ")) {
          text += " ";
        }
        text += r.str;
        prevRight = r.x + r.w;
      }
      return { ...l, text: text.trim() };
    }).filter((l) => l.text.length > 0);
  };

  // Order: top full-width (title/abstract) -> left column -> right column -> bottom full-width
  const fullTop = [];
  const fullBottom = [];
  const leftRuns = [];
  const rightRuns = [];
  const midY = pageH * 0.45;
  for (const r of bucketed) {
    if (r.col === 1) leftRuns.push(r);
    else if (r.col === 2) rightRuns.push(r);
    else if (isTwoCol && r.y > midY) fullBottom.push(r);
    else fullTop.push(r);
  }

  const orderedStreams = isTwoCol
    ? [buildLines(fullTop), buildLines(leftRuns), buildLines(rightRuns), buildLines(fullBottom)]
    : [buildLines(bucketed)];

  // 4. Group adjacent lines into semantic blocks
  const blocks = [];
  let seq = 0;

  for (const lines of orderedStreams) {
    let cur = null;
    const flush = () => {
      if (!cur || !cur.lines.length) return;
      const text = joinHyphenatedLines(cur.lines);
      if (!text) {
        cur = null;
        return;
      }
      const x0 = Math.min(...cur.lines.map((l) => l.x0));
      const y0 = Math.min(...cur.lines.map((l) => l.y0));
      const x1 = Math.max(...cur.lines.map((l) => l.x1));
      const y1 = Math.max(...cur.lines.map((l) => l.y1));
      const avgH = cur.lines.reduce((s, l) => s + l.h, 0) / cur.lines.length;

      // Classify block kind
      let kind = "paragraph";
      if ((y0 / pageH < 0.065 || y1 / pageH > 0.935) && text.length < 90 && cur.lines.length <= 2) {
        kind = y0 / pageH < 0.5 ? "header" : "footer";
      } else if (CAPTION_RE.test(text)) {
        kind = "caption";
      } else if (avgH >= bodyFontH * 1.18 && text.length < 160 && cur.lines.length <= 3) {
        kind = "title";
      } else {
        const mathHits = (text.match(MATH_SYMBOL_RE) || []).length;
        const hasEqNum = cur.lines.some((l) => EQUATION_NUM_RE.test(l.text.trim()));
        if ((mathHits >= 3 && text.length < 220 && cur.lines.length <= 3) || hasEqNum) {
          kind = "formula";
        }
      }

      seq += 1;
      blocks.push({
        id: `p${pageNum}-b${seq}`,
        page: pageNum,
        kind,
        text,
        rect: {
          x: Math.max(0, Number((x0 / pageW).toFixed(4))),
          y: Math.max(0, Number((y0 / pageH).toFixed(4))),
          width: Math.min(1, Number(((x1 - x0) / pageW).toFixed(4))),
          height: Math.min(1, Number(((y1 - y0) / pageH).toFixed(4))),
        },
      });
      cur = null;
    };

    for (const line of lines) {
      if (!cur) {
        cur = { lines: [line] };
        continue;
      }
      const prev = cur.lines[cur.lines.length - 1];
      const vGap = line.y0 - prev.y1;
      const maxGap = Math.max(prev.h, line.h) * 0.95;
      const fontJump = Math.abs(line.h - prev.h) > bodyFontH * 0.22;
      const indentBreak = line.x0 - prev.x0 > bodyFontH * 1.1 && prev.x1 < (isTwoCol && prev.col === 1 ? midX - 24 : pageW - 60);
      const captionStart = CAPTION_RE.test(line.text);

      if (vGap > maxGap || vGap < -prev.h * 0.5 || fontJump || indentBreak || captionStart) {
        flush();
        cur = { lines: [line] };
      } else {
        cur.lines.push(line);
      }
    }
    flush();
  }

  return blocks;
}
