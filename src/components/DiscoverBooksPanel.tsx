/**
 * [INPUT]: BookSearchState 按书源隔离查询与反馈。depends on nsh primitives (Image, openUrl, Scroll, computed, effect, signal, Text, View), Input from "nsh/base", sipApi, appStore, bookStore, hackerBooks, Icons, SipButton
 * [OUTPUT]: exports DiscoverBooksPanel uniting Hacker Books rankings/local recommendations/HN reviews, Project Gutenberg OPDS search & download, and opt-in Qiaomu Ebook Library (ebook-mcp.qiaomu.ai)
 * [POS]: 书架内的「发现好书」与全局发现页共用书源和搜索。详情在书目下展开。导航由宿主提供。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, effect, Image, openUrl, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { sipApi } from "../api/client";
import { notify, pendingDiscoverBookQuery } from "../store/appStore";
import { loadCatalog, visibleBooks, type Catalog, type Ranking } from "./hackerBooks";
import { bookServer, openBookReader, reloadBooks } from "../store/bookStore";
import type { GutenbergResult, HackerBookEntry, QiaomuEbookCandidate } from "../types";
import {
  BookOpen,
  Check,
  Download,
  ExternalLink,
  Heart,
  Ico,
  Search,
  X,
} from "./Icons";
import { SipSpinner } from "./SipArt";
import { SipButton } from "./SipButton";
import { BookSearchState, createBookSearch } from "./BookSearchState";
import { DiscoverFilterInput } from "./DiscoverPrimitives";

interface HbDetail {
  id: string;
  dz?: string;
  desc?: string;
  stance?: { r?: number; n?: number; c?: number };
  why?: { why?: string[]; fit?: string; warn?: string };
  comments?: { id: number; by?: string; x: string; zh?: string; sv?: string }[];
  related?: string[];
}

export function DiscoverBooksPanel() {
  const sourceTab = signal<"hackerbooks" | "gutenberg" | "qiaomu">("hackerbooks");
  const sharedQuery = signal("");

  // ── 1. Hacker Books State ──────────────────────────────────────────────────
  const catalog = signal<Catalog | null>(null);
  const hbLoading = signal(true);
  const hbTopics = computed(() => catalog()?.topics ?? []);
  const hbView = signal<Ranking>("best");
  const hbTopic = signal<string>("");
  const hbLists = signal<{ want: string[]; read: string[] }>({ want: [], read: [] });
  const hbDetailBook = signal<HackerBookEntry | null>(null);
  const hbDetailData = signal<HbDetail | null>(null);
  const hbDetailLoading = signal(false);

  // ── 2. Project Gutenberg State ─────────────────────────────────────────────
  const gut = createBookSearch(sharedQuery, sipApi.gutenbergSearch);
  const gutDownloadingId = signal<string | null>(null);
  const gutImportedMap = signal<Record<string, string>>({});

  // ── 3. Qiaomu Ebook Library (ebook-mcp.qiaomu.ai) State ────────────────────
  const qmChecked = signal(false);
  const qmActivated = signal(false);
  const qmProfile = signal<Record<string, unknown> | null>(null);
  const qmCodeInput = signal("");
  const qmActivating = signal(false);
  const qm = createBookSearch(sharedQuery, sipApi.qiaomuEbookSearch);
  const qmFormatFilter = signal("all");
  const qmDownloadingId = signal<string | null>(null);
  const qmImportedMap = signal<Record<string, string>>({});

  function setQuery(q: string) {
    if (sharedQuery().trim() !== q.trim()) {
      gut.reset();
      qm.reset();
      hbDetailBook.set(null);
    }
    sharedQuery.set(q);
  }

  effect(() => {
    const pq = pendingDiscoverBookQuery();
    if (pq !== null) {
      pendingDiscoverBookQuery.set(null);
      sourceTab.set("hackerbooks");
      setQuery(pq);
      hbView.set("best");
      hbTopic.set("");
    }
  });

  async function ensureHackerBooksLoaded() {
    hbLoading.set(true);
    try {
      const [data, lists] = await Promise.all([loadCatalog(), sipApi.hackerbooksLists()]);
      hbLists.set(lists);
      catalog.set(data);
    } catch {
      catalog.set(null);
    } finally {
      hbLoading.set(false);
    }
  }

  async function ensureQiaomuStatus() {
    if (qmChecked()) return;
    qmChecked.set(true);
    try {
      const st = await sipApi.qiaomuEbookStatus();
      qmActivated.set(st.activated);
      qmProfile.set(st.profile ?? null);
    } catch {
      qmActivated.set(false);
    }
  }

  // Trigger initial Hacker Books load
  void ensureHackerBooksLoaded();

  const visibleHbBooks = visibleBooks(catalog, sharedQuery, hbTopic, hbView, hbLists);

  const emptyList = () => hbView() === "mine" && !hbLists().want.length && !hbLists().read.length;

  async function openHbDetail(book: HackerBookEntry) {
    if (hbDetailBook()?.id === book.id) {
      hbDetailBook.set(null);
      return;
    }
    hbDetailBook.set(book);
    hbDetailData.set(null);
    hbDetailLoading.set(true);
    try {
      const res = await sipApi.hackerbooksFetch("detail", book.id);
      if (hbDetailBook()?.id === book.id) hbDetailData.set(res.data as HbDetail);
    } catch (e) {
      notify(`加载图书详情失败：${String(e)}`, "error");
    } finally {
      if (hbDetailBook()?.id === book.id) hbDetailLoading.set(false);
    }
  }

  async function toggleHbList(workId: string, kind: "want" | "read") {
    try {
      const next = await sipApi.hackerbooksToggleList(workId, kind);
      hbLists.set(next);
    } catch (e) {
      notify(`更新清单失败：${String(e)}`, "error");
    }
  }

  async function downloadGutenberg(item: GutenbergResult) {
    if (gutDownloadingId()) return;
    gutDownloadingId.set(item.id);
    try {
      const res = await sipApi.gutenbergDownload(item.id, item.title, item.author);
      gutImportedMap.update((m) => ({ ...m, [item.id]: res.book.id }));
      await reloadBooks();
      notify(`已下载并加入书架：《${res.book.title}》`);
    } catch (e) {
      notify(`下载失败：${String(e)}`, "error");
    } finally {
      gutDownloadingId.set(null);
    }
  }

  async function downloadQiaomu(item: QiaomuEbookCandidate) {
    if (qmDownloadingId()) return;
    qmDownloadingId.set(item.id);
    try {
      const res = await sipApi.qiaomuEbookDownload({
        candidateId: item.id,
        title: item.title,
        author: item.author,
      });
      qmImportedMap.update((m) => ({ ...m, [item.id]: res.book.id }));
      await reloadBooks();
      notify(`已加入书架：《${res.book.title}》`);
    } catch (e) {
      notify(`下载失败：${String(e)}`, "error");
    } finally {
      qmDownloadingId.set(null);
    }
  }

  const filteredQmResults = computed(() => {
    const f = qmFormatFilter();
    return qm.results().filter((r) => f === "all" || r.format.toLowerCase() === f);
  });

  const inlineDetail = (item: () => HackerBookEntry) => (
      <If when={hbDetailBook()?.id === item().id ? hbDetailBook() : null}>
        {(b) => (
          <View class="rounded-2xl border border-border bg-sidebar p-5 gap-3.5">
            <View class="flex-row items-start justify-between gap-3">
              <View class="flex-1 gap-1">
                <Text class="text-[16px] font-bold text-foreground">
                  {b().tz || b().t}
                </Text>
                <Text class="text-[12px] text-muted-foreground">
                  {(b().a || []).join(", ")} {b().y ? `· ${b().y}` : ""}
                </Text>
              </View>
              <View testID="hb-detail-close" onPress={() => hbDetailBook.set(null)} role="button" style={{ cursor: "pointer" }} class="p-1">
                <Ico icon={X} size={15} class="text-muted-foreground" />
              </View>
            </View>

            <View class="flex-row flex-wrap gap-2">
              <SipButton
                label="在 Gutenberg 搜公版书"
                icon={Search}
                variant="primary"
                onPress={() => {
                  setQuery([b().t, b().a?.[0]].filter(Boolean).join(" "));
                  sourceTab.set("gutenberg");
                  void gut.run();
                }}
              />
              <SipButton
                label="在乔木书库搜"
                icon={Search}
                variant="secondary"
                onPress={() => {
                  const q = b().tz || b().t;
                  setQuery(q);
                  sourceTab.set("qiaomu");
                  void ensureQiaomuStatus().then(() => {
                    if (qmActivated() && sourceTab() === "qiaomu" && sharedQuery() === q) void qm.run();
                  });
                }}
              />
              <SipButton
                label="豆瓣读书"
                icon={ExternalLink}
                variant="secondary"
                onPress={() =>
                  void openUrl(`https://www.douban.com/search?cat=1001&q=${encodeURIComponent(b().tz || b().t)}`)
                }
              />
              <SipButton
                label="微信读书"
                icon={ExternalLink}
                variant="secondary"
                onPress={() =>
                  void openUrl(`https://weread.qq.com/web/search/global?keyword=${encodeURIComponent(b().tz || b().t)}`)
                }
              />
            </View>

            <If when={hbDetailLoading()}>
              <View class="py-4 flex-row items-center gap-2">
                <SipSpinner size={14} />
                <Text class="text-[12px] text-muted-foreground">正在加载 HN 读者评论与阅读建议…</Text>
              </View>
            </If>

            <If when={!hbDetailLoading() ? hbDetailData() : null}>
              {(det) => (
                <View class="gap-3">
                  <If when={Boolean(det().dz || det().desc)}>
                    <Text class="text-[12.5px] leading-[20px] text-foreground">
                      {det().dz || det().desc}
                    </Text>
                  </If>
                  <If when={Boolean(det().why?.why?.length)}>
                    <View class="rounded-xl bg-card border border-border p-3.5 gap-1.5">
                      <Text class="text-[12px] font-semibold text-foreground">
                        为什么值得一读
                      </Text>
                      <Each of={det().why?.why || []}>
                        {(pt) => (
                          <Text class="text-[12px] leading-[18px] text-muted-foreground">
                            • {pt()}
                          </Text>
                        )}
                      </Each>
                    </View>
                  </If>
                  <If when={Boolean(det().comments?.length)}>
                    <View class="gap-2">
                      <Text class="text-[12px] font-semibold text-foreground">
                        Hacker News 精选书评
                      </Text>
                      <Each of={(det().comments || []).slice(0, 3)}>
                        {(c) => (
                          <View class="rounded-xl bg-card border border-border p-3 gap-1">
                            <Text class="text-[11px] font-medium text-muted-foreground">
                              {c().by || "HN 读者"} {c().sv === "c" ? "· 批判视角" : "· 推荐"}
                            </Text>
                            <Text class="text-[12px] leading-[19px] text-foreground">
                              {c().zh || c().x}
                            </Text>
                          </View>
                        )}
                      </Each>
                    </View>
                  </If>
                </View>
              )}
            </If>
          </View>
        )}
      </If>
  );

  return (
    <View class="gap-5 relative">
      {/* Sub-navigation & Shared Search Bar */}
      <View class="flex-row items-center justify-between flex-wrap gap-3">
        <View class="flex-row items-center rounded-xl bg-muted p-0.5">
          {(
            [
              ["hackerbooks", "Hacker Books 榜单"],
              ["gutenberg", "公开书源 · Gutenberg"],
              ["qiaomu", "乔木书库"],
            ] as const
          ).map(([key, label]) => (
            <View
              onPress={() => {
                sourceTab.set(key);
                if (key === "qiaomu") void ensureQiaomuStatus();
                if (key === "gutenberg" && sharedQuery().trim() && gut.phase() === "idle") {
                  void gut.run();
                }
              }}
              role="button"
              style={{ cursor: "pointer" }}
              class={
                sourceTab() === key
                  ? "rounded-lg bg-card border border-border/60 px-3 py-1"
                  : "rounded-lg hover:bg-accent px-3 py-1 active:opacity-75"
              }
            >
              <Text
                class={
                  sourceTab() === key
                    ? "text-[12px] font-medium text-foreground"
                    : "text-[12px] text-muted-foreground"
                }
              >
                {label}
              </Text>
            </View>
          ))}
        </View>

        <View class="flex-row items-center gap-2">
          <DiscoverFilterInput
            testID="discover-book-query"
            value={sharedQuery}
            onChange={setQuery}
            onSubmit={() => {
              if (sourceTab() === "gutenberg") void gut.run();
              if (sourceTab() === "qiaomu" && qmActivated()) void qm.run();
            }}
            placeholder="输入书名或作者…"
            width={260}
          />
          <If when={sourceTab() === "gutenberg"}>
            <SipButton
              size="sm"
              label="搜索公版书"
              loading={gut.busy}
              disabled={() => !sharedQuery().trim()}
              icon={Search}
              variant="primary"
              onPress={() => void gut.run()}
            />
          </If>
          <If when={sourceTab() === "qiaomu" && qmActivated()}>
            <SipButton
              size="sm"
              label="搜乔木书库"
              loading={qm.busy}
              disabled={() => !sharedQuery().trim()}
              icon={Search}
              variant="primary"
              onPress={() => void qm.run()}
            />
          </If>
        </View>
      </View>

      {/* ── SOURCE 1: HACKER BOOKS ──────────────────────────────────────────── */}
      <If when={sourceTab() === "hackerbooks"}>
        <View class="gap-3.5">
          {/* Views + Topic Strip */}
          <View class="flex-row items-center gap-2 flex-wrap">
            {(
              [
                ["best", "值得读"],
                ["top", "最多人提"],
                ["lindy", "经典常青"],
                ["foryou", "为你推荐（本地）"],
                ["mine", `我的清单 (${hbLists().want.length + hbLists().read.length})`],
              ] as const
            ).map(([k, lbl]) => (
              <View
                onPress={() => hbView.set(k)}
                role="button"
                style={{ cursor: "pointer" }}
                class={
                  hbView() === k
                    ? "rounded-md border border-sip-dot bg-sip-dot/10 px-2.5 py-1"
                    : "rounded-md border border-border hover:bg-accent px-2.5 py-1 active:opacity-75"
                }
              >
                <Text
                  class={
                    hbView() === k
                      ? "text-[11.5px] font-semibold text-sip-accent"
                      : "text-[11.5px] text-muted-foreground"
                  }
                >
                  {lbl}
                </Text>
              </View>
            ))}
          </View>

          <If when={hbTopics().length > 0}>
            <Scroll horizontal contentStyle={{ gap: 6, flexDirection: "row" }}>
              <View
                onPress={() => hbTopic.set("")}
                role="button"
                style={{ cursor: "pointer" }}
                class={!hbTopic() ? "rounded-full bg-primary px-2.5 py-1" : "rounded-full bg-muted hover:bg-accent px-2.5 py-1 active:opacity-75"}
              >
                <Text class={!hbTopic() ? "text-[11px] font-medium text-primary-foreground" : "text-[11px] text-muted-foreground"}>全部主题</Text>
              </View>
              <Each of={hbTopics()}>
                {(tp) => (
                  <View
                    onPress={() => hbTopic.set(hbTopic() === tp().slug ? "" : tp().slug)}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class={
                      hbTopic() === tp().slug
                        ? "rounded-full bg-primary px-2.5 py-1"
                        : "rounded-full bg-muted hover:bg-accent px-2.5 py-1 active:opacity-75"
                    }
                  >
                    <Text class={hbTopic() === tp().slug ? "text-[11px] font-medium text-primary-foreground" : "text-[11px] text-muted-foreground"}>
                      {tp().name}
                    </Text>
                  </View>
                )}
              </Each>
            </Scroll>
          </If>

          <If when={hbLoading()}>
            <View class="py-10 flex-row items-center justify-center gap-2">
              <SipSpinner size={18} />
              <Text class="text-[12.5px] text-muted-foreground">正在加载 Hacker Books 精选榜单…</Text>
            </View>
          </If>

          <If when={!hbLoading() && visibleHbBooks().length === 0}>
            <BookSearchState phase={() => catalog() ? "done" : "failed"} retry={ensureHackerBooksLoaded}
              failureHint="内置书目或个人清单读取失败，请重试。"
              title={emptyList() ? "清单里还没有书" : "未找到匹配的图书"}
              hint={emptyList() ? "在榜单里点「想读」或「读过」，就能在这里找到它。" : "换个关键词，或查看全部主题下的推荐。"}
              action={emptyList() ? "去看榜单" : "清除筛选"}
              reset={() => { setQuery(""); hbTopic.set(""); hbView.set("best"); }} />
          </If>
          <If when={!hbLoading() && visibleHbBooks().length > 0}>
            <View class="rounded-2xl border border-border overflow-hidden bg-card">
              <Each of={visibleHbBooks()}>
                {(item) => {
                  const isWant = () => hbLists().want.includes(item().id);
                  const isRead = () => hbLists().read.includes(item().id);
                  const coverUrl = () =>
                    bookServer() && (item().c ?? 0) > 0 ? `${bookServer()!.baseUrl}/hackerbooks/${item().c}` : "";
                  return (
                    <View>
                      <View
                        class="flex-row items-center gap-3.5 px-4 py-3 border-b border-border hover:bg-accent"
                      >
                        <View
                          testID={`hb-book-${item().id}`}
                          onPress={() => void openHbDetail(item())}
                          role="button"
                          style={{ cursor: "pointer" }}
                          class="flex-1 min-w-0 flex-row items-center gap-3.5 active:opacity-75"
                        >
                          <View
                            class="rounded-md overflow-hidden bg-muted items-center justify-center"
                            style={{ width: 42, height: 60, flexShrink: 0 }}
                          >
                            <If
                              when={Boolean(coverUrl())}
                              else={<Ico icon={BookOpen} size={16} class="text-muted-foreground" />}
                            >
                              <Image src={coverUrl()} style={{ width: 42, height: 60 }} class="object-cover" />
                            </If>
                          </View>
                          <View class="flex-1 min-w-0 gap-0.5">
                            <Text class="line-clamp-1 text-[13.5px] font-semibold text-foreground">
                              {item().tz || item().t}
                              {item().tz && item().tz !== item().t ? ` · ${item().t}` : ""}
                            </Text>
                            <Text class="line-clamp-1 text-[11.5px] text-muted-foreground">
                              {(item().a || []).join(", ")}
                              {item().y ? ` · ${item().y}` : ""}
                              {item().u ? ` · HN ${item().u} 次提及` : ""}
                            </Text>
                            <If when={Boolean(item().w)}>
                              <Text class="line-clamp-1 text-[11.5px] text-muted-foreground">{item().w}</Text>
                            </If>
                          </View>
                        </View>
                        <View class="flex-row items-center gap-1.5">
                          <View
                            onPress={() => {
                              void toggleHbList(item().id, "want");
                            }}
                            role="button"
                            style={{ cursor: "pointer" }}
                            class={
                              isWant()
                                ? "rounded-md border border-transparent bg-sip-dot/12 px-2 py-1 active:opacity-75"
                                : "rounded-md border border-border px-2 py-1 hover:bg-muted active:opacity-75"
                            }
                          >
                            <Text class={isWant() ? "text-[11px] font-semibold text-sip-accent" : "text-[11px] text-muted-foreground"}>
                              {isWant() ? "✓ 想读" : "想读"}
                            </Text>
                          </View>
                          <View
                            onPress={() => {
                              void toggleHbList(item().id, "read");
                            }}
                            role="button"
                            style={{ cursor: "pointer" }}
                            class={
                              isRead()
                                ? "rounded-md border border-transparent bg-primary px-2 py-1 active:opacity-75"
                                : "rounded-md border border-border px-2 py-1 hover:bg-muted active:opacity-75"
                            }
                          >
                            <Text class={isRead() ? "text-[11px] font-medium text-primary-foreground" : "text-[11px] text-muted-foreground"}>
                              {isRead() ? "✓ 读过" : "读过"}
                            </Text>
                          </View>
                        </View>
                      </View>
                      {inlineDetail(item)}
                    </View>
                  );
                }}
              </Each>
            </View>
          </If>
        </View>
      </If>

      {/* ── SOURCE 2: PROJECT GUTENBERG + EXTERNAL PUBLIC CATALOGS ─────────── */}
      <If when={sourceTab() === "gutenberg"}>
        <View class="gap-4">
          <If when={gut.results().length === 0 && gut.phase() !== "idle"}>
            <BookSearchState phase={gut.phase} retry={gut.run} reset={() => setQuery("")} />
          </If>
          <If when={gut.phase() === "idle"}>
            <View class="rounded-2xl border border-border bg-muted p-6 gap-3">
              <Text class="text-[13.5px] font-semibold text-foreground">
                免激活搜索 Project Gutenberg 70,000+ 公版电子书
              </Text>
              <Text class="text-[12px] text-muted-foreground">
                输入中英文书名（如 Meditations），一键下载 EPUB 入架。
              </Text>
              <View class="flex-row flex-wrap gap-2 mt-1">
                {[
                  ["Anna's Archive", `https://annas-archive.gl/search?q=${encodeURIComponent(sharedQuery() || "philosophy")}`],
                  ["Z-Library", `https://z-library.sk/s/${encodeURIComponent(sharedQuery() || "philosophy")}`],
                  ["Standard Ebooks", "https://standardebooks.org/ebooks"],
                  ["维基文库", "https://zh.wikisource.org/"],
                ].map(([name, url]) => (
                  <View
                    onPress={() => void openUrl(url)}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class="flex-row items-center gap-1 rounded-lg border border-border bg-card px-3 py-1.5 hover:bg-accent"
                  >
                    <Text class="text-[12px] text-foreground">{name}</Text>
                    <Ico icon={ExternalLink} size={11} class="text-muted-foreground" />
                  </View>
                ))}
              </View>
            </View>
          </If>

          <If when={gut.results().length > 0}>
            <View class="rounded-2xl border border-border overflow-hidden bg-card">
              <Each of={gut.results()}>
                {(item) => {
                  const importedBookId = () => gutImportedMap()[item().id];
                  const busy = () => gutDownloadingId() === item().id;
                  return (
                    <View class="flex-row items-center gap-3.5 px-4 py-3 border-b border-border">
                      <View
                        class="rounded overflow-hidden bg-muted items-center justify-center"
                        style={{ width: 42, height: 60, flexShrink: 0 }}
                      >
                        <Image src={item().coverUrl} style={{ width: 42, height: 60 }} class="object-cover" />
                      </View>
                      <View class="flex-1 min-w-0 gap-0.5">
                        <Text class="line-clamp-1 text-[13.5px] font-semibold text-foreground">
                          {item().title}
                        </Text>
                        <Text class="line-clamp-1 text-[12px] text-muted-foreground">
                          {item().author || "Project Gutenberg"} · EPUB 公版书
                        </Text>
                      </View>
                      <If
                        when={Boolean(importedBookId())}
                        else={
                          <SipButton
                            label="下载并加入书架"
                            loadingLabel="下载入架中…"
                            loading={() => busy()}
                            disabled={() => Boolean(gutDownloadingId()) && !busy()}
                            icon={Download}
                            variant="primary"
                            onPress={() => void downloadGutenberg(item())}
                          />
                        }
                      >
                        <SipButton
                          label="打开阅读"
                          icon={BookOpen}
                          variant="secondary"
                          onPress={() => void openBookReader(importedBookId()!)}
                        />
                      </If>
                    </View>
                  );
                }}
              </Each>
            </View>
          </If>
        </View>
      </If>

      {/* ── SOURCE 3: QIAOMU EBOOK LIBRARY (ebook-mcp.qiaomu.ai) ───────────── */}
      <If when={sourceTab() === "qiaomu"}>
        <View class="gap-4">
          <If when={!qmActivated()}>
            <View class="rounded-2xl border border-border bg-muted p-6 gap-3 max-w-[560px]">
              <Text class="text-[14px] font-semibold text-foreground">
                激活乔木书库（可选）
              </Text>
              <Text class="text-[12px] leading-[19px] text-muted-foreground">
                输入 QM- 开头的激活码，即可搜索并导入书籍。激活码保存在本机。
              </Text>
              <View class="flex-row items-center gap-2 mt-1">
                <View class="flex-1">
                  <Input
                    value={qmCodeInput()}
                    onChange={(e) => { const v = e.value; qmCodeInput.set(v) }}
                    placeholder="QM-XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX"
                    class="h-9 rounded-lg border border-border bg-card px-3 text-[12.5px]"
                  />
                </View>
                <SipButton
                  label="激活"
                  loadingLabel="验证中…"
                  loading={() => qmActivating()}
                  variant="primary"
                  onPress={async () => {
                    qmActivating.set(true);
                    try {
                      const res = await sipApi.qiaomuEbookActivate(qmCodeInput());
                      qmActivated.set(res.activated);
                      qmProfile.set(res.profile ?? null);
                      qmCodeInput.set("");
                      notify("乔木书库已激活");
                    } catch (e) {
                      notify(String(e), "error");
                    } finally {
                      qmActivating.set(false);
                    }
                  }}
                />
              </View>
            </View>
          </If>

          <If when={qmActivated()}>
            <View class="gap-3">
              <View class="flex-row items-center justify-between rounded-xl border border-border bg-muted px-4 py-2.5">
                <Text class="text-[12px] text-muted-foreground">
                  乔木书库已连接
                  {qmProfile()?.remainingToday !== undefined
                    ? ` · 今日剩余额度：${String(qmProfile()?.remainingToday)}`
                    : ""}
                </Text>
                <View class="flex-row items-center gap-2">
                  {["all", "epub", "pdf", "mobi", "azw3"].map((fmt) => (
                    <View
                      onPress={() => qmFormatFilter.set(fmt)}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class={
                        qmFormatFilter() === fmt
                          ? "rounded border border-transparent bg-primary px-2 py-0.5"
                          : "rounded border border-border hover:bg-accent px-2 py-0.5 active:opacity-75"
                      }
                    >
                      <Text class={qmFormatFilter() === fmt ? "text-[10.5px] font-medium text-primary-foreground uppercase" : "text-[10.5px] text-muted-foreground uppercase"}>
                        {fmt === "all" ? "全部" : fmt}
                      </Text>
                    </View>
                  ))}
                  <SipButton
                    label="退出激活"
                    variant="secondary"
                    onPress={async () => {
                      await sipApi.qiaomuEbookLogout();
                      qmActivated.set(false);
                      qm.reset();
                      notify("已清除乔木书库凭证");
                    }}
                  />
                </View>
              </View>

              <If when={filteredQmResults().length === 0 && qm.phase() !== "idle"}>
                <BookSearchState phase={qm.phase} retry={qm.run}
                  title={qm.results().length ? "没有这种格式的图书" : undefined}
                  hint={qm.results().length ? "其他格式下有匹配的图书。" : undefined}
                  action={qm.results().length ? "显示全部格式" : undefined}
                  reset={() => qm.results().length ? qmFormatFilter.set("all") : setQuery("")} />
              </If>
              <If when={filteredQmResults().length > 0}>
                <View class="rounded-2xl border border-border overflow-hidden bg-card">
                  <Each of={filteredQmResults()}>
                    {(item) => {
                      const importedId = () => qmImportedMap()[item().id];
                      const busy = () => qmDownloadingId() === item().id;
                      return (
                        <View class="flex-row items-center gap-3.5 px-4 py-3 border-b border-border">
                          <View
                            class="rounded overflow-hidden bg-muted items-center justify-center"
                            style={{ width: 42, height: 60, flexShrink: 0 }}
                          >
                            <If
                              when={Boolean(item().coverUrl)}
                              else={<Ico icon={BookOpen} size={15} class="text-muted-foreground" />}
                            >
                              <Image src={item().coverUrl!} style={{ width: 42, height: 60 }} class="object-cover" />
                            </If>
                          </View>
                          <View class="flex-1 min-w-0 gap-0.5">
                            <Text class="line-clamp-1 text-[13.5px] font-semibold text-foreground">
                              {item().title}
                            </Text>
                            <Text class="line-clamp-1 text-[11.5px] text-muted-foreground">
                              {item().author || "未知作者"} · {item().format.toUpperCase()}
                              {item().size ? ` · ${item().size}` : ""}
                              {item().year ? ` · ${item().year}` : ""}
                            </Text>
                          </View>
                          <If
                            when={Boolean(importedId())}
                            else={
                              <SipButton
                                label="下载入架"
                                loadingLabel="下载校验中…"
                                loading={() => busy()}
                                icon={Download}
                                variant="primary"
                                disabled={() => Boolean(qmDownloadingId()) && !busy()}
                                onPress={() => void downloadQiaomu(item())}
                              />
                            }
                          >
                            <SipButton
                              label="打开阅读"
                              icon={BookOpen}
                              variant="secondary"
                              onPress={() => void openBookReader(importedId()!)}
                            />
                          </If>
                        </View>
                      );
                    }}
                  </Each>
                </View>
              </If>
            </View>
          </If>
        </View>
      </If>
    </View>
  );
}
