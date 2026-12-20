/**
 * [INPUT]: 视频原文选择与编辑参数、历史作品记录及独立测试窗口。
 * [OUTPUT]: 验证默认制作模式、风格顺序、改写风格、单次重绘、来源授权、主副语言、字幕、重做与画幅。
 * [POS]: 保证旧作品可读，避免搜索词跨任务复用。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";
import {
  parseVideoArtifactBlock, readVideoDefaultsFromSettings, serializeVideoArtifactBlock,
  videoLanguages, videoRunOptions, videoTimingSummary, VIDEO_CREATIVE_STYLES,
} from "../src/utils/videoArtifacts";
import { articleVideoSource, mediaVideoSource, bookVideoSource, boundVideoSource } from "../src/utils/videoSource";

test("全文、字幕结论和选文优先，发布包不暴露本地路径和查询令牌", async () => {
  const article = {
    contentHtml: "<script>ignore()</script><p>" + "讨论".repeat(8800) + "结论</p>",
    rewriteBody: "改写稿", summary: "摘要", origin: "personal" as const, link: "https://example.org/blog?token=private#x",
  };
  const source = articleVideoSource(article);
  expect(source.sourceText.endsWith("结论")).toBe(true);
  expect(articleVideoSource({ ...article, contentHtml: "" }).sourceText).toBe("改写稿");
  expect(source.sourceText.includes("ignore")).toBe(false);
  expect(source.sourceUrl).toBe("https://example.org/blog");
  expect(articleVideoSource({ ...article, link: "file:///private/book" }).sourceUrl).toBeUndefined();
  expect(articleVideoSource({ ...article, link: "https://user:secret@example.org/path" }).sourceUrl).toBeUndefined();
  const media = mediaVideoSource({
    episode: { id: "ep", showId: "s", guid: "g", title: "河流", progress: 0, hasTranscript: true,
      deep: false, link: "https://www.youtube.com/watch?v=test-id&token=hidden" },
    transcript: { episodeId: "ep", source: "test", language: "zh",
      segments: Array.from({ length: 300 }, (_, i) => ({ start: i, end: i + 1, text: "第" + i + "句" })) },
    deepArticle: "摘要", guide: "导读",
  });
  expect(media.sourceText.endsWith("第299句")).toBe(true);
  expect(media.sourceUrl).toBe("https://www.youtube.com/watch?v=test-id");
  const chapter = "章节".repeat(18000);
  expect((await bookVideoSource("", async () => chapter)).sourceText).toBe(chapter);
  expect((await bookVideoSource("选文", async () => chapter)).sourceText).toBe("选文");
  const huge = boundVideoSource("开头" + "大".repeat(250000) + "末段");
  expect(huge.length).toBeLessThan(241000);
  expect(huge.startsWith("开头") && huge.endsWith("末段")).toBe(true);
});

test("未授权的联网选项、冲突语言和旧作品都有安全默认值", () => {
  const defaults = readVideoDefaultsFromSettings({ researchMode: "auto", videoSecondaryLang: "日本語" });
  expect(defaults.quality).toBe("1080p");
  expect(defaults.secondaryLang).toBe("ja");
  expect(videoLanguages("en", "en").secondaryLang).toBe("zh");
  expect(videoLanguages("zh", "Français").secondaryLang).toBe("fr");
  const plain = videoRunOptions(defaults);
  expect(plain.productionMode).toBe("custom");
  expect(readVideoDefaultsFromSettings({ videoProductionMode: "old" }).productionMode).toBe("custom");
  for (const mode of ["studio", "preview", "custom"] as const) {
    const saved = readVideoDefaultsFromSettings({ videoProductionMode: mode });
    expect(videoRunOptions(saved).productionMode).toBe(mode);
  }
  expect(plain.researchMode).toBe("off");
  expect(plain.useSourceImages).toBe(false);
  const authorized = videoRunOptions(defaults, {
    mode: "create", researchMode: "off", researchQuery: "", useSourceImages: true,
  });
  expect(authorized.useSourceImages).toBe(true);
  const preview = videoRunOptions({ ...defaults, productionMode: "preview" });
  expect(preview.enableKeyArt).toBe(false);
  expect(preview.enableVlmCritique).toBe(false);
  const disabled = videoRunOptions(defaults, { mode: "create", researchMode: "off", researchQuery: "私密内容" });
  expect(disabled.researchQuery).toBeUndefined();
  const old = parseVideoArtifactBlock('{"id":"old","mp4Url":"file:///a.mp4"}')!;
  expect(old.kitPath).toBeUndefined();
  const raw = serializeVideoArtifactBlock({ ...old, kitPath: "/kit", scenes: ["开头", "结尾"], timingsMs: { render: 3200 } });
  const restored = parseVideoArtifactBlock(raw.split("\n")[1])!;
  expect(restored.scenes).toEqual(["开头", "结尾"]);
  expect(videoTimingSummary(restored)).toBe("渲染 3.2 秒");
});

test("自动匹配仍是默认，前排提供不同媒介，旧预设继续可读", () => {
  const labels = VIDEO_CREATIVE_STYLES.map((style) => style.label);
  expect(labels.slice(0, 2)).toEqual(["自动匹配", "黏土片场"]);
  expect(readVideoDefaultsFromSettings().creativeHint).toBe("auto");
  for (const label of ["毛毡定格", "透明剖面", "逐格手绘", "像素漫游", "棚拍光影"]) {
    expect(labels.slice(0, 7).includes(label)).toBe(true);
  }
  for (const label of ["黏土定格", "水墨长卷", "彩绘皮影"]) {
    expect(labels.indexOf(label)).toBeGreaterThan(6);
    const saved = VIDEO_CREATIVE_STYLES.find((style) => style.label === label)!.id;
    expect(readVideoDefaultsFromSettings({ videoCreativeStyle: saved }).creativeHint).toBe(saved);
  }
});

test("换风格按次覆盖，旧作品和新作品保留完整提示", () => {
  const names = VIDEO_CREATIVE_STYLES.map((s) => s.label);
  expect(new Set(names).size).toBe(names.length);
  expect(new Set(VIDEO_CREATIVE_STYLES.map((s) => s.id)).size).toBe(names.length);
  const custom = "光从窗棂掠过画面，影子留在桌上";
  const defaults = readVideoDefaultsFromSettings({ videoCreativeStyle: custom, videoProductionMode: "preview" });
  const restyle = { mode: "restyle", sourceJobId: "test-clip" } as const;
  for (const style of VIDEO_CREATIVE_STYLES) {
    const result = videoRunOptions(defaults, { ...restyle, creativeHint: style.id });
    expect(result.creativeHint).toBe(style.id);
    expect(result.productionMode).toBe("custom");
    expect(result.sourceJobId).toBe(restyle.sourceJobId);
    expect(result.researchMode).toBe("off");
    expect(result.useSourceImages).toBe(false);
  }
  expect(videoRunOptions(defaults, { ...restyle, creativeHint: "   " }).creativeHint).toBe("auto");
  expect(videoRunOptions(defaults, restyle).creativeHint).toBe(custom);
  expect(videoRunOptions(defaults).creativeHint).toBe(custom);
  expect(videoRunOptions(defaults).productionMode).toBe("preview");
});

test("窄栏新建、保留配音换风格与改写提示互不串用", async () => {
  using app = await open("./VideoStudio.tsx", { locale: "zh-CN" });
  await app.setViewport(350, 720);
  await app.press("text:配音与画面");
  await app.waitFor("id:video-style");
  expect(app.layout("id:video-style")?.width ?? 0).toBeGreaterThan(140);
  await app.press("id:video-style");
  await app.press("text:毛毡定格");
  await app.press("id:video-submit");
  await app.waitFor("text:custom new 毛毡定格");
  await app.press("text:显示成片");
  await app.press("text:编辑");
  await app.press("id:video-edit");
  await app.press("text:更换风格");
  await app.press("id:video-style");
  await app.press("text:透明剖面");
  await app.press("text:开始制作");
  await app.waitFor("text:custom test-clip 透明剖面");
  await app.press("text:编辑");
  await app.press("id:video-edit");
  await app.press("text:更换风格");
  await app.press("text:编辑提示");
  await app.type("id:video-style-input", "地下暗河");
  await app.press("text:开始制作");
  await app.waitFor("text:custom test-clip 地下暗河");
  await app.press("text:制作视频");
  await app.press("id:video-submit");
  await app.waitFor("text:custom new 毛毡定格");
});

test("隐藏字幕时跳过翻译，再次显示时保留双语偏好", () => {
  const hidden = readVideoDefaultsFromSettings({
    videoShowSubtitles: false, videoBilingualSubtitles: true, videoSecondaryLang: "日本語",
  });
  expect(videoRunOptions(hidden).bilingualSubtitles).toBe(false);
  const shown = { ...hidden, showSubtitles: true };
  expect(videoRunOptions(shown).secondaryLang).toBe("ja");
  expect(videoRunOptions(shown).bilingualSubtitles).toBe(true);
  expect(videoRunOptions({ ...shown, bilingualSubtitles: false }).bilingualSubtitles).toBe(false);
});

test("窄栏切换主语言与副字幕，联网词只随本次提交", async () => {
  using app = await open("./VideoStudio.tsx", { locale: "zh-CN" });
  await app.setViewport(350, 720);
  await app.waitFor("id:video-primary");
  expect(app.layout("id:video-primary")?.width ?? 0).toBeGreaterThan(100);
  await app.press("id:video-primary");
  await app.press("text:日语");
  await app.press("id:video-secondary");
  await app.press("text:中文");
  await app.press("id:video-research");
  await app.press("text:深度研究");
  await app.waitFor("text:请填写公开关键词");
  await app.type("id:video-query", "tide");
  await app.press("id:video-submit");
  await app.waitFor("text:create ja zh deep tide 9:16");
  await app.press("text:显示成片");
  await app.press("text:制作视频");
  await app.press("id:video-submit");
  await app.waitFor("text:create ja zh off 9:16");
});

test("从作品打开发布素材，重做第二镜、换画幅并应用分镜稿", async () => {
  using app = await open("./VideoStudio.tsx", { locale: "zh-CN" });
  await app.press("text:显示成片");
  await app.press("text:发布素材");
  await app.waitFor("text:打开发布素材 /video.mp4");
  await app.press("text:编辑");
  await app.press("id:video-scene");
  await app.press("text:2 · 月球引力");
  await app.type("id:video-instruction", "改用轨道图");
  await app.press("text:开始制作");
  await app.waitFor("text:reshoot zh en off 9:16 1 改用轨道图");
  await app.press("text:编辑");
  await app.press("id:video-edit");
  await app.press("text:更换画幅");
  await app.press("id:video-reframe");
  await app.press("text:16:9 横屏");
  await app.press("text:开始制作");
  await app.waitFor("text:reframe zh en off 16:9");
  await app.press("text:编辑");
  await app.press("id:video-edit");
  await app.press("text:应用分镜稿");
  await app.waitFor("text:读取配套目录中编辑后的 storyboard.json，重制有变化的镜头。");
  await app.press("text:开始制作");
  await app.waitFor("text:manuscript zh en off 9:16");
});

test("从输入框提交会携带本次配图授权，关闭面板后不再携带", async () => {
  using app = await open("./VideoStudio.tsx", { locale: "zh-CN" });
  await app.press("text:配音与画面");
  await app.press("id:video-authorize-images");
  await app.press("id:composer");
  await app.waitFor("text:使用配图");
  await app.press("text:显示成片");
  await app.press("text:制作视频");
  await app.press("id:video-submit");
  await app.waitFor("text:不使用配图");
});
