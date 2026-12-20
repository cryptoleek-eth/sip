/**
 * [INPUT]: Popup 在根层显示菜单。SIP_ACCENT 提供品牌橙。本地书库、微信读书状态与 WeReadSettings、LocalShelfPanel、WeReadShelfPanel、DiscoverBooksPanel 和全局 Esc 事件。
 * [OUTPUT]: BookshelfView 以书源标签标识双书架，保留书架状态，提供发现好书与返回、本地导入和文件菜单。
 * [POS]: Dedicated Studio View rendered inside SipShell when activeChannel().mode === "books"
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Popup, popupAnchor } from "./Popup";
import { SIP_ACCENT } from "../utils/tokens";
import { t } from "../utils/i18n";
import { Clipboard, computed, effect, Scroll, signal, Text, View } from "nsh";
import { WeReadSettings } from "./WeReadSettings";
import { Input } from "nsh/base";
import { Menu, type MenuItem } from "nsh/desktop";
import { sipApi } from "../api/client";
import {
  notify,
  escapeDismissTick,
  sidebarVisible,
} from "../store/appStore";
import {
  bookAppearance,
  books,
  calibreModalOpen,
  downloadWebDavBookNow,
  importBooksViaPicker,
  importLocalBookFolder,
  importDroppedBookUris,
  kindleModalBookId,
  metaScraperBookId,
  openBookReader,
  releaseLocalBookCache,
  reloadBooks,
  reloadWebDavStatus,
  reloadWeReadStatus,
  removeBookFromLibrary,
  syncWebDavNow,
  updateBookAppearance,
  updateBookStatusOrMeta,
  webDavBrowserOpen,
  webDavModalOpen,
  webDavStatus,
  webDavSyncing,
  weReadBooks,
  weReadStatus,
} from "../store/bookStore";
import type { BookItem } from "../types";
import {
  ArrowLeft,
  ArrowLeftRight,
  BookMarked,
  Check,
  ChevronDown,
  Cloud,
  Compass,
  FolderOpen,
  FolderSync,
  Ico,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Upload,
  X,
} from "./Icons";
import { SIP_BACKDROP, SIP_LAYOUT } from "../utils/tokens";
import { SipSpinner } from "./SipArt";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";
import { SipTooltip } from "./SipTooltip";
import { WebDavSettings } from "./WebDavSettings";
import { WeReadShelfPanel } from "./WeReadShelfPanel";

import { DiscoverBooksPanel } from "./DiscoverBooksPanel";
import { LocalShelfPanel } from "./LocalShelfPanel";

export function BookshelfView() {
  const discovering = signal(false);
  let lastEscape = escapeDismissTick();
  effect(() => {
    const tick = escapeDismissTick();
    if (tick === lastEscape) return;
    lastEscape = tick;
    discovering.set(false);
  });

  return (
    <View class="flex-1 min-w-0 relative">
      {/* 保留书架布局和滚动位置。发现页打开时，书架不接收输入。 */}
      <View class="flex-1" style={{ visibility: discovering() ? "hidden" : "visible" }}>
        <ShelfContent onDiscover={() => discovering.set(true)} />
      </View>
      <If when={discovering()}>
        <View testID="shelf-discovery" class="absolute inset-0 bg-background">
          <View
            desktop={{ windowDrag: true }}
            class="flex-row items-center gap-4 border-b border-border"
            style={{ height: SIP_LAYOUT.TOP_BAR_H, paddingLeft: sidebarVisible() ? 16 : SIP_LAYOUT.TRAFFIC_LIGHT_SAFE_LEFT }}
          >
            <SipButton testID="shelf-discovery-back" icon={ArrowLeft} label="返回书架"
              size="sm" variant="ghost" onPress={() => discovering.set(false)} />
            <View class="h-4 w-px bg-border" />
            <Text class="text-[14.5px] font-semibold text-foreground">发现好书</Text>
          </View>
          <Scroll testID="shelf-discovery-scroll" class="flex-1" contentClass="px-6 pt-5 pb-16 items-center">
            <View class="w-full" style={{ maxWidth: 1060 }}>
              <DiscoverBooksPanel />
            </View>
          </Scroll>
        </View>
      </If>
    </View>
  );
}

