/**
 * [INPUT]: depends on pdfjs-dist PDFDocumentProxy/Util and Sip highlight objects
 * [OUTPUT]: exports buildAnnotatedPdfBytes(pdfDoc, highlights) using PDF.js incremental annotationStorage + saveDocument()
 * [POS]: Lossless PDF annotation writer in book-engine/src/, compatible with macOS Preview (PDFKit), Acrobat, Chrome, and Zotero
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Util } from "pdfjs-dist/legacy/build/pdf.mjs";

const EDITOR_PREFIX = "pdfjs_internal_editor_sip_";
const HIGHLIGHT_ANNOTATION_TYPE = 9;
const UNDERLINE_PT = 1.5;

const SIP_COLOR_HEX = {
  amber: "#f59e0b",
  yellow: "#facc15",
  green: "#22c55e",
  blue: "#3b82f6",
  pink: "#ec4899",
  purple: "#a855f7",
  red: "#ef4444",
};

function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || "").trim()) || /^#?([0-9a-f]{6})$/i.exec("#f59e0b");
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function mergeLineBoxes(rects) {
  const lines = [];
  for (const r of [...rects].sort((a, b) => a.y - b.y || a.x - b.x)) {
    const line = lines.find((l) => {
      const overlap = Math.min(l.y + l.height, r.y + r.height) - Math.max(l.y, r.y);
      const gap = Math.max(l.x, r.x) - Math.min(l.x + l.width, r.x + r.width);
      return overlap > Math.min(l.height, r.height) * 0.45 && gap <= 0.015;
    });
    if (!line) {
      lines.push({ ...r });
      continue;
    }
    const right = Math.max(line.x + line.width, r.x + r.width);
    const bottom = Math.max(line.y + line.height, r.y + r.height);
    line.x = Math.min(line.x, r.x);
    line.y = Math.min(line.y, r.y);
    line.width = right - line.x;
    line.height = bottom - line.y;
  }
  return lines;
}

function displayRectsToPdfQuads(page, rects) {
  const vp = page.getViewport({ scale: 1 });
  const pt = (x, y) => vp.convertToPdfPoint(x * vp.width, y * vp.height);
  return mergeLineBoxes(rects).map((r) => [
    ...pt(r.x, r.y),
    ...pt(r.x + r.width, r.y),
    ...pt(r.x, r.y + r.height),
    ...pt(r.x + r.width, r.y + r.height),
  ]);
}

function quadBounds(quads) {
  const xs = quads.flatMap((q) => [q[0], q[2], q[4], q[6]]);
  const ys = quads.flatMap((q) => [q[1], q[3], q[5], q[7]]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** 1.5pt bottom strip along quad up-vector so macOS Preview renders underlines in true color (PDFKit draws Ink white). */
function bottomStripQuad(q, thickness = UNDERLINE_PT) {
  const height = Math.hypot(q[0] - q[4], q[1] - q[5]);
  const t = height > 0 ? Math.min(1, thickness / height) : 1;
  const up = (bx, by, tx, ty) => [bx + (tx - bx) * t, by + (ty - by) * t];
  return [...up(q[4], q[5], q[0], q[1]), ...up(q[6], q[7], q[2], q[3]), q[4], q[5], q[6], q[7]];
}

