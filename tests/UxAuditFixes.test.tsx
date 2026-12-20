/**
 * [INPUT]: depends on expect, test from "nsh/test", platform from "os", SipTooltip (isMacPlatform), appStore (activeChannel, articles, hnSort, hasNextStreamArticle, selectChannel, streamLoading, closeStreamSearch, searchOpen, searchQuery), and BOOK_THEMES
 * [OUTPUT]: verifies core UX audit regressions: OS-accurate shortcut tooltips, streamLoading never deadlocks when switching to Studio views, closeStreamSearch clears invisible queries, hasNextStreamArticle respects stream end, and BookReader "auto" theme contract
 * [POS]: Automated regression suite for the 2026-12-19 full-journey PM/QA UX audit fixes
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { platform } from "os";
import { expect, test } from "nsh/test";
import { isMacPlatform } from "../src/components/SipTooltip";
import {
  activeChannel,
  closeStreamSearch,
  hasNextStreamArticle,
  hnSort,
  searchOpen,
  searchQuery,
  selectChannel,
  streamLoading,
} from "../src/store/appStore";
import { BOOK_THEMES } from "../src/store/bookStore";

test("SipTooltip.isMacPlatform 与当前运行时 OS 一致", () => {
  const os = platform();
  expect(isMacPlatform()).toBe(os === "macos" || os === "darwin");
});

test("closeStreamSearch 同步关闭搜索框并清空隐藏筛选词", () => {
  searchOpen.set(true);
  searchQuery.set("agent");
  closeStreamSearch();
  expect(searchOpen()).toBe(false);
  expect(searchQuery()).toBe("");
});

test("selectChannel 切到探索发现 / 随机漫步 / 设置页时立即释放 streamLoading 且重置搜索与排序", async () => {
  streamLoading.set(true);
  searchOpen.set(true);
  hnSort.set("points");

  await selectChannel({ mode: "discover", label: "探索发现" });
  expect(activeChannel().mode).toBe("discover");
  expect(streamLoading()).toBe(false);
  expect(searchOpen()).toBe(false);
  expect(hnSort()).toBe("default");

  streamLoading.set(true);
  await selectChannel({ mode: "walk", label: "随机漫步" });
  expect(activeChannel().mode).toBe("walk");
  expect(streamLoading()).toBe(false);

  streamLoading.set(true);
  await selectChannel({ mode: "stats", label: "学习统计" });
  expect(activeChannel().mode).toBe("stats");
  expect(streamLoading()).toBe(false);
});

test("hasNextStreamArticle 在漫步模式下返回 false，且 BOOK_THEMES[0] 为 auto", () => {
  expect(BOOK_THEMES[0]?.id).toBe("auto");
  expect(hasNextStreamArticle()).toBe(false);
});
