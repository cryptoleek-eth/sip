/**
 * [INPUT]: WeReadSettings、微信读书书架快照、查询词、书架与笔记读取服务。
 * [OUTPUT]: WeReadShelfPanel 提供筛选、书籍详情与可拖动的书摘栏。
 * [POS]: BookshelfView 的云端分页。ShelfGrid 复用书格，ShelfNotes 读取笔记。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, signal, Text, View } from "nsh";
import { Menu, type MenuItem } from "nsh/desktop";
import { setBookMode, syncShelf, syncingWeRead as syncing } from "./WeReadSettings";
import { openBookReader, weReadBooks, weReadStatus } from "../store/bookStore";
import type { WeReadBook } from "../types";
import { Ico, RefreshCw, Settings } from "./Icons";
import { SipButton } from "./SipButton";
import { SipEmptyState } from "./SipEmptyState";
import { ShelfGrid, shelfId } from "./ShelfGrid";
import { ShelfNotes } from "./ShelfNotes";
import { WeReadDetails, openWeRead } from "./WeReadDetails";

export function WeReadShelfPanel(props: { query: () => string; settings: () => void }) {
  const width = signal(1100);
  const detail = signal<WeReadBook | null>(null);
  const subFilter = signal<"annotated" | "all" | "reading" | "finished">("annotated");

  const selectedId = signal("");
  const selectedBook = computed(() => weReadBooks().find((b) => b.bookId === selectedId()));
  const popular = signal(false);
  function openNotesDrawer(book: WeReadBook, tab?: "mine" | "popular") {
    if (tab) popular.set(tab === "popular");
    selectedId.set(book.bookId);
  }
  const annotatedCount = computed(() => weReadBooks().filter((b) => b.noteCount + b.reviewCount > 0).length);

  // Auto-fallback to "all" if user synced shelf books without notes yet
  const effectiveSubFilter = computed(() => {
    if (subFilter() === "annotated" && annotatedCount() === 0 && weReadBooks().length > 0) {
      return "all";
    }
    return subFilter();
  });

  const filteredBooks = computed(() => {
    const f = effectiveSubFilter();
    const q = props.query().trim().toLowerCase();
    return weReadBooks().filter((b) => {
      if (f === "annotated" && b.noteCount + b.reviewCount <= 0) return false;
      if (f === "reading" && (b.finishReading || b.readingProgress >= 100 || b.readingProgress <= 0)) return false;
      if (f === "finished" && !b.finishReading && b.readingProgress < 100) return false;
      if (q) {
        const hay = `${b.title} ${b.author} ${b.category}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  });

  function openWeReadContextMenu(bk: WeReadBook, pos: { x: number; y: number }) {
    const items: MenuItem[] = [{ label: "书籍详情", onSelect: () => detail.set(bk) }];
    if (bk.localBookId) {
      items.push({
        label: "在 Sip 电子书阅读器中打开",
        onSelect: () => void openBookReader(bk.localBookId!),
      });
    }
    items.push({
      label: `查看本书划线与想法 (${bk.noteCount + bk.reviewCount})`,
      onSelect: () => void openNotesDrawer(bk, "mine"),
    });
    items.push({
      label: "查看热门划线",
      onSelect: () => void openNotesDrawer(bk, "popular"),
    });
    if (bk.readerLink || bk.deepLink) {
      items.push({ type: "separator" });
      items.push({
        label: "在微信读书打开",
        onSelect: () => void openWeRead(bk),
      });
    }
    const paused=weReadStatus()?.bookModes?.[bk.bookId]==="paused";
    items.push({type:"separator"},
      {label:paused?"恢复同步":"暂停同步",onSelect:()=>void setBookMode(bk.bookId,paused?"active":"paused")},
      {label:"从 Sip 书架隐藏并暂停同步",onSelect:()=>void setBookMode(bk.bookId,"hidden")});
    void Menu.popup(items, pos);
  }

  return (
    <View
      class="flex-1 flex-row overflow-hidden relative"
      onLayout={(e) => {
        if (e.bounds.size.width > 0) width.set(e.bounds.size.width);
      }}
    >
      <View class="flex-1 min-w-0">
        {/* Toolbar & Sub-Filters */}
        <View class="flex-row items-center justify-between gap-2 flex-wrap px-6 py-4">
          <View class="flex-row items-center gap-1 rounded-lg bg-muted p-0.5">
            <Each
              of={[
                { id: "annotated" as const, label: `有笔记 (${annotatedCount()})` },
                { id: "all" as const, label: `全部 (${weReadBooks().length})` },
                { id: "reading" as const, label: "在读" },
                { id: "finished" as const, label: "已读完" },
              ]}
            >
              {(tab) => (
                <View
                  onPress={() => subFilter.set(tab().id)}
                  role="button"
                  style={{ cursor: "pointer", height: 24 }}
                  class={
                    effectiveSubFilter() === tab().id
                      ? "justify-center rounded-md bg-background px-2.5 shadow-xs"
                      : "justify-center rounded-md px-2.5 hover:bg-background/50 active:opacity-75"
                  }
                >
                  <Text
                    class={
                      effectiveSubFilter() === tab().id
                        ? "text-[11.5px] font-medium text-foreground"
                        : "text-[11.5px] font-medium text-muted-foreground"
                    }
                  >
                    {tab().label}
                  </Text>
                </View>
              )}
            </Each>
          </View>

          <View class="flex-row items-center gap-2">
            <SipButton
              label="同步书架与笔记"
              loadingLabel="同步中…"
              icon={RefreshCw}
              loading={() => syncing()}
              variant="ghost"
              size="xs"
              onPress={() => void syncShelf()}
            />
            <View
              testID="wr-settings" onPress={props.settings}
              role="button"
              style={{ cursor: "pointer" }}
              class="p-1.5 rounded-md hover:bg-accent"
            >
              <Ico icon={Settings} size={13.5} class="text-muted-foreground" />
            </View>
          </View>
        </View>

        <If
          when={filteredBooks().length > 0}
          else={
            <SipEmptyState
              kind="weread"
              title={weReadBooks().length === 0 ? "还没有同步微信读书书架" : "当前筛选条件下暂无微信读书书籍"}
              hint={
                weReadBooks().length === 0
                  ? "从微信读书同步书架、进度、划线与想法到 Sip"
                  : "可切换到「全部」或清空搜索关键词"
              }
            >
              <View class="flex-row items-center gap-2">
                <If when={weReadBooks().length === 0}>
                  <SipButton
                    label="从微信读书同步"
                    icon={RefreshCw}
                    loading={() => syncing()}
                    variant="primary"
                    size="sm"
                    onPress={() => void syncShelf()}
                  />
                </If>
                <If when={weReadBooks().length > 0 && effectiveSubFilter() !== "all"}>
                  <SipButton
                    label="查看全部书架"
                    variant="secondary"
                    size="sm"
                    onPress={() => subFilter.set("all")}
                  />
                </If>
              </View>
            </SipEmptyState>
          }
        >
          <ShelfGrid
            books={filteredBooks()}
            selected={selectedBook() ? shelfId(selectedBook()!) : ""}
            onMenu={openWeReadContextMenu}
            onCover={(b) => detail.set(b)}
            onOpen={(b) => openNotesDrawer(b)}
            onNotes={(b) => openNotesDrawer(b, "mine")}
          />
        </If>
      </View>
      <If when={selectedBook()}>
        {(bk) => (
          <ShelfNotes
            book={bk()}
            width={width()}
            popular={popular()}
            onTab={(v) => popular.set(v)}
            close={() => selectedId.set("")}
            details={() => detail.set(bk())}
          />
        )}
      </If>
      <If when={detail()}>
        {(bk) => (
          <WeReadDetails
            book={bk()}
            close={() => detail.set(null)}
            notes={(b, hot) => openNotesDrawer(b, hot ? "popular" : "mine")}
          />
        )}
      </If>
    </View>
  );
}
