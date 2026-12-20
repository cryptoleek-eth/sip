/**
 * [INPUT]: none (pure string formatting and guided memory preset/parser utility)
 * [OUTPUT]: exports DEFAULT_AI_MEMORY_TEMPLATE, formatAiMemoryPrefix, scoreTextByMemory, guided memory presets, parseMemoryToGuidedDraft, and buildLocalMemoryMarkdown
 * [POS]: Cycle-free Markdown memory formatter and guided-mode converter shared by appStore, aiMemory store, and AiMemoryDialog
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

export interface AiMemoryPresetOption {
  id: string;
  label: string;
  rule: string;
  keywords: string[];
}

export interface GuidedAiMemoryDraft {
  topics: string[];
  avoidTopics: string[];
  replyStyleIds: string[];
  languagePrefIds: string[];
  extraNote: string;
}

export const AI_MEMORY_TOPIC_PRESETS: readonly string[] = [
  "AI 产品与工程",
  "独立开发与出海",
  "软件架构与系统设计",
  "商业本质与战略",
  "认知心理学与决策",
  "产品设计与审美",
  "开源生态与工具",
  "科技史与人物传记",
  "投资与宏观经济",
  "英语精读与写作",
  "科学前沿",
  "人文社科与哲学",
];

export const AI_MEMORY_AVOID_PRESETS: readonly string[] = [
  "标题党与情绪宣泄",
  "纯营销软文",
  "低信息密度水文",
  "过度金融投机与喊单",
  "无依据的焦虑贩卖",
];

export const AI_MEMORY_STYLE_PRESETS: readonly AiMemoryPresetOption[] = [
  {
    id: "conclusion-first",
    label: "先给结论 + 反例",
    rule: "直接讲结论，先给核心洞察，再展开依据与反例",
    keywords: ["先给结论", "直接讲结论", "核心洞察", "反例"],
  },
  {
    id: "source-grounded",
    label: "结合原文溯源",
    rule: "少用空洞套话，尽量结合原文具体段落或时间戳说明",
    keywords: ["原文", "时间戳", "段落", "溯源", "空洞套话"],
  },
  {
    id: "plain-analogy",
    label: "通俗类比拆解",
    rule: "遇到复杂概念用生活类比讲透，不堆砌黑话",
    keywords: ["类比", "通俗", "讲透", "黑话"],
  },
  {
    id: "socratic",
    label: "苏格拉底式追问",
    rule: "回答结尾给 1–2 个能启发独立思考的延伸追问",
    keywords: ["苏格拉底", "追问", "延伸思考"],
  },
  {
    id: "concise-bullets",
    label: "极简要点速览",
    rule: "结构化分点表达，控制篇幅，不重复铺垫",
    keywords: ["分点", "极简", "控制篇幅", "精炼"],
  },
  {
    id: "critical-lens",
    label: "批判性审视",
    rule: "主动指出作者的隐含前提、盲区或可能的反驳视角",
    keywords: ["批判", "隐含前提", "盲区", "反驳"],
  },
];

export const AI_MEMORY_LANGUAGE_PRESETS: readonly AiMemoryPresetOption[] = [
  {
    id: "keep-tech-terms",
    label: "保留英文技术原词",
    rule: "保留常见技术术语英文原词（如 Agent、RAG、Eval、Latency）",
    keywords: ["保留", "英文原词", "技术术语", "Agent"],
  },
  {
    id: "idiomatic-zh",
    label: "长难句附地道意译",
    rule: "解释英文长难句时附带自然中文意译与地道用法",
    keywords: ["长难句", "地道", "意译"],
  },
  {
    id: "bilingual-compare",
    label: "重要观点双语对照",
    rule: "关键论断与金句优先保留英文原句并附精炼中文对照",
    keywords: ["双语对照", "英文原句", "对照"],
  },
  {
    id: "vocab-examples",
    label: "生词附语境例句",
    rule: "解释生词时补充 1 句贴合当下语境的地道例句与常见搭配",
    keywords: ["生词", "例句", "搭配"],
  },
];

export const DEFAULT_AI_MEMORY_TEMPLATE = `# 我的阅读与伴读记忆（MEMORY.md）
<!-- 同时驱动「为你推荐」「随机漫步」偏好加权，以及 AI 伴读追问风格 -->

## 关注领域
- AI 产品与工程实践、独立开发、认知与商业本质

## 不想看 / 降权方向
- 标题党情绪宣泄、纯营销软文、低信息密度水文

## 伴读与回答风格
- 直接讲结论，先给核心洞察，再展开依据与反例
- 少用空洞套话，尽量结合原文具体段落或时间戳说明

## 翻译与生词偏好
- 保留常见技术术语英文原词（如 Agent、RAG、Eval、Latency）
- 解释英文长难句时附带自然中文意译与地道用法
`;

/**
 * Formats non-empty user Markdown memory into a concise context block for AI companion prompts.
 */
