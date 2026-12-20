/**
 * [INPUT]: ArticleReader、内存文章和可延迟的翻译接口。
 * [OUTPUT]: 记录请求段数，模拟第 48 段漏译、重复原文和切换文章。
 * [POS]: Bilingual.test.ts 驱动真实阅读器。所有内容均为合成数据。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import "../src/store/firstTouch";
import "../src/store/briefingVideo";
import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { sipApi } from "../src/api/client";
import { ArticleReader } from "../src/components/ArticleReader";
import { activeArticle, articleVersion } from "../src/store/appStore";
import { clearPrefetchCache } from "../src/utils/articlePrefetch";
import type { RssArticle } from "../src/types";

function article(id: string, size: number): RssArticle {
  const texts = Array.from({ length: size }, (_, i) => "<p>Read chapter " + (i + 1) + " about rivers.</p>");
  return {
    id, title: "A walk along the river", origin: "personal", sourceId: "fixture", sourceName: "试读",
    contentHtml: texts.join("") + texts[0], link: "https://example.org/" + id, summary: "",
    publishedTs: 0, isRead: true, isBookmarked: false, hasRewrite: false, hasTranslation: false,
  };
}

const long = article("long", 97);
const short = article("short", 1);
const delayed = article("delayed", 68);
const requests = signal<string[]>([]);
let finish: (() => void) | undefined;
let missed = false;
clearPrefetchCache();
articleVersion.set("original");
sipApi.getArticleArchiveStatus = async () => ({ archived: false, bytes: 0 });
sipApi.getAmbientConnections = async () => ({ connections: [] });
sipApi.translateBilingualParagraphs = async (batch) => {
  const id = activeArticle()?.id;
  requests.update((prev) => [...prev, id + "/" + batch.length]);
  if (id === "delayed") await new Promise<void>((resolve) => { finish = resolve; });
  const translations = batch.map((text) => {
    const number = text.match(/\d+/)?.[0];
    if (id === "long" && number === "48" && !missed) {
      missed = true;
      return null;
    }
    return "河流篇第 " + number + " 章";
  });
  return { translations, engine: "mock" };
};
activeArticle.set(long);

mount(() => (
  <Window id="main" title="分批翻译" defaultSize={{ width: 1200, height: 800 }}>
    <View class="flex-1">
      <View class="flex-row gap-4">
        <View testID="long" onPress={() => activeArticle.set(long)}><Text>长文</Text></View>
        <View testID="short" onPress={() => activeArticle.set(short)}><Text>短文</Text></View>
        <View testID="delayed" onPress={() => activeArticle.set(delayed)}><Text>慢响应</Text></View>
        <View testID="finish" onPress={() => finish?.()}><Text>完成</Text></View>
        <Text>{"请求 " + requests().join(",") + " 完毕"}</Text>
      </View>
      <ArticleReader />
    </View>
  </Window>
));
