/**
 * [INPUT]: depends on expect, test from "nsh/test", highlightAnchor helpers, and applyHighlightsWithReport from ../src/utils/textHighlights
 * [OUTPUT]: verifies 4-level progressive highlight re-anchoring (position/quote/loose/fuzzy/orphaned), typography folding, CJK/EN snapToWords, and cross-inline AST painting without losing formatting or hitting wrong duplicates
 * [POS]: Automated regression suite for Sip resilient highlight anchoring
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "nsh/test";
import type { TextViewDocument, TextViewInline } from "nsh/base";
import {
  anchorHighlight,
  bigramDice,
  contentVersionDigest,
  createHighlightAnchor,
  foldTypography,
  normalizeText,
  snapToWords,
} from "../src/utils/highlightAnchor";
import { applyHighlightsWithReport } from "../src/utils/textHighlights";
import type { HighlightItem } from "../src/types";

function makeHl(partial: Partial<HighlightItem> & { id: string; quoteOrig: string }): HighlightItem {
  return {
    sourceKind: "article",
    sourceId: "a1",
    sourceTitle: "Test",
    sourceAuthor: "Author",
    sourceUrl: "https://example.com",
    quoteZh: "",
    note: "",
    timeLabel: "",
    timestampSec: null,
    createdAt: 0,
    color: "amber",
    tags: [],
    anchorJson: "{}",
    positionOrder: 0,
    externalId: "",
    ...partial,
  };
}

function countHighlights(inlines: TextViewInline[], texts: string[]): void {
  for (const node of inlines) {
    if (node.type === "highlight") {
      let s = "";
      for (const c of node.content) {
        if (c.type === "text") s += c.text;
        else if (c.type === "strong" || c.type === "link" || c.type === "emphasis") {
          for (const inner of c.content) if (inner.type === "text") s += inner.text;
        }
      }
      texts.push(s);
    } else if ("content" in node && Array.isArray(node.content)) {
      countHighlights(node.content, texts);
    }
  }
}

test("level 1 position hit succeeds on matching contentVersion", () => {
  const text = normalizeText("First paragraph introduces the core idea clearly and cleanly.");
  const version = contentVersionDigest(text);
  const created = createHighlightAnchor(text, "introduces the core idea");
  const res = anchorHighlight(text, version, {
    id: "h1",
    quoteOrig: "introduces the core idea",
    anchorJson: created.anchorJson,
  });
  expect(res.orphaned).toBeFalsy();
  if (!res.orphaned) {
    expect(res.method).toBe("position");
    expect(text.slice(res.start, res.end)).toBe("introduces the core idea");
  }
});

test("level 2 quote disambiguates duplicate phrase via prefix and suffix", () => {
  const text = normalizeText(
    "Alpha section says key insight here. Beta chapter writes key insight here again. Gamma epilogue repeats key insight here finally."
  );
  const targetHint = text.indexOf("Beta chapter") + 10;
  const created = createHighlightAnchor(text, "key insight", targetHint);
  // Shift version & insert text at front so position lookup misses and quote disambiguation runs
  const mutated = normalizeText("Inserted preface note. " + text);
  const res = anchorHighlight(mutated, contentVersionDigest(mutated), {
    id: "h2",
    quoteOrig: "key insight",
    anchorJson: created.anchorJson,
  });
  expect(res.orphaned).toBeFalsy();
  if (!res.orphaned) {
    expect(res.method).toBe("quote");
    const surrounding = mutated.slice(res.start - 25, res.end + 15);
    expect(surrounding.includes("Beta chapter")).toBe(true);
  }
});

test("foldTypography preserves length 1:1 and matches curly quotes/dashes", () => {
  const raw = "She said “can’t stop”—really–now.";
  const folded = foldTypography(raw);
  expect(folded.length).toBe(raw.length);
  const res = anchorHighlight(raw, "v1:other", {
    id: "h3",
    quoteOrig: 'She said "can\'t stop"-really-now.',
  });
  expect(res.orphaned).toBeFalsy();
  if (!res.orphaned) {
    expect(res.method).toBe("quote");
    expect(raw.slice(res.start, res.end)).toBe(raw);
  }
});

test("level 3 loose matches across punctuation and spacing changes (EN & ZH)", () => {
  const enText = "New York—not New Jersey, is where the fauna... thrived.";
  const enRes = anchorHighlight(enText, "v1:other", {
    id: "h4",
    quoteOrig: "York - not New Jersey is where the fauna . . .",
  });
  expect(enRes.orphaned).toBeFalsy();
  if (!enRes.orphaned) expect(enRes.method).toBe("loose");

  const zhText = "本地优先的阅读器，能让你的划线永久归你所有！";
  const zhRes = anchorHighlight(zhText, "v1:other", {
    id: "h5",
    quoteOrig: "本地优先的阅读器 能让你的划线永久归你所有",
  });
  expect(zhRes.orphaned).toBeFalsy();
  if (!zhRes.orphaned) expect(zhRes.method).toBe("loose");
});

test("level 4 fuzzy matches minor re-extraction edits (EN & ZH)", () => {
  expect(bigramDice("reading list", "reading list")).toBe(1);
  const enText =
    "A personal reading list captures years of careful human attention and curiosity across topics.";
  const enRes = anchorHighlight(enText, "v1:other", {
    id: "h6",
    quoteOrig: "captures years of careful human attention and curiosity across many topics",
  });
  expect(enRes.orphaned).toBeFalsy();
  if (!enRes.orphaned) expect(enRes.method).toBe("fuzzy");

  const zhText =
    "好的稍后阅读工具应当在原网页失效之后，依然完整保留你阅读过的正文和所有划线批注。";
  const zhRes = anchorHighlight(zhText, "v1:other", {
    id: "h7",
    quoteOrig: "应当在原网页失效后，依然完整保留你读过的正文和所有划线批注",
  });
  expect(zhRes.orphaned).toBeFalsy();
  if (!zhRes.orphaned) expect(zhRes.method).toBe("fuzzy");
});

test("level 5 orphaned reports missing quotes without throwing", () => {
  const text = "Completely unrelated text about weather and mountains.";
  const res = anchorHighlight(text, contentVersionDigest(text), {
    id: "h8",
    quoteOrig: "Quantum computing error correction thresholds",
  });
  expect(res.orphaned).toBe(true);
});

test("snapToWords widens Latin words but does not greedily swallow CJK", () => {
  const en = 'He wrote "remarkable clarity." today';
  const snapped = snapToWords(en, 12, 24);
  expect(en.slice(snapped.start, snapped.end)).toBe('"remarkable clarity."');

  const zh = "这是一段中文测试文本";
  const zhSnap = snapToWords(zh, 2, 6);
  expect(zh.slice(zhSnap.start, zhSnap.end)).toBe("一段中文");
});

test("applyHighlightsWithReport paints exact duplicate and preserves bold/link boundaries", () => {
  const doc: TextViewDocument = {
    blocks: [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "Intro: " },
          { type: "strong", content: [{ type: "text", text: "important idea" }] },
          { type: "text", text: " stays calm." },
        ],
      },
      {
        type: "paragraph",
        content: [
          { type: "text", text: "Closing: " },
          { type: "text", text: "important idea" },
          { type: "text", text: " repeats here." },
        ],
      },
    ],
  };

  const fullText = "Intro: important idea stays calm. Closing: important idea repeats here.";
  const anchor = createHighlightAnchor(fullText, "important idea stays", 0);
  const hlHit = makeHl({
    id: "hit",
    quoteOrig: "important idea stays",
    anchorJson: anchor.anchorJson,
  });
  const hlOrphan = makeHl({
    id: "gone",
    quoteOrig: "This passage was deleted from the article",
  });

  const report = applyHighlightsWithReport(doc, [hlHit, hlOrphan], "light");
  expect(report.orphanedIds.has("gone")).toBe(true);
  expect(report.orphanedIds.has("hit")).toBe(false);

  const p0 = report.doc.blocks[0];
  const p1 = report.doc.blocks[1];
  const p0Texts: string[] = [];
  const p1Texts: string[] = [];
  if (p0.type === "paragraph") countHighlights(p0.content, p0Texts);
  if (p1.type === "paragraph") countHighlights(p1.content, p1Texts);

  expect(p0Texts.join("")).toBe("important idea stays");
  expect(p1Texts.length).toBe(0);
  // Bold inline structure preserved inside first paragraph
  if (p0.type === "paragraph") {
    expect(p0.content.some((n) => n.type === "strong")).toBe(true);
  }
});
