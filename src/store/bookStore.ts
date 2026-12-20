/**
 * [INPUT]: depends on nsh (Picker, signal, computed), sipApi, appStore (activeChannel, notify, loadHighlights), utils/fonts (registerCustomFontNative), types
 * [OUTPUT]: 新增 `trackBookProgressSave` 串行等待阅读器退出/切书时的异步进度落盘，确保书架刷新与 WebDAV 同步永远读取最新进度。从金句打开时将目标位置随书籍详情交给画布。详情与书摘通过原生缓存复用全书热门榜和条数。提供书架可见性与双来源笔记。自定义字体导入后同步原生注册并支持删除（`deleteCustomFont`）。exports reactive book library signals, BookReader state, Picker & Finder drag-and-drop importers (`importDroppedBookUris`), local folder import and WeRead matching, deep-link jumper, Calibre/Kindle modal triggers, and reading themes catalog
 * [POS]: Dedicated ebook domain store working alongside appStore without bloating appStore.ts
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, Picker, signal } from "nsh";
import { sipApi } from "../api/client";
import type {
  BookAppearance,
  BookDetailPayload,
  BookItem,
  BookQuickPrompt,
  BookServerInfo,
  CustomFontEntry,
  HighlightItem,
  WebDavStatus,
  WeReadBook,
  WeReadStatus,
} from "../types";
import { registerCustomFontNative } from "../utils/fonts";
import { activeChannel, loadHighlights, notify, reloadAfterCloudSync } from "./appStore";

export const DEFAULT_BOOK_APPEARANCE: BookAppearance = {
  theme: "paper",
  fontFamily: "LXGW WenKai",
  englishFontFamily: "",
  englishFontSizeOffset: 0,
  fontSize: 18,
  lineHeight: 1.85,
  textAlign: "left",
  columns: "1",
  readMode: "paginated",
  compactEpubSpacers: true,
  eink: false,
  showImages: true,
  translateTo: "zh-CN",
  translateEngine: "auto",
  importMode: "copy",
  customLibraryDir: "",
  customFonts: [],
  selectionToolbar: ["highlight", "note", "translate", "ask", "poster", "readAloud", "copy"],
  watchFolder: "",
  watchAutoScrape: true,
  showReadingTimer: false,
};

export interface BookThemePreset {
  id: string;
  label: string;
  bg: string;
  text: string;
  border: string;
  dark?: boolean;
}

export const BOOK_THEMES: BookThemePreset[] = [
  { id: "auto", label: "跟随系统", bg: "#FAF9F6", text: "#24231F", border: "#E3DFD7" },
  { id: "bright", label: "明亮", bg: "#FFFFFF", text: "#292929", border: "#DEDEDE" },
  { id: "paper", label: "纸白", bg: "#F8F6F0", text: "#24231F", border: "#DCD5C8" },
  { id: "rice", label: "宣纸", bg: "#F8F5EE", text: "#2E2A24", border: "#E2DACE" },
  { id: "warm", label: "暖纸", bg: "#F3EBDD", text: "#30291F", border: "#D5C5AB" },
  { id: "celadon", label: "青瓷", bg: "#EAF0E8", text: "#243029", border: "#C6D3C4" },
  { id: "bamboo", label: "竹青", bg: "#EDF2EC", text: "#27322C", border: "#D3DDD2" },
  { id: "moon", label: "月白", bg: "#EEF2F3", text: "#263238", border: "#C9D2D5" },
  { id: "mist", label: "雾蓝", bg: "#F3F5F8", text: "#1F2933", border: "#D9DFE7" },
  { id: "night", label: "夜间", bg: "#181A1B", text: "#D9D7D1", border: "#383C3D", dark: true },
  { id: "deepsea", label: "深海", bg: "#171C24", text: "#D5DCE6", border: "#2A313C", dark: true },
  { id: "black", label: "墨黑", bg: "#000000", text: "#C8C8C8", border: "#222222", dark: true },
];

export const books = signal<BookItem[]>([]);
export const booksLoading = signal(false);
export const weReadStatus = signal<WeReadStatus | null>(null);
export const weReadBooks = computed<WeReadBook[]>(() => (weReadStatus()?.books ?? []).filter(b=>weReadStatus()?.bookModes?.[b.bookId]!=="hidden"));
export const weReadStitchedLocalIds = computed<Set<string>>(() => {
  const s = new Set<string>();
  for (const b of weReadBooks()) {
    if (b.localBookId) s.add(b.localBookId);
  }
  return s;
});
export const bookServer = signal<BookServerInfo | null>(null);
export const bookAppearance = signal<BookAppearance>(DEFAULT_BOOK_APPEARANCE);
export const bookQuickPrompts = signal<BookQuickPrompt[]>([]);
export const activeBookDetail = signal<BookDetailPayload | null>(null);
export const activeBookLoading = signal(false);
export const bookReaderNavTick = signal<{
  action: "prev" | "next" | "left" | "right" | "zoomIn" | "zoomOut" | "zoomReset";
  n: number;
}>({ action: "next", n: 0 });
export function triggerBookReaderNav(
  action: "prev" | "next" | "left" | "right" | "zoomIn" | "zoomOut" | "zoomReset"
) {
  bookReaderNavTick.update((s) => ({ action, n: s.n + 1 }));
}
export const calibreModalOpen = signal(false);
export const kindleModalBookId = signal<string | null>(null);
export const metaScraperBookId = signal<string | null>(null);
export const webDavStatus = signal<WebDavStatus | null>(null);
export const webDavSyncing = signal(false);
export const webDavModalOpen = signal(false);
export const webDavBrowserOpen = signal(false);
export const coverCacheBust = signal(1);

export const readingBooks = computed(() =>
  books()
    .filter((b) => b.status === "reading" || b.lastReadAt > 0)
    .sort((a, b) => b.lastReadAt - a.lastReadAt)
);

export function bookCoverSrc(book: BookItem): string | null {
  const srv = bookServer();
  if (!srv || !book.coverPath) return null;
  return `${srv.baseUrl}/cover/${encodeURIComponent(book.id)}?v=${coverCacheBust()}`;
}

export function hydrateBooksFromBootstrap(data: {
  books?: BookItem[];
  bookAppearance?: BookAppearance;
  bookPrompts?: BookQuickPrompt[];
  bookServer?: BookServerInfo;
}) {
  if (Array.isArray(data.books)) books.set(data.books);
  if (data.bookAppearance) bookAppearance.set({ ...DEFAULT_BOOK_APPEARANCE, ...data.bookAppearance });
  if (Array.isArray(data.bookPrompts)) bookQuickPrompts.set(data.bookPrompts);
  if (data.bookServer) bookServer.set(data.bookServer);
}

// 详情打开后进入书摘，复用同一本书的请求。分章结果不能覆盖全书总数。
type PopularRequest = ReturnType<typeof sipApi.fetchWeReadPopular>;
export function bookPopular(bookId:string): PopularRequest {
  return sipApi.fetchWeReadPopular(bookId,0);
}
export function popularCount(result:Awaited<PopularRequest>) {
  if(result.totalCount!=null)return String(result.totalCount);
  const n=result.items.length;
  return n===20 ? "前 20 条" : "已取 "+n+" 条";
}

// 关联只影响展示，保留原始笔记的来源和 ID。旧版关联副本按外部 ID 去重。
export async function bookNotes(source: string, localId?: string):Promise<HighlightItem[]> {
  const cloud=source.startsWith("weread:");
  if(!weReadStatus())await reloadWeReadStatus();
  const ids=cloud ? [source,...(localId?[localId]:[])] : [source,...weReadBooks()
    .filter(b=>b.localBookId===source).map(b=>"weread:"+b.bookId)];
  const groups=await Promise.all(ids.map(id=>sipApi.listHighlights(id.startsWith("weread:")?"weread":"book",undefined,id)));
  const notes=groups.flatMap(g=>g.highlights);
  const originals=new Set(notes.map(h=>h.externalId));
  return notes.filter(h=>!h.externalId?.startsWith("wrstitch:") ||
    !originals.has(h.externalId.slice(("wrstitch:"+h.sourceId+":").length)));
}

export async function reloadWeReadStatus() {
  try {
    const st = await sipApi.getWeReadStatus();
    weReadStatus.set(st);
    return st;
  } catch {
    return null;
  }
}

export async function reloadWebDavStatus() {
  try {
    const st = await sipApi.getWebDavStatus();
    webDavStatus.set(st);
    return st;
  } catch {
    return null;
  }
}

let webDavAutoTimer: ReturnType<typeof setTimeout> | null = null;
let pendingBookProgressSave: Promise<unknown> = Promise.resolve();

export function trackBookProgressSave<T>(job: Promise<T>): Promise<T> {
  const next = pendingBookProgressSave.catch(() => {}).then(() => job);
  pendingBookProgressSave = next.catch(() => {});
  return job;
}

export async function waitForPendingBookProgressSave(): Promise<void> {
  await pendingBookProgressSave.catch(() => {});
}

export function scheduleWebDavAutoSync(delayMs = 5000) {
  const st = webDavStatus();
  if (!st?.configured || !st.config.enabled || !st.config.autoSync) return;
  if (webDavAutoTimer) clearTimeout(webDavAutoTimer);
  webDavAutoTimer = setTimeout(() => {
    webDavAutoTimer = null;
    void waitForPendingBookProgressSave().then(() => syncWebDavNow(false));
  }, delayMs);
}

export async function syncWebDavNow(manual = true) {
  if (webDavSyncing()) return null;
  await waitForPendingBookProgressSave();
  const st = webDavStatus() ?? (await reloadWebDavStatus());
  if (!st?.configured) {
    if (manual) {
      webDavModalOpen.set(true);
    }
    return null;
  }
  if (!manual && (!st.config.enabled || !st.config.autoSync)) return null;
  webDavSyncing.set(true);
  try {
    const res = await sipApi.syncWebDav(manual);
    webDavStatus.set(res.status);
    const booksChanged =
      !res.report.upToDate &&
      (res.report.uploadedBooks > 0 ||
        res.report.downloadedBooks > 0 ||
        res.report.cloudAdded > 0 ||
        res.report.updatedStates > 0 ||
        res.report.deletedBooks > 0);
    if (booksChanged) {
      await reloadBooks();
      void loadHighlights();
      coverCacheBust.update((v) => v + 1);
    }
    if (res.report.app) {
      void reloadAfterCloudSync(res.report.app);
    }
    const appHadLocalPull = Boolean(
      res.report.app &&
        (res.report.app.subscriptionsChangedLocal ||
          res.report.app.mediaShowsChangedLocal ||
          res.report.app.readingStateChangedLocal ||
          res.report.app.highlightsChangedLocal ||
          res.report.app.vocabChangedLocal ||
          res.report.app.memoryChangedLocal ||
          res.report.app.settingsChangedLocal)
    );
    if (manual) {
      notify(`云同步完成：${res.report.summary}`);
    }
    return res.report;
  } catch (e) {
    void reloadWebDavStatus();
    if (manual) {
      notify(`云同步失败：${String(e)}`, "error");
    }
    return null;
  } finally {
    webDavSyncing.set(false);
  }
}

export async function downloadWebDavBookNow(book: BookItem) {
  try {
    notify(`正在从 WebDAV 下载《${book.title}》…`);
    const res = await sipApi.downloadWebDavBook(book.id);
    await reloadBooks();
    void reloadWebDavStatus();
    notify(`已下载到本地：《${res.book.title}》`);
    return res.book;
  } catch (e) {
    notify(`下载失败：${String(e)}`, "error");
    return null;
  }
}

export async function releaseLocalBookCache(book: BookItem) {
  try {
    await sipApi.releaseLocalBookFile(book.id);
    await reloadBooks();
    void reloadWebDavStatus();
    notify(`已释放《${book.title}》本地文件，保留云端副本`);
  } catch (e) {
    notify(`释放失败：${String(e)}`, "error");
  }
}

export async function reloadBooks() {
  booksLoading.set(true);
  try {
    await waitForPendingBookProgressSave();
    const res = await sipApi.listBooks();
    books.set(res.books);
    if (res.bookServer) bookServer.set(res.bookServer);
    void reloadWeReadStatus();
    void reloadWebDavStatus();
  } catch (e) {
    notify(`加载书架失败：${String(e)}`, "error");
  } finally {
    booksLoading.set(false);
  }
}

export function openBookshelf(filter: "all" | "reading" | "unread" | "finished" | "highlighted" = "all") {
  const labels: Record<string, string> = {
    all: "电子书架",
    reading: "在读",
    unread: "未读",
    finished: "已读",
    highlighted: "有划线",
  };
  activeChannel.set({ mode: "books", filter, label: labels[filter] ?? "电子书架" });
  void reloadBooks();
}

let openBookReqSeq = 0;

export async function openBookReader(
  bookId: string,
  opts?: { targetCfi?: string; targetPage?: number }
) {
  const reqSeq = ++openBookReqSeq;
  const existing = books().find((b) => b.id === bookId);
  if (existing?.syncStatus === "cloud_only") {
    notify(`正在从 WebDAV 下载《${existing.title}》…`);
  }
  if (activeBookDetail()?.book.id !== bookId) {
    activeBookDetail.set(null);
  }
  activeChannel.set({
    mode: "book-reader",
    bookId,
    targetCfi: opts?.targetCfi,
    targetPage: opts?.targetPage,
    label: existing?.title ?? "阅读",
  });
  activeBookLoading.set(true);
  try {
    await waitForPendingBookProgressSave();
    const detail = await sipApi.getBookDetail(bookId);
    if (reqSeq !== openBookReqSeq) return;
    if (existing?.syncStatus === "cloud_only") {
      void reloadBooks();
    }
    // 让首次加载直接定位。此时画布尚未就绪，发送跳转消息会丢失。
    const target=opts?.targetCfi||opts?.targetPage;
    activeBookDetail.set(target?{...detail,book:{...detail.book,
      lastCfi:opts?.targetCfi||"",lastPage:opts?.targetPage||1,progressFraction:0,currentChapter:""
    }}:detail);
    bookAppearance.set({ ...DEFAULT_BOOK_APPEARANCE, ...detail.appearance });
    bookQuickPrompts.set(detail.prompts);
  } catch (e) {
    if (reqSeq === openBookReqSeq) {
      notify(`打开书籍失败：${String(e)}`, "error");
    }
  } finally {
    if (reqSeq === openBookReqSeq) {
      activeBookLoading.set(false);
    }
  }
}

/** Parses `sip://book/<bookId>?cfi=...&page=...` and opens the book directly at that spot. */
export function openBookFromDeepLink(sourceUrl: string): boolean {
  if (!sourceUrl.startsWith("sip://book/")) return false;
  try {
    const rest = sourceUrl.slice("sip://book/".length);
    const [rawId, qs] = rest.split("?");
    const bookId = decodeURIComponent(rawId);
    let cfi: string | undefined;
    let page: number | undefined;
    if (qs) {
      for (const pair of qs.split("&")) {
        const [k, v] = pair.split("=");
        if (k === "cfi" && v) cfi = decodeURIComponent(v);
        if (k === "page" && v) {
          const n = Number(v);
          if (Number.isFinite(n) && n > 0) page = n;
        }
      }
    }
    void openBookReader(bookId, { targetCfi: cfi, targetPage: page });
    return true;
  } catch {
    return false;
  }
}

