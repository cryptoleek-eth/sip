/**
 * [INPUT]: 中文界面断言指定 zh-CN。Folders.tsx 提供隔离窗口。
 * [OUTPUT]: 验证书房入口、分组弹窗、排序、文件夹订阅和重命名，两个来源切换时正文跟随。
 * [POS]: 用户主动选择前不添加目录。取消移除后仍可阅读。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { open, test, expect } from "nsh/test";

test("本地文件夹共用订阅入口，支持建议、浏览、改名和取消订阅",async()=>{
  using app=await open("./Folders.tsx",{platform:"macos",locale:"zh-CN"});
  await app.waitFor("id:folder-add");
  await app.press("id:folder-add");
  await app.waitFor("id:folder-suggestion-0");
  await app.keyboard.press("escape");
  await app.wait(300);
  expect(app.shows("id:folder-edit-0")).toBe(false);
  await app.press("id:folder-add");
  await app.waitFor("id:folder-suggestion-0");
  await app.press("id:folder-suggestion-0");
  await app.waitFor("id:folder-name");
  await app.clear("id:folder-name");
  await app.type("id:folder-name","我的剪藏");
  await app.press("id:folder-confirm");
  await app.waitFor("id:stream-filter-btn");
  await app.press("id:stream-filter-btn");
  await app.waitFor("text:有划线");
  await app.keyboard.press("escape");
  await app.waitFor("text:风中的书页");
  expect(app.shows("text:[读书笔记](https://example.org)")).toBe(false);
  await app.keyboard.press("mod+,");
  await app.press("id:settings-nav-folders");
  await app.waitFor("id:folder-edit-0");
  await app.press("id:folder-edit-0");
  await app.clear("id:folder-name");
  await app.type("id:folder-name","读书手记");
  await app.press("id:folder-confirm");
  await app.waitFor("text:读书手记");
  await app.press("id:folder-remove-0");
  await app.press("id:folder-cancel");
  await app.wait(300);
  expect(app.shows("text:读书手记")).toBe(true);
  await app.press("id:folder-add");
  await app.press("id:folder-browse");
  await app.waitFor("id:folder-confirm");
  await app.press("id:folder-confirm");
  await app.waitFor("text:第二个文件夹的笔记");
  await app.press("text:读书手记");
  await app.waitFor("text:风中的书页");
  expect(app.shows("text:第二个文件夹的笔记")).toBe(false);
});

test("书房导航与分组弹窗保留当前页面，设置共用分组顺序",async()=>{
  using app=await open("./Folders.tsx",{platform:"macos",locale:"zh-CN"});
  await app.setViewport(1120,820);
  await app.waitFor("id:folder-add");
  expect(app.shows("text:视频与播客")).toBe(false);
  await app.waitFor("text:收藏");
  await app.waitFor("text:知识本");
  await app.waitFor("id:sidebar-all-subs");
  await app.press("text:随机漫步");
  await app.press("id:sidebar-more-btn");
  await app.wait(120);
  await app.chooseMenuItem("新建或管理分组…");
  await app.waitFor("id:feed-groups-dialog");
  for(const name of ["长文","新知"]){
    await app.type("id:group-name",name);
    await app.press("id:group-submit");
    await app.waitFor("text:"+name);
  }
  await app.press("id:group-up-1");
  await app.wait(200);
  expect(app.texts().indexOf("新知")<app.texts().indexOf("长文")).toBe(true);
  await app.press("id:group-edit-0");
  await app.clear("id:group-name");
  await app.type("id:group-name","新发现");
  await app.press("id:group-submit");
  await app.waitFor("text:新发现");
  await app.press("id:group-move");
  await app.waitFor("id:subscription-search");
  await app.keyboard.press("escape");
  await app.wait(300);
  expect(app.shows("id:feed-groups-dialog")).toBe(false);
  expect(app.shows("id:walk-view")).toBe(true);
  await app.keyboard.press("mod+,");
  await app.press("id:settings-nav-feeds");
  await app.waitFor("text:新发现");
  expect(app.texts().indexOf("新发现")<app.texts().indexOf("长文")).toBe(true);
  await app.press("id:group-remove-0");
  await app.press("id:group-keep");
  await app.wait(180);
  expect(app.shows("text:新发现")).toBe(false);
  expect(app.shows("text:长文")).toBe(true);
});
