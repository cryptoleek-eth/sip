/**
 * [INPUT]: tagSuggestions.ts helpers and AmbientRecallCards modality classifiers
 * [OUTPUT]: verifies lazy tag picker prioritization/dedup, docnote projection helper, and WeRead vs audio modality classification
 * [POS]: Regression tests for Readwise/Matter-aligned Notes UX & Ambient Recall fixes
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { test, expect } from "nsh/test";
import {
  filterExistingTags,
  hasExactTagMatch,
  isDocNoteHighlight,
  suggestArticleTags,
} from "../src/utils/tagSuggestions";
import {
  ambientModalityLabel,
  ambientSourceActionLabel,
  isAmbientAudioSource,
} from "../src/components/AmbientRecallCards";
import type { AmbientConnection } from "../src/types";

function makeConn(partial: Partial<AmbientConnection>): AmbientConnection {
  return {
    highlightId: "hl:1",
    sourceKind: "article",
    sourceId: "src:1",
    sourceTitle: "Test",
    sourceAuthor: "",
    sourceUrl: "",
    quoteOrig: "quote",
    quoteZh: "",
    note: "",
    timeLabel: "",
    score: 12,
    matchedTerms: [],
    createdAt: Date.now(),
    ...partial,
  };
}

test("suggestArticleTags prefers frequency-sorted existing tags and caps at 3", () => {
  const existing = ["大模型", "芯片", "产品", "随笔"];
  const picked = suggestArticleTags(
    {
      title: "OpenAI 把 Kimi-K3 算子优化到理论上限的 97%",
      summary: "大模型芯片 roofline kernel 优化与产品思考",
      labels: ["芯片"],
    },
    existing,
    3
  );
  expect(picked).not.toContain("芯片");
  expect(picked[0]).toBe("大模型");
  expect(picked[1]).toBe("产品");
  expect(picked.length).toBeLessThanOrEqual(3);

  expect(filterExistingTags(existing, ["芯片"], "")).toEqual(["大模型", "产品", "随笔"]);
  expect(filterExistingTags(existing, ["芯片"], "芯")).toEqual(["芯片"]);
  expect(hasExactTagMatch(existing, [], "大模型")).toBe(true);
  expect(hasExactTagMatch(existing, [], "全新标签")).toBe(false);
});

test("isDocNoteHighlight detects projected doc notes cleanly", () => {
  expect(isDocNoteHighlight({ id: "docnote:art-1" })).toBe(true);
  expect(isDocNoteHighlight({ id: "hl:1", anchorJson: '{"kind":"doc_note"}' })).toBe(true);
  expect(isDocNoteHighlight({ id: "hl:2", anchorJson: "{}" })).toBe(false);
});

test("AmbientRecallCards never mislabels WeRead/book/docnote as podcast audio", () => {
  const weread = makeConn({
    sourceKind: "weread",
    timeLabel: "微信读书 · Feedback over Feelings",
    sourceTitle: "The Book of Elon",
  });
  expect(isAmbientAudioSource(weread)).toBe(false);
  expect(ambientModalityLabel(weread)).toBe("微信读书 · Feedback over Feelings");
  expect(ambientSourceActionLabel(weread)).toBe("回看原书");

  const docNote = makeConn({
    highlightId: "docnote:art-9",
    sourceKind: "article",
    quoteOrig: "",
    note: "核心结论",
  });
  expect(isAmbientAudioSource(docNote)).toBe(false);
  expect(ambientModalityLabel(docNote)).toBe("整篇笔记");
  expect(ambientSourceActionLabel(docNote)).toBe("打开原笔记");

  const podcast = makeConn({
    sourceKind: "media",
    timeLabel: "14:22",
    sourceTitle: "Next Token",
  });
  expect(isAmbientAudioSource(podcast)).toBe(true);
  expect(ambientModalityLabel(podcast)).toBe("播客原声 14:22");
  expect(ambientSourceActionLabel(podcast)).toBe("听原声 14:22");
});

test("AmbientRecallCards distinguishes clip, bookmark, read_article and extension_article", () => {
  const clip = makeConn({
    highlightId: "",
    sourceKind: "obsidian",
    memoryKind: "clip",
    memoryTier: "memory",
  });
  expect(ambientModalityLabel(clip)).toBe("曾剪藏");
  expect(ambientSourceActionLabel(clip)).toBe("打开剪藏");

  const bm = makeConn({
    highlightId: "",
    sourceKind: "article",
    memoryKind: "bookmark",
    memoryTier: "memory",
  });
  expect(ambientModalityLabel(bm)).toBe("已收藏");
  expect(ambientSourceActionLabel(bm)).toBe("打开原文");

  const read = makeConn({
    highlightId: "",
    sourceKind: "article",
    memoryKind: "read_article",
    memoryTier: "memory",
  });
  expect(ambientModalityLabel(read)).toBe("读过");
  expect(ambientSourceActionLabel(read)).toBe("回看旧文");

  const ext = makeConn({
    highlightId: "",
    sourceKind: "article",
    memoryKind: "extension_article",
    memoryTier: "extension",
  });
  expect(ambientModalityLabel(ext)).toBe("相关延伸");
  expect(ambientSourceActionLabel(ext)).toBe("阅读延伸");
});
