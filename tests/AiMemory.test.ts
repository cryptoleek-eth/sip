/**
 * [INPUT]: depends on expect, test from "nsh/test" and aiMemoryPrompt helpers from ../src/utils/aiMemoryPrompt
 * [OUTPUT]: verifies guided AI reading memory reverse parsing, deterministic local MEMORY.md generation, and recommender positive/negative scoring compatibility
 * [POS]: Automated regression suite for Sip's dual-mode AI Reading Memory (Guided + Markdown)
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "nsh/test";
import {
  buildLocalMemoryMarkdown,
  DEFAULT_AI_MEMORY_TEMPLATE,
  parseMemoryToGuidedDraft,
  scoreTextByMemory,
} from "../src/utils/aiMemoryPrompt";

test("parseMemoryToGuidedDraft extracts topics, avoid list, and matching style/language presets", () => {
  const parsed = parseMemoryToGuidedDraft(DEFAULT_AI_MEMORY_TEMPLATE);
  expect(parsed.topics).toContain("AI 产品与工程实践");
  expect(parsed.topics).toContain("独立开发");
  expect(parsed.avoidTopics).toContain("标题党情绪宣泄");
  expect(parsed.replyStyleIds).toContain("conclusion-first");
  expect(parsed.replyStyleIds).toContain("source-grounded");
  expect(parsed.languagePrefIds).toContain("keep-tech-terms");
  expect(parsed.languagePrefIds).toContain("idiomatic-zh");
});

test("buildLocalMemoryMarkdown emits recommender-compatible sections that score positive & negative topics", () => {
  const md = buildLocalMemoryMarkdown({
    topics: ["Rust 系统编程", "独立开发"],
    avoidTopics: ["标题党情绪宣泄"],
    replyStyleIds: ["conclusion-first", "socratic"],
    languagePrefIds: ["keep-tech-terms"],
    extraNote: "优先给真实工程案例",
  });

  expect(md).toContain("# 我的阅读与伴读记忆（MEMORY.md）");
  expect(md).toContain("## 关注领域");
  expect(md).toContain("## 不想看 / 降权方向");
  expect(md).toContain("## 伴读与回答风格");
  expect(md).toContain("## 翻译与生词偏好");
  expect(md).toContain("优先给真实工程案例");

  expect(scoreTextByMemory("用 Rust 做独立开发桌面客户端的架构实践", md)).toBeGreaterThan(0);
  expect(scoreTextByMemory("震惊！标题党情绪宣泄文章", md)).toBeLessThan(0);
});

test("buildLocalMemoryMarkdown returns empty string when nothing is selected", () => {
  const md = buildLocalMemoryMarkdown({
    topics: [],
    avoidTopics: [],
    replyStyleIds: [],
    languagePrefIds: [],
    extraNote: "   ",
  });
  expect(md).toBe("");
});