export function formatAiMemoryPrefix(rawMemory?: string | null): string {
  const clean = (rawMemory ?? "").trim();
  if (!clean) return "";
  return `[用户阅读记忆 MEMORY.md]\n${clean}\n[以上为长期偏好，回答时自然遵循，无需复述]\n\n`;
}

function extractMemoryTokens(text: string): string[] {
  const out = new Set<string>();
  const latin = text.toLowerCase().match(/[a-z][a-z0-9_-]{1,}/g) ?? [];
  for (const w of latin) out.add(w);
  const cjkRuns = text.match(/[\u4e00-\u9fff]{2,}/g) ?? [];
  for (const run of cjkRuns) {
    for (let i = 0; i < run.length - 1; i++) {
      out.add(run.slice(i, i + 2));
    }
  }
  return [...out];
}

/**
 * Scores a candidate text against user MEMORY.md positive/negative preference sections.
 * Returns positive value for matching interests, negative for avoided topics, 0 when neutral/empty.
 */
export function scoreTextByMemory(text: string, rawMemory?: string | null): number {
  const md = (rawMemory ?? "").trim();
  if (!md || !text.trim()) return 0;
  const posLines: string[] = [];
  const negLines: string[] = [];
  let inNeg = false;
  let inStyle = false;
  for (const raw of md.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("<!--")) continue;
    if (line.startsWith("#")) {
      const lower = line.toLowerCase();
      inNeg = /不想看|降权|排除|屏蔽|避开|avoid|exclude|mute/.test(lower);
      inStyle = !inNeg && /伴读|回答风格|翻译|生词/.test(lower);
      continue;
    }
    if (inStyle) continue;
    if (inNeg) negLines.push(line);
    else posLines.push(line);
  }
  const haystack = text.toLowerCase();
  let score = 0;
  for (const tok of extractMemoryTokens(posLines.join(" "))) {
    if (haystack.includes(tok)) score += 1;
  }
  for (const tok of extractMemoryTokens(negLines.join(" "))) {
    if (haystack.includes(tok)) score -= 2;
  }
  return score;
}

function splitListTokens(lines: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of lines) {
    const stripped = raw.replace(/^[-*•\d.)\s]+/, "").trim();
    if (!stripped) continue;
    const parts = stripped
      .split(/[、,，/；;|]+/)
      .map((p) => p.trim())
      .filter((p) => p.length > 0 && p.length <= 28);
    for (const part of parts) {
      const key = part.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        out.push(part);
      }
    }
  }
  return out;
}

/**
 * Best-effort reverse parser: seeds guided-mode chips from an existing MEMORY.md
 * so users who already edited Markdown see their preferences reflected immediately.
 */
