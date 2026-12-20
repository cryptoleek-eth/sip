/**
 * [INPUT]: depends on RssArticle from ../types
 * [OUTPUT]: exports extractVisibleArticleText, visibleArticleTextLength, isWebArticleEligibleForFulltext, looksLikeTruncatedExcerpt, needsFulltextEnrichment, and shouldAcceptFulltextReplacement
 * [POS]: Pure full-text completeness & enrichment policy shared by appStore auto-hydration and ArticleReader UI prompts across personal RSS, newsletter_pool briefings, and qiaomu feeds
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { RssArticle } from "../types";

const NON_WEB_ORIGINS = new Set(["social", "x_bookmark", "obsidian"]);

const TRUNCATION_TAIL_RE =
  /(?:\.{3}|…|\[\.{3}\]|\[…\]|\bread\s+more\b|\bcontinue\s+reading\b|\bfull\s+story\b|\bview\s+full\s+article\b|阅读原文|查看全文|展开全文|继续阅读)\s*[→»›>]*\s*$/i;

/**
 * Strips script/style blocks and HTML tags, decodes common entities, and collapses whitespace
 * so completeness checks measure actual readable text rather than raw `<img>` / HTML byte length.
 */
export function extractVisibleArticleText(html?: string | null): string {
  if (!html) return "";
  const cleaned = html
    .replace(/<(script|style|noscript)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned;
}

export function visibleArticleTextLength(html?: string | null): number {
  return extractVisibleArticleText(html).length;
}

/**
 * Returns true when an article is a regular web/RSS article whose source URL can be
 * extracted by the 3-layer readability engine (personal RSS, daily briefing newsletter_pool,
 * and qiaomu featured feeds). Excludes social posts, X bookmarks, and local Obsidian notes.
 */
export function isWebArticleEligibleForFulltext(
  article: RssArticle | null | undefined
): boolean {
  if (!article) return false;
  if (NON_WEB_ORIGINS.has(article.origin)) return false;
  const link = (article.link || "").trim();
  if (!/^https?:\/\//i.test(link)) return false;
  return true;
}

export function looksLikeTruncatedExcerpt(visibleText: string): boolean {
  const trimmed = visibleText.trim();
  if (!trimmed) return true;
  return TRUNCATION_TAIL_RE.test(trimmed);
}

/**
 * Determines whether an article's `contentHtml` appears incomplete (empty, image-only,
 * tiny excerpt, or truncated RSS teaser) and should trigger automatic full-text hydration.
 *
 * Notice we intentionally check visible text length (not `contentHtml.length`) so image-only
 * RSS `<content:encoded>` payloads like `<p><img src="...long-url..." /></p>` are detected
 * even when their raw HTML exceeds 260 characters.
 */
export function needsFulltextEnrichment(
  article: RssArticle | null | undefined
): boolean {
  if (!isWebArticleEligibleForFulltext(article)) return false;
  const art = article!;
  // If a curated rewrite or translation already exists, don't force background fulltext fetch
  // until the user explicitly switches to original or requests manual extraction.
  const visible = extractVisibleArticleText(art.contentHtml);
  const len = visible.length;
  if (len < 240) return true;
  if (len < 560 && looksLikeTruncatedExcerpt(visible)) return true;
  return false;
}

/**
 * Guards against replacing an existing article body with a weaker/paywalled extraction.
 */
export function shouldAcceptFulltextReplacement(
  currentHtml: string | null | undefined,
  fetchedHtml: string | null | undefined,
  force = false
): boolean {
  const fetchedLen = visibleArticleTextLength(fetchedHtml);
  if (fetchedLen < 20) return false;
  if (force) return true;
  const currentLen = visibleArticleTextLength(currentHtml);
  if (currentLen < 20) return true;
  return fetchedLen > currentLen + 15;
}
