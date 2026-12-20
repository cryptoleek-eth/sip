/**
 * [INPUT]: sipApi 读取内置榜单，bookStore 提供本地书名。
 * [OUTPUT]: 共享静态书目、质量排序与 matchesBookName 检索。检索命中也包含无评分书目。按当前窗口的搜索、主题和个人清单筛选。
 * [POS]: 书架和全局发现共用。只缓存静态数据，读取失败后允许重试。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed } from "nsh";
import { sipApi } from "../api/client";
import { books } from "../store/bookStore";
import type { HackerBookEntry } from "../types";

export type Ranking = "best" | "top" | "lindy" | "foryou" | "mine";
interface Topic {
  slug: string;
  name: string;
  en?: string;
  n?: number;
}
export interface Catalog {
  entries: HackerBookEntry[];
  ranked: HackerBookEntry[];
  topics: Topic[];
}

// 保留完整榜序，搜索取够首屏就停止。无评分书只参与关键词搜索。
export function rankCatalog(entries: HackerBookEntry[]) {
  return [...entries].sort((a, b) =>
    (b.q ?? -Infinity) - (a.q ?? -Infinity) || (b.ru ?? 0) - (a.ru ?? 0)
  );
}

let catalogRequest: Promise<Catalog> | undefined;
export function loadCatalog() {
  if (!catalogRequest) {
    catalogRequest = Promise.all([sipApi.hackerbooksFetch("books"), sipApi.hackerbooksFetch("topics")])
      .then(([b, t]) => {
        if (!Array.isArray(b.data) || !Array.isArray(t.data)) throw new Error("内置书目格式错误");
        const entries = b.data as HackerBookEntry[];
        const topics = (t.data as Topic[]).filter((t) => t.slug !== "other").slice(0, 18);
        return { entries, topics, ranked: rankCatalog(entries) };
      })
      .catch((error) => {
        catalogRequest = undefined;
        throw error;
      });
  }
  return catalogRequest;
}

// 书目载入后只读。命令面板与书架复用书名和作者索引。
const names = new WeakMap<HackerBookEntry, string>();
export function matchesBookName(book: HackerBookEntry, lowerQuery: string) {
  let name = names.get(book);
  if (name === undefined) {
    name = `${book.t} ${book.tz || ""} ${(book.a || []).join(" ")}`.toLowerCase();
    names.set(book, name);
  }
  return name.includes(lowerQuery);
}

export function visibleBooks(
  catalog: () => Catalog | null,
  sharedQuery: () => string,
  hbTopic: () => string,
  hbView: () => Ranking,
  hbLists: () => { want: string[]; read: string[] },
) {
  const localTitleSet = computed(() => {
    const s = new Set<string>();
    for (const b of books()) {
      s.add(b.title.toLowerCase().trim());
    }
    return s;
  });

  // 词变化只筛选。榜单、清单或书架变化才重排对应榜单。
  const ordered = computed(() => {
    const data = catalog();
    if (!data) return [];
    const v = hbView();
    if (v === "best") return data.ranked;
    const all = data.entries;
    if (v === "top") {
      return [...all].sort((a, b) => (b.s ?? 0) - (a.s ?? 0) || (b.u ?? 0) - (a.u ?? 0));
    }
    if (v === "lindy") {
      const cut = new Date().getFullYear() - 30;
      return all
        .filter((b) => typeof b.y === "number" && b.y <= cut && (b.q ?? 0) > 0)
        .sort((a, b) => (b.q ?? 0) - (a.q ?? 0));
    }
    const lists = hbLists();
    const seedIds = new Set([...lists.want, ...lists.read]);
    if (v === "mine") return all.filter((b) => seedIds.has(b.id));
    const topicScore = new Map<string, number>();
    const local = localTitleSet();
    for (const b of all) {
      if (seedIds.has(b.id) || local.has(b.t.toLowerCase()) || (b.tz && local.has(b.tz.toLowerCase()))) {
        for (const slug of b.tp || []) topicScore.set(slug, (topicScore.get(slug) || 0) + 1);
      }
    }
    return all.filter((b) => !seedIds.has(b.id))
      .map((book) => ({
        book,
        score: (book.tp || []).reduce((sum, key) => sum + (topicScore.get(key) || 0), 0),
      }))
      .sort((a, b) => b.score - a.score || (b.book.q ?? 0) - (a.book.q ?? 0))
      .map((item) => item.book);
  });

  return computed(() => {
    const q = sharedQuery().trim().toLowerCase();
    const topic = hbTopic();
    const view = hbView();
    const limit = view === "mine" ? 60 : view === "foryou" ? 40 : 50;
    const matches: HackerBookEntry[] = [];
    for (const book of ordered()) {
      if (topic && !book.tp?.includes(topic)) continue;
      if (!q && view === "best" && book.q == null) continue;
      if (q && !matchesBookName(book, q)) continue;
      matches.push(book);
      if (matches.length === limit) break;
    }
    return matches;
  });
}
