/**
 * [INPUT]: depends on nsh primitives (computed, effect, Scroll, signal, Text, View), Input from "nsh/base", sipApi, epubBasket store, appStore (notify), bookStore (openBookReader, reloadBooks), Icons, SipButton, SipDialog
 * [OUTPUT]: exports EpubMakerDialog — 1-step cross-channel & cross-modality EPUB 3 generator with smart metadata defaults, 4-theme live typographic cover preview, chapter reordering, auto-fulltext/transcript/highlights/bookshelf toggles, Finder reveal, and Kindle push
 * [POS]: Global dialog driven by src/store/epubBasket.ts for turning selected articles & transcribed/deep-read audio/video episodes into polished EPUB 3 books
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, effect, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { sipApi } from "../api/client";
import { notify } from "../store/appStore";
import { openBookReader, reloadBooks } from "../store/bookStore";
import {
  clearEpubBasket,
  closeEpubMakerDialog,
  epubBasketItems,
  epubDialogOpen,
  exitEpubSelectMode,
  moveEpubBasketItem,
  removeEpubBasketItem,
  reorderEpubBasket,
} from "../store/epubBasket";
import {
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  FolderOpen,
  Ico,
  Send,
  X,
} from "./Icons";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";

type CoverThemeId = "paper" | "ink" | "terracotta" | "indigo";
type ContentModeId = "bilingual" | "translation" | "rewrite" | "original";

const CONTENT_MODES: ReadonlyArray<{
  id: ContentModeId;
  label: string;
  hint: string;
}> = [
  { id: "bilingual", label: "双语对照", hint: "外文段落自动附中文译文，中文文章保持原样" },
  { id: "translation", label: "中文翻译", hint: "优先使用已有译文，外文文章自动翻译为中文" },
  { id: "rewrite", label: "乔木改写", hint: "优先导出乔木深度改写，没有改写时回退中文翻译" },
  { id: "original", label: "仅原文", hint: "保留原文语言，速度最快，适合原版阅读" },
];

const COVER_THEMES: ReadonlyArray<{
  id: CoverThemeId;
  label: string;
  bg: string;
  ink: string;
  muted: string;
  accent: string;
  rule: string;
}> = [
  { id: "paper", label: "暖纸白", bg: "#FAF7F0", ink: "#1E1D1A", muted: "#6E6B65", accent: "#C2410C", rule: "#E2DCD0" },
  { id: "ink", label: "墨玉黑", bg: "#18181B", ink: "#F4F2EC", muted: "#A1A1AA", accent: "#F59E0B", rule: "#3F3F46" },
  { id: "terracotta", label: "陶土橙", bg: "#9A3412", ink: "#FFFBEB", muted: "#FED7AA", accent: "#FDE68A", rule: "#C2410C" },
  { id: "indigo", label: "青黛蓝", bg: "#1E3A5F", ink: "#F8FAFC", muted: "#BFDBFE", accent: "#93C5FD", rule: "#3B5B86" },
];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function defaultMonthLabel(): string {
  const now = new Date();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  return `${now.getFullYear()}-${m}`;
}

export function EpubMakerDialog() {
  const title = signal("");
  const author = signal("");
  const coverTheme = signal<CoverThemeId>("paper");
  const contentMode = signal<ContentModeId>("bilingual");
  const fetchFulltext = signal(true);
  const includeTranscript = signal(false);
  const includeHighlights = signal(false);
  const addToBookshelf = signal(false);
  const orderMode = signal<"manual" | "oldest" | "newest">("manual");

  const generating = signal(false);
  const errorMsg = signal<string | null>(null);
  const builtResult = signal<{
    path: string;
    fileName: string;
    title: string;
    articleCount: number;
    bytes: number;
    bookId?: string | null;
  } | null>(null);

  const sendingKindle = signal(false);
  const kindleMsg = signal<string | null>(null);
  const addingShelf = signal(false);

  const hasArticles = computed(() => epubBasketItems().some((it) => it.kind === "article"));
  const hasEpisodes = computed(() => epubBasketItems().some((it) => it.kind === "episode"));
  const activeTheme = computed(
    () => COVER_THEMES.find((t) => t.id === coverTheme()) ?? COVER_THEMES[0]
  );
  const activeContentMode = computed(
    () => CONTENT_MODES.find((m) => m.id === contentMode()) ?? CONTENT_MODES[0]
  );

  // Auto-fill sensible title & author whenever the dialog opens
  effect(() => {
    if (!epubDialogOpen()) return;
    const list = epubBasketItems();
    builtResult.set(null);
    errorMsg.set(null);
    kindleMsg.set(null);
    orderMode.set("manual");
    if (list.length === 1) {
      title.set(list[0].title);
      author.set(list[0].sourceName || "Sip 精选");
    } else if (list.length > 1) {
      const sources = [...new Set(list.map((it) => it.sourceName.trim()).filter(Boolean))];
      if (sources.length === 1) {
        title.set(`《${sources[0]}》精选合集 · ${defaultMonthLabel()}`);
        author.set(sources[0]);
      } else {
        title.set(`Sip 主题合集 · ${defaultMonthLabel()}`);
        author.set("Sip 精选合集");
      }
    }
  });

  async function handleGenerate() {
    const items = epubBasketItems();
    if (items.length === 0 || generating()) return;
    generating.set(true);
    errorMsg.set(null);
    kindleMsg.set(null);
    try {
      const res = await sipApi.exportArticlesEpub({
        items: items.map((it) => ({ kind: it.kind, id: it.id })),
        title: title().trim(),
        author: author().trim(),
        coverTheme: coverTheme(),
        contentMode: contentMode(),
        fetchFulltext: fetchFulltext(),
        includeTranscript: includeTranscript(),
        includeHighlights: includeHighlights(),
        addToBookshelf: addToBookshelf(),
      });
      builtResult.set({
        path: res.path,
        fileName: res.fileName,
        title: res.title,
        articleCount: res.articleCount,
        bytes: res.bytes,
        bookId: res.bookId,
      });
      if (res.bookId) {
        void reloadBooks();
      }
      notify(`已生成电子书《${res.fileName}》`);
    } catch (e) {
      errorMsg.set(String(e));
    } finally {
      generating.set(false);
    }
  }

  async function handleSendKindle() {
    const built = builtResult();
    if (!built || sendingKindle()) return;
    sendingKindle.set(true);
    kindleMsg.set(null);
    try {
      const res = await sipApi.sendArticlesEpubToKindle({
        epubPath: built.path,
        title: built.title,
      });
      kindleMsg.set(`✓ 已推送到 Kindle（${res.fileName}）`);
      notify("电子书已推送到 Kindle");
    } catch (e) {
      kindleMsg.set(`推送失败：${String(e)}`);
    } finally {
      sendingKindle.set(false);
    }
  }

  async function handleOpenOrAddShelf() {
    const built = builtResult();
    if (!built || addingShelf()) return;
    if (built.bookId) {
      closeEpubMakerDialog();
      clearEpubBasket();
      exitEpubSelectMode();
      await openBookReader(built.bookId);
      return;
    }
    addingShelf.set(true);
    try {
      const res = await sipApi.importBookPath(built.path, false);
      const bookId = res.book?.id;
      await reloadBooks();
      if (bookId) {
        builtResult.update((b) => (b ? { ...b, bookId } : b));
        notify(`已加入 Sip 书架：《${built.title}》`);
      }
    } catch (e) {
      notify(`加入书架失败：${String(e)}`, "error");
    } finally {
      addingShelf.set(false);
    }
  }

  function ToggleRow(props: {
    checked: () => boolean;
    onToggle: () => void;
    label: string;
    hint?: string;
  }) {
    return (
      <View
        onPress={props.onToggle}
        role="checkbox"
        accessibilityState={{ checked: props.checked() }}
        style={{ cursor: "pointer" }}
        class="flex-row items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-muted/70 active:opacity-75"
      >
        <View
          class={
            props.checked()
              ? "h-4 w-4 rounded items-center justify-center bg-[#C2410C]"
              : "h-4 w-4 rounded items-center justify-center border border-border bg-background"
          }
        >
          <If when={props.checked()}>
            <Ico icon={Check} size={11} class="text-white" />
          </If>
        </View>
        <View class="flex-1 min-w-0">
          <Text class="text-[12px] text-foreground">{props.label}</Text>
          <If when={Boolean(props.hint)}>
            <Text class="text-[10.5px] text-muted-foreground">{props.hint}</Text>
          </If>
        </View>
      </View>
    );
  }

  return (
    <If when={epubDialogOpen()}>
      <SipDialog
        width={680}
        maxWidth="94%"
        title={() => `制作电子书（EPUB · ${epubBasketItems().length} 篇）`}
        titleIcon={BookOpen}
        testID="epub-maker-dialog"
        closeDisabled={generating}
        dismissOnBackdrop={() => !generating()}
        onClose={closeEpubMakerDialog}
        footerLeft={
          <SipButton
            variant="ghost"
            size="sm"
            label="清空制书篮"
            disabled={() => generating() || epubBasketItems().length === 0}
            onPress={() => {
              clearEpubBasket();
              closeEpubMakerDialog();
            }}
          />
        }
        footerRight={
          <>
            <SipButton
              variant="ghost"
              size="sm"
              label={builtResult() ? "完成" : "取消"}
              disabled={generating}
              onPress={() => {
                if (builtResult()) {
                  clearEpubBasket();
                  exitEpubSelectMode();
                }
                closeEpubMakerDialog();
              }}
            />
            <SipButton
              variant="primary"
              size="sm"
              icon={BookOpen}
              label={() => (builtResult() ? "重新生成" : "生成 EPUB")}
              loading={generating}
              loadingLabel={contentMode() === "original" ? "正在打包…" : "正在翻译并打包…"}
              disabled={() => epubBasketItems().length === 0}
              onPress={() => void handleGenerate()}
            />
          </>
        }
      >
        <View class="gap-4">
          {/* Top: Metadata inputs + Live mini typographic cover preview */}
          <View class="flex-row gap-4 items-start">
            <View class="flex-1 gap-2.5 min-w-0">
              <View class="gap-1">
                <Text class="text-[11.5px] font-medium text-muted-foreground">书名</Text>
                <Input
                  value={title()}
                  onChange={(e) => title.set(e.value)}
                  placeholder="输入电子书标题"
                  class="h-8 rounded-lg border border-border bg-background px-2.5 text-[12.5px] text-foreground"
                />
              </View>
              <View class="gap-1">
                <Text class="text-[11.5px] font-medium text-muted-foreground">作者 / 编者</Text>
                <Input
                  value={author()}
                  onChange={(e) => author.set(e.value)}
                  placeholder="例如：Sip 精选合集"
                  class="h-8 rounded-lg border border-border bg-background px-2.5 text-[12.5px] text-foreground"
                />
              </View>
              <View class="gap-1.5">
                <Text class="text-[11.5px] font-medium text-muted-foreground">封面配色</Text>
                <View class="flex-row items-center gap-2 flex-wrap">
                  <Each of={COVER_THEMES}>
                    {(th) => {
                      const active = () => coverTheme() === th().id;
                      return (
                        <View
                          onPress={() => coverTheme.set(th().id)}
                          role="button"
                          style={{ cursor: "pointer" }}
                          class={
                            active()
                              ? "flex-row items-center gap-1.5 rounded-lg border border-[#C2410C] bg-muted px-2 py-1 active:opacity-75"
                              : "flex-row items-center gap-1.5 rounded-lg border border-border bg-background px-2 py-1 hover:bg-muted/60 active:opacity-75"
                          }
                        >
                          <View
                            class="h-3.5 w-3.5 rounded-full border border-black/15"
                            style={{ backgroundColor: th().bg }}
                          />
                          <Text class="text-[11.5px] text-foreground">{th().label}</Text>
                        </View>
                      );
                    }}
                  </Each>
                </View>
              </View>
            </View>

            {/* Live mini book cover preview */}
            <View
              class="rounded-md p-3 justify-between shrink-0 shadow-sm border"
              style={{
                width: 120,
                height: 176,
                backgroundColor: activeTheme().bg,
                borderColor: activeTheme().rule,
              }}
            >
              <View class="gap-2">
                <View
                  style={{ width: 22, height: 2, backgroundColor: activeTheme().accent }}
                />
                <Text
                  class="text-[8px] line-clamp-1"
                  style={{ color: activeTheme().muted }}
                >
                  SIP 文摘 · {epubBasketItems().length} 篇
                </Text>
                <Text
                  class="text-[11.5px] font-semibold leading-[15px] line-clamp-5"
                  style={{ color: activeTheme().ink }}
                >
                  {title().trim() || "未命名合集"}
                </Text>
              </View>
              <View
                class="pt-1.5 border-t"
                style={{ borderColor: activeTheme().rule }}
              >
                <Text
                  class="text-[8.5px] line-clamp-1"
                  style={{ color: activeTheme().ink }}
                >
                  {author().trim() || "Sip 精选合集"}
                </Text>
              </View>
            </View>
          </View>

          {/* Content Version Selector */}
          <View class="gap-1.5">
            <View class="flex-row items-center justify-between gap-2">
              <Text class="text-[11.5px] font-medium text-muted-foreground">内容版本</Text>
              <Text class="text-[10.5px] text-muted-foreground line-clamp-1">
                {activeContentMode().hint}
              </Text>
            </View>
            <View class="flex-row items-center gap-1.5 flex-wrap">
              <Each of={CONTENT_MODES}>
                {(m) => {
                  const active = () => contentMode() === m().id;
                  return (
                    <View
                      onPress={() => contentMode.set(m().id)}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class={
                        active()
                          ? "rounded-lg border border-[#C2410C] bg-muted px-2.5 py-1 active:opacity-75"
                          : "rounded-lg border border-border bg-background px-2.5 py-1 hover:bg-muted/60 active:opacity-75"
                      }
                    >
                      <Text
                        class={
                          active()
                            ? "text-[11.5px] font-medium text-foreground"
                            : "text-[11.5px] text-muted-foreground"
                        }
                      >
                        {m().label}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            </View>
          </View>

          {/* Practical Toggles */}
          <View class="rounded-xl bg-muted/45 border border-border p-2 gap-0.5">
            <If when={hasArticles()}>
              <ToggleRow
                checked={fetchFulltext}
                onToggle={() => fetchFulltext.update((v) => !v)}
                label="摘要文章自动补抓全文"
                hint="避免 RSS 只有短摘要导致书里缺正文"
              />
            </If>
            <If when={hasEpisodes()}>
              <ToggleRow
                checked={includeTranscript}
                onToggle={() => includeTranscript.update((v) => !v)}
                label="音视频精读同时附带逐字稿"
                hint="未生成精读的单集将自动使用导读与分段字幕"
              />
            </If>
            <ToggleRow
              checked={includeHighlights}
              onToggle={() => includeHighlights.update((v) => !v)}
              label="附带我的划线与笔记"
            />
            <ToggleRow
              checked={addToBookshelf}
              onToggle={() => addToBookshelf.update((v) => !v)}
              label="生成后同时加入 Sip 书架"
            />
          </View>

          {/* Chapter ordering & list */}
          <View class="gap-1.5">
            <View class="flex-row items-center justify-between">
              <Text class="text-[11.5px] font-medium text-muted-foreground">
                章节顺序（支持跨栏目/音视频混编）
              </Text>
              <View class="flex-row items-center gap-1 rounded-md bg-muted p-0.5">
                {(
                  [
                    { id: "manual", label: "勾选顺序" },
                    { id: "oldest", label: "从旧到新" },
                    { id: "newest", label: "从新到旧" },
                  ] as const
                ).map((opt) => (
                  <View
                    onPress={() => {
                      orderMode.set(opt.id);
                      reorderEpubBasket(opt.id);
                    }}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class={
                      orderMode() === opt.id
                        ? "rounded bg-background px-2 py-0.5 active:opacity-75"
                        : "rounded px-2 py-0.5 hover:bg-background/60 active:opacity-75"
                    }
                  >
                    <Text class="text-[10.5px] text-foreground">{opt.label}</Text>
                  </View>
                ))}
              </View>
            </View>
            <Scroll class="rounded-xl border border-border bg-background" style={{ maxHeight: 168 }}>
              <View class="p-1 gap-0.5">
                <Each of={epubBasketItems()}>
                  {(item, idx) => (
                    <View class="flex-row items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-muted/60">
                      <Text class="text-[10.5px] text-muted-foreground w-4">{idx() + 1}.</Text>
                      <View class="rounded bg-muted px-1.5 py-0.5 shrink-0">
                        <Text class="text-[9.5px] text-muted-foreground">
                          {item().badge ?? (item().kind === "episode" ? "精读" : "文章")}
                        </Text>
                      </View>
                      <View class="flex-1 min-w-0">
                        <Text class="text-[12px] text-foreground line-clamp-1">
                          {item().title}
                        </Text>
                      </View>
                      <View class="flex-row items-center gap-0.5 shrink-0">
                        <View
                          onPress={() => {
                            orderMode.set("manual");
                            moveEpubBasketItem(idx(), -1);
                          }}
                          role="button"
                          style={{ cursor: idx() === 0 ? "not-allowed" : "pointer" }}
                          class={idx() === 0 ? "p-1 opacity-30" : "p-1 rounded hover:bg-accent active:opacity-70"}
                        >
                          <Ico icon={ChevronUp} size={12} class="text-muted-foreground" />
                        </View>
                        <View
                          onPress={() => {
                            orderMode.set("manual");
                            moveEpubBasketItem(idx(), 1);
                          }}
                          role="button"
                          style={{ cursor: idx() === epubBasketItems().length - 1 ? "not-allowed" : "pointer" }}
                          class={
                            idx() === epubBasketItems().length - 1
                              ? "p-1 opacity-30"
                              : "p-1 rounded hover:bg-accent active:opacity-70"
                          }
                        >
                          <Ico icon={ChevronDown} size={12} class="text-muted-foreground" />
                        </View>
                        <View
                          onPress={() => removeEpubBasketItem(item().kind, item().id)}
                          role="button"
                          style={{ cursor: "pointer" }}
                          class="p-1 rounded hover:bg-accent active:opacity-70"
                        >
                          <Ico icon={X} size={12} class="text-muted-foreground" />
                        </View>
                      </View>
                    </View>
                  )}
                </Each>
              </View>
            </Scroll>
          </View>

          {/* Proximity Error */}
          <If when={Boolean(errorMsg())}>
            <View class="rounded-xl bg-[#FEF2F2] dark:bg-[#2C1819] border border-[#FECACA] dark:border-[#5B2628] px-3 py-2">
              <Text class="text-[12px] text-[#B91C1C] dark:text-[#FCA5A5]">{errorMsg()}</Text>
            </View>
          </If>

          {/* Proximity Result Card */}
          <If when={builtResult()}>
            {(res) => (
              <View class="rounded-xl bg-[#F0FDF4] dark:bg-[#13261B] border border-[#BBF7D0] dark:border-[#214D34] p-3 gap-2.5">
                <View class="flex-row items-center justify-between gap-2">
                  <View class="flex-row items-center gap-2 flex-1 min-w-0">
                    <Ico icon={Check} size={14} class="text-[#15803D] dark:text-[#4ADE80]" />
                    <Text class="text-[12.5px] font-medium text-[#166534] dark:text-[#BBF7D0] line-clamp-1">
                      已生成《{res().fileName}》
                    </Text>
                  </View>
                  <Text class="text-[11px] text-[#15803D] dark:text-[#86EFAC] shrink-0">
                    {res().articleCount} 篇 · {formatBytes(res().bytes)}
                  </Text>
                </View>
                <View class="flex-row items-center gap-2 flex-wrap">
                  <SipButton
                    size="xs"
                    variant="secondary"
                    icon={FolderOpen}
                    label="在 Finder 中显示"
                    onPress={() => void sipApi.revealPath(res().path)}
                  />
                  <SipButton
                    size="xs"
                    variant="secondary"
                    icon={BookOpen}
                    loading={addingShelf}
                    loadingLabel="加入中…"
                    label={() => (res().bookId ? "打开 Sip 书架阅读" : "加入 Sip 书架")}
                    onPress={() => void handleOpenOrAddShelf()}
                  />
                  <SipButton
                    size="xs"
                    variant="secondary"
                    icon={Send}
                    loading={sendingKindle}
                    loadingLabel="推送中…"
                    label="发送到 Kindle"
                    onPress={() => void handleSendKindle()}
                  />
                </View>
                <If when={Boolean(kindleMsg())}>
                  <Text class="text-[11px] text-muted-foreground">{kindleMsg()}</Text>
                </If>
              </View>
            )}
          </If>
        </View>
      </SipDialog>
    </If>
  );
}
