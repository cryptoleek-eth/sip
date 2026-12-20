/**
 * [INPUT]: depends on appearance { bg, text, isDark } from sip-book-engine.js
 * [OUTPUT]: exports buildPdfObjectColors() generating object-level pageColors for patched PDF.js (preserving RGB images/gradients)
 * [POS]: Theme color mapper for PDF CanvasGraphics in book-engine/src/
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

function parseHexRgb(hex) {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(hex || "").trim());
  if (!m) return null;
  return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
}

function rgbToHex(r, g, b) {
  return (
    "#" +
    [r, g, b]
      .map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0"))
      .join("")
  );
}

function rgbToHsl(r, g, b) {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  let h = 0;
  const l = (max + min) / 2;
  let s = 0;
  if (delta) {
    s = delta / (1 - Math.abs(2 * l - 1));
    if (max === r) h = ((g - b) / delta) % 6;
    else if (max === g) h = (b - r) / delta + 2;
    else h = (r - g) / delta + 4;
    h /= 6;
    if (h < 0) h += 1;
  }
  return { h, s, l };
}

function hslToRgb(h, s, l) {
  const chroma = (1 - Math.abs(2 * l - 1)) * s;
  const section = h * 6;
  const x = chroma * (1 - Math.abs((section % 2) - 1));
  const [r, g, b] =
    section < 1
      ? [chroma, x, 0]
      : section < 2
        ? [x, chroma, 0]
        : section < 3
          ? [0, chroma, x]
          : section < 4
            ? [0, x, chroma]
            : section < 5
              ? [x, 0, chroma]
              : [chroma, 0, x];
  const m = l - chroma / 2;
  return [r, g, b].map((c) => Math.round((c + m) * 255));
}

function relativeLuminance([r, g, b]) {
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

const paletteCache = new Map();

/**
 * Build PDF.js `pageColors` object with `mapColor` for dark or tinted paper themes.
 * Returns `null` for pure white themes (fast native path).
 */
export function buildPdfObjectColors(bgHex, textHex) {
  const bgRgb = parseHexRgb(bgHex);
  const inkRgb = parseHexRgb(textHex);
  if (!bgRgb || !inkRgb) return null;

  const bgLum = relativeLuminance(bgRgb);
  // Pure/near-white paper: skip color mapping for maximum fidelity & speed
  if (bgLum >= 0.97) return null;

  const cacheKey = `${bgHex.toLowerCase()}|${textHex.toLowerCase()}`;
  const existing = paletteCache.get(cacheKey);
  if (existing) return existing;

  const isDark = bgLum < 0.42;
  const colorCache = new Map();

  let palette;
  if (isDark) {
    // Dark theme: invert grayscale lightness onto [paperLum..inkLum] and tint toward theme paper/ink,
    // while preserving saturated hue colors (links, charts, highlights) with comfortable readability.
    const paperL = Math.max(0.06, Math.min(0.24, bgLum));
    const inkL = Math.max(0.76, Math.min(0.94, relativeLuminance(inkRgb)));
    const paperV = paperL * 255;
    const inkV = inkL * 255;
    const span = Math.max(1, inkV - paperV);

    const tintTables = [0, 1, 2].map((ch) =>
      Uint8Array.from({ length: 256 }, (_, val) => {
        const t = (val - paperV) / span;
        return Math.max(0, Math.min(255, Math.round(bgRgb[ch] + (inkRgb[ch] - bgRgb[ch]) * t)));
      })
    );

    palette = {
      background: rgbToHex(bgRgb[0], bgRgb[1], bgRgb[2]),
      foreground: rgbToHex(inkRgb[0], inkRgb[1], inkRgb[2]),
      isDark: true,
      cacheKey,
      mapColor(color) {
        const hit = colorCache.get(color);
        if (hit) return hit;
        const rgb = parseHexRgb(color);
        if (!rgb) return color;
        const [r, g, b] = rgb;
        const { h, s, l } = rgbToHsl(r, g, b);
        let nextL = paperL + (inkL - paperL) * (1 - l);
        const chroma = Math.max(r, g, b) - Math.min(r, g, b);
        const weight = Math.max(0, Math.min(1, (chroma - 12) / 36));
        nextL += weight * (Math.min(0.87, Math.max(0.64, nextL)) - nextL);
        const mapped = hslToRgb(h, s * weight, Math.min(inkL, Math.max(paperL, nextL)));
        const tinted = mapped.map((v, ch) => tintTables[ch][v]);
        const result = rgbToHex(tinted[0], tinted[1], tinted[2]);
        if (colorCache.size < 4096) colorCache.set(color, result);
        return result;
      },
    };
  } else {
    // Tinted light paper (sepia / parchment / sage green): multiply-tint near-white paper & neutral grays
    // toward the paper surface while leaving colored text/vector charts crisp.
    palette = {
      background: rgbToHex(bgRgb[0], bgRgb[1], bgRgb[2]),
      foreground: rgbToHex(inkRgb[0], inkRgb[1], inkRgb[2]),
      isDark: false,
      cacheKey,
      mapColor(color) {
        const hit = colorCache.get(color);
        if (hit) return hit;
        const rgb = parseHexRgb(color);
        if (!rgb) return color;
        const [r, g, b] = rgb;
        // Blend paper tint multiplicatively so white (#fff) maps exactly to bgRgb and black stays crisp
        const nr = Math.round((r / 255) * bgRgb[0]);
        const ng = Math.round((g / 255) * bgRgb[1]);
        const nb = Math.round((b / 255) * bgRgb[2]);
        const result = rgbToHex(nr, ng, nb);
        if (colorCache.size < 4096) colorCache.set(color, result);
        return result;
      },
    };
  }

  paletteCache.set(cacheKey, palette);
  return palette;
}
