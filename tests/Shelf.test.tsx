/**
 * [INPUT]: Shelf.tsx 的本地样本、原生书架和 NSH 无界面测试引擎。
 * [OUTPUT]: 验证无评分书检索、找书换词、空清单和失败重试。验证详情中的个人与全书划线数。覆盖单书暂停、隐藏和恢复。检查浮层拦截与关闭、书目复用、发现返回、导入方向、虚拟滚动和书摘交互，避免访问真实账户。
 * [POS]: nsh test 自动执行的书架回归用例。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { open, test, expect } from "nsh/test";
import { notesWidth, shelfLayout } from "../src/components/shelfLayout";

test("书架按宽度排版，小窗口保留可操作的书格", () => {
  for (let w = 340; w <= 2000; w += 10) {
    const { columns, cover } = shelfLayout(w);
    expect(columns * (cover + 8) <= w - 32).toBe(true);
  }
  expect(shelfLayout(1150, 6).columns).toBe(6);
  expect(shelfLayout(750).columns).toBe(4);
  expect(notesWidth(750, 600)).toBe(410);
  expect(notesWidth(1100, 280)).toBe(320);
});

test("两千本地书和九百多本云端书只读取视口附近的书名", async () => {
  using app = await open("./Shelf.tsx", { platform: "macos" });
  await app.setViewport(1150, 800);
  const readCount = async () => {
    await app.press("id:reads");
    const count = Number(
      app
        .texts()
        .find((t) => t.startsWith("读取 "))
        ?.split(" ")
        .pop(),
    );
    expect(count > 0 && count < 150).toBe(true);
  };
  await app.waitFor("id:shelf-open-local0");
  await readCount();
  await app.scroll("id:shelf-grid", 2600);
  expect(app.shows("id:shelf-open-local0")).toBe(false);
  await app.press("id:shelf-list-toggle");
  await app.waitFor("id:local-list");
  await readCount();
  await app.press("id:bookshelf-tab-weread");
  await app.waitFor("id:shelf-open-weread:wr0");
  await readCount();
  await app.scroll("id:shelf-grid", 2900);
  expect(app.shows("id:shelf-open-weread:wr0")).toBe(false);
});
test("分栏、原文、书籍详情、热门条数、按章切换、海报和排版", async () => {
  using app = await open("./Shelf.tsx", { platform: "macos" });
  await app.setViewport(1150, 800);
  await app.waitFor("id:shelf-notes-local0");
  await app.press("id:shelf-notes-local0");
  await app.waitFor("id:quote-copy-0");
  await app.press("id:quote-copy-0");
  expect(app.clipboard()).toBe("原句 local0");
  const size = () => app.layout("id:shelf-notes")!.width;
  const before = size();
  await app.drag("id:shelf-splitter", { x: -80, y: 0 });
  expect(size() > before).toBe(true);
  const after = size();
  await app.press("id:shelf-aa");
  await app.press("text:A+");
  await app.press("text:朱雀仿宋");
  await app.keyboard.press("escape");
  expect(app.shows("id:popup-content")).toBe(false);
  await app.press("id:bookshelf-tab-weread");
  await app.waitFor("id:shelf-open-weread:wr0");
  await app.press("id:shelf-open-weread:wr0");
  await app.waitFor("text:测试简介");
  expect(app.shows("id:details-read")).toBe(true);
  expect(app.shows("text:我的划线 9")).toBe(true);
  await app.waitFor("text:热门划线 976");
  await app.press("id:details-popular");
  await app.waitFor("id:quote-copy-0");
  expect(size()).toBe(after);
  expect(app.shows("text:热门划线 976")).toBe(true);
  expect(app.shows("text:18,324 人划线")).toBe(true);
  await app.press("id:quote-copy-0");
  expect(app.clipboard()).toBe("金句 wr0 0 0");
  await app.press("id:shelf-chapters");
  await app.waitFor("id:shelf-chapter-139");
  await app.press("id:shelf-chapter-139");
  expect(app.shows("text:热门划线 976")).toBe(true);
  await app.waitFor("id:quote-poster-0");
  await app.press("id:quote-poster-0");
  expect(app.shows("text:金句 wr0 139 0 / 云端书 0")).toBe(true);
  await app.press("id:shelf-aa");
  expect(app.shows("text:17px")).toBe(true);
  await app.press("id:popup-dismiss");
  await app.press("id:shelf-title-weread:wr1");
  await app.waitFor("text:金句 wr1 0 0");
  await app.press("id:quote-copy-0");
  expect(app.clipboard()).toBe("金句 wr1 0 0");
  await app.press("id:shelf-mine");
  await app.waitFor("text:原句 weread:wr1");
  await app.press("text:复制含出处");
  expect(app.clipboard()).toBe("原句 weread:wr1\n——《云端书 1》 · 作者");
});

test("书架内发现支持原路返回，保留列表、选书和分章", async () => {
  using app = await open("./Shelf.tsx", { platform: "macos" });
  await app.setViewport(1150, 800);
  await app.waitFor("id:shelf-list-toggle");
  expect(app.texts().includes("书架")).toBe(false);
  await app.press("id:shelf-list-toggle");
  await app.press("id:bookshelf-import-more-btn");
  await app.waitFor("id:shelf-import-folder");
  await app.press("id:shelf-discover-menu");
  await app.waitFor("id:shelf-discovery-back");
  await app.waitFor("text:静态书目 1");
  expect(app.shows("text:✓ 想读")).toBe(false);
  expect(app.shows("id:bookshelf-import-more-btn")).toBe(false);
  await app.press("id:shelf-discovery-back");
  await app.waitFor("id:local-list");
  expect(app.shows("id:shelf-import-folder")).toBe(false);
  await app.press("id:bookshelf-tab-weread");
  await app.waitFor("id:shelf-notes-weread:wr1");
  expect(app.shows("text:同步书架与笔记")).toBe(true);
  expect(app.shows("text:导入本地书架")).toBe(true);
  await app.press("id:shelf-notes-weread:wr1");
  await app.press("id:shelf-popular");
  await app.press("id:shelf-chapters");
  await app.waitFor("id:shelf-chapter-139");
  await app.press("id:shelf-chapter-139");
  expect(app.shows("text:热门划线 976")).toBe(true);
  await app.waitFor("text:金句 wr1 139 0");
  await app.press("id:shelf-discover");
  await app.waitFor("id:shelf-discovery-back");
  await app.waitFor("text:静态书目 1");
  await app.waitFor("text:✓ 想读");
  await app.press("id:shelf-discovery-back");
  await app.waitFor("text:金句 wr1 139 0");
  expect(app.shows("id:shelf-discovery")).toBe(false);
});

test("微信读书在书架内暂停、隐藏和恢复，不丢失当前书摘", async () => {
  using app = await open("./Shelf.tsx", { platform: "macos" });
  await app.setViewport(1150,800);
  await app.press("id:bookshelf-tab-weread");
  await app.press("id:shelf-title-weread:wr1");
  await app.waitFor("id:shelf-notes");
  await app.press("id:wr-settings");
  await app.waitFor("id:wr-pause-wr0");
  await app.press("id:wr-pause-wr0");
  await app.waitFor("text:恢复同步");
  await app.press("id:wr-hide-wr0");
  await app.press("id:wr-close");
  await app.waitFor("id:shelf-notes");
  expect(app.shows("id:shelf-open-weread:wr0")).toBe(false);
  await app.press("id:wr-settings");
  await app.press("id:wr-filter-hidden");
  await app.press("id:wr-hide-wr0");
  await app.press("id:wr-close");
  await app.waitFor("id:shelf-open-weread:wr0");
});

test("WebDAV 未配置时不打扰顶栏，配置同步后显示状态图标与云端书角标", async () => {
  using app = await open("./Shelf.tsx", { platform: "macos" });
  await app.setViewport(1150, 800);
  await app.waitFor("id:shelf-open-local0");
  expect(app.shows("id:bookshelf-webdav-sync-btn")).toBe(false);
  expect(app.shows("id:shelf-cloud-badge-local1")).toBe(true);

  await app.press("id:bookshelf-import-more-btn");
  await app.waitFor("id:shelf-webdav-menu");
  await app.press("id:shelf-webdav-menu");
  await app.waitFor("id:webdav-settings");

  // 默认优先展示免密码的本机云盘（如 iCloud 云盘），一键开启同步
  await app.waitFor("id:webdav-detected-icloud");
  await app.press("id:webdav-mode-webdav");
  await app.press("id:webdav-preset-nutstore");
  // 坚果云默认隐藏固定网盘地址，并提供一键直达安全页与剪贴板填密按钮
  await app.waitFor("id:webdav-nutstore-open");
  await app.waitFor("id:webdav-paste-pass");
  expect(app.shows("id:webdav-url-input")).toBe(false);

  await app.type("id:webdav-user-input", "reader@example.com");
  await app.type("id:webdav-pass-input", "app-token-123");
  await app.press("id:webdav-test-btn");
  await app.waitFor("text:✓ 连接正常 · 42ms · 发现 3 本已有电子书");

  await app.press("id:webdav-save-btn");
  await app.waitFor("text:✓ 同步完成：已是最新");
  // 保存后自动收起表单，仅保留简洁状态卡片与「修改配置」
  await app.waitFor("id:webdav-edit-toggle");
  expect(app.shows("id:webdav-user-input")).toBe(false);
  await app.press("id:webdav-modal-close");
  await app.waitFor("id:bookshelf-webdav-sync-btn");

  // 浏览云端目录挑书：进入子文件夹并批量加入书架
  await app.press("id:bookshelf-import-more-btn");
  await app.waitFor("id:shelf-webdav-browse");
  await app.press("id:shelf-webdav-browse");
  await app.waitFor("id:webdav-browser-modal");
  await app.waitFor("id:webdav-browse-item-历史");
  await app.press("text:历史");
  await app.waitFor("id:webdav-browse-item-资治通鉴.epub");
  await app.press("id:webdav-browser-select-all");
  await app.waitFor("id:webdav-browser-batch-add");
  await app.press("id:webdav-browser-batch-add");
  await app.waitFor("text:打开阅读");
  await app.press("id:webdav-browser-close");
});

test("发现好书换词后只接受当前请求，空结果、断网和清空各有反馈", async () => {
  using app = await open("./Shelf.tsx", { platform: "macos", locale: "zh-CN" });
  await app.setViewport(1080, 680);
  await app.waitFor("id:bookshelf-import-more-btn");
  await app.press("id:bookshelf-import-more-btn");
  await app.press("id:shelf-discover-menu");
  await app.waitFor("text:静态书目 1");
  await app.press("text:我的清单 (0)");
  await app.waitFor("id:book-search-empty");
  await app.press("id:book-search-reset");
  await app.waitFor("text:静态书目 1");

  const field = "id:discover-book-query";
  expect(app.shows("text:未评分新书")).toBe(false);
  await app.type(field, "new author");
  await app.waitFor("text:未评分新书");
  await app.clear(field);
  await app.waitFor("text:静态书目 1");
  for (const tab of ["公开书源 · Gutenberg", "乔木书库"]) {
    await app.press("text:" + tab);
    await app.waitFor(tab === "乔木书库" ? "text:搜乔木书库" : "text:搜索公版书");
    await app.type(field, "slow");
    await app.submit(field);
    await app.clear(field);
    await app.type(field, "new");
    await app.submit(field);
    await app.waitFor("text:书目 new");
    await app.wait(1850);
    expect(app.shows("text:书目 slow")).toBe(false);
    expect(app.shows("text:书目 new")).toBe(true);
    await app.clear(field);
    expect(app.shows("text:书目 new")).toBe(false);
    await app.type(field, "none");
    await app.submit(field);
    await app.waitFor("id:book-search-empty");
    await app.clear(field);
    await app.type(field, "offline");
    await app.submit(field);
    await app.waitFor("id:book-search-retry");
    await app.clear(field);
    expect(app.shows("id:book-search-retry")).toBe(false);
  }
});
