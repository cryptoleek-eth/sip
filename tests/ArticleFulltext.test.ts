/**
 * [INPUT]: depends on expect, test from "nsh/test", RssArticle from ../src/types, and full-text helpers from ../src/utils/articleFulltext
 * [OUTPUT]: verifies visible-text measurement on image-only RSS payloads, origin eligibility across personal/newsletter_pool/qiaomu, truncation detection, and non-degrading replacement guards
 * [POS]: Automated regression suite for Sip's universal RSS & daily briefing full-text enrichment logic
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "nsh/test";
import type { RssArticle } from "../src/types";
import {
  isWebArticleEligibleForFulltext,
  looksLikeTruncatedExcerpt,
  needsFulltextEnrichment,
  shouldAcceptFulltextReplacement,
  visibleArticleTextLength,
} from "../src/utils/articleFulltext";

function makeArticle(overrides: Partial<RssArticle> = {}): RssArticle {
  return {
    id: "local:test-1",
    sourceId: "nl:abduzeedo",
    sourceName: "Abduzeedo",
    origin: "newsletter_pool",
    title: "Duo Kitchen: Playful Packaging Design by Aupe Design",
    summary: "Aupe Design gives Duo Kitchen packaging a bold wraparound wordmark...",
    link: "https://abduzeedo.com/duo-kitchen-playful-packaging-design-aupe-design/",
    publishedTs: 1797534081000,
    contentHtml: "",
    isRead: false,
    isBookmarked: false,
    hasRewrite: false,
    hasTranslation: false,
    ...overrides,
  };
}

test("detects image-only RSS content even when raw HTML length exceeds 260 bytes", () => {
  const imageOnlyHtml =
    '<figure class="hero-media"><a href="https://abduzeedo.com/duo-kitchen-playful-packaging-design-aupe-design/"><img src="https://cms.abduzeedo.com/sites/default/files/originals/hero_duo-kitchen-packaging-world.jpg" alt="Duo Kitchen: Playful Packaging Design by Aupe Design" width="1400" height="1400" /></a></figure>';
  expect(imageOnlyHtml.length).toBeGreaterThan(260);
  expect(visibleArticleTextLength(imageOnlyHtml)).toBe(0);

  const art = makeArticle({ origin: "newsletter_pool", contentHtml: imageOnlyHtml });
  expect(isWebArticleEligibleForFulltext(art)).toBe(true);
  expect(needsFulltextEnrichment(art)).toBe(true);
});

test("covers personal, newsletter_pool, and qiaomu while excluding social/x_bookmark/obsidian", () => {
  const shortHtml = "<p>Short teaser.</p>";
  expect(needsFulltextEnrichment(makeArticle({ origin: "personal", contentHtml: shortHtml }))).toBe(true);
  expect(needsFulltextEnrichment(makeArticle({ origin: "newsletter_pool", contentHtml: shortHtml }))).toBe(true);
  expect(needsFulltextEnrichment(makeArticle({ origin: "qiaomu", contentHtml: shortHtml }))).toBe(true);

  expect(isWebArticleEligibleForFulltext(makeArticle({ origin: "social", contentHtml: shortHtml }))).toBe(false);
  expect(isWebArticleEligibleForFulltext(makeArticle({ origin: "x_bookmark", contentHtml: shortHtml }))).toBe(false);
  expect(isWebArticleEligibleForFulltext(makeArticle({ origin: "obsidian", contentHtml: shortHtml }))).toBe(false);
});

test("detects truncated mid-length excerpts ending with ellipsis or read-more cues", () => {
  const truncated =
    "<p>Convenience food rarely invites a second look once it leaves the freezer aisle. Brazilian studio Aupe Design took that assumption head-on for Duo Kitchen with a wraparound rounded wordmark, bright colorways, and hand-drawn characters across every sleeve. Read more →</p>";
  expect(visibleArticleTextLength(truncated)).toBeGreaterThan(240);
  expect(looksLikeTruncatedExcerpt("Some excerpt ending in...")).toBe(true);
  expect(looksLikeTruncatedExcerpt("点击查看全文")).toBe(true);
  expect(needsFulltextEnrichment(makeArticle({ contentHtml: truncated }))).toBe(true);

  const fullArticle = `<p>${"Long editorial paragraph with complete design critique and details. ".repeat(12)}</p>`;
  expect(needsFulltextEnrichment(makeArticle({ contentHtml: fullArticle }))).toBe(false);
});

test("shouldAcceptFulltextReplacement protects existing rich content against weak extractions", () => {
  const imageOnly = '<p><img src="https://example.com/hero.jpg" /></p>';
  const richExtracted =
    "<p>Convenience food rarely invites a second look once it leaves the freezer aisle. Brazilian studio Aupe Design took that assumption head-on for Duo Kitchen.</p>";
  expect(shouldAcceptFulltextReplacement(imageOnly, richExtracted)).toBe(true);
  expect(shouldAcceptFulltextReplacement(richExtracted, "<p>Access denied</p>")).toBe(false);
  expect(shouldAcceptFulltextReplacement(richExtracted, "<p>Shorter text that is still over 40 characters long.</p>")).toBe(false);
  expect(shouldAcceptFulltextReplacement(richExtracted, "<p>Shorter text that is still over 40 characters long.</p>", true)).toBe(true);
});
