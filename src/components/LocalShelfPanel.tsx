/**
 * [INPUT]: 本地书籍、查询词、状态和格式筛选，以及父组件的发现、导入与右键菜单。
 * [OUTPUT]: LocalShelfPanel 渲染续读、虚拟网格或列表和本地书摘。
 * [POS]: BookshelfView 的本地分页。切到云端后由父组件保留筛选和选书状态。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, List, type Signal, Text, View } from "nsh";
import { Menu } from "nsh/desktop";
import { activeChannel } from "../store/appStore";
import {
  books,
  bookAppearance,
  booksLoading,
  readingBooks,
  restoreStarterLibrary,
  openBookReader,
  kindleModalBookId,
} from "../store/bookStore";
import type { BookItem } from "../types";
import { ChevronDown, Columns2, Compass, Ico, LayoutList, RefreshCw, Upload, Wifi } from "./Icons";
import { SIP_LAYOUT } from "../utils/tokens";
import { SipButton } from "./SipButton";
import { SipEmptyState } from "./SipEmptyState";
import { ShelfCover, ShelfGrid, shelfProgress } from "./ShelfGrid";
import { ShelfNotes } from "./ShelfNotes";

const formats = [
  ["all", "全部格式"],
  ["epub", "EPUB"],
  ["pdf", "PDF"],
  ["kindle", "MOBI/AZW3/漫画"],
  ["text", "MD/TXT/HTML"],
] as const;

function formatReadingTime(sec: number): string {
  if (!sec || sec < 60) return "刚开始";
  const mins = Math.floor(sec / 60);
  if (mins < 60) return `已读 ${mins} 分钟`;
  const hrs = (mins / 60).toFixed(1);
  return `已读 ${hrs} 小时`;
}

function formatFileSize(bytes: number): string {
  if (!bytes) return "";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function LocalShelfPanel(p: {
  width: () => number;
  selectedId: Signal<string>;
  query: () => string;
  onClearQuery?: () => void;
  formatFilter: Signal<(typeof formats)[number][0]>;
  viewMode: Signal<"grid" | "list">;
  onDiscover: () => void;
  handleImportPicker: () => Promise<void>;
  openBookContextMenu: (book: BookItem, pos: { x: number; y: number }) => void;
}) {
  const activeFilter = computed<"all" | "reading" | "unread" | "finished" | "highlighted">(() => {
    const ch = activeChannel();
    if (ch.mode === "books" && ch.filter) return ch.filter;
    return "all";
  });

  function setStatusFilter(f: "all" | "reading" | "unread" | "finished" | "highlighted") {
    const labels: Record<string, string> = {
      all: "电子书架",
      reading: "在读",
      unread: "未读",
      finished: "已读",
      highlighted: "有划线",
    };
    activeChannel.set({ mode: "books", filter: f, label: labels[f] ?? "电子书架" });
  }

  const filteredBooks = computed(() => {
    const sf = activeFilter();
    const ff = p.formatFilter();
    const q = p.query().trim().toLowerCase();
    return books().filter((b) => {
      if (sf === "reading" && b.status !== "reading") return false;
      if (sf === "unread" && b.status !== "unread") return false;
      if (sf === "finished" && b.status !== "finished") return false;
      if (sf === "highlighted" && b.highlightCount <= 0) return false;
      if (ff === "epub" && b.format !== "epub") return false;
      if (ff === "pdf" && b.format !== "pdf") return false;
      if (ff === "kindle" && !["mobi", "azw", "azw3", "fb2", "fbz", "cbz"].includes(b.format)) return false;
      if (ff === "text" && !["md", "txt", "html"].includes(b.format)) return false;
      if (q) {
        const hay = `${b.title} ${b.author} ${b.fileName} ${b.format}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  });

  const heroBooks = computed(() => readingBooks().slice(0, 2));

  const selected = computed(() => books().find((b) => b.id === p.selectedId()));

  return (
    <View class="flex-1 flex-row">
      <View class="flex-1 min-w-0">
        <If
          when={
            heroBooks().length > 0 &&
            !p.query().trim() &&
            activeFilter() === "all" &&
            p.formatFilter() === "all" &&
            !selected()
          }
        >
          <View class="flex-row items-center gap-5 mx-6 pt-4 pb-4 border-b border-border">
            <Text class="text-[12px] font-medium text-[#716D67] dark:text-[#BEB9B0]">继续阅读</Text>
            <Each of={heroBooks()}>
              {(b) => (
                <View class="flex-1 min-w-0 flex-row items-center gap-3">
                  <View
                    onPress={() => void openBookReader(b().id)}
                    onContextMenu={(e) => p.openBookContextMenu(b(), e.pagePosition)}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class="flex-1 min-w-0 flex-row items-center gap-3"
                  >
                    <ShelfCover book={b()} width={44} />
                    <View class="flex-1 min-w-0 gap-1">
                      <Text class="line-clamp-1 text-[14px] font-semibold text-[#211F1D] dark:text-[#F4F2EE]">
                        {b().title}
                      </Text>
                      <Text class="line-clamp-1 text-[11.5px] text-[#827D76] dark:text-[#AEA89F]">
                        {shelfProgress(b())} · {b().currentChapter || formatReadingTime(b().readingSeconds)}
                      </Text>
                    </View>
                  </View>
                  <SipButton label="书摘" size="xs" variant="ghost" onPress={() => p.selectedId.set(b().id)} />
                </View>
              )}
            </Each>
          </View>
        </If>
        {/* Filter & Format Strip */}
        <View class="flex-row items-center justify-between flex-wrap px-6 py-4 gap-2">
          <View class="flex-row items-center gap-1 rounded-lg bg-muted p-0.5">
            {(
              [
                ["all", "全部"],
                ["reading", "在读"],
                ["unread", "未读"],
                ["finished", "已读"],
                ["highlighted", "有划线"],
              ] as const
            ).map(([key, label]) => (
              <View
                onPress={() => setStatusFilter(key)}
                role="button"
                style={{ cursor: "pointer", height: 24 }}
                class={
                  activeFilter() === key
                    ? "justify-center rounded-md bg-background px-2.5 shadow-xs"
                    : "justify-center rounded-md px-2.5 hover:bg-background/50 active:opacity-75"
                }
              >
                <Text
                  class={
                    activeFilter() === key
                      ? "text-[11.5px] font-medium text-foreground"
                      : "text-[11.5px] font-medium text-muted-foreground"
                  }
                >
                  {label}
                </Text>
              </View>
            ))}
          </View>

          <View class="flex-row items-center gap-1.5">
            <View
              testID="bookshelf-drop-strip"
              role="button"
              style={{ cursor: "pointer" }}
              onPress={() => void p.handleImportPicker()}
              class="py-1 px-2"
            >
              <Text class="text-[11.5px] text-[#817B73] dark:text-[#B8B4AC]">
                {bookAppearance().importMode === "link" ? "拖入以引用" : "拖入书籍即可导入"}
              </Text>
            </View>
            <View
              testID="shelf-formats"
              role="button"
              style={{ cursor: "pointer" }}
              class="flex-row items-center gap-1 px-2 py-1 rounded-md hover:bg-black/[0.05] dark:hover:bg-white/[0.06]"
              onPress={(e) =>
                void Menu.popup(
                  formats.map(([key, label]) => ({
                    label,
                    checked: p.formatFilter() === key,
                    onSelect: () => p.formatFilter.set(key),
                  })),
                  e.pagePosition,
                )
              }
            >
              <Text class="text-[12px] text-muted-foreground">
                {formats.find(([k]) => p.formatFilter() === k)?.[1]}
              </Text>
              <Ico icon={ChevronDown} size={12} class="text-[#817B73]" />
            </View>
            <View
              testID="shelf-list-toggle"
              onPress={() => p.viewMode.update((m) => (m === "grid" ? "list" : "grid"))}
              role="button"
              style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, width: SIP_LAYOUT.TOOLBAR_BTN_H }}
              class="ml-1 rounded-md border border-border bg-secondary items-center justify-center hover:bg-accent active:opacity-75"
            >
              <Ico
                icon={p.viewMode() === "grid" ? LayoutList : Columns2}
                size={13.5}
                class="text-muted-foreground"
              />
            </View>
          </View>
        </View>

        {/* Empty State */}
        <If when={filteredBooks().length === 0 && !booksLoading()}>
          <If
            when={books().length > 0}
            else={
              <SipEmptyState
                kind="books"
                title="书架还是空的"
                hint="拖入文件或从下方导入，支持 EPUB / PDF / MOBI / Markdown"
              >
                <SipButton
                  label="导入本地书籍"
                  icon={Upload}
                  variant="primary"
                  onPress={() => void p.handleImportPicker()}
                />
                <SipButton
                  label="恢复示例书"
                  icon={RefreshCw}
                  variant="secondary"
                  onPress={() => void restoreStarterLibrary()}
                />
                <SipButton
                  label="发现好书"
                  icon={Compass}
                  variant="secondary"
                  onPress={p.onDiscover}
                />
              </SipEmptyState>
            }
          >
            <SipEmptyState
              kind="books"
              title="没有符合筛选的书籍"
              hint="换个关键词或清除格式筛选"
            >
              <SipButton
                label="清除筛选"
                variant="secondary"
                onPress={() => {
                  p.onClearQuery?.();
                  p.formatFilter.set("all");
                  setStatusFilter("all");
                }}
              />
            </SipEmptyState>
          </If>
        </If>

        <If when={p.viewMode() === "grid" && filteredBooks().length > 0}>
          <ShelfGrid
            books={filteredBooks()}
            selected={p.selectedId()}
            onMenu={p.openBookContextMenu}
            onOpen={(b) => void openBookReader(b.id)}
            onNotes={(b) => p.selectedId.set(b.id)}
          />
        </If>
        <If when={p.viewMode() === "list" && filteredBooks().length > 0}>
          <List
            class="flex-1"
            testID="local-list"
            each={filteredBooks()}
            keyExtractor={(b) => b.id}
            estimatedItemSize={80}
            contentStyle={{ paddingHorizontal: 24 }}
          >
            {(b) => (
              <View
                class="flex-row items-center gap-2 border-b border-border py-3 hover:bg-black/[0.02] dark:hover:bg-white/[0.04]"
                onContextMenu={(e) => p.openBookContextMenu(b(), e.pagePosition)}
              >
                <View
                  class="flex-1 min-w-0 flex-row items-center gap-3"
                  role="button"
                  style={{ cursor: "pointer" }}
                  onPress={() => void openBookReader(b().id)}
                >
                  <ShelfCover book={b()} width={38} />
                  <View class="flex-1 min-w-0 gap-1">
                    <Text class="line-clamp-1 text-[13px] font-semibold text-[#211F1D] dark:text-[#F4F2EE]">
                      {b().title}
                    </Text>
                    <Text class="line-clamp-1 text-[11.5px] text-[#817C75] dark:text-[#B9B4AC]">
                      {b().author || "未知作者"} · {b().format.toUpperCase()} · {formatFileSize(b().fileSize)}
                      {b().syncStatus === "cloud_only" ? " · 云端" : b().linkedOnly ? " · 链接引用" : ""}
                    </Text>
                  </View>
                  <Text class="text-[11px] text-[#827D76]">{shelfProgress(b())}</Text>
                </View>
                <SipButton
                  size="xs"
                  variant="ghost"
                  label={() => b().highlightCount + " 划线"}
                  onPress={() => p.selectedId.set(b().id)}
                />
                <View
                  role="button"
                  style={{ cursor: "pointer" }}
                  onPress={() => kindleModalBookId.set(b().id)}
                  class="p-1.5"
                >
                  <Ico icon={Wifi} size={14} class="text-[#817B73]" />
                </View>
              </View>
            )}
          </List>
        </If>
      </View>
      <If when={selected()}>
        {(b) => <ShelfNotes book={b()} width={p.width()} close={() => p.selectedId.set("")} />}
      </If>
    </View>
  );
}
