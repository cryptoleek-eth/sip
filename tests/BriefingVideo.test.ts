/**
 * [INPUT]: depends on expect/test from "nsh/test" and pure helpers from src/store/briefingVideo
 * [OUTPUT]: verifies briefing video preference parsing/defaults, L2 once-per-day auto-prebuild guards, duration formatting, and stage short labels
 * [POS]: Unit and regression test suite for 今日细品 video edition orchestration
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "nsh/test";
import {
  DEFAULT_BRIEFING_VIDEO_PREFS,
  formatShortDuration,
  parseBriefingVideoPrefs,
  shouldAutoPrebuildToday,
  videoStageShortLabel,
} from "../src/store/briefingVideo";

test("parseBriefingVideoPrefs handles null, invalid JSON, and partial overrides", () => {
  expect(parseBriefingVideoPrefs(null)).toEqual(DEFAULT_BRIEFING_VIDEO_PREFS);
  expect(parseBriefingVideoPrefs("{broken")).toEqual(DEFAULT_BRIEFING_VIDEO_PREFS);

  const custom = parseBriefingVideoPrefs(
    JSON.stringify({
      format: "full_edition",
      aspectRatio: "16:9",
      visualStyle: "editorial_ink",
      useSourceImages: false,
      autoPrebuildDaily: true,
      brandOutro: {
        enabled: true,
        hostName: "乔木",
        slogan: "每天细品世界",
        showSipColophon: false,
      },
    })
  );
  expect(custom.format).toBe("full_edition");
  expect(custom.aspectRatio).toBe("16:9");
  expect(custom.visualStyle).toBe("editorial_ink");
  expect(custom.useSourceImages).toBe(false);
  expect(custom.enableKeyArt).toBe(true);
  expect(custom.autoPrebuildDaily).toBe(true);
  expect(custom.brandOutro).toEqual({
    enabled: true,
    hostName: "乔木",
    slogan: "每天细品世界",
    showSipColophon: false,
  });
});

test("shouldAutoPrebuildToday enforces L2 opt-in, AI-curated gate, and once-per-day cap", () => {
  const base = {
    date: "2026-12-18",
    generatedByAi: true,
    autoPrebuildEnabled: true,
    lastAutoDate: null as string | null,
    hasExistingVariant: false,
    hasActiveJob: false,
  };
  expect(shouldAutoPrebuildToday(base)).toBe(true);
  expect(shouldAutoPrebuildToday({ ...base, autoPrebuildEnabled: false })).toBe(false);
  expect(shouldAutoPrebuildToday({ ...base, generatedByAi: false })).toBe(false);
  expect(shouldAutoPrebuildToday({ ...base, lastAutoDate: "2026-12-18" })).toBe(false);
  expect(shouldAutoPrebuildToday({ ...base, lastAutoDate: "2026-12-17" })).toBe(true);
  expect(shouldAutoPrebuildToday({ ...base, hasExistingVariant: true })).toBe(false);
  expect(shouldAutoPrebuildToday({ ...base, hasActiveJob: true })).toBe(false);
});

test("formatShortDuration and videoStageShortLabel produce concise labels", () => {
  expect(formatShortDuration(0)).toBe("0:00");
  expect(formatShortDuration(74.6)).toBe("1:15");
  expect(formatShortDuration(185)).toBe("3:05");
  expect(formatShortDuration(-5)).toBe("0:00");

  expect(videoStageShortLabel("director")).toBe("编导中");
  expect(videoStageShortLabel("keyart")).toBe("补画中");
  expect(videoStageShortLabel("tts")).toBe("配音中");
  expect(videoStageShortLabel("rendering")).toBe("渲染中");
  expect(videoStageShortLabel("review")).toBe("质检中");
  expect(videoStageShortLabel("unknown")).toBe("制片中");
});
