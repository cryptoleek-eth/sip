/**
 * [INPUT]: Popup 在根层显示菜单。书架选中项、bookNotes 合并的两端划线、微信读书目录与 bookPopular 全书榜、NSH Storage。
 * [OUTPUT]: ShelfNotes 渲染可调宽的书摘栏，按书切换个人笔记与分章热门榜。
 * [POS]: 本地与云端书架共用。书摘交互交给 ShelfQuote，排版交给 ReadingType。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Popup, popupAnchor } from "./Popup";
import { computed, effect, List, signal, Storage, Text, untracked, View } from "nsh";
import { sipApi } from "../api/client";
import { notify, sipSettings } from "../store/appStore";
import { bookNotes, bookPopular, popularCount, openBookReader, reloadBooks, reloadWeReadStatus, weReadStatus } from "../store/bookStore";
import type { HighlightItem, WeReadPopularItem } from "../types";
import { BookOpen, ChevronDown, Download, ExternalLink, Ico, X } from "./Icons";
import { ReadingType, type ReadingPrefs } from "./ReadingType";
import { ShelfCover, type ShelfBook, shelfId, shelfProgress } from "./ShelfGrid";
import { ShelfQuote } from "./ShelfQuote";
import { notesDefault, notesMin, notesMax, notesWidth } from "./shelfLayout";
import { SipButton } from "./SipButton";
import { Splitter } from "./Splitter";
import { openWeRead } from "./WeReadDetails";

type Chapter = { chapterUid: number; title: string };
const full: Chapter = { chapterUid: 0, title: "全书热门" };
const defaultType: ReadingPrefs = {
  fontFamily: "LXGW WenKai",
  fontSize: 16,
  lineHeight: 1.65,
  maxWidth: 740,
  articlePaper: "default",
  articleLetterSpacing: 0,
  articleParaSpacing: 1,
};
const storageKey = "shelf.notes.v1";

export function ShelfNotes(p: {
  book: ShelfBook;
  width: number;
  popular?: boolean;
  onTab?: (popular: boolean) => void;
  close: () => void;
  details?: () => void;
}) {
  const cloud = computed(() => ("bookId" in p.book ? p.book : null));
  const local = () => ("bookId" in p.book ? p.book.localBookId : p.book.id);
  const preferred = signal(notesDefault);
  const width = () => notesWidth(p.width, preferred());
  const showTypeAnchor = popupAnchor();
  const showType = signal(false);
  const prefs = signal({ ...defaultType, fontFamily: sipSettings().fontFamily });
  let edited = false;
  void Storage.getItem(storageKey)
    .then((raw) => {
      if (!raw || edited) return;
      const saved = JSON.parse(raw);
      if (Number.isFinite(saved.width)) preferred.set(saved.width);
      if (saved.type?.fontSize >= 14 && saved.type.fontSize <= 26) prefs.set({ ...defaultType, ...saved.type });
    })
    .catch(() => {});
  function persist(patch: Partial<ReadingPrefs> = {}) {
    edited = true;
    prefs.set({ ...prefs(), ...patch });
    void Storage.setItem(storageKey, JSON.stringify({ width: preferred(), type: prefs() })).catch(() =>
      notify("未能保存书摘显示偏好", "error"),
    );
  }
  const mine = signal<HighlightItem[]>([]);
  const mineError = signal("");
  const loading = signal(false);
  const popular = signal<WeReadPopularItem[]>([]);
  const total = signal("");
  const busy = signal(false);
  const error = signal("");
  const chapters = signal<Chapter[]>([]);
  const chapter = signal<Chapter>(full);
  const chooser = signal(false);
  const directoryBusy = signal(false);
  const directoryError = signal("");
  const exporting = signal(false);
  let generation = 0,
    request = 0;
  let top: WeReadPopularItem[] | undefined;
  async function loadPopular(scope: Chapter) {
    const b = cloud();
    if (!b) return;
    const ticket = ++request;
    chooser.set(false);
    chapter.set(scope);
    error.set("");
    if (!scope.chapterUid && top) {
      popular.set(top);
      busy.set(false);
      return;
    }
    busy.set(true);
    popular.set([]);
    try {
      const res = await (scope.chapterUid ? sipApi.fetchWeReadPopular(b.bookId, scope.chapterUid) : bookPopular(b.bookId));
      if (ticket !== request) return;
      if (!scope.chapterUid) {
        top = res.items;
        total.set(popularCount(res));
      }
      popular.set(res.items);
    } catch (e) {
      if (ticket === request) error.set(String(e));
    } finally {
      if (ticket === request) busy.set(false);
    }
  }
  async function showChapters() {
    const b = cloud();
    if (!b || directoryBusy()) return;
    chooser.set(true);
    showType.set(false);
    if (chapters().length) return;
    const ticket = generation;
    directoryBusy.set(true);
    directoryError.set("");
    try {
      const res = await sipApi.fetchWeReadChapters(b.bookId);
      if (ticket === generation) chapters.set([full, ...res.chapters]);
    } catch (e) {
      if (ticket === generation) directoryError.set(String(e));
    } finally {
      if (ticket === generation) directoryBusy.set(false);
    }
  }
  async function loadMine(book: ShelfBook, ticket: number) {
    loading.set(true);
    mineError.set("");
    try {
      const items = await bookNotes(shelfId(book),"bookId" in book?book.localBookId||undefined:undefined);
      if (ticket === generation) mine.set(items);
    } catch (e) {
      if (ticket === generation) mineError.set(String(e));
    } finally {
      if (ticket === generation) loading.set(false);
    }
  }
  effect(() => {
    const book = p.book;
    untracked(() => {
      generation++;
      request++;
      top = undefined;
      mine.set([]);
      popular.set([]);
      total.set("");
      error.set("");
      busy.set(false);
      chapter.set(full);
      chooser.set(false);
      chapters.set([]);
      directoryBusy.set(false);
      showType.set(false);
      void loadMine(book, generation);
      if ("bookId" in book && (weReadStatus()?.configured || p.popular)) void loadPopular(full);
    });
  });
  async function exportEpub() {
    const b = cloud();
    if (!b || exporting()) return;
    exporting.set(true);
    try {
      const res = await sipApi.exportWeReadEpubViaCli(b.bookId);
      await reloadWeReadStatus();
      await reloadBooks();
      notify(`已导入 ${res.imported} 本 EPUB`);
    } catch (e) {
      notify(String(e), "error");
    } finally {
      exporting.set(false);
    }
  }
  const saved = computed(() => new Set(mine().map((h) => h.quoteOrig.trim())));
  const tabStyle = (active: boolean) =>
    active ? "pb-2 border-b-2 border-sip-dot" : "pb-2 border-b-2 border-transparent";
  const tabText = (active: boolean) =>
    active
      ? "text-[12.5px] font-semibold text-foreground"
      : "text-[12.5px] text-[#77736D] dark:text-[#B5B1A9]";
  const inset = () => (prefs().maxWidth === 620 ? 34 : prefs().maxWidth === 860 ? 14 : 22);
  return (
    <View class="flex-row" style={{ flexShrink: 0 }}>
      <Splitter
        edge="left"
        value={width}
        min={notesMin}
        max={() => notesMax(p.width)}
        defaultValue={notesDefault}
        onChange={(v) => preferred.set(v)}
        onCommit={() => persist()}
        testID="shelf-splitter"
      />
      <View class="relative overflow-hidden" style={{ width: width() }} testID="shelf-notes">
        <View
          class="pt-4 px-4 gap-3 border-b border-border"
        >
          <View class="flex-row items-start gap-3">
            <View
              role="button"
              style={{ cursor: "pointer" }}
              onPress={() => (p.details ? p.details() : void openBookReader(local()!))}
            >
              <ShelfCover book={p.book} width={52} />
            </View>
            <View class="flex-1 min-w-0 gap-1">
              <Text class="line-clamp-2 text-[14px] leading-[20px] font-semibold text-[#211F1D] dark:text-[#F4F2EE]">
                {p.book.title}
              </Text>
              <Text class="line-clamp-1 text-[11.5px] text-[#807B74] dark:text-[#ADA79F]">
                {p.book.author || "未知作者"} · {shelfProgress(p.book)}
              </Text>
              <View class="flex-row items-center flex-wrap">
                <If when={cloud()}>
                  {(b) => (
                    <SipButton
                      testID="shelf-read-cloud"
                      variant="ghost"
                      size="xs"
                      icon={ExternalLink}
                      label={b().readerLink ? "去微信读书阅读" : "微信读书详情"}
                      onPress={() => (b().readerLink ? void openWeRead(b()) : p.details?.())}
                    />
                  )}
                </If>
                <If when={local()}>
                  <SipButton
                    variant="ghost"
                    size="xs"
                    icon={BookOpen}
                    label={cloud() ? "读本地版" : "打开阅读"}
                    onPress={() => void openBookReader(local()!)}
                  />
                </If>
                <If when={cloud() && !local() && Boolean(weReadStatus()?.cliTools.wereadExporter)}>
                  <SipButton
                    variant="ghost"
                    size="xs"
                    icon={Download}
                    label="导入本地 EPUB"
                    loading={exporting}
                    onPress={exportEpub}
                  />
                </If>
              </View>
            </View>
            <View
              role="button"
              testID="shelf-close"
              onPress={p.close}
              accessibilityLabel="关闭书摘"
              style={{ cursor: "pointer" }}
              class="p-1 rounded hover:bg-accent active:opacity-75"
            >
              <Ico icon={X} size={14} class="text-muted-foreground" />
            </View>
          </View>
          <View class="flex-row gap-4 items-center">
            <View
              role="button"
              testID="shelf-mine"
              style={{ cursor: "pointer" }}
              class={tabStyle(!p.popular)}
              onPress={() => {
                p.onTab?.(false);
                chooser.set(false);
                showType.set(false);
              }}
            >
              <Text class={tabText(!p.popular)}>我的划线 {loading() || mineError() ? "" : mine().length}</Text>
            </View>
            <If when={cloud()}>
              <View
                role="button"
                testID="shelf-popular"
                style={{ cursor: "pointer" }}
                class={tabStyle(!!p.popular)}
                onPress={() => {
                  p.onTab?.(true);
                  showType.set(false);
                  if (!busy() && !top && !error()) void loadPopular(full);
                }}
              >
                <Text class={tabText(!!p.popular)}>热门划线 {total() || (busy() ? "…" : "—")}</Text>
              </View>
            </If>
            <View class="flex-1" />
            <View ref={showTypeAnchor.ref}
              testID="shelf-aa"
              role="button"
              onPress={() => {
                chooser.set(false);
                showType.update((v) => !v);
              }}
              style={{ cursor: "pointer" }}
              class="rounded-md px-2 py-1 mb-1 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
            >
              <Text class="text-[13px] font-semibold text-[#625E58] dark:text-[#C7C2BA]">Aa</Text>
            </View>
          </View>
        </View>
        <View
          class={
            prefs().articlePaper === "paper"
              ? "flex-1 bg-[#F9F5EB] dark:bg-[#221E19]"
              : prefs().articlePaper === "mist"
                ? "flex-1 bg-[#F4F5F6] dark:bg-[#1E2124]"
                : "flex-1 bg-background"
          }
        >
          <If when={p.popular}>
            <View class="flex-row items-center justify-between gap-2 px-4 pt-3">
              <View
                testID="shelf-chapters"
                role="button"
                onPress={() => (chooser() ? chooser.set(false) : void showChapters())}
                style={{ cursor: "pointer" }}
                class="flex-row items-center gap-1 flex-1 min-w-0 py-1"
              >
                <Text
                  class="text-[12px] font-medium line-clamp-1 text-[#58544F] dark:text-[#CBC6BF]"
                  style={{ flexShrink: 1 }}
                >
                  {chooser() ? "收起目录" : chapter().title}
                </Text>
                <Ico icon={ChevronDown} size={12} class="text-[#817D76]" />
              </View>
              <If when={!busy() && !error() && !chooser()}>
                <Text class="text-[11px] text-muted-foreground">
                  {chapter().chapterUid ? "本章" : "全书"}
                  {popular().length === 20 ? "前 20 条" : `${popular().length} 条`}
                </Text>
              </If>
            </View>
            <If
              when={chooser()}
              else={
                <If
                  when={!busy() && !error() && popular().length > 0}
                  else={
                    <View class="p-5 gap-2 items-center">
                      <Text class="text-[12px] text-muted-foreground">
                        {busy() ? "正在读取热门划线…" : error() || "暂无热门划线"}
                      </Text>
                      <If when={error()}>
                        <SipButton label="重试" size="xs" onPress={() => loadPopular(chapter())} />
                      </If>
                    </View>
                  }
                >
                  <List
                    class="flex-1"
                    each={popular()}
                    estimatedItemSize={152}
                    contentStyle={{ paddingHorizontal: inset() }}
                    keyExtractor={(i, n) => i.bookmarkId || String(n)}
                  >
                    {(item, index) => (
                      <ShelfQuote
                        book={p.book}
                        item={item()}
                        prefs={prefs()}
                        index={index()}
                        collected={saved().has(item().markText.trim())}
                        onSaved={(h) => {
                          if (h.sourceId === shelfId(p.book))
                            mine.update((list) => [h, ...list.filter((i) => i.id !== h.id)]);
                        }}
                      />
                    )}
                  </List>
                </If>
              }
            >
              <Text class="px-4 py-2 text-[11px] text-muted-foreground">
                {directoryBusy() ? "正在读取目录…" : directoryError() || "全书和每章分别按热度展示，最多 20 条。"}
              </Text>
              <If when={directoryError()}>
                <View class="px-4 pb-2 items-start">
                  <SipButton size="xs" label="重新获取" onPress={showChapters} />
                </View>
              </If>
              <List
                class="flex-1"
                each={chapters()}
                keyExtractor={(c) => String(c.chapterUid)}
                estimatedItemSize={38}
              >
                {(c) => (
                  <View
                    testID={`shelf-chapter-${c().chapterUid}`}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class="py-2.5 px-4 hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                    onPress={() => void loadPopular(c())}
                  >
                    <Text class={tabText(c().chapterUid === chapter().chapterUid)}>{c().title}</Text>
                  </View>
                )}
              </List>
            </If>
          </If>
          <If when={!p.popular}>
            <If
              when={mine().length > 0}
              else={
                <View class="px-6 py-10 items-center gap-3">
                  <Text class="text-[13px] text-muted-foreground text-center">
                    {loading()
                      ? "正在读取划线…"
                      : mineError() ||
                        (cloud()
                          ? "bookId" in p.book && p.book.noteCount + p.book.reviewCount > 0
                            ? `微信读书有 ${p.book.noteCount + p.book.reviewCount} 条笔记，本机还没有同步到这本书的划线。`
                            : "这本书暂无个人划线"
                          : "阅读时选中文字，划线就会出现在这里。")}
                  </Text>
                  <If when={mineError()}>
                    <SipButton label="重试" size="xs" onPress={() => loadMine(p.book, generation)} />
                  </If>
                  <If when={cloud() && !loading()}>
                    <SipButton
                      label="看看热门划线"
                      size="sm"
                      onPress={() => {
                        p.onTab?.(true);
                        if (!busy() && !top) void loadPopular(full);
                      }}
                    />
                  </If>
                </View>
              }
            >
              <List
                class="flex-1"
                each={mine()}
                keyExtractor={(h) => h.id}
                estimatedItemSize={146}
                contentStyle={{ paddingHorizontal: inset() }}
              >
                {(item, index) => <ShelfQuote book={p.book} item={item()} prefs={prefs()} index={index()} />}
              </List>
            </If>
          </If>
        </View>
        <If when={showType()}>
          <Popup anchor={showTypeAnchor} close={()=>showType.set(false)}>
            <ReadingType
              title="书摘排版"
              hint="仅作用于书摘"

              type={prefs}
              spacing={prefs}
              onType={persist}
              onSpacing={persist}
              onBeforeOpenFontPicker={() => showType.set(false)}
              reset={() => persist(defaultType)}
            />
          </Popup>
        </If>
      </View>
    </View>
  );
}
