/**
 * [INPUT]: depends on expect/test from "nsh/test", floatingPlayerPos helpers, and buildNaturalBriefingScript from src/store/briefingAudio
 * [OUTPUT]: verifies floating mini player JSON parsing, drag clamping, arbitrary-position left/right anchor commit, resize re-clamping, and briefing segment artwork/tag propagation
 * [POS]: Regression test suite for the SubCast-inspired draggable BriefingMiniPlayer geometry and metadata pipeline
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "nsh/test";
import {
  clampDragFrame,
  clampFloatingPlayerPos,
  commitDragToFloatingPos,
  DEFAULT_FLOATING_PLAYER_POS,
  FLOATING_PLAYER_BORDER,
  FLOATING_PLAYER_COLLAPSED_SIZE,
  FLOATING_PLAYER_EXPANDED_H,
  FLOATING_PLAYER_MARGIN,
  FLOATING_PLAYER_ORB_SIZE,
  FLOATING_PLAYER_PILL_PAD,
  parseFloatingPlayerPos,
} from "../src/utils/floatingPlayerPos";
import { buildNaturalBriefingScript } from "../src/store/briefingAudio";
import type { DailyBriefingPayload } from "../src/types";

test("parseFloatingPlayerPos parses valid left/right JSON and clamps negatives", () => {
  expect(parseFloatingPlayerPos(null)).toEqual({
    pos: DEFAULT_FLOATING_PLAYER_POS,
    custom: false,
  });
  expect(parseFloatingPlayerPos("{not-json")).toEqual({
    pos: DEFAULT_FLOATING_PLAYER_POS,
    custom: false,
  });
  expect(parseFloatingPlayerPos(JSON.stringify({ side: "top", edgeX: 40, bottomY: 80 }))).toEqual({
    pos: DEFAULT_FLOATING_PLAYER_POS,
    custom: false,
  });
  expect(parseFloatingPlayerPos(JSON.stringify({ side: "left", edgeX: 120.4, bottomY: 260.6 }))).toEqual({
    pos: { side: "left", edgeX: 120, bottomY: 261 },
    custom: true,
  });
  expect(parseFloatingPlayerPos(JSON.stringify({ side: "right", edgeX: -15, bottomY: 3 }))).toEqual({
    pos: {
      side: "right",
      edgeX: FLOATING_PLAYER_MARGIN,
      bottomY: FLOATING_PLAYER_MARGIN,
    },
    custom: true,
  });
});

test("clampDragFrame keeps box inside margins and below macOS titlebar safe area", () => {
  const viewport = { width: 1200, height: 800 };
  const box = { width: 432, height: 58 };

  expect(clampDragFrame(-100, -50, viewport, box, { margin: 12, topSafeMargin: 44 })).toEqual({
    left: 12,
    bottom: 12,
  });
  expect(clampDragFrame(2000, 1200, viewport, box, { margin: 12, topSafeMargin: 44 })).toEqual({
    left: 1200 - 432 - 12,
    bottom: 800 - 58 - 44,
  });
  expect(clampDragFrame(300, 240, viewport, box, { margin: 12, topSafeMargin: 44 })).toEqual({
    left: 300,
    bottom: 240,
  });
});

test("commitDragToFloatingPos preserves exact dropped coordinates while flipping anchor side", () => {
  const viewport = { width: 1200, height: 800 };
  const box = { width: 400, height: 58 };

  // Center at 280 + 200 = 480 < 600 -> anchors left, keeps exact dropped position
  const leftPos = commitDragToFloatingPos({ left: 280, bottom: 320 }, viewport, box);
  expect(leftPos).toEqual({ side: "left", edgeX: 280, bottomY: 320 });

  // Center at 520 + 200 = 720 >= 600 -> anchors right, keeps exact dropped position
  const rightPos = commitDragToFloatingPos({ left: 520, bottom: 180 }, viewport, box);
  expect(rightPos).toEqual({ side: "right", edgeX: 280, bottomY: 180 });
});

test("clampFloatingPlayerPos re-clamps persisted positions after viewport shrinks", () => {
  const shrunk = { width: 600, height: 420 };
  const box = { width: 432, height: 58 };
  const clamped = clampFloatingPlayerPos(
    { side: "right", edgeX: 400, bottomY: 600 },
    shrunk,
    box,
    { margin: 12, topSafeMargin: 44 }
  );
  expect(clamped.edgeX).toBe(600 - 432 - 12);
  expect(clamped.bottomY).toBe(420 - 58 - 44);
  expect(clamped.left).toBe(12);

  const leftClamped = clampFloatingPlayerPos(
    { side: "left", edgeX: 200, bottomY: 90 },
    { width: 1000, height: 700 },
    { width: 46, height: 46 }
  );
  expect(leftClamped).toEqual({ edgeX: 200, bottomY: 90, left: 200 });
});

test("collapsed orb and expanded bar share exact outer height and chrome invariants", () => {
  expect(FLOATING_PLAYER_COLLAPSED_SIZE).toBe(FLOATING_PLAYER_EXPANDED_H);
  expect(FLOATING_PLAYER_COLLAPSED_SIZE).toBe(
    FLOATING_PLAYER_ORB_SIZE + FLOATING_PLAYER_PILL_PAD * 2 + FLOATING_PLAYER_BORDER * 2
  );
});

test("buildNaturalBriefingScript propagates image and tag metadata across segments", () => {
  const payload: DailyBriefingPayload = {
    date: "2026-12-18",
    weekday: "星期五",
    issueNumber: 42,
    headline: "红胶带与建筑感",
    subhead: "从静物到设计系统",
    scannedCount: 18,
    generatedByAi: true,
    profileSummary: "设计 × 产品",
    deepReads: [
      {
        id: "deep-1",
        title: "一列静物，一截红胶带",
        sourceId: "src-1",
        sourceName: "设计日志",
        tag: "设计观察",
        slotNote: "推荐",
        minutes: 6,
        hook: "克制的色彩能把视线聚成一条线",
        why: "值得设计师细读",
        image: "https://example.com/deep1.jpg",
        isRead: false,
        publishedTs: 1700000000,
      },
      {
        id: "deep-2",
        title: "没有配图的长文",
        sourceId: "src-2",
        sourceName: "工程手记",
        tag: "",
        slotNote: "",
        minutes: 8,
        hook: "谈架构演进",
        why: "",
        image: null,
        isRead: false,
        publishedTs: 1700000100,
      },
    ],
    briefs: [
      {
        id: "brief-1",
        articleIds: ["art-1"],
        group: "AI 产品",
        headline: "新工具上线",
        summary: "交互更轻快了",
        image: "https://example.com/brief1.jpg",
        sources: ["科技周刊"],
        mergedCount: 1,
        isRead: false,
        publishedTs: 1700000200,
      },
    ],
  };

  const segs = buildNaturalBriefingScript(payload);
  expect(segs.length).toBe(5);
  expect(segs[0].tag).toBe("开场");
  expect(segs[0].image).toBe("https://example.com/deep1.jpg");
  expect(segs[1].tag).toBe("设计观察");
  expect(segs[1].image).toBe("https://example.com/deep1.jpg");
  expect(segs[2].tag).toBe("深度精读");
  expect(segs[2].image).toBeNull();
  expect(segs[3].tag).toBe("AI 产品");
  expect(segs[3].image).toBe("https://example.com/brief1.jpg");
  expect(segs[4].tag).toBe("结语");
  expect(segs[4].image).toBe("https://example.com/deep1.jpg");
});