async function resolveQuoteNormalizedRects(page, hl) {
  // 1. If highlight carries explicit normalized region rect (e.g. figure/formula box annotation)
  if (hl.regionRect && typeof hl.regionRect.x === "number") {
    return [hl.regionRect];
  }
  const regMatch = /#region=([\d.]+),([\d.]+),([\d.]+),([\d.]+)/.exec(String(hl.locationCfi || ""));
  if (regMatch) {
    return [
      {
        x: Number(regMatch[1]),
        y: Number(regMatch[2]),
        width: Number(regMatch[3]),
        height: Number(regMatch[4]),
      },
    ];
  }
  const needle = String(hl.quoteOrig || "").replace(/\s+/g, "").toLowerCase();
  if (!needle) return [];

  const vp = page.getViewport({ scale: 1 });
  const textContent = await page.getTextContent();
  const rects = [];
  const head = needle.slice(0, 28);
  const shortHead = needle.slice(0, 10);

  for (const item of textContent.items) {
    if (!item.str) continue;
    const st = item.str.replace(/\s+/g, "").toLowerCase();
    if (!st || st.length < 2) continue;
    if (head.includes(st) || st.includes(shortHead)) {
      const tx = Util.transform(vp.transform, item.transform);
      const fontH = Math.max(6, Math.hypot(tx[2], tx[3]));
      const w = Math.max(4, (item.width || item.str.length * fontH * 0.5) * vp.scale);
      const x = tx[4] / Math.max(1, vp.width);
      const y = (tx[5] - fontH) / Math.max(1, vp.height);
      const nw = w / Math.max(1, vp.width);
      const nh = fontH / Math.max(1, vp.height);
      if (nw > 0 && nh > 0) {
        rects.push({
          x: Math.max(0, Math.min(1, x)),
          y: Math.max(0, Math.min(1, y)),
          width: Math.min(1, nw),
          height: Math.min(1, nh),
        });
      }
      if (rects.length >= 24) break;
    }
  }
  return rects;
}

/**
 * Write Sip highlights/notes into a lossless incremental copy of `pdfDoc`.
 * Cleans up injected keys from `annotationStorage` afterwards so live viewer state stays clean.
 */
export async function buildAnnotatedPdfBytes(pdfDoc, highlights) {
  const storage = pdfDoc.annotationStorage;
  const injectedKeys = [];
  let exported = 0;
  let skipped = 0;

  try {
    const byPage = new Map();
    for (const hl of Array.isArray(highlights) ? highlights : []) {
      let pageNum = Number(hl.locationPage) || 0;
      if (!pageNum && typeof hl.locationCfi === "string") {
        const m = /^pdf-page:(\d+)/.exec(hl.locationCfi);
        if (m) pageNum = Number(m[1]);
      }
      if (!pageNum || pageNum < 1 || pageNum > pdfDoc.numPages) {
        skipped++;
        continue;
      }
      if (!byPage.has(pageNum)) byPage.set(pageNum, []);
      byPage.get(pageNum).push(hl);
    }

    let seq = 0;
    for (const [pageNum, list] of byPage.entries()) {
      const page = await pdfDoc.getPage(pageNum);
      for (const hl of list) {
        const normRects = await resolveQuoteNormalizedRects(page, hl);
        if (!normRects.length) {
          skipped++;
          continue;
        }
        const rawQuads = displayRectsToPdfQuads(page, normRects);
        if (!rawQuads.length) {
          skipped++;
          continue;
        }
        const isUnderline = hl.style === "underline";
        const marks = isUnderline ? rawQuads.map((q) => bottomStripQuad(q)) : rawQuads;
        const rect = quadBounds(marks);
        const colorHex = SIP_COLOR_HEX[hl.colorId || "amber"] || SIP_COLOR_HEX.amber;
        const comment = String(hl.note || "").trim();

        const key = `${EDITOR_PREFIX}${seq++}`;
        storage.setValue(key, {
          annotationType: HIGHLIGHT_ANNOTATION_TYPE,
          pageIndex: pageNum - 1,
          rect,
          rotation: 0,
          color: hexToRgb(colorHex),
          opacity: isUnderline ? 1 : 0.45,
          quadPoints: marks.flat(),
          outlines: marks.map((q) => [q[0], q[1], q[2], q[3], q[6], q[7], q[4], q[5]]),
          user: "Sip · 细品",
          date: new Date(hl.createdAt || Date.now()),
          popup: comment
            ? {
                contents: comment,
                deleted: false,
                rect: [rect[2], Math.max(0, rect[3] - 100), rect[2] + 180, rect[3]],
              }
            : undefined,
        });
        injectedKeys.push(key);
        exported++;
      }
    }

    const bytes = await pdfDoc.saveDocument();
    return { bytes, exported, skipped };
  } finally {
    for (const k of injectedKeys) {
      try { storage.remove(k); } catch {}
    }
  }
}
