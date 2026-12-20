/**
 * [INPUT]: depends on expect, test from "nsh/test", format URL helpers from ../src/utils/format, and TED_SIGN_IN_URL from ../src/components/TedLoginDialog
 * [OUTPUT]: verifies TED talk/topic URL recognition, clipboard classification, and official auth.ted.com login endpoint contract
 * [POS]: Automated regression suite guarding Sip's TED.com login & video integration
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "nsh/test";
import { TED_SIGN_IN_URL } from "../src/components/TedLoginDialog";
import { classifyClipboardUrl, isLikelyMediaUrl } from "../src/utils/format";

test("isLikelyMediaUrl recognizes TED talks, topics, and internal ted: ids", () => {
  expect(
    isLikelyMediaUrl("https://www.ted.com/talks/sir_ken_robinson_do_schools_kill_creativity?language=zh-cn")
  ).toBe(true);
  expect(isLikelyMediaUrl("https://ted.com/topics/ai")).toBe(true);
  expect(isLikelyMediaUrl("ted:sir_ken_robinson_do_schools_kill_creativity")).toBe(true);
  expect(isLikelyMediaUrl("https://www.ted.com/about/our-organization")).toBe(false);
});

test("classifyClipboardUrl labels TED talks and topics cleanly", () => {
  const talk = classifyClipboardUrl(
    "推荐这个演讲 https://www.ted.com/talks/sir_ken_robinson_do_schools_kill_creativity?language=en"
  );
  expect(talk?.kind).toBe("media");
  expect(talk?.platform).toBe("ted");
  expect(talk?.label).toBe("TED 演讲");

  const topic = classifyClipboardUrl("https://www.ted.com/topics/ai");
  expect(topic?.kind).toBe("media");
  expect(topic?.platform).toBe("ted");
  expect(topic?.label).toBe("TED 主题");
});

test("TED_SIGN_IN_URL targets official auth.ted.com session endpoint (not deprecated 404 /login)", () => {
  expect(TED_SIGN_IN_URL.startsWith("https://auth.ted.com/session/new")).toBe(true);
});
