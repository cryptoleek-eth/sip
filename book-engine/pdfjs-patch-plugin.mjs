/**
 * [INPUT]: depends on node:fs and pdfjs-dist/legacy/build/pdf.mjs
 * [OUTPUT]: exports createPdfjsPatchPlugin() esbuild plugin applying NeoRead-inspired PDF.js performance & object-color patches
 * [POS]: Build-time patch layer for book-engine/build.mjs, keeping external node_modules untouched while accelerating PDF rendering
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import fs from "node:fs";

function replaceOnce(src, target, replacement, label) {
  const first = src.indexOf(target);
  if (first === -1) {
    throw new Error(`[pdfjs-patch] Anchor not found: ${label}`);
  }
  const second = src.indexOf(target, first + target.length);
  if (second !== -1) {
    throw new Error(`[pdfjs-patch] Anchor matched multiple times: ${label}`);
  }
  return src.slice(0, first) + replacement + src.slice(first + target.length);
}

/**
 * Apply three battle-tested CanvasGraphics optimizations to pdfjs-dist/legacy/build/pdf.mjs:
 * 1. Object-level pageColors.mapColor (recolors text, fills, strokes, monochrome stencils; preserves RGB bitmaps & gradients)
 * 2. Knockout transparency groups drawn as ordinary groups (avoids allocating 2 offscreen canvases per group)
 * 3. Constant-alpha transparency groups folded in-place into #groupAlpha (eliminates thousands of offscreen canvases on scatter plots)
 */
