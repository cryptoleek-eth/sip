/**
 * [INPUT]: depends on expect, test from "nsh/test" and post-update What's New helpers from ../src/utils/whatsNew
 * [OUTPUT]: verifies first-install silent baseline, same-version no-op, OTA cached Markdown note parsing, bundled changelog fallback (DMG install), hot-package build upgrade detection, and minor-fix toast degradation
 * [POS]: Automated regression suite guarding Sip's bottom-right post-update What's New workflow
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "nsh/test";
import {
  buildCurrentVersionNotice,
  buildReleaseKey,
  evaluatePostUpdateNotice,
  parseReleaseNotes,
} from "../src/utils/whatsNew";

test("first install records baseline silently without showing What's New card", () => {
  const decision = evaluatePostUpdateNotice({
    current: { version: "0.3.8", build: 18, kind: "app", releaseKey: "0.3.8#18" },
    lastSeenKey: null,
    pending: null,
  });
  expect(decision.action).toBe("init-silent");
  expect(decision.nextSeenKey).toBe("0.3.8#18");
  expect(decision.payload).toBe(undefined);
});

test("same version and build does not re-trigger notification", () => {
  const decision = evaluatePostUpdateNotice({
    current: { version: "0.3.8", build: 18, kind: "app", releaseKey: "0.3.8#18" },
    lastSeenKey: "0.3.8#18",
    pending: null,
  });
  expect(decision.action).toBe("none");
  expect(decision.payload).toBe(undefined);
});

test("OTA upgrade prefers cached GitHub release notes and cleans Markdown syntax", () => {
  const decision = evaluatePostUpdateNotice({
    current: { version: "0.3.9", build: 19, kind: "app", releaseKey: "0.3.9#19" },
    lastSeenKey: "0.3.8#18",
    pending: {
      version: "v0.3.9",
      kind: "app",
      url: "https://github.com/joeseesun/sip/releases/tag/v0.3.9",
      savedAt: Date.now(),
      notes: [
        "## What's New",
        "- **新增** 右下角更新完成说明卡片",
        "- 优化 `WebDAV` 增量同步速度",
        "3. 修复 [B站字幕](https://example.com) 时间轴偏移",
        "Full Changelog: https://github.com/joeseesun/sip/compare/v0.3.8...v0.3.9",
      ].join("\n"),
    },
  });
  expect(decision.action).toBe("show-card");
  expect(decision.clearPending).toBe(true);
  expect(decision.payload?.source).toBe("ota");
  expect(decision.payload?.notes.length).toBe(3);
  expect(decision.payload?.notes[0]).toBe("新增 右下角更新完成说明卡片");
  expect(decision.payload?.notes[1]).toBe("优化 WebDAV 增量同步速度");
  expect(decision.payload?.notes[2]).toBe("修复 B站字幕 时间轴偏移");
});

test("DMG manual overwrite upgrade falls back to bundled changelog highlights", () => {
  const decision = evaluatePostUpdateNotice({
    current: { version: "0.3.8", build: 18, kind: "app", releaseKey: "0.3.8#18" },
    lastSeenKey: "0.3.7#17",
    pending: null,
  });
  expect(decision.action).toBe("show-card");
  expect(decision.payload?.source).toBe("bundled");
  expect((decision.payload?.notes.length ?? 0) >= 3).toBe(true);
  expect(decision.payload?.releaseUrl).toBe(
    "https://github.com/joeseesun/sip/releases/tag/v0.3.8",
  );
});

test("TSX hot-package build bump triggers What's New even within same version", () => {
  const decision = evaluatePostUpdateNotice({
    current: { version: "0.3.8", build: 19, kind: "pkg", releaseKey: "0.3.8#19" },
    lastSeenKey: "0.3.8#18",
    pending: {
      version: "0.3.8",
      build: 19,
      kind: "pkg",
      notes: "- 修复播客字幕快捷键冲突\n- 优化浅色主题卡片阴影",
      savedAt: Date.now(),
    },
  });
  expect(decision.action).toBe("show-card");
  expect(decision.payload?.kind).toBe("pkg");
  expect(decision.payload?.build).toBe(19);
  expect(decision.payload?.notes.length).toBe(2);
});

test("unknown hotfix version with no notes degrades gracefully to toast", () => {
  const decision = evaluatePostUpdateNotice({
    current: { version: "0.3.99", build: 99, kind: "app", releaseKey: "0.3.99#99" },
    lastSeenKey: "0.3.8#18",
    pending: null,
  });
  expect(decision.action).toBe("show-toast");
  expect(decision.payload).toBe(undefined);
});

test("parseReleaseNotes caps items and buildReleaseKey normalizes leading v", () => {
  expect(buildReleaseKey("v0.3.8", 18)).toBe("0.3.8#18");
  expect(buildReleaseKey("0.3.8", null)).toBe("0.3.8");
  const parsed = parseReleaseNotes(
    "- 条目1\n- 条目2\n- 条目3\n- 条目4\n- 条目5\n- 条目6",
    5,
  );
  expect(parsed.length).toBe(5);
  const manual = buildCurrentVersionNotice({
    version: "0.3.8",
    build: 18,
    kind: "app",
    releaseKey: "0.3.8#18",
  });
  expect(manual.source).toBe("manual");
  expect(manual.notes.length > 0).toBe(true);
});
