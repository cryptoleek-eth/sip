/**
 * [INPUT]: depends on sipApi from ../api/client, RssArticle/ChatMessage/SipSettings from ../types, articleFulltext policy (needsFulltextEnrichment, shouldAcceptFulltextReplacement), and bilingual helpers (extractTranslatableBlocks, isPredominantlyForeignArticle)
 * [OUTPUT]: exports speculative article prefetch cache (getPrefetchedArticle, setPrefetchedArticle, getPrefetchedBilingual, mergePrefetchedBilingual, scheduleNextArticlesPrefetch, cancelScheduledPrefetch, clearPrefetchCache)
 * [POS]: 预取后两篇正文和首屏译文。预取只填缓存，已读由打开文章的操作写入。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { sipApi } from "../api/client";
import type { ChatTurn, RssArticle, SipSettings } from "../types";
import {
  needsFulltextEnrichment,
  shouldAcceptFulltextReplacement,
} from "./articleFulltext";
import {
  extractTranslatableBlocks,
  isPredominantlyForeignArticle,
} from "./bilingual";

export interface PrefetchedArticleEntry {
  article: RssArticle;
  chat: ChatTurn[];
  fetchedAt: number;
}

const MAX_CACHE_ITEMS = 24;
const PREFETCH_DELAY_MS = 800;
const PREFETCH_LOOKAHEAD = 2;
const FIRST_SCREEN_PARAGRAPHS = 10;
const CACHE_TTL_MS = 10 * 60 * 1000;

const articleCache = new Map<string, PrefetchedArticleEntry>();
const bilingualCache = new Map<string, Record<string, string>>();
const inFlightArticleIds = new Set<string>();
const inFlightBilingualIds = new Set<string>();

let prefetchTimer: ReturnType<typeof setTimeout> | null = null;
let prefetchEpoch = 0;

function trimMap<T>(map: Map<string, T>) {
  while (map.size > MAX_CACHE_ITEMS) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    map.delete(oldestKey);
  }
}

export function getPrefetchedArticle(id: string): PrefetchedArticleEntry | null {
  const hit = articleCache.get(id);
  if (!hit) return null;
  if (Date.now() - hit.fetchedAt > CACHE_TTL_MS) {
    articleCache.delete(id);
    return null;
  }
  // Refresh LRU recency
  articleCache.delete(id);
  articleCache.set(id, hit);
  return hit;
}

export function setPrefetchedArticle(article: RssArticle, chat: ChatTurn[]) {
  articleCache.delete(article.id);
  articleCache.set(article.id, {
    article,
    chat,
    fetchedAt: Date.now(),
  });
  trimMap(articleCache);
}

export function patchPrefetchedArticleHtml(articleId: string, contentHtml: string) {
  const hit = articleCache.get(articleId);
  if (!hit) return;
  articleCache.set(articleId, {
    ...hit,
    article: { ...hit.article, contentHtml },
    fetchedAt: Date.now(),
  });
}

export function getPrefetchedBilingual(articleId: string): Record<string, string> | null {
  const hit = bilingualCache.get(articleId);
  if (!hit) return null;
  bilingualCache.delete(articleId);
  bilingualCache.set(articleId, hit);
  return { ...hit };
}

export function mergePrefetchedBilingual(
  articleId: string,
  entries: Record<string, string>
) {
  if (!articleId || !entries || Object.keys(entries).length === 0) return;
  const prev = bilingualCache.get(articleId) ?? {};
  const merged = { ...prev, ...entries };
  bilingualCache.delete(articleId);
  bilingualCache.set(articleId, merged);
  trimMap(bilingualCache);
}

export function cancelScheduledPrefetch() {
  prefetchEpoch += 1;
  if (prefetchTimer) {
    clearTimeout(prefetchTimer);
    prefetchTimer = null;
  }
}

export function clearPrefetchCache() {
  cancelScheduledPrefetch();
  articleCache.clear();
  bilingualCache.clear();
  inFlightArticleIds.clear();
  inFlightBilingualIds.clear();
}

export interface SchedulePrefetchOptions {
  currentId: string;
  list: RssArticle[];
  settings: SipSettings;
  attemptedFulltextIds?: Set<string>;
  onFulltextPatched?: (articleId: string, contentHtml: string) => void;
}

/**
 * After the user settles on an article for 800ms, silently warms the next 2 articles in the list:
 * 1) Full SQLite article payload + chat history;
 * 2) 3-layer readability fulltext extraction if the body is truncated/image-only;
 * 3) First-screen (up to 10 paragraphs) bilingual translation when bilingual mode is enabled.
 */
