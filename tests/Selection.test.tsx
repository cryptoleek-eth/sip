/**
 * [INPUT]: Selection.tsx 的原生窗口。
 * [OUTPUT]: 验证工具位置、笔记、颜色、收藏、生词与出处。
 * [POS]: 独立验证三类选文共用的操作。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import {open,test,expect} from "nsh/test";

test("选文工具可收进更多、隐藏和重置",async()=>{
  using app=await open("./Selection.tsx",{platform:"macos"});
  await app.press("id:article");
  await app.waitFor("id:sample-quote");
  expect(app.shows("id:sample-lookup")).toBe(false);
  await app.press("id:sample-more");
  await app.waitFor("id:sample-lookup");
  await app.press("id:sample-settings");
  await app.press("id:tool-poster-bar");
  await app.press("id:tool-copy-off");
  await app.press("id:tools-done");
  await app.press("id:book");
  await app.waitFor("id:sample-poster");
  await app.press("id:sample-more");
  expect(app.shows("id:sample-copy")).toBe(false);
  await app.press("id:sample-settings");
  await app.press("id:tools-reset");
  await app.press("id:tools-done");
  await app.press("id:media");
  await app.waitFor("id:sample-copy");
  expect(app.shows("id:sample-poster")).toBe(false);
});

test("翻译后收藏生词和双语金句，保留文章、书页和校准后的节目时间",async()=>{
  using app=await open("./Selection.tsx",{platform:"macos"});
  await app.press("id:article");
  await app.press("id:sample-translate");
  await app.waitFor("text:河流");
  await app.press("id:translation-vocab");
  await app.waitFor("text:已加入生词本");
  await app.press("id:translation-quote");
  await app.waitFor("text:river|河流|article:a|Listen to the river.");
  await app.waitFor("text:a|河边的清晨|声音散步|https://example.org/river");
  await app.waitFor("text:river|河流|14||");
  await app.waitFor("text:amber||金句|1");
  await app.press("id:article");
  await app.press("id:sample-quote");
  await app.press("id:book");
  await app.press("id:sample-quote");
  await app.waitFor("text:b|河流|河岸|sip://book/b?cfi=epubcfi(%2F6%2F4)&page=8");
  await app.waitFor("text:river||8|春日|");
  await app.waitFor("text:amber||金句|2");
  await app.press("id:library");
  await app.press("id:quote-source-b");
  await app.waitFor("text:epubcfi(/6/4)@8");
  await app.press("id:media");
  await app.press("id:sample-quote");
  await app.waitFor("text:p|沿河|散步|https://www.youtube.com/watch?v=v&t=20s");
  await app.waitFor("text:Listen to the river.|听听河流。|18|00:20|20");
  await app.press("id:library");
  await app.press("id:quote-source-p");
  await app.waitFor("text:p@21");
});

test("点开划线选色，在更多里写笔记",async()=>{
  using app=await open("./Selection.tsx",{platform:"macos"});
  await app.press("id:article");
  await app.press("id:sample-color");
  await app.press("id:sample-rose");
  await app.waitFor("text:rose|||1");
  await app.press("id:book");
  await app.press("id:sample-more");
  await app.press("id:sample-note");
  await app.type("id:sample-draft","清晨");
  await app.press("id:sample-save");
  await app.waitFor("text:amber|清晨||2");
});

test("翻译弹窗点卡片不关、点外部遮罩和关闭图标可关，支持复制与切引擎",async()=>{
  using app=await open("./Selection.tsx",{platform:"macos",locale:"zh-CN"});
  await app.press("id:article");
  await app.press("id:sample-translate");
  await app.waitFor("id:selection-translation");
  await app.waitFor("text:河流");
  await app.press("id:selection-translation",{position:{x:20,y:20}});
  expect(app.shows("id:selection-translation")).toBe(true);
  await app.press("id:translation-copy");
  await app.waitFor("text:已复制");
  expect(app.clipboard()).toBe("河流");
  await app.press("id:translation-engine-ai");
  await app.press("id:translation-target-en");
  await app.press("id:translation-backdrop",{position:{x:24,y:24}});
  await app.wait(250);
  expect(app.shows("id:selection-translation")).toBe(false);
  await app.press("id:article");
  await app.press("id:sample-translate");
  await app.waitFor("id:selection-translation");
  await app.press("id:translation-close");
  await app.wait(250);
  expect(app.shows("id:selection-translation")).toBe(false);
});