function ShelfContent(props: { onDiscover: () => void }) {
  const options = signal(false);
  let lastClose=escapeDismissTick();
  effect(()=>{
    const tick=escapeDismissTick();
    if(tick!==lastClose){
      lastClose=tick;
      options.set(false);
      importMenuOpen.set(false);
      pathImportOpen.set(false);
      searchOpen.set(false);
      editingBook.set(null);
      confirmDeleteBook.set(null);
    }
  });
  const width=signal(1100);
  const selectedId=signal("");
  const shelfTab = signal<"local" | "weread">("local");
  const query = signal("");
  const formatFilter = signal<"all" | "epub" | "pdf" | "kindle" | "text">("all");
  const viewMode = signal<"grid" | "list">("grid");
  const importing = signal(false);
  const dragOver = signal(false);
  const searchOpen = signal(false);
  const importMenuOpenAnchor = popupAnchor();
  const importMenuOpen = signal(false);
  const pathImportOpen = signal(false);
  const localPathInput = signal("");
  const pathBusy = signal(false);

  if (!weReadStatus()) {
    void reloadWeReadStatus();
  }
  if (!webDavStatus()) {
    void reloadWebDavStatus();
  }
  const hasWebDav = computed(
    () => Boolean(webDavStatus()?.configured && webDavStatus()?.config.enabled)
  );
  const hasWeReadShelf = computed(
    () => Boolean(weReadStatus()?.configured) || weReadBooks().length > 0
  );

  // Inline custom dialogs (strictly no native alert/confirm/prompt)
  const editingBook = signal<BookItem | null>(null);
  const editTitle = signal("");
  const editAuthor = signal("");
  const confirmDeleteBook = signal<BookItem | null>(null);
  const deleteFileToo = signal(false);

  function discover() {
    importMenuOpen.set(false);
    props.onDiscover();
  }

  async function handleImportPicker(folder = false) {
    if (importing()) return;
    importing.set(true);
    try {
      if (folder) await importLocalBookFolder();
      else await importBooksViaPicker();
    } finally {
      importing.set(false);
    }
  }

  async function handleFileDrop(uris: string[]) {
    dragOver.set(false);
    if (!uris.length || importing()) return;
    importing.set(true);
    try {
      await importDroppedBookUris(uris);
    } finally {
      importing.set(false);
    }
  }

  async function handleImportLocalPath() {
    const p = localPathInput().trim();
    if (!p || pathBusy()) return;
    pathBusy.set(true);
    try {
      const linkOnly = bookAppearance().importMode === "link";
      const res = await sipApi.importBookPath(p, linkOnly);
      await reloadBooks();
      localPathInput.set("");
      pathImportOpen.set(false);
      notify(`已加入 Sip 本地书架：《${res.book.title}》`);
    } catch (e) {
      notify(`导入失败：${String(e)}`, "error");
    } finally {
      pathBusy.set(false);
    }
  }

  async function handleExportNote(book: BookItem) {
    try {
      const res = await sipApi.exportBookReadingNote(book.id);
      await Clipboard.write({ text: res.markdown });
      notify(`已复制《${book.title}》Markdown 阅读笔记`);
    } catch (e) {
      notify(`导出笔记失败：${String(e)}`, "error");
    }
  }

  function openBookContextMenu(book: BookItem, pos: { x: number; y: number }) {
    const items: MenuItem[] = [
      { label: "打开阅读", onSelect: () => void openBookReader(book.id) },
      { label: "查看本书划线", onSelect: () => selectedId.set(book.id) },
      { label: "复制 Markdown 阅读笔记", onSelect: () => void handleExportNote(book) },
      { type: "separator" },
      {
        label: "标记为「在读」",
        checked: book.status === "reading",
        onSelect: () => void updateBookStatusOrMeta(book.id, { status: "reading" }),
      },
      {
        label: "标记为「已读」",
        checked: book.status === "finished",
        onSelect: () => void updateBookStatusOrMeta(book.id, { status: "finished" }),
      },
      {
        label: "标记为「未读」",
        checked: book.status === "unread",
        onSelect: () => void updateBookStatusOrMeta(book.id, { status: "unread" }),
      },
      { type: "separator" },
      {
        label: "查找封面和作者…",
        onSelect: () => metaScraperBookId.set(book.id),
      },
      {
        label: "编辑书名与作者…",
        onSelect: () => {
          editingBook.set(book);
          editTitle.set(book.title);
          editAuthor.set(book.author);
        },
      },
      {
        label: "Kindle / KOReader 传书与同步…",
        onSelect: () => kindleModalBookId.set(book.id),
      },
      ...(book.syncStatus === "cloud_only"
        ? [
            {
              label: "从 WebDAV 下载到本地",
              onSelect: () => void downloadWebDavBookNow(book),
            },
          ]
        : [
            ...(book.remotePath && !book.isStarter
              ? [
                  {
                    label: "释放本地缓存（保留云端）",
                    onSelect: () => void releaseLocalBookCache(book),
                  },
                ]
              : []),
            ...(book.filePath
              ? [
                  {
                    label: "在 Finder 中显示原件",
                    onSelect: () => void sipApi.openSystemPath(book.filePath),
                  },
                ]
              : []),
          ]),
      { type: "separator" },
      {
        label: "从书架移除…",
        onSelect: () => {
          deleteFileToo.set(false);
          confirmDeleteBook.set(book);
        },
      },
    ];
    void Menu.popup(items, pos);
  }

  return (
    <View
      testID="bookshelf-view"
      onLayout={e=>{if(e.bounds.size.width>0)width.set(e.bounds.size.width)}}
      onFileDragEnter={() => dragOver.set(true)}
      onFileDragLeave={() => dragOver.set(false)}
      onFileDrop={(e) => void handleFileDrop(e.uris)}
      class="flex-1 bg-background flex-col overflow-hidden relative"
    >
      {/* Unified 48px Calm Bookshelf Header (Apple Books / Things 3 density) */}
      <View
        desktop={{ windowDrag: true }}
        class="flex-row items-center justify-between px-6 border-b border-border bg-background"
        style={{
          height: SIP_LAYOUT.TOP_BAR_H,
          paddingLeft: sidebarVisible() ? 24 : SIP_LAYOUT.TRAFFIC_LIGHT_SAFE_LEFT,
        }}
      >
        <View class="flex-row items-center gap-2.5">
          <View
            testID="shelf-sidebar-toggle"
            onPress={() => sidebarVisible.update((v) => !v)}
            role="button"
            accessibilityLabel={sidebarVisible() ? "收起侧栏" : "展开侧栏"}
            tooltip={<SipTooltip label={() => (sidebarVisible() ? "收起侧栏" : "展开侧栏")} />}
            style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, width: SIP_LAYOUT.TOOLBAR_BTN_H }}
            class="items-center justify-center rounded-md hover:bg-accent active:opacity-75"
          >
            <Ico
              icon={sidebarVisible() ? PanelLeftClose : PanelLeftOpen}
              size={15}
              class="text-muted-foreground"
            />
          </View>
          <If
            when={hasWeReadShelf()}
            else={<Text class="text-[14.5px] font-semibold text-foreground">{`${t("bookshelf.localShelf")} (${books().length})`}</Text>}
          >
            <View class="flex-row items-center gap-0.5 rounded-lg bg-muted p-0.5">
              <View
                testID="bookshelf-tab-local"
                onPress={() => shelfTab.set("local")}
                role="button"
                style={{ cursor: "pointer", height: 24 }}
                class={
                  shelfTab() === "local"
                    ? "justify-center rounded-md bg-background px-2.5 shadow-xs"
                    : "justify-center rounded-md px-2.5 hover:bg-background/50 active:opacity-75"
                }
              >
                <Text
                  class={
                    shelfTab() === "local"
                      ? "text-[11.5px] font-medium text-foreground"
                      : "text-[11.5px] font-medium text-muted-foreground"
                  }
                >
                  {`${t("bookshelf.localShelf")} (${books().length})`}
                </Text>
              </View>
              <View
                testID="bookshelf-tab-weread"
                onPress={() => shelfTab.set("weread")}
                role="button"
                style={{ cursor: "pointer", height: 24 }}
                class={
                  shelfTab() === "weread"
                    ? "justify-center rounded-md bg-background px-2.5 shadow-xs"
                    : "justify-center rounded-md px-2.5 hover:bg-background/50 active:opacity-75"
                }
              >
                <Text
                  class={
                    shelfTab() === "weread"
                      ? "text-[11.5px] font-medium text-foreground"
                      : "text-[11.5px] font-medium text-muted-foreground"
                  }
                >
                  {`${t("bookshelf.weread")} (${weReadBooks().length})`}
                </Text>
              </View>
            </View>
          </If>
        </View>

        <View class="flex-row items-center gap-1.5">
          {/* Minimal WebDAV Cloud Sync Button (only visible once configured & enabled) */}
          <If when={hasWebDav()}>
            <View
              testID="bookshelf-webdav-sync-btn"
              onPress={() => {
                if (webDavStatus()?.config.lastSyncError) {
                  webDavModalOpen.set(true);
                } else {
                  void syncWebDavNow(true);
                }
              }}
              onContextMenu={() => webDavModalOpen.set(true)}
              role="button"
              accessibilityLabel="书籍云同步"
              tooltip={
                <SipTooltip
                  label={() =>
                    webDavStatus()?.config.lastSyncError
                      ? `云同步异常：${webDavStatus()?.config.lastSyncError}（点击打开设置）`
                      : webDavSyncing()
                        ? "正在同步书库…"
                        : "点击同步书库（右键打开云同步设置）"
                  }
                />
              }
              style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, width: SIP_LAYOUT.TOOLBAR_BTN_H }}
              class="items-center justify-center rounded-md relative hover:bg-accent active:opacity-75"
            >
              <If
                when={webDavSyncing()}
                else={
                  <Ico
                    icon={Cloud}
                    size={14}
                    class={
                      webDavStatus()?.config.lastSyncError
                        ? "text-red-600 dark:text-red-400"
                        : "text-muted-foreground"
                    }
                  />
                }
              >
                <SipSpinner size={13} color={SIP_ACCENT.mark} />
              </If>
              <If when={Boolean(webDavStatus()?.config.lastSyncError) && !webDavSyncing()}>
                <View class="w-1.5 h-1.5 rounded-full bg-red-600 dark:bg-red-400 absolute top-1 right-1" />
              </If>
            </View>
          </If>

          {/* Collapsible Search Control */}
          <If
            when={searchOpen() || Boolean(query().trim())}
            else={
              <View
                testID="bookshelf-search-btn"
                onPress={() => searchOpen.set(true)}
                role="button"
                accessibilityLabel="搜索书架"
                tooltip={<SipTooltip label="搜索书架" />}
                style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, width: SIP_LAYOUT.TOOLBAR_BTN_H }}
                class="items-center justify-center rounded-md hover:bg-accent active:opacity-75"
              >
                <Ico icon={Search} size={14} class="text-muted-foreground" />
              </View>
            }
          >
            <View class="flex-row items-center gap-1">
              <View style={{ width: 196 }}>
                <Input
                  value={query()}
                  autoFocus
                  onChange={(e) => { const v = e.value; query.set(v) }}
                  placeholder={shelfTab()==="local"?"搜书名、作者或格式…":"搜书名、作者或分类…"}
                  class="h-7 rounded-lg bg-muted border border-border px-2.5 text-[12px] text-foreground"
                />
              </View>
              <View
                onPress={() => {
                  query.set("");
                  searchOpen.set(false);
                }}
                role="button"
                accessibilityLabel="清除搜索"
                tooltip={<SipTooltip label="清除搜索" />}
                style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, width: SIP_LAYOUT.TOOLBAR_BTN_H }}
                class="items-center justify-center rounded-md hover:bg-accent active:opacity-75"
              >
                <Ico icon={X} size={13} class="text-muted-foreground" />
              </View>
            </View>
          </If>

          <View
            testID="shelf-discover"
            onPress={discover}
            role="button"
            style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H }}
            class="flex-row items-center gap-1.5 rounded-md px-2.5 hover:bg-accent active:opacity-75"
          >
            <Ico icon={Compass} size={13.5} class="text-muted-foreground" />
            <Text class="text-[12px] font-medium text-muted-foreground">发现好书</Text>
          </View>

          {/* 本地导入与批量操作 */}
          <View class="flex-row items-center">
            <SipButton
              label="导入本地书架"
              loadingLabel="导入中…"
              size="sm"
              loading={() => importing()}
              icon={FolderOpen}
              variant="primary"
              onPress={() => {
                importMenuOpen.set(false);
                void handleImportPicker();
              }}
            />
            <View ref={importMenuOpenAnchor.ref}
              testID="bookshelf-import-more-btn"
              onPress={() => importMenuOpen.update((v) => !v)}
              role="button"
              accessibilityLabel="更多导入选项"
              tooltip={<SipTooltip label="更多导入与同步选项" disabled={importMenuOpen} />}
              style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, width: SIP_LAYOUT.TOOLBAR_BTN_H }}
              class={
                importMenuOpen()
                  ? "ml-1 items-center justify-center rounded-md border border-border bg-accent"
                  : "ml-1 items-center justify-center rounded-md border border-border hover:bg-accent active:opacity-75"
              }
            >
              <Ico icon={ChevronDown} size={13} class="text-muted-foreground" />
            </View>
          </View>
        </View>
      </View>

      {/* Secondary Import Popover (Native macOS Popover Vibrancy) */}
      <If when={importMenuOpen()}>
        <Popup anchor={importMenuOpenAnchor} close={()=>importMenuOpen.set(false)}>
          <View
            class="rounded-xl border border-border bg-card p-1.5 gap-0.5 shadow-xl"
            style={{ width: 264 }}
          >
            <View
              testID="shelf-import-folder"
              onPress={() => {
                importMenuOpen.set(false);
                void handleImportPicker(true);
              }}
              role="button"
              style={{ cursor: "pointer" }}
              class="flex-row items-start gap-2 rounded-lg px-2.5 py-2 hover:bg-black/[0.045] dark:hover:bg-white/[0.07]"
            >
              <Ico icon={FolderOpen} size={14} class="text-muted-foreground" />
              <View class="flex-1 gap-1">
                <Text class="text-[12px] text-foreground">从文件夹批量导入本地书架…</Text>
                <Text class="text-[11px] leading-[16px] text-muted-foreground">
                  按书名匹配微信读书划线，不上传文件。
                </Text>
              </View>
            </View>
            <View
              onPress={() => {
                importMenuOpen.set(false);
                pathImportOpen.update((v) => !v);
              }}
              role="button"
              style={{ cursor: "pointer" }}
              class="flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-black/[0.045] dark:hover:bg-white/[0.07] active:opacity-75"
            >
              <Ico icon={FolderOpen} size={13.5} class="text-muted-foreground" />
              <Text class="text-[12px] text-foreground">粘贴本地路径 / 仅引用</Text>
            </View>
            <View
              onPress={() => {
                importMenuOpen.set(false);
                calibreModalOpen.set(true);
              }}
              role="button"
              style={{ cursor: "pointer" }}
              class="flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-black/[0.045] dark:hover:bg-white/[0.07] active:opacity-75"
            >
              <Ico icon={BookMarked} size={13.5} class="text-muted-foreground" />
              <Text class="text-[12px] text-foreground">从 Calibre 书库导入…</Text>
            </View>
            <View
              onPress={async () => {
                importMenuOpen.set(false);
                try {
                  const res = await sipApi.scanWatchFolder();
                  if (!res.configured) {
                    notify("请先在「书籍与同步」添加文件夹");
                  } else {
                    await reloadBooks();
                    notify(
                      res.imported > 0
                        ? `已导入 ${res.imported} 本书${res.scraped > 0 ? `（已补全 ${res.scraped} 本书的信息）` : ""}`
                        : `已扫描 ${res.scanned} 本，暂无新书`
                    );
                  }
                } catch (e) {
                  notify(`检查文件夹失败：${String(e)}`, "error");
                }
              }}
              role="button"
              style={{ cursor: "pointer" }}
              class="flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-black/[0.045] dark:hover:bg-white/[0.07] active:opacity-75"
            >
              <Ico icon={FolderSync} size={13.5} class="text-muted-foreground" />
              <Text class="text-[12px] text-foreground">扫描文件夹导入新书</Text>
            </View>
            <View
              onPress={() => {
                importMenuOpen.set(false);
                kindleModalBookId.set(books()[0]?.id ?? "__sync__");
              }}
              role="button"
              style={{ cursor: "pointer" }}
              class="flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-black/[0.045] dark:hover:bg-white/[0.07] active:opacity-75"
            >
              <Ico icon={ArrowLeftRight} size={13.5} class="text-muted-foreground" />
              <Text class="text-[12px] text-foreground">Kindle / KOReader 双向同步…</Text>
            </View>
            <View
              testID="shelf-discover-menu"
              onPress={discover}
              role="button"
              style={{ cursor: "pointer" }}
              class="flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-black/[0.045] dark:hover:bg-white/[0.07] active:opacity-75"
            >
              <Ico icon={Compass} size={13.5} class="text-muted-foreground" />
              <Text class="text-[12px] text-foreground">发现免费经典图书</Text>
            </View>
            <If when={hasWebDav()}>
              <View
                testID="shelf-webdav-browse"
                onPress={() => {
                  importMenuOpen.set(false);
                  webDavBrowserOpen.set(true);
                }}
                role="button"
                style={{ cursor: "pointer" }}
                class="flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-black/[0.045] dark:hover:bg-white/[0.07] active:opacity-75"
              >
                <Ico icon={FolderOpen} size={13.5} class={SIP_ACCENT.icon} />
                <Text class="text-[12px] text-foreground">
                  浏览云端目录挑书…
                </Text>
              </View>
            </If>
            <View
              testID="shelf-webdav-menu"
              onPress={() => {
                importMenuOpen.set(false);
                webDavModalOpen.set(true);
              }}
              role="button"
              style={{ cursor: "pointer" }}
              class="flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-black/[0.045] dark:hover:bg-white/[0.07] active:opacity-75"
            >
              <Ico icon={Cloud} size={13.5} class="text-muted-foreground" />
              <Text class="text-[12px] text-foreground">
                {hasWebDav() ? "书籍云同步设置…" : "开启书籍云同步（iCloud / WebDAV）…"}
              </Text>
            </View>
            <View
              onPress={() => {
                importMenuOpen.set(false);
                options.set(true);
              }}
              role="button"
              style={{ cursor: "pointer" }}
              class="flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-black/[0.045] dark:hover:bg-white/[0.07] active:opacity-75"
            >
              <Ico icon={BookMarked} size={13.5} class={SIP_ACCENT.icon} />
              <Text class="text-[12px] text-foreground">微信读书书架与同步…</Text>
            </View>
          </View>
        </Popup>
      </If>

      {/* Optional Path / Link-Mode Import Strip */}
      <If when={pathImportOpen()}>
        <View class="px-6 py-3 bg-muted/45 border-b border-border flex-row items-center gap-3">
          <SipButton
            label="浏览文件…"
            icon={FolderOpen}
            size="sm"
            variant="secondary"
            loading={() => importing()}
            onPress={() => void handleImportPicker()}
          />
          <View class="flex-1">
            <Input
              value={localPathInput()}
              onChange={(e) => { const v = e.value; localPathInput.set(v) }}
              onSubmit={() => void handleImportLocalPath()}
              placeholder="粘贴本地电子书文件路径…"
              class="h-8 rounded-lg bg-card border border-border px-3 text-[12.5px] text-foreground"
            />
          </View>
          <View
            onPress={() =>
              void updateBookAppearance({
                importMode: bookAppearance().importMode === "link" ? "copy" : "link",
              })
            }
            role="button"
            style={{ cursor: "pointer" }}
            class="flex-row items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 h-8 hover:bg-accent active:opacity-75"
          >
            <View
              class={
                bookAppearance().importMode === "link"
                  ? "w-3.5 h-3.5 rounded bg-sip-dot items-center justify-center"
                  : "w-3.5 h-3.5 rounded border border-[#B5B1AA]"
              }
            >
              <If when={bookAppearance().importMode === "link"}>
                <Ico icon={Check} size={10} class="text-white" />
              </If>
            </View>
            <Text class="text-[11.5px] text-muted-foreground">仅引用原路径（不拷贝）</Text>
          </View>
          <SipButton
            label="加入书架"
            loadingLabel="加入中…"
            loading={() => pathBusy()}
            variant="primary"
            onPress={() => void handleImportLocalPath()}
          />
          <View
            onPress={() => pathImportOpen.set(false)}
            role="button"
            style={{ cursor: "pointer" }}
            class="p-1.5 rounded-md hover:bg-accent"
          >
            <Ico icon={X} size={14} class="text-muted-foreground" />
          </View>
        </View>
      </If>

      <If when={webDavModalOpen()}>
        <SipDialog
          testID="webdav-modal"
          size="lg"
          title="书籍云同步"
          bodyClass="p-0"
          onClose={() => webDavModalOpen.set(false)}
          closeDisabled={webDavSyncing}
          footerRight={
            <SipButton
              testID="webdav-modal-close"
              label="完成"
              variant="secondary"
              disabled={webDavSyncing}
              onPress={() => webDavModalOpen.set(false)}
            />
          }
        >
          <Scroll style={{ maxHeight: 540 }} contentClass="p-5">
            <WebDavSettings inDialog />
          </Scroll>
        </SipDialog>
      </If>

      <If when={options()}>
        <SipDialog
          testID="weread-settings-dialog"
          width={660}
          height={592}
          maxWidth="92%"
          title="微信读书同步与书架"
          bodyClass="p-0"
          onClose={() => options.set(false)}
          footerRight={
            <SipButton
              testID="wr-close"
              variant="primary"
              label="返回书架"
              onPress={() => options.set(false)}
            />
          }
        >
          <Scroll class="flex-1" contentClass="p-5">
            <WeReadSettings />
          </Scroll>
        </SipDialog>
      </If>
      {/* Dual-Shelf Body: Dedicated WeRead Cloud Shelf Tab OR Local Readable Bookshelf */}
      <If
        when={shelfTab() === "weread" && hasWeReadShelf()}
        else={
          <LocalShelfPanel width={width} selectedId={selectedId} query={query} onClearQuery={() => query.set("")} formatFilter={formatFilter} viewMode={viewMode}
            onDiscover={discover} handleImportPicker={() => handleImportPicker()} openBookContextMenu={openBookContextMenu}/>
        }
      >
        <WeReadShelfPanel query={query} settings={()=>options.set(true)} />
      </If>

      {/* Active Finder Drag Overlay (Zero Layout Shift) */}
      <If when={dragOver()}>
        <View
          class="absolute inset-4 rounded-2xl border-2 border-sip-dot dark:border-[#FFA45C] bg-[#FAF8F4]/95 dark:bg-[#181715]/95 items-center justify-center gap-3 z-40"
        >
          <View class="w-12 h-12 rounded-2xl bg-sip-dot/10 items-center justify-center">
            <Ico icon={Upload} size={22} class={SIP_ACCENT.icon} />
          </View>
          <Text class="text-[16px] font-semibold text-foreground">
            松开即可导入到 Sip 本地书架
          </Text>
          <Text class="text-[12.5px] text-muted-foreground">
            支持 EPUB · PDF · MOBI · AZW3 · FB2 · CBZ · MD · TXT · HTML
          </Text>
        </View>
      </If>

      {/* Custom Edit Metadata Dialog */}
      <If when={Boolean(editingBook())}>
        <View
          onPress={() => editingBook.set(null)}
          class="absolute inset-0 bg-black/40 items-center justify-center p-6"
        >
          <View
            onPress={() => {}}
            class="w-full max-w-[420px] rounded-2xl border border-border bg-card p-5 gap-3.5 shadow-2xl"
          >
            <Text class="text-[15px] font-semibold text-foreground">
              编辑书目信息
            </Text>
            <View class="gap-1.5">
              <Text class="text-[12px] text-muted-foreground">书名</Text>
              <Input
                value={editTitle()}
                onChange={(e) => { const v = e.value; editTitle.set(v) }}
                class="h-9 rounded-lg border border-border bg-sidebar px-3 text-[13px] text-foreground"
              />
            </View>
            <View class="gap-1.5">
              <Text class="text-[12px] text-muted-foreground">作者</Text>
              <Input
                value={editAuthor()}
                onChange={(e) => { const v = e.value; editAuthor.set(v) }}
                class="h-9 rounded-lg border border-border bg-sidebar px-3 text-[13px] text-foreground"
              />
            </View>
            <View class="flex-row justify-end gap-2 mt-1">
              <SipButton label="取消" variant="secondary" onPress={() => editingBook.set(null)} />
              <SipButton
                label="保存"
                variant="primary"
                onPress={() => {
                  const b = editingBook();
                  if (b) {
                    void updateBookStatusOrMeta(b.id, {
                      title: editTitle().trim(),
                      author: editAuthor().trim(),
                    });
                  }
                  editingBook.set(null);
                }}
              />
            </View>
          </View>
        </View>
      </If>

      {/* Custom Remove Confirmation Dialog */}
      <If when={Boolean(confirmDeleteBook())}>
        <View
          onPress={() => confirmDeleteBook.set(null)}
          class="absolute inset-0 bg-black/40 items-center justify-center p-6"
        >
          <View
            onPress={() => {}}
            class="w-full max-w-[420px] rounded-2xl border border-border bg-card p-5 gap-3.5 shadow-2xl"
          >
            <Text class="text-[15px] font-semibold text-foreground">
              从书架移除《{confirmDeleteBook()?.title}》？
            </Text>
            <Text class="text-[12.5px] leading-[19px] text-muted-foreground">
              阅读进度、书签和本书对话记录会被清除；已摘录到「金句笔记库」的划线仍会保留。
            </Text>
            <If when={!confirmDeleteBook()?.linkedOnly && !confirmDeleteBook()?.isStarter}>
              <View
                onPress={() => deleteFileToo.update((v) => !v)}
                role="button"
                style={{ cursor: "pointer" }}
                class="flex-row items-center gap-2 py-1"
              >
                <View
                  class={
                    deleteFileToo()
                      ? "w-4 h-4 rounded bg-sip-dot items-center justify-center"
                      : "w-4 h-4 rounded border border-[#B5B1AA]"
                  }
                >
                  <If when={deleteFileToo()}>
                    <Ico icon={Check} size={11} class="text-white" />
                  </If>
                </View>
                <Text class="text-[12.5px] text-muted-foreground">
                  同时删除 Sip 托管目录中的书籍副本
                </Text>
              </View>
            </If>
            <View class="flex-row justify-end gap-2 mt-1">
              <SipButton label="取消" variant="ghost" onPress={() => confirmDeleteBook.set(null)} />
              <SipButton
                label="确认移除"
                variant="danger"
                onPress={() => {
                  const b = confirmDeleteBook();
                  if (b) void removeBookFromLibrary(b.id, deleteFileToo());
                  confirmDeleteBook.set(null);
                }}
              />
            </View>
          </View>
        </View>
      </If>
    </View>
  );
}
