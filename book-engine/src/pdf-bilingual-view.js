/**
 * [INPUT]: depends on pdf-layout.js extractPdfPageBlocks() and sip-book-engine.js host callbacks
 * [OUTPUT]: exports PdfFourViewController managing Original / Split / Reflow / Translation views, settle-aligned scrolling, bidirectional hover highlight, and per-block translation/formula conversion
 * [POS]: 4-view bilingual PDF reading companion inside book-engine/src/
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { extractPdfPageBlocks } from "./pdf-layout.js";

export class PdfFourViewController {
  constructor(engine, postToHost) {
    this.engine = engine;
    this.postToHost = postToHost;
    this.viewMode = "original"; // "original" | "split" | "reflow" | "translation"
    this.pageBlocks = new Map(); // pageNum -> Block[]
    this.translations = new Map(); // blockId -> string
    this.formulas = new Map(); // blockId -> string (LaTeX)
    this.pendingIds = new Set();
    this.paneEl = null;
    this.scrollSettleTimer = null;
    this.lastAlignedPage = 0;
  }

  reset() {
    this.viewMode = "original";
    this.pageBlocks.clear();
    this.translations.clear();
    this.formulas.clear();
    this.pendingIds.clear();
    clearTimeout(this.scrollSettleTimer);
    this.paneEl?.remove();
    this.paneEl = null;
    const host = document.getElementById("sip-pdf-host");
    if (host) {
      host.classList.remove("sip-pdf-mode-split", "sip-pdf-mode-hidden");
    }
  }

  async setViewMode(mode) {
    const valid = ["original", "split", "reflow", "translation"];
    const next = valid.includes(mode) ? mode : "original";
    if (this.viewMode === next && (next === "original" || this.paneEl)) return;
    this.viewMode = next;

    const pdfHost = document.getElementById("sip-pdf-host");
    const root = document.querySelector(".sip-book-root");
    if (!pdfHost || !root) return;

    pdfHost.classList.toggle("sip-pdf-mode-split", next === "split");
    pdfHost.classList.toggle("sip-pdf-mode-hidden", next === "reflow" || next === "translation");

    if (next === "original") {
      this.paneEl?.remove();
      this.paneEl = null;
      this.clearHoverOverlay();
      return;
    }

    if (!this.paneEl) {
      this.paneEl = document.createElement("div");
      this.paneEl.className = "sip-pdf-bilingual-pane";
      root.appendChild(this.paneEl);
    }
    this.paneEl.classList.toggle("sip-pdf-pane-split", next === "split");
    this.paneEl.classList.toggle("sip-pdf-pane-full", next === "reflow" || next === "translation");

    await this.ensurePagesParsedAround(this.engine.pdfPage);
    this.renderPane();
    this.alignToPage(this.engine.pdfPage, false);
  }

  /** Settle-aligned scroll sync: keep translation pane calm while scrolling original, align once 180ms after scroll settles. */
  onOriginalPageChanged(pageNum) {
    if (this.viewMode === "original") return;
    clearTimeout(this.scrollSettleTimer);
    this.scrollSettleTimer = setTimeout(async () => {
      await this.ensurePagesParsedAround(pageNum);
      this.renderPane();
      this.alignToPage(pageNum, true);
    }, 180);
  }

  async ensurePagesParsedAround(centerPage) {
    if (!this.engine.pdfDoc) return;
    const start = Math.max(1, centerPage - 1);
    const end = Math.min(this.engine.pdfTotalPages, centerPage + 2);
    for (let p = start; p <= end; p++) {
      if (this.pageBlocks.has(p)) continue;
      try {
        const page = await this.engine.pdfDoc.getPage(p);
        const textContent = await this.engine.getCachedPdfTextContent(page, p);
        const blocks = extractPdfPageBlocks(page, p, textContent);
        this.pageBlocks.set(p, blocks);
      } catch {
        this.pageBlocks.set(p, []);
      }
    }
  }

  getTranslatableBlocksForPage(pageNum) {
    const list = this.pageBlocks.get(pageNum) || [];
    return list.filter((b) => b.kind !== "header" && b.kind !== "footer" && b.text.length >= 2);
  }

  requestTranslatePage(pageNum, force = false) {
    const blocks = this.getTranslatableBlocksForPage(pageNum).filter(
      (b) => force || (!this.translations.has(b.id) && !this.pendingIds.has(b.id))
    );
    if (!blocks.length) return;
    for (const b of blocks) this.pendingIds.add(b.id);
    this.renderPane();
    this.postToHost("pdfTranslateBlocks", {
      page: pageNum,
      force,
      blocks: blocks.map((b) => ({ id: b.id, text: b.text, kind: b.kind })),
    });
  }

  requestTranslateSingle(block) {
    if (!block || this.pendingIds.has(block.id)) return;
    this.pendingIds.add(block.id);
    this.renderPane();
    this.postToHost("pdfTranslateBlocks", {
      page: block.page,
      force: true,
      blocks: [{ id: block.id, text: block.text, kind: block.kind }],
    });
  }

  applyTranslations(items) {
    if (!Array.isArray(items)) return;
    for (const item of items) {
      if (!item?.id) continue;
      this.pendingIds.delete(item.id);
      if (typeof item.translation === "string" && item.translation.trim()) {
        this.translations.set(item.id, item.translation.trim());
      }
      if (typeof item.formulaLatex === "string" && item.formulaLatex.trim()) {
        this.formulas.set(item.id, item.formulaLatex.trim());
      }
    }
    if (this.viewMode !== "original") this.renderPane();
  }

  clearHoverOverlay() {
    document.querySelectorAll(".sip-pdf-block-hover-box").forEach((el) => el.remove());
  }

  highlightOriginalBlock(block) {
    this.clearHoverOverlay();
    if (this.viewMode !== "split" || !block?.rect) return;
    const shell = document.querySelector(`.sip-pdf-page-shell[data-pdf-page="${block.page}"]`);
    if (!shell) return;
    const box = document.createElement("div");
    box.className = "sip-pdf-block-hover-box";
    box.style.left = `${block.rect.x * 100}%`;
    box.style.top = `${block.rect.y * 100}%`;
    box.style.width = `${block.rect.width * 100}%`;
    box.style.height = `${block.rect.height * 100}%`;
    shell.appendChild(box);
  }

  alignToPage(pageNum, smooth = true) {
    if (!this.paneEl) return;
    const target = this.paneEl.querySelector(`[data-bilingual-page="${pageNum}"]`);
    if (target) {
      this.lastAlignedPage = pageNum;
      target.scrollIntoView({ behavior: smooth ? "smooth" : "auto", block: "start" });
    }
  }

  renderPane() {
    if (!this.paneEl || this.viewMode === "original") return;
    const prevScroll = this.paneEl.scrollTop;
    const frag = document.createDocumentFragment();

    const curPage = this.engine.pdfPage || 1;
    const parsedPages = Array.from(this.pageBlocks.keys()).sort((a, b) => a - b);

    // Sticky top action bar inside bilingual pane
    const bar = document.createElement("div");
    bar.className = "sip-pdf-bi-toolbar";
    const info = document.createElement("span");
    info.className = "sip-pdf-bi-info";
    const modeName =
      this.viewMode === "split"
        ? "双栏对照"
        : this.viewMode === "reflow"
          ? "双语重排"
          : "纯译文";
    info.textContent = `${modeName} · 第 ${curPage} / ${this.engine.pdfTotalPages} 页`;

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "sip-pdf-bi-btn";
    const curBlocks = this.getTranslatableBlocksForPage(curPage);
    const hasPending = curBlocks.some((b) => this.pendingIds.has(b.id));
    btn.textContent = hasPending ? "翻译中…" : `翻译第 ${curPage} 页`;
    btn.disabled = hasPending;
    btn.addEventListener("click", () => this.requestTranslatePage(curPage, false));

    bar.appendChild(info);
    bar.appendChild(btn);
    frag.appendChild(bar);

    const body = document.createElement("div");
    body.className = "sip-pdf-bi-body";

    for (const p of parsedPages) {
      const blocks = this.getTranslatableBlocksForPage(p);
      const sec = document.createElement("section");
      sec.className = "sip-pdf-bi-page";
      sec.setAttribute("data-bilingual-page", String(p));

      const pageHead = document.createElement("div");
      pageHead.className = "sip-pdf-bi-page-head";
      const pageLabel = document.createElement("span");
      pageLabel.textContent = `第 ${p} 页`;
      const pageBtn = document.createElement("button");
      pageBtn.type = "button";
      pageBtn.className = "sip-pdf-bi-link-btn";
      const pageBusy = blocks.some((b) => this.pendingIds.has(b.id));
      const translatedCount = blocks.filter((b) => this.translations.has(b.id)).length;
      pageBtn.textContent = pageBusy
        ? "翻译中…"
        : translatedCount > 0 && translatedCount >= blocks.length
          ? `已译 ${translatedCount} 段 · 重译`
          : `翻译本页（${blocks.length} 段）`;
      pageBtn.disabled = pageBusy;
      pageBtn.addEventListener("click", () =>
        this.requestTranslatePage(p, translatedCount >= blocks.length)
      );
      pageHead.appendChild(pageLabel);
      pageHead.appendChild(pageBtn);
      sec.appendChild(pageHead);

      if (!blocks.length) {
        const empty = document.createElement("div");
        empty.className = "sip-pdf-bi-empty";
        empty.textContent = "本页无提取正文（可能为纯图/扫描页）";
        sec.appendChild(empty);
      }

      for (const block of blocks) {
        const card = document.createElement("div");
        card.className = `sip-pdf-bi-block sip-pdf-bi-kind-${block.kind}`;
        card.setAttribute("data-block-id", block.id);
        card.addEventListener("mouseenter", () => this.highlightOriginalBlock(block));
        card.addEventListener("mouseleave", () => this.clearHoverOverlay());

        const zh = this.translations.get(block.id);
        const busy = this.pendingIds.has(block.id);

        if (this.viewMode === "reflow") {
          const origEl = document.createElement("div");
          origEl.className = "sip-pdf-bi-orig";
          origEl.textContent = block.text;
          card.appendChild(origEl);
        }

        if (block.kind === "formula") {
          const formulaEl = document.createElement("pre");
          formulaEl.className = "sip-pdf-bi-formula";
          formulaEl.textContent = this.formulas.get(block.id) || block.text;
          card.appendChild(formulaEl);
        }

        const zhEl = document.createElement("div");
        zhEl.className = zh ? "sip-pdf-bi-zh" : "sip-pdf-bi-zh sip-pdf-bi-pending";
        if (zh) {
          zhEl.textContent = zh;
        } else if (busy) {
          zhEl.textContent = "正在翻译此段…";
        } else {
          zhEl.textContent = this.viewMode === "reflow" ? "点击右侧「翻译」获取中文对照" : block.text;
        }
        card.appendChild(zhEl);

        const actions = document.createElement("div");
        actions.className = "sip-pdf-bi-actions";
        const reBtn = document.createElement("button");
        reBtn.type = "button";
        reBtn.className = "sip-pdf-bi-mini-btn";
        reBtn.textContent = busy ? "翻译中…" : zh ? "重译" : "翻译";
        reBtn.disabled = busy;
        reBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          this.requestTranslateSingle(block);
        });
        actions.appendChild(reBtn);
        card.appendChild(actions);

        sec.appendChild(card);
      }

      body.appendChild(sec);
    }

    frag.appendChild(body);
    this.paneEl.replaceChildren(frag);
    this.paneEl.scrollTop = prevScroll;
  }
}