export function patchPdfjsLegacySource(src) {
  let out = src;

  // 1a. CanvasGraphics private fields & helpers
  out = replaceOnce(
    out,
    `class CanvasGraphics {\n  #knockoutGroupLevel = 0;`,
    `class CanvasGraphics {
  #objectFillColor = null;
  #objectStrokeColor = null;
  #objectColor(color, stroke = false) {
    const mapColor = this.pageColors?.mapColor;
    if (!mapColor || this.smaskStack.length) return color;
    const previous = stroke ? this.#objectStrokeColor : this.#objectFillColor;
    if (previous?.source === color) return previous.target;
    const entry = { source: color, target: mapColor(color) };
    if (stroke) this.#objectStrokeColor = entry;
    else this.#objectFillColor = entry;
    return entry.target;
  }
  #applyObjectColors(fill, stroke) {
    if (!this.pageColors?.mapColor) return;
    if (fill && !this.current.patternFill) {
      this.ctx.fillStyle = this.#objectColor(this.current.fillColor);
    }
    if (stroke && !this.current.patternStroke) {
      this.ctx.strokeStyle = this.#objectColor(this.current.strokeColor, true);
    }
  }
  #groupAlpha = 1;
  #groupAlphaStack = [];
  #knockoutGroupLevel = 0;`,
    "CanvasGraphics header fields"
  );

  // 1b. Background fill uses pageColors.background when mapColor is active
  out = replaceOnce(
    out,
    `this.ctx.fillStyle = background || "#ffffff";`,
    `this.ctx.fillStyle = this.pageColors?.mapColor ? this.pageColors.background : background || "#ffffff";`,
    "CanvasGraphics background fill"
  );

  // 1c. Reset #groupAlpha on endDrawing
  out = replaceOnce(
    out,
    `  endDrawing() {\n    this.#restoreInitialState();`,
    `  endDrawing() {\n    this.#groupAlpha = 1;\n    this.#groupAlphaStack.length = 0;\n    this.#restoreInitialState();`,
    "CanvasGraphics endDrawing"
  );

  // 1d. Skip HCM whole-canvas filter when object-level mapColor is active
  out = replaceOnce(
    out,
    `  #drawFilter() {\n    if (this.pageColors) {`,
    `  #drawFilter() {\n    if (this.pageColors && !this.pageColors.mapColor) {`,
    "CanvasGraphics #drawFilter"
  );

  // 1e. Stencil mask cache key & fill uses mapped ink (site 1: paintImageMaskXObject)
  out = replaceOnce(
    out,
    `      height\n    } = img;\n    const fillColor = this.current.fillColor;`,
    `      height\n    } = img;\n    const fillColor = this.pageColors?.mapColor && !this.current.patternFill && !this.smaskStack.length ? this.#objectColor(this.current.fillColor) : this.current.fillColor;`,
    "Stencil mask site 1"
  );

  // 1f. Stencil mask site 2 (paintImageMaskXObjectGroup)
  out = replaceOnce(
    out,
    `    const started = this.#beginKnockoutElement(this.current.fillAlpha);\n    const ctx = this.ctx;\n    const fillColor = this.current.fillColor;`,
    `    const started = this.#beginKnockoutElement(this.current.fillAlpha);\n    const ctx = this.ctx;\n    const fillColor = this.pageColors?.mapColor && !this.current.patternFill && !this.smaskStack.length ? this.#objectColor(this.current.fillColor) : this.current.fillColor;`,
    "Stencil mask site 2"
  );

  // 1g. Apply object colors at stroke / fill / rawFillPath / showText / paintSolidColorImageMask
  out = replaceOnce(
    out,
    `  stroke(opIdx, path, consumePath = true) {\n    const started = consumePath && this.#beginKnockoutElement(this.current.strokeAlpha);`,
    `  stroke(opIdx, path, consumePath = true) {\n    this.#applyObjectColors(false, true);\n    const started = consumePath && this.#beginKnockoutElement(this.current.strokeAlpha);`,
    "stroke object color"
  );
  out = replaceOnce(
    out,
    `  fill(opIdx, path, consumePath = true) {\n    const started = consumePath && this.#beginKnockoutElement(this.current.fillAlpha);`,
    `  fill(opIdx, path, consumePath = true) {\n    this.#applyObjectColors(true, false);\n    const started = consumePath && this.#beginKnockoutElement(this.current.fillAlpha);`,
    "fill object color"
  );
  out = replaceOnce(
    out,
    `  rawFillPath(opIdx, path) {\n    const started = this.#beginKnockoutElement(this.current.fillAlpha);`,
    `  rawFillPath(opIdx, path) {\n    this.#applyObjectColors(true, false);\n    const started = this.#beginKnockoutElement(this.current.fillAlpha);`,
    "rawFillPath object color"
  );
  out = replaceOnce(
    out,
    `  showText(opIdx, glyphs) {\n    if (this.dependencyTracker) {`,
    `  showText(opIdx, glyphs) {\n    const __mode = this.current.textRenderingMode & TextRenderingMode.FILL_STROKE_MASK;\n    this.#applyObjectColors(__mode === TextRenderingMode.FILL || __mode === TextRenderingMode.FILL_STROKE, __mode === TextRenderingMode.STROKE || __mode === TextRenderingMode.FILL_STROKE);\n    if (this.dependencyTracker) {`,
    "showText object color"
  );
  out = replaceOnce(
    out,
    `  paintSolidColorImageMask(opIdx) {\n    if (!this.contentVisible) {`,
    `  paintSolidColorImageMask(opIdx) {\n    this.#applyObjectColors(true, false);\n    if (!this.contentVisible) {`,
    "paintSolidColorImageMask object color"
  );

  // 2. Knockout groups treated as ordinary groups (matches macOS Preview)
  out = replaceOnce(
    out,
    `  beginGroup(opIdx, group) {\n    if (!this.contentVisible) {`,
    `  beginGroup(opIdx, group) {\n    if (group.knockout) group = { ...group, knockout: false };\n    if (!this.contentVisible) {`,
    "knockout group bypass"
  );

  // 3. Fold constant-alpha transparency groups in place
  out = replaceOnce(
    out,
    `this.current.strokeAlpha = value;`,
    `this.current.strokeAlpha = value * this.#groupAlpha;`,
    "setGState strokeAlpha"
  );
  out = replaceOnce(
    out,
    `this.ctx.globalAlpha = this.current.fillAlpha = value;`,
    `this.ctx.globalAlpha = this.current.fillAlpha = value * this.#groupAlpha;`,
    "setGState fillAlpha"
  );
  out = replaceOnce(
    out,
    `          current.fillAlpha = current.strokeAlpha = 1;\n          ctx.globalAlpha = 1;`,
    `          current.fillAlpha = current.strokeAlpha = this.#groupAlpha;\n          ctx.globalAlpha = this.#groupAlpha;`,
    "Type3 char width alpha"
  );
  out = replaceOnce(
    out,
    `    const currentCtx = this.ctx;\n    if ((!group.needsIsolation || !group.isolated && !group.hasSoftMask) && !group.knockout && !group.isGray && this.#knockoutGroupLevel === 0 && currentCtx.globalAlpha === 1 && currentCtx.globalCompositeOperation === "source-over" && !inSMaskMode) {`,
    `    const currentCtx = this.ctx;\n    if ((!group.needsIsolation || !group.isolated && !group.hasSoftMask) && !group.knockout && !group.isGray && this.#knockoutGroupLevel === 0 && currentCtx.globalCompositeOperation === "source-over" && !inSMaskMode) {\n      this.#groupAlphaStack.push(this.#groupAlpha);\n      if (currentCtx.globalAlpha !== 1) {\n        this.#groupAlpha = currentCtx.globalAlpha;\n        this.current.fillAlpha = this.current.strokeAlpha = this.#groupAlpha;\n      }`,
    "beginGroup inline alpha"
  );
  out = replaceOnce(
    out,
    `    this.setGState(opIdx, [["BM", "source-over"], ["ca", 1], ["CA", 1], ["TR", null]]);\n    this.groupStack.push(currentCtx);`,
    `    this.#groupAlphaStack.push(this.#groupAlpha);\n    this.#groupAlpha = 1;\n    this.setGState(opIdx, [["BM", "source-over"], ["ca", 1], ["CA", 1], ["TR", null]]);\n    this.groupStack.push(currentCtx);`,
    "beginGroup offscreen alpha stack push"
  );
  out = replaceOnce(
    out,
    `  endGroup(opIdx, group) {\n    if (!this.contentVisible) {\n      return;\n    }\n    this.groupLevel--;`,
    `  endGroup(opIdx, group) {\n    if (!this.contentVisible) {\n      return;\n    }\n    this.groupLevel--;\n    this.#groupAlpha = this.#groupAlphaStack.pop() ?? 1;`,
    "endGroup alpha stack pop"
  );

  return out;
}

export function createPdfjsPatchPlugin() {
  return {
    name: "sip-pdfjs-patches",
    setup(build) {
      build.onLoad({ filter: /pdfjs-dist[\\/]legacy[\\/]build[\\/]pdf\.mjs$/ }, async (args) => {
        const raw = await fs.promises.readFile(args.path, "utf8");
        const patched = patchPdfjsLegacySource(raw);
        return { contents: patched, loader: "js" };
      });
    },
  };
}