export function parseMemoryToGuidedDraft(rawMemory?: string | null): GuidedAiMemoryDraft {
  const md = (rawMemory ?? "").trim();
  if (!md) {
    return {
      topics: [],
      avoidTopics: [],
      replyStyleIds: ["conclusion-first", "source-grounded"],
      languagePrefIds: ["keep-tech-terms"],
      extraNote: "",
    };
  }

  const posLines: string[] = [];
  const negLines: string[] = [];
  const styleLines: string[] = [];
  const langLines: string[] = [];
  let section: "pos" | "neg" | "style" | "lang" = "pos";

  for (const raw of md.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("<!--")) continue;
    if (line.startsWith("#")) {
      const lower = line.toLowerCase();
      if (/不想看|降权|排除|屏蔽|避开|avoid|exclude|mute/.test(lower)) {
        section = "neg";
      } else if (/翻译|生词|语言|术语|vocab|translat/.test(lower)) {
        section = "lang";
      } else if (/伴读|回答风格|风格|口吻|style|tone/.test(lower)) {
        section = "style";
      } else if (/关注|领域|兴趣|话题|topic|interest/.test(lower)) {
        section = "pos";
      }
      continue;
    }
    if (section === "neg") negLines.push(line);
    else if (section === "style") styleLines.push(line);
    else if (section === "lang") langLines.push(line);
    else posLines.push(line);
  }

  const styleBlob = styleLines.join(" ").toLowerCase();
  const langBlob = langLines.join(" ").toLowerCase();

  const replyStyleIds = AI_MEMORY_STYLE_PRESETS.filter((opt) =>
    opt.keywords.some((kw) => styleBlob.includes(kw.toLowerCase())),
  ).map((opt) => opt.id);

  const languagePrefIds = AI_MEMORY_LANGUAGE_PRESETS.filter((opt) =>
    opt.keywords.some((kw) => langBlob.includes(kw.toLowerCase())),
  ).map((opt) => opt.id);

  return {
    topics: splitListTokens(posLines).slice(0, 12),
    avoidTopics: splitListTokens(negLines).slice(0, 8),
    replyStyleIds,
    languagePrefIds,
    extraNote: "",
  };
}

export function resolveGuidedStyleRules(ids: string[]): string[] {
  return AI_MEMORY_STYLE_PRESETS.filter((o) => ids.includes(o.id)).map((o) => o.rule);
}

export function resolveGuidedLanguageRules(ids: string[]): string[] {
  return AI_MEMORY_LANGUAGE_PRESETS.filter((o) => ids.includes(o.id)).map((o) => o.rule);
}

/**
 * Deterministic local builder producing a clean, recommender-compatible MEMORY.md
 * from guided selections (used for instant save or keyless fallback).
 */
export function buildLocalMemoryMarkdown(draft: GuidedAiMemoryDraft): string {
  const topics = draft.topics.map((s) => s.trim()).filter(Boolean);
  const avoid = draft.avoidTopics.map((s) => s.trim()).filter(Boolean);
  const styles = resolveGuidedStyleRules(draft.replyStyleIds);
  const langs = resolveGuidedLanguageRules(draft.languagePrefIds);
  const extra = draft.extraNote.trim();

  if (
    topics.length === 0 &&
    avoid.length === 0 &&
    styles.length === 0 &&
    langs.length === 0 &&
    !extra
  ) {
    return "";
  }

  const lines: string[] = [
    "# 我的阅读与伴读记忆（MEMORY.md）",
    "<!-- 同时驱动「为你推荐」「随机漫步」偏好加权，以及 AI 伴读追问风格 -->",
    "",
  ];

  lines.push("## 关注领域");
  if (topics.length > 0) {
    lines.push(`- ${topics.join("、")}`);
  } else {
    lines.push("- 暂未限定细分领域，优先高质量深度内容");
  }
  lines.push("");

  if (avoid.length > 0) {
    lines.push("## 不想看 / 降权方向");
    lines.push(`- ${avoid.join("、")}`);
    lines.push("");
  }

  lines.push("## 伴读与回答风格");
  if (styles.length > 0) {
    for (const r of styles) lines.push(`- ${r}`);
  } else {
    lines.push("- 直接讲结论，先给核心洞察，再展开依据与反例");
  }
  if (extra) {
    lines.push(`- 补充要求：${extra}`);
  }
  lines.push("");

  if (langs.length > 0) {
    lines.push("## 翻译与生词偏好");
    for (const r of langs) lines.push(`- ${r}`);
    lines.push("");
  }

  return `${lines.join("\n").trim()}\n`;
}