function uint8ToBase64(bytes: Uint8Array): string {
  const chunk = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export const SUPPORTED_BOOK_EXTENSIONS = new Set([
  "epub",
  "pdf",
  "mobi",
  "azw3",
  "azw",
  "fb2",
  "fbz",
  "cbz",
  "md",
  "markdown",
  "txt",
  "html",
  "htm",
]);

function fileUriToLocalPath(uri: string): string {
  const raw = String(uri || "").trim();
  // Keep macOS AppKit / WeChat File Reference URLs intact for native Rust NSURL resolution
  if (raw.includes("/.file/id=")) {
    return raw;
  }
  if (raw.startsWith("file://")) {
    let rest = raw.slice("file://".length);
    if (rest.startsWith("localhost/")) {
      rest = rest.slice("localhost".length);
    }
    const clean = rest.split("?")[0].split("#")[0];
    try {
      return decodeURIComponent(clean);
    } catch {
      return clean;
    }
  }
  return raw;
}

export async function importDroppedBookUris(uris: string[]): Promise<{
  added: number;
  skipped: number;
  firstBook: BookItem | null;
}> {
  const linkOnly = bookAppearance().importMode === "link";
  let added = 0;
  let skipped = 0;
  let unsupported = 0;
  let firstError = "";
  let firstBook: BookItem | null = null;
  for (const uri of uris) {
    const localPath = fileUriToLocalPath(uri);
    const isFileRef = localPath.includes("/.file/id=");
    if (!isFileRef) {
      const baseName = localPath.split(/[\\/]/).pop() ?? "";
      const dotIdx = baseName.lastIndexOf(".");
      // Only pre-skip when there is an explicit non-book extension (e.g. .png/.mp4);
      // extensionless files (e.g. WeChat temp files) pass through to Rust magic-byte detection.
      if (dotIdx > 0) {
        const ext = baseName.slice(dotIdx + 1).toLowerCase();
        if (!SUPPORTED_BOOK_EXTENSIONS.has(ext)) {
          skipped++;
          unsupported++;
          continue;
        }
      }
    }
    try {
      const res = await sipApi.importBookPath(localPath, linkOnly);
      added++;
      if (!firstBook) firstBook = res.book;
    } catch (e) {
      skipped++;
      if (!firstError) {
        firstError = String(e instanceof Error ? e.message : e).replace(/^Error:\s*/i, "");
      }
    }
  }
  if (added > 0) {
    await reloadBooks();
    scheduleWebDavAutoSync();
    notify(
      added === 1 && firstBook
        ? `已加入 Sip 本地书架：《${firstBook.title}》`
        : `已拖入 ${added} 本书到 Sip 本地书架${skipped > 0 ? `（跳过 ${skipped} 个文件）` : ""}`
    );
  } else if (firstError) {
    notify(`导入失败：${firstError}`, "error");
  } else if (unsupported > 0 || skipped > 0) {
    notify("拖入的文件不是支持的电子书格式（EPUB / PDF / MOBI / AZW3 / FB2 / CBZ / MD / TXT / HTML）", "error");
  }
  return { added, skipped, firstBook };
}

// 文件夹导入在本机按书名匹配已同步的划线。匹配数覆盖整个书架。
export async function importLocalBookFolder() {
  try {
    const { path } = await sipApi.pickLocalFolder("导入 Sip 本地书架并匹配划线（EPUB、PDF、TXT、MD）");
    if (!path) return false;
    const result = await sipApi.importWeReadEpubFolder(path);
    await reloadBooks();
    void loadHighlights();
    const skipped = result.skipped ? `，跳过 ${result.skipped} 本` : "";
    notify(`已导入 Sip 本地书架 ${result.imported} 本${skipped}，共匹配微信读书 ${result.stitched} 本`);
    return true;
  } catch (e) {
    notify(`本地导入失败：${String(e)}`, "error");
    return false;
  }
}

export async function importBooksViaPicker(): Promise<number> {
  try {
    const picked = await Picker.pickFiles({
      multiple: true,
      maxSize: 150 * 1024 * 1024,
      filters: [
        {
          name: "电子书与文稿",
          extensions: ["epub", "pdf", "mobi", "azw3", "azw", "fb2", "fbz", "cbz", "md", "markdown", "txt", "html", "htm"],
        },
      ],
    });
    if (!picked.length) return 0;
    let added = 0;
    for (const item of picked) {
      if (item.status !== "read" || !item.file) {
        notify(`跳过过大文件：${item.name}`, "error");
        continue;
      }
      const buf = await item.file.arrayBuffer();
      const b64 = uint8ToBase64(new Uint8Array(buf));
      await sipApi.importBookBase64(item.name, b64);
      added++;
    }
    if (added > 0) {
      await reloadBooks();
      scheduleWebDavAutoSync();
      notify(`已成功导入 ${added} 本书到 Sip 本地书架`);
    }
    return added;
  } catch (e) {
    notify(`导入书籍失败：${String(e)}`, "error");
    return 0;
  }
}

export async function importCustomFontViaPicker(opts?: {
  applyToBook?: boolean;
  onImported?: (font: CustomFontEntry) => void | Promise<void>;
}): Promise<CustomFontEntry | null> {
  try {
    const picked = await Picker.pickFiles({
      multiple: false,
      maxSize: 32 * 1024 * 1024,
      filters: [{ name: "字体文件", extensions: ["ttf", "otf", "woff", "woff2"] }],
    });
    const item = picked[0];
    if (!item || item.status !== "read" || !item.file) return null;
    const buf = await item.file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    const b64 = uint8ToBase64(bytes);
    const applyToBook = opts?.applyToBook ?? true;
    const res = await sipApi.importBookFont(item.name, b64, applyToBook);
    const merged = { ...DEFAULT_BOOK_APPEARANCE, ...res.appearance };
    bookAppearance.set(merged);
    const imported =
      res.font ??
      merged.customFonts[merged.customFonts.length - 1] ??
      null;
    if (imported) {
      await registerCustomFontNative(imported, bytes);
      if (opts?.onImported) {
        await opts.onImported(imported);
      }
    }
    notify(`已导入阅读字体：${imported?.name || item.name}`);
    return imported;
  } catch (e) {
    notify(`导入字体失败：${String(e)}`, "error");
    return null;
  }
}

export async function deleteCustomFont(id: string): Promise<boolean> {
  try {
    const res = await sipApi.deleteBookFont(id);
    bookAppearance.set({ ...DEFAULT_BOOK_APPEARANCE, ...res.appearance });
    notify("已移除导入字体");
    return true;
  } catch (e) {
    notify(`移除字体失败：${String(e)}`, "error");
    return false;
  }
}

export async function updateBookAppearance(patch: Partial<BookAppearance>) {
  const previous=bookAppearance();
  const next: BookAppearance = { ...previous, ...patch };
  bookAppearance.set(next);
  try {
    const res = await sipApi.saveBookAppearance(next);
    bookAppearance.set({ ...DEFAULT_BOOK_APPEARANCE, ...res.appearance });
  } catch (e) {
    if(bookAppearance()===next)bookAppearance.set(previous);
    notify(`保存阅读设置失败：${String(e)}`, "error");
  }
}

export async function updateBookStatusOrMeta(
  id: string,
  patch: { title?: string; author?: string; status?: "unread" | "reading" | "finished" }
) {
  try {
    const res = await sipApi.updateBookMeta({ id, ...patch });
    if (res.book) {
      books.update((list) => list.map((b) => (b.id === id ? { ...b, ...res.book } : b)));
      const det = activeBookDetail();
      if (det && det.book.id === id) {
        activeBookDetail.set({ ...det, book: { ...det.book, ...res.book } });
      }
      scheduleWebDavAutoSync();
    }
  } catch (e) {
    notify(`更新书目信息失败：${String(e)}`, "error");
  }
}

export async function removeBookFromLibrary(id: string, deleteFile = false) {
  try {
    await sipApi.deleteBook(id, deleteFile);
    books.update((list) => list.filter((b) => b.id !== id));
    if (activeBookDetail()?.book.id === id) {
      activeBookDetail.set(null);
      openBookshelf("all");
    }
    scheduleWebDavAutoSync();
    notify(deleteFile ? "已从书架移除并清理本地副本" : "已从书架移除");
  } catch (e) {
    notify(`移除失败：${String(e)}`, "error");
  }
}

export async function restoreStarterLibrary() {
  try {
    const res = await sipApi.restoreStarterBooks();
    books.set(res.books);
    notify(res.added > 0 ? `已恢复 ${res.added} 本公版示例书` : "六本公版示例书已在书架中");
  } catch (e) {
    notify(`恢复示例书失败：${String(e)}`, "error");
  }
}

export async function saveQuickPromptsList(prompts: BookQuickPrompt[] | null, restoreDefaults = false) {
  try {
    const res = await sipApi.saveBookPrompts(prompts, restoreDefaults);
    bookQuickPrompts.set(res.prompts);
    notify(restoreDefaults ? "已恢复默认伴读提示词" : "已保存自定义伴读提示词");
  } catch (e) {
    notify(`保存提示词失败：${String(e)}`, "error");
  }
}
