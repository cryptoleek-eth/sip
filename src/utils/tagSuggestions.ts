/**
 * [INPUT]: Pure functions operating on article metadata and user label arrays (zero external dependencies)
 * [OUTPUT]: exports isDocNoteHighlight, suggestArticleTags, filterExistingTags, and hasExactTagMatch
 * [POS]: Helper powering Readwise/Matter-style lazy tag picker and unified DocNote projection inside ArticleReader & HighlightsView
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

export interface TagSuggestArticleInput {
  title?: string;
  titleZh?: string | null;
  sourceName?: string;
  summary?: string;
  contentHtml?: string | null;
  labels?: string[];
}

const CURATED_TOPICS: ReadonlyArray<{ tag: string; keywords: readonly string[] }> = [
  { tag: "AI", keywords: ["openai", "anthropic", "claude", "gemini", "gpt", "llm", "agent", "人工智能", "智能体", "ai"] },
  { tag: "大模型", keywords: ["llm", "foundation model", "大模型", "语言模型", "kimi", "deepseek", "qwen", "llama", "推理模型"] },
  { tag: "芯片", keywords: ["chip", "gpu", "cuda", "kernel", "算子", "芯片", "英伟达", "nvidia", "etched", "tpu", "roofline", "算力"] },
  { tag: "产品", keywords: ["product", "roadmap", "pmf", "retention", "产品经理", "产品设计", "留存", "增长", "商业化"] },
  { tag: "设计", keywords: ["design", "ux", "ui", "typography", "interface", "设计", "交互", "排版", "体验", "审美"] },
  { tag: "编程", keywords: ["code", "coding", "rust", "typescript", "python", "compiler", "编程", "代码", "架构", "开发", "工程"] },
  { tag: "开源", keywords: ["open source", "open-source", "github", "mit license", "apache", "开源"] },
  { tag: "创业", keywords: ["startup", "founder", "seed", "yc", "创业", "创始人", "独立开发", "出海"] },
  { tag: "商业", keywords: ["revenue", "pricing", "market", "business", "商业", "盈利", "定价", "竞争", "市场"] },
  { tag: "效率", keywords: ["productivity", "workflow", "automation", "habit", "效率", "工作流", "自动化", "工具"] },
  { tag: "写作", keywords: ["writing", "essay", "newsletter", "blog", "写作", "表达", "文章", "博客"] },
  { tag: "播客", keywords: ["podcast", "episode", "interview", "播客", "访谈", "对话"] },
  { tag: "阅读", keywords: ["reading", "book", "highlight", "阅读", "读书", "笔记", "书单"] },
  { tag: "科学", keywords: ["paper", "research", "study", "science", "physics", "论文", "研究", "实验", "科学"] },
  { tag: "投资", keywords: ["invest", "valuation", "capital", "fund", "投资", "估值", "融资", "资本"] },
];

export function isDocNoteHighlight(h: {
  id?: string;
  anchorJson?: string;
  quoteOrig?: string;
  quoteZh?: string;
}): boolean {
  if (h.id?.startsWith("docnote:")) return true;
  if (h.anchorJson && h.anchorJson.includes('"doc_note"')) return true;
  return false;
}

function stripHtmlFast(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function matchesKeyword(haystackLower: string, keyword: string): boolean {
  const kw = keyword.toLowerCase();
  if (!kw) return false;
  if (/^[a-z0-9_-]{1,3}$/i.test(kw)) {
    const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, "i").test(haystackLower);
  }
  return haystackLower.includes(kw);
}

/**
 * Returns up to `max` smart tag suggestions for an article.
 * Strictly prioritizes existing user labels (already frequency-sorted from Rust)
 * before falling back to a tiny curated bilingual topic dictionary.
 */
export function suggestArticleTags(
  article: TagSuggestArticleInput,
  existingLabels: string[],
  max = 3
): string[] {
  const attachedSet = new Set(
    (article.labels ?? []).map((t) => t.trim().replace(/^#/, "").toLowerCase()).filter(Boolean)
  );
  const titleHay = `${article.titleZh ?? ""} ${article.title ?? ""} ${article.sourceName ?? ""} ${article.summary ?? ""}`.toLowerCase();
  const bodySnippet = article.contentHtml ? stripHtmlFast(article.contentHtml).slice(0, 1500).toLowerCase() : "";
  const fullHay = `${titleHay} ${bodySnippet}`;

  const picked: string[] = [];
  const pickedLower = new Set<string>();

  const pushUnique = (raw: string) => {
    const clean = raw.trim().replace(/^#/, "");
    const low = clean.toLowerCase();
    if (!clean || attachedSet.has(low) || pickedLower.has(low)) return false;
    picked.push(clean);
    pickedLower.add(low);
    return true;
  };

  // Pass 1: Match existing frequency-sorted labels against article text
  for (const label of existingLabels) {
    if (picked.length >= max) break;
    const clean = label.trim().replace(/^#/, "");
    if (!clean || clean.length < 2) continue;
    if (matchesKeyword(fullHay, clean)) {
      pushUnique(clean);
    }
  }

  // Pass 2: Fallback to curated bilingual topic dictionary (preferring matching casing from existingLabels)
  if (picked.length < max) {
    const existingByLower = new Map<string, string>();
    for (const label of existingLabels) {
      const clean = label.trim().replace(/^#/, "");
      if (clean && !existingByLower.has(clean.toLowerCase())) {
        existingByLower.set(clean.toLowerCase(), clean);
      }
    }
    for (const entry of CURATED_TOPICS) {
      if (picked.length >= max) break;
      if (entry.keywords.some((kw) => matchesKeyword(titleHay, kw))) {
        const canonical = existingByLower.get(entry.tag.toLowerCase()) ?? entry.tag;
        pushUnique(canonical);
      }
    }
  }

  return picked;
}

export function filterExistingTags(
  existingLabels: string[],
  attached: string[],
  query: string,
  limit = 16
): string[] {
  const q = query.trim().replace(/^#/, "").toLowerCase();
  const attachedSet = new Set(attached.map((t) => t.trim().replace(/^#/, "").toLowerCase()));
  const out: string[] = [];
  const seen = new Set<string>();
  for (const label of existingLabels) {
    const clean = label.trim().replace(/^#/, "");
    const low = clean.toLowerCase();
    if (!clean || seen.has(low)) continue;
    if (q && !low.includes(q)) continue;
    // When searching, show even attached tags so users can see/toggle them;
    // otherwise keep picker clean with unattached frequent tags first.
    if (!q && attachedSet.has(low)) continue;
    seen.add(low);
    out.push(clean);
    if (out.length >= limit) break;
  }
  return out;
}

export function hasExactTagMatch(existingLabels: string[], attached: string[], query: string): boolean {
  const q = query.trim().replace(/^#/, "").toLowerCase();
  if (!q) return true;
  if (attached.some((t) => t.trim().replace(/^#/, "").toLowerCase() === q)) return true;
  return existingLabels.some((t) => t.trim().replace(/^#/, "").toLowerCase() === q);
}
