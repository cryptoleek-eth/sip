/**
 * [INPUT]: nsh/test、Bilingual.tsx、文章分段和分批翻译函数。
 * [OUTPUT]: 验证长文、漏译重试、预取缓存与切换后迟到的请求。
 * [POS]: 纯函数与阅读窗口均使用合成段落，禁止联网翻译。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";
import { extractTranslatableBlocks, translateArticleBatches } from "../src/utils/bilingual";

function paragraphs(count: number) {
  return Array.from({ length: count }, (_, i) => `An English paragraph number ${i + 1}.`);
}

test("long articles keep all eligible blocks and respect the native request limit", async () => {
  for (const size of [0, 1, 47, 48, 49, 68, 96, 97]) {
    const texts = paragraphs(size);
    const html = texts.map((text) => `<p>${text}</p>`).join("");
    const { translatableTexts } = extractTranslatableBlocks(html);
    expect(translatableTexts).toEqual(texts);
    const sizes: number[] = [];
    const output: Record<string, string> = {};
    const count = await translateArticleBatches(
      translatableTexts,
      async (batch) => {
        sizes.push(batch.length);
        return { translations: batch.map((text) => "译文 " + text) };
      },
      () => true,
      (map) => Object.assign(output, map),
    );
    expect(count).toBe(size);
    expect(sizes.length).toBe(Math.ceil(size / 48));
    expect(sizes.every((n) => n <= 48)).toBe(true);
    expect(texts.every((text) => output[text] === "译文 " + text)).toBe(true);
  }
});

test("a missing translation never shifts the next batch", async () => {
  const texts = paragraphs(49);
  const output: Record<string, string> = {};
  const count = await translateArticleBatches(
    texts,
    async (batch) => ({ translations: batch.map((text) => text === texts[47] ? null : "译文 " + text) }),
    () => true,
    (map) => Object.assign(output, map),
  );
  expect(count).toBe(48);
  expect(texts[47] in output).toBe(false);
  expect(output[texts[48]]).toBe("译文 " + texts[48]);
});

test("switching articles discards the in-flight result and stops later requests", async () => {
  let current = true;
  let calls = 0;
  const count = await translateArticleBatches(
    paragraphs(97),
    async (batch) => {
      calls++;
      current = false;
      return { translations: batch.map(() => "旧译文") };
    },
    () => current,
    () => { throw new Error("stale result"); },
  );
  expect(calls).toBe(1);
  expect(count).toBe(0);
});

test("阅读器只重试缺段，切文后复用全部批次的译文", async () => {
  using app = await open("./Bilingual.tsx", { locale: "zh-CN" });
  await app.waitFor("id:bilingual-error-retry-btn");
  await app.waitFor("text:有 1 段未获得译文，请重试");
  await app.waitFor("text:请求 long/48,long/48,long/1 完毕");
  await app.press("id:bilingual-error-retry-btn");
  await app.waitFor("text:Read chapter 48 about rivers.\n河流篇第 48 章");
  await app.waitFor("text:Read chapter 97 about rivers.\n河流篇第 97 章");
  expect(app.shows("id:bilingual-error-banner")).toBe(false);
  await app.press("id:short");
  await app.waitFor("text:请求 long/48,long/48,long/1,long/1,short/1 完毕");
  await app.press("id:long");
  await app.waitFor("text:Read chapter 97 about rivers.\n河流篇第 97 章");
  expect(app.shows("text:请求 long/48,long/48,long/1,long/1,short/1 完毕")).toBe(true);
  await app.press("id:bilingual-mode-orig");
  await app.press("id:bilingual-retranslate-btn");
  await app.waitFor("text:请求 long/48,long/48,long/1,long/1,short/1,long/48,long/48,long/1 完毕");
});

test("关闭双语时，迟到的首批译文不能触发下一批", async () => {
  using app = await open("./Bilingual.tsx", { locale: "zh-CN" });
  await app.waitFor("id:bilingual-error-retry-btn");
  await app.press("id:delayed");
  await app.waitFor("text:请求 long/48,long/48,long/1,delayed/48 完毕");
  await app.press("id:bilingual-mode-orig");
  await app.press("id:finish");
  await app.wait(30);
  expect(app.shows("id:bilingual-article-body")).toBe(false);
  expect(app.shows("text:请求 long/48,long/48,long/1,delayed/48 完毕")).toBe(true);
});