export function scheduleNextArticlesPrefetch(opts: SchedulePrefetchOptions) {
  cancelScheduledPrefetch();
  if (opts.settings.prefetchEnabled === false) return;
  const idx = opts.list.findIndex((a) => a.id === opts.currentId);
  if (idx < 0) return;

  const candidates = opts.list
    .slice(idx + 1, idx + 1 + PREFETCH_LOOKAHEAD)
    .filter((a) => Boolean(a?.id));
  if (candidates.length === 0) return;

  const epoch = prefetchEpoch;
  const wantBilingual =
    (opts.settings.bilingualDefaultMode ??
      (opts.settings.autoBilingual === false ? "orig" : "bilingual")) !== "orig";

  prefetchTimer = setTimeout(() => {
    prefetchTimer = null;
    void runSequentialPrefetch(epoch, candidates, wantBilingual, opts);
  }, PREFETCH_DELAY_MS);
}

async function runSequentialPrefetch(
  epoch: number,
  candidates: RssArticle[],
  wantBilingual: boolean,
  opts: SchedulePrefetchOptions
) {
  for (const stub of candidates) {
    if (epoch !== prefetchEpoch) return;
    const id = stub.id;
    let fullArticle: RssArticle | null = getPrefetchedArticle(id)?.article ?? null;

    // 1. Warm article record + chat from local SQLite
    if (!fullArticle && !inFlightArticleIds.has(id)) {
      inFlightArticleIds.add(id);
      try {
        const res = await sipApi.getArticle(id, { markRead: false });
        if (epoch !== prefetchEpoch) return;
        fullArticle = res.article;
        setPrefetchedArticle(res.article, Array.isArray(res.chat) ? res.chat : []);
      } catch {
        continue;
      } finally {
        inFlightArticleIds.delete(id);
      }
    }

    if (!fullArticle || epoch !== prefetchEpoch) continue;

    // 2. Warm fulltext extraction for truncated/image-only web articles
    if (
      !fullArticle.rewriteBody &&
      !fullArticle.translationMd &&
      needsFulltextEnrichment(fullArticle) &&
      !opts.attemptedFulltextIds?.has(id)
    ) {
      opts.attemptedFulltextIds?.add(id);
      try {
        const res = await sipApi.fetchArticleFulltext(fullArticle.link, id);
        if (epoch !== prefetchEpoch) return;
        const fetchedHtml = res?.contentHtml?.trim() || "";
        if (shouldAcceptFulltextReplacement(fullArticle.contentHtml, fetchedHtml, false)) {
          fullArticle = { ...fullArticle, contentHtml: fetchedHtml };
          patchPrefetchedArticleHtml(id, fetchedHtml);
          opts.onFulltextPatched?.(id, fetchedHtml);
        }
      } catch {
        // Silent background failure — user can still manually extract when opened
      }
    }

    if (epoch !== prefetchEpoch) return;

    // 3. Warm first-screen bilingual paragraphs (up to 10 blocks) for foreign articles
    if (
      wantBilingual &&
      !fullArticle.rewriteBody &&
      !fullArticle.translationMd &&
      !inFlightBilingualIds.has(id)
    ) {
      const rawHtml = fullArticle.contentHtml || fullArticle.summary || "";
      if (rawHtml && isPredominantlyForeignArticle(rawHtml, fullArticle.title)) {
        const { translatableTexts } = extractTranslatableBlocks(rawHtml);
        const existing = bilingualCache.get(id) ?? {};
        const firstScreenMissing = translatableTexts
          .slice(0, FIRST_SCREEN_PARAGRAPHS)
          .filter((t) => !existing[t]);
        if (firstScreenMissing.length > 0) {
          inFlightBilingualIds.add(id);
          try {
            const trRes = await sipApi.translateBilingualParagraphs(firstScreenMissing, {
              force: false,
              title: fullArticle.titleZh || fullArticle.title,
              author: fullArticle.sourceName,
            });
            if (epoch !== prefetchEpoch) return;
            const trs = trRes?.translations ?? [];
            const nextMap: Record<string, string> = {};
            firstScreenMissing.forEach((orig, i) => {
              const zh = trs[i]?.trim();
              if (zh) nextMap[orig] = zh;
            });
            mergePrefetchedBilingual(id, nextMap);
          } catch {
            // Silent background failure
          } finally {
            inFlightBilingualIds.delete(id);
          }
        }
      }
    }
  }
}
