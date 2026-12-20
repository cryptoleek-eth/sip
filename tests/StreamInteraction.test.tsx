/**
 * [INPUT]: appStore 的打开、同步和标记操作。sipApi 替身控制请求完成顺序。
 * [OUTPUT]: 验证慢正文不覆盖手动标记。验证空列表首次同步和搜索的边界。
 * [POS]: 用确定的请求顺序复现阅读时的并发操作。不依赖外部服务。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "nsh/test";
import { sipApi } from "../src/api/client";
import {
  activeArticle, activeChannel, articles, loadCurrentStream, openArticle, personalFeeds,
  searchQuery, selectedArticleId, streamFilter, streamLoading, toggleArticleBookmark, toggleArticleRead,
} from "../src/store/appStore";
import type { RssArticle } from "../src/types";
import { clearPrefetchCache, setPrefetchedArticle } from "../src/utils/articlePrefetch";

const sample: RssArticle = {
  id: "delayed-detail", sourceId: "reader", sourceName: "阅读清单", origin: "personal",
  title: "晚到的正文", titleZh: "晚到的正文", summary: "", link: "", publishedTs: 1,
  isRead: false, isBookmarked: true, hasRewrite: true, hasTranslation: false,
  labels: [], triageStatus: "", readingMinutes: 1, highlightCount: 0, rewriteBody: "阅读样本",
};

test("等待正文时取消收藏并标为未读，响应不能恢复旧收藏或已读状态", async () => {
  const { getArticle, setArticleRead, setArticleBookmark } = sipApi;
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => { finish = resolve; });
  try {
    clearPrefetchCache();
    activeChannel.set({ mode: "personal", label: "订阅" });
    personalFeeds.set([{ id: "reader", title: "阅读清单", url: "https://example.org/rss", unreadCount: 1,
      groupName: "", updatedAt: 1, feedKind: "rss" }]);
    articles.set([sample]);
    setPrefetchedArticle({ ...sample, isBookmarked: false }, []);
    sipApi.getArticle = async () => {
      await gate;
      return { article: { ...sample, isRead: true, rewriteBody: "完整正文" } };
    };
    sipApi.setArticleRead = sipApi.setArticleBookmark = async () => ({ ok: true });
    const opening = openArticle(sample.id);
    expect(activeArticle()?.isBookmarked).toBe(true);
    await toggleArticleBookmark(activeArticle()!);
    await toggleArticleRead(activeArticle()!);
    finish();
    await opening;
    expect(activeArticle()?.rewriteBody).toBe("完整正文");
    for (const row of [articles()[0], activeArticle()]) {
      expect(row?.isRead).toBe(false);
      expect(row?.isBookmarked).toBe(false);
    }
    expect(personalFeeds()[0].unreadCount).toBe(1);
  } finally {
    finish();
    Object.assign(sipApi, { getArticle, setArticleRead, setArticleBookmark });
    clearPrefetchCache();
  }
});

test("精选首次空库只同步一次，空搜索结果不触发整栏同步", async () => {
  const { syncQiaomu, listArticles } = sipApi;
  let syncs = 0;
  try {
    activeChannel.set({ mode: "qiaomu", label: "精选栏目" });
    selectedArticleId.set(null);
    streamFilter.set("all");
    searchQuery.set("");
    sipApi.listArticles = async () => ({ articles: [] });
    sipApi.syncQiaomu = async () => {
      syncs++;
      return { sources: [], sync: { count: 0, hasMore: false, nextCursor: null } };
    };
    expect(await loadCurrentStream(false)).toBe("synced");
    expect(syncs).toBe(1);
    searchQuery.set("没有匹配");
    await loadCurrentStream(false);
    expect(syncs).toBe(1);
    expect(streamLoading()).toBe(false);
  } finally {
    searchQuery.set("");
    Object.assign(sipApi, { syncQiaomu, listArticles });
  }
});
