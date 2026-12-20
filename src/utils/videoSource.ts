/**
 * [INPUT]: 读取文章原文、节目字幕、电子书选文和文章可见文字提取器。
 * [OUTPUT]: 导出三种素材读取器与限长函数。保留原文、来源和配图。
 * [POS]: 伴读栏在提交视频任务前统一收集证据。搜索词单独由用户填写。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { EpisodeDetail, RssArticle } from "../types";
import { extractVisibleArticleText, looksLikeTruncatedExcerpt } from "./articleFulltext";

export interface VideoSource {
  sourceText: string;
  sourceHtml?: string;
  sourceUrl?: string;
}

// 仅超长原文在 IPC 前分段取样。保留首尾和中部，明确告知导演段落不连续。
export function boundVideoSource(raw: string): string {
  const text = raw.trim();
  const samples = 16;
  const size = 15_000;
  if (text.length <= samples * size) return text;
  const chunks: string[] = [];
  for (let i = 0; i < samples; i++) {
    let start = Math.floor((text.length - size) * i / (samples - 1));
    let end = start + size;
    if (/^[\uDC00-\uDFFF]$/.test(text.charAt(start))) start++;
    if (/^[\uD800-\uDBFF]$/.test(text.charAt(end - 1))) end--;
    chunks.push(text.slice(start, end));
  }
  return chunks.join("\n[…原文中段省略…]\n");
}

// 发布包不携带本地文件地址、URL 凭据、查询参数中的访问令牌。
function publicReference(raw?: string | null) {
  const url = raw?.trim().split(/[?#]/, 1)[0];
  if (!url || !/^https?:\/\/[^@/?#\s]+(?:\/[^\s]*)?$/i.test(url)) return undefined;
  if (/^https?:\/\/(?:localhost|127\.|0\.0\.0\.0|\[::1\]|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/i.test(url)) return undefined;
  const watch = raw?.match(/^https?:\/\/(?:www\.)?youtube\.com\/watch\?(?:[^#]*&)?v=([\w-]+)(?:[&#]|$)/i);
  return watch ? url + "?v=" + watch[1] : url;
}

export function articleVideoSource(
  article: Pick<RssArticle, "contentHtml" | "link" | "rewriteBody" | "summary" | "origin">,
  socialBody?: string,
): VideoSource {
  const html = article.contentHtml ?? "";
  const body = socialBody?.trim() || extractVisibleArticleText(html);
  const summary = extractVisibleArticleText(article.summary);
  const rewrite = article.rewriteBody?.trim() || "";
  const fallback = rewrite.length > summary.length ? rewrite : summary;
  const source = !body || (looksLikeTruncatedExcerpt(body) && body.length < fallback.length)
    ? fallback : body;
  return {
    sourceText: boundVideoSource(source),
    sourceHtml: html.slice(0, 1_000_000).replace(/[\uD800-\uDBFF]$/, ""),
    sourceUrl: article.origin === "obsidian" ? undefined : publicReference(article.link),
  };
}

export function mediaVideoSource(detail: Pick<EpisodeDetail, "transcript" | "episode" | "guide" | "deepArticle">): VideoSource {
  const transcript = detail.transcript?.segments
    .map((line) => line.text.trim())
    .filter(Boolean)
    .join("\n");
  return {
    sourceText: boundVideoSource(
      transcript || extractVisibleArticleText(detail.episode.notes) || detail.deepArticle || detail.guide || ""
    ),
    sourceUrl: detail.episode.origin === "local" ? undefined : publicReference(detail.episode.link),
  };
}

export async function bookVideoSource(
  attached: string | undefined, requestChapter: () => Promise<string>
): Promise<VideoSource> {
  const text = attached?.trim() || (await requestChapter()).trim();
  if (!text) throw new Error("当前页没有可读文字，请选中一段正文再生成视频");
  return { sourceText: boundVideoSource(text) };
}
