/**
 * [INPUT]: depends on nsh (computed, effect, Scroll, signal, Text, View), Input from "nsh/base", SipDialog from "./SipDialog", utils/fonts (FONT_OPTIONS, ENGLISH_FONT_OPTIONS, FOLLOW_ZH_FONT, systemFonts, systemFontsLoaded, systemFontsLoading, loadSystemFonts, isBuiltInFont, resolveFontFamily, fontDisplayLabel, englishFontDisplayLabel, clampEnglishSizeOffset, formatEnglishSizeOffset), appStore (pinnedSystemFonts, pinSystemFont, unpinSystemFont), bookStore (bookAppearance, importCustomFontViaPicker, deleteCustomFont), Icons, SipButton, SipSpinner, tokens
 * [OUTPUT]: exports FontChipStrip, EnglishFontChipStrip, EnglishSizeOffsetControl, SystemFontModal (with optional English glyph preview), and openFontPickerModal/closeFontPickerModal
 * [POS]: Shared font selector across SettingsReadingPanel, ReadingType, BookReaderWorkspace, ArticleReader, and MediaCompanionPanel; modal mounted once in SipShell
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, effect, List, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import {
  notify,
  pinnedSystemFonts,
  pinSystemFont,
  unpinSystemFont,
} from "../store/appStore";
import {
  bookAppearance,
  deleteCustomFont,
  importCustomFontViaPicker,
} from "../store/bookStore";
import {
  builtinFontCached,
  builtinFontLoading,
  clampEnglishSizeOffset,
  ENGLISH_FONT_OPTIONS,
  englishFontDisplayLabel,
  ensureBuiltInFont,
  FOLLOW_ZH_FONT,
  FONT_OPTIONS,
  fontDisplayLabel,
  formatEnglishSizeOffset,
  isBuiltInFont,
  isOptionalBuiltInFont,
  loadSystemFonts,
  resolveFontFamily,
  systemFonts,
  systemFontsLoaded,
  systemFontsLoading,
} from "../utils/fonts";
import { SIP_ACCENT } from "../utils/tokens";
import {
  Bookmark,
  Check,
  ChevronDown,
  ChevronUp,
  Ico,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Upload,
} from "./Icons";
import { SipSpinner } from "./SipArt";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";
import { SipTooltip } from "./SipTooltip";

export type FontFilterTab = "recommended" | "user" | "all";

export interface FontPickerSession {
  title: string;
  currentFont: () => string;
  onSelect: (fontFamily: string) => void | Promise<void>;
  applyImportToBook?: boolean;
  defaultTab?: FontFilterTab;
  previewLanguage?: "zh" | "en";
  pinOnSelect?: boolean;
}

const activeSession = signal<FontPickerSession | null>(null);

export function openFontPickerModal(session: FontPickerSession) {
  activeSession.set(session);
}

export function closeFontPickerModal() {
  activeSession.set(null);
}

interface QuickChipItem {
  id: string;
  label: string;
  kind: "builtin" | "custom" | "system";
}

export function FontChipStrip(props: {
  value: () => string;
  onChange: (fontFamily: string) => void | Promise<void>;
  title?: string;
  modalTitle?: string;
  compact?: boolean;
  showImportButton?: boolean;
  applyImportToBook?: boolean;
  onBeforeOpenModal?: () => void;
}) {
  const importing = signal(false);

  const quickChips = computed<QuickChipItem[]>(() => {
    const out: QuickChipItem[] = [];
    const seen = new Set<string>();
    const push = (item: QuickChipItem) => {
      if (!item.id || seen.has(item.id)) return;
      seen.add(item.id);
      out.push(item);
    };

    for (const f of FONT_OPTIONS) {
      push({ id: f.id, label: f.label, kind: "builtin" });
    }
    const customs = bookAppearance().customFonts || [];
    for (const cf of customs) {
      push({ id: cf.name, label: cf.name, kind: "custom" });
    }
    for (const fam of pinnedSystemFonts()) {
      push({
        id: fam,
        label: fontDisplayLabel(fam, customs),
        kind: "system",
      });
    }
    const current = (props.value() || "").trim();
    if (current && !seen.has(current)) {
      push({
        id: current,
        label: fontDisplayLabel(current, customs),
        kind: "system",
      });
    }
    return out;
  });

  async function handleImport() {
    if (importing()) return;
    importing.set(true);
    try {
      await importCustomFontViaPicker({
        applyToBook: props.applyImportToBook ?? false,
        onImported: async (font) => {
          await props.onChange(font.name);
        },
      });
    } finally {
      importing.set(false);
    }
  }

  function handleOpenModal() {
    props.onBeforeOpenModal?.();
    openFontPickerModal({
      title: props.modalTitle || props.title || "阅读字体",
      currentFont: props.value,
      onSelect: props.onChange,
      applyImportToBook: props.applyImportToBook,
    });
  }

  async function selectWithEnsure(fontId: string) {
    if (
      isOptionalBuiltInFont(fontId) &&
      !builtinFontCached()[fontId]
    ) {
      if (builtinFontLoading()[fontId]) return;
      const ok = await ensureBuiltInFont(fontId);
      if (!ok) {
        notify(`字体「${fontDisplayLabel(fontId)}」下载失败，请检查网络`, "error");
        return;
      }
    }
    await props.onChange(fontId);
  }

  const padCls = props.compact ? "px-2.5 py-1 rounded-lg" : "px-3.5 py-2 rounded-xl";
  const textCls = props.compact ? "text-[11.5px]" : "text-[12px]";

  return (
    <View class="gap-1.5">
      <If when={Boolean(props.title || props.showImportButton)}>
        <View class="flex-row items-center justify-between">
          <If when={Boolean(props.title)}>
            <Text class="text-[11px] font-medium text-muted-foreground">
              {props.title}
            </Text>
          </If>
          <If when={Boolean(props.showImportButton)}>
            <View
              onPress={() => void handleImport()}
              role="button"
              style={{ cursor: importing() ? "default" : "pointer" }}
              class="flex-row items-center gap-1 rounded-md px-1.5 py-0.5 hover:bg-accent active:opacity-75"
            >
              <If
                when={importing()}
                else={<Ico icon={Upload} size={11} class={SIP_ACCENT.icon} />}
              >
                <SipSpinner size={11} />
              </If>
              <Text class="text-[11px] font-medium text-sip-accent">
                {importing() ? "导入中…" : "导入字体文件"}
              </Text>
            </View>
          </If>
        </View>
      </If>

      <View class="flex-row flex-wrap gap-1.5">
        <Each of={quickChips()}>
          {(item) => {
            const active = () => props.value() === item().id;
            const loading = () =>
              item().kind === "builtin" && Boolean(builtinFontLoading()[item().id]);
            return (
              <View
                onPress={() => void selectWithEnsure(item().id)}
                role="button"
                style={{ cursor: loading() ? "default" : "pointer" }}
                class={
                  active()
                    ? `${padCls} border border-transparent bg-primary hover:opacity-90 active:opacity-75 flex-row items-center justify-center gap-1`
                    : `${padCls} border border-border bg-background hover:bg-accent active:opacity-75 flex-row items-center justify-center gap-1`
                }
              >
                <If when={loading()}>
                  <SipSpinner size={11} />
                </If>
                <Text
                  class={
                    active()
                      ? `${textCls} font-medium text-primary-foreground`
                      : `${textCls} text-muted-foreground`
                  }
                >
                  {loading() ? "下载中…" : item().label}
                </Text>
              </View>
            );
          }}
        </Each>

        <View
          testID="open-system-font-picker"
          onPress={handleOpenModal}
          role="button"
          style={{ cursor: "pointer" }}
          class={`${padCls} border border-dashed border-border bg-sidebar hover:bg-accent active:opacity-75 flex-row items-center gap-1`}
        >
          <Ico icon={Plus} size={11} class={SIP_ACCENT.icon} />
          <Text class={`${textCls} font-medium text-foreground`}>本机字体…</Text>
        </View>
      </View>
    </View>
  );
}

interface EnglishChipItem {
  id: string;
  label: string;
}

export function EnglishFontChipStrip(props: {
  value: () => string;
  onChange: (fontFamily: string) => void | Promise<void>;
  scope: "global" | "book";
  globalEnglishFont?: () => string;
  title?: string;
  compact?: boolean;
  collapsible?: boolean;
  onBeforeOpenModal?: () => void;
}) {
  const expanded = signal(!props.collapsible);

  const chipItems = computed<EnglishChipItem[]>(() => {
    const customs = bookAppearance().customFonts || [];
    const globalId = (props.globalEnglishFont?.() || "").trim();
    const out: EnglishChipItem[] = [];
    const seen = new Set<string>();
    const push = (id: string, label: string) => {
      if (seen.has(id)) return;
      seen.add(id);
      out.push({ id, label });
    };

    if (props.scope === "book") {
      push(
        "",
        globalId ? `跟随全局 (${fontDisplayLabel(globalId, customs)})` : "跟随全局"
      );
      push(FOLLOW_ZH_FONT, "跟随中文");
      for (const f of ENGLISH_FONT_OPTIONS) {
        if (f.id) push(f.id, f.label);
      }
    } else {
      for (const f of ENGLISH_FONT_OPTIONS) {
        push(f.id, f.label);
      }
    }

    const cur = (props.value() || "").trim();
    if (cur && !seen.has(cur)) {
      push(cur, fontDisplayLabel(cur, customs));
    }
    return out;
  });

  const currentLabel = () =>
    englishFontDisplayLabel(
      props.value(),
      bookAppearance().customFonts || [],
      props.scope,
      props.globalEnglishFont?.()
    );

  function handleOpenEnglishModal() {
    props.onBeforeOpenModal?.();
    openFontPickerModal({
      title: props.scope === "book" ? "电子书英文字体" : "正文字体（英文）",
      currentFont: () => (props.value() || "").trim(),
      onSelect: props.onChange,
      applyImportToBook: props.scope === "book",
      defaultTab: "all",
      previewLanguage: "en",
      pinOnSelect: false,
    });
  }

  const padCls = props.compact ? "px-2.5 py-1 rounded-lg" : "px-3.5 py-2 rounded-xl";
  const textCls = props.compact ? "text-[11.5px]" : "text-[12px]";
  const modalBtnTestId =
    props.scope === "book" ? "open-book-english-font-picker" : "open-english-font-picker";

  return (
    <View class="gap-1.5">
      <If
        when={Boolean(props.collapsible)}
        else={
          <If when={Boolean(props.title)}>
            <Text class="text-[11px] font-medium text-muted-foreground">
              {props.title}
            </Text>
          </If>
        }
      >
        <View class="flex-row items-center justify-between gap-2">
          <Text class="text-[11px] font-medium text-muted-foreground">
            {props.title || "英文字体"}
          </Text>
          <View
            testID={`toggle-english-strip-${props.scope}`}
            onPress={() => expanded.update((v) => !v)}
            role="button"
            style={{ cursor: "pointer" }}
            class="flex-row items-center gap-1 rounded-md border border-border bg-background hover:bg-accent active:opacity-75 px-2 py-0.5"
          >
            <Text class="text-[11px] text-foreground line-clamp-1">
              {currentLabel()}
            </Text>
            <Ico
              icon={expanded() ? ChevronUp : ChevronDown}
              size={11}
              class="text-muted-foreground"
            />
          </View>
        </View>
      </If>

      <If when={!props.collapsible || expanded()}>
        <View class="flex-row flex-wrap gap-1.5">
          <Each of={chipItems()}>
            {(item) => {
              const active = () => (props.value() || "").trim() === item().id;
              return (
                <View
                  onPress={() => void props.onChange(item().id)}
                  role="button"
                  style={{ cursor: "pointer" }}
                  class={
                    active()
                      ? `${padCls} border border-transparent bg-primary hover:opacity-90 active:opacity-75 items-center justify-center`
                      : `${padCls} border border-border bg-background hover:bg-accent active:opacity-75 items-center justify-center`
                  }
                >
                  <Text
                    class={
                      active()
                        ? `${textCls} font-medium text-primary-foreground`
                        : `${textCls} text-muted-foreground`
                    }
                  >
                    {item().label}
                  </Text>
                </View>
              );
            }}
          </Each>

          <View
            testID={modalBtnTestId}
            onPress={handleOpenEnglishModal}
            role="button"
            style={{ cursor: "pointer" }}
            class={`${padCls} border border-dashed border-border bg-sidebar hover:bg-accent active:opacity-75 flex-row items-center gap-1`}
          >
            <Ico icon={Plus} size={11} class={SIP_ACCENT.icon} />
            <Text class={`${textCls} font-medium text-foreground`}>本机字体…</Text>
          </View>
        </View>
      </If>
    </View>
  );
}

export function EnglishSizeOffsetControl(props: {
  value: () => number;
  onChange: (offset: number) => void | Promise<void>;
  compact?: boolean;
  testIDPrefix?: string;
}) {
  const offset = () => clampEnglishSizeOffset(props.value());
  const atMin = () => offset() <= -3;
  const atMax = () => offset() >= 3;
  const prefix = props.testIDPrefix || "en-offset";

  return (
    <View class="flex-row items-center gap-2">
      <View
        testID={`${prefix}-dec`}
        onPress={() => {
          if (!atMin()) void props.onChange(offset() - 1);
        }}
        role="button"
        style={{ cursor: atMin() ? "not-allowed" : "pointer" }}
        class={
          atMin()
            ? props.compact
              ? "rounded-md border border-border px-2 py-0.5 opacity-40"
              : "rounded-lg border border-border px-2.5 py-1 opacity-40"
            : props.compact
              ? "rounded-md border border-border hover:bg-accent active:opacity-75 px-2 py-0.5"
              : "rounded-lg border border-border hover:bg-accent active:opacity-75 px-2.5 py-1"
        }
      >
        <Text class="text-[12px] text-foreground">−</Text>
      </View>
      <Text
        testID={`${prefix}-val`}
        class="text-[12px] font-mono text-foreground min-w-[36px] text-center"
      >
        {formatEnglishSizeOffset(offset())}
      </Text>
      <View
        testID={`${prefix}-inc`}
        onPress={() => {
          if (!atMax()) void props.onChange(offset() + 1);
        }}
        role="button"
        style={{ cursor: atMax() ? "not-allowed" : "pointer" }}
        class={
          atMax()
            ? props.compact
              ? "rounded-md border border-border px-2 py-0.5 opacity-40"
              : "rounded-lg border border-border px-2.5 py-1 opacity-40"
            : props.compact
              ? "rounded-md border border-border hover:bg-accent active:opacity-75 px-2 py-0.5"
              : "rounded-lg border border-border hover:bg-accent active:opacity-75 px-2.5 py-1"
        }
      >
        <Text class="text-[12px] text-foreground">+</Text>
      </View>
    </View>
  );
}

interface ModalFontRow {
  key: string;
  family: string;
  label: string;
  kind: "builtin" | "custom" | "user" | "system";
  customId?: string;
  supportsCjk: boolean;
  pinned: boolean;
}

export function SystemFontModal() {
  const query = signal("");
  const tab = signal<FontFilterTab>("recommended");
  const importing = signal(false);

  effect(() => {
    const s = activeSession();
    if (!s) return;
    query.set("");
    tab.set(s.defaultTab ?? "recommended");
    if (!systemFontsLoaded()) {
      void loadSystemFonts(false);
    }
  });

  const allRows = computed<ModalFontRow[]>(() => {
    const rows: ModalFontRow[] = [];
    const seenFamily = new Set<string>();
    const pinnedSet = new Set(pinnedSystemFonts());
    const customs = bookAppearance().customFonts || [];

    for (const f of FONT_OPTIONS) {
      seenFamily.add(f.id);
      rows.push({
        key: `builtin:${f.id}`,
        family: f.id,
        label: f.label,
        kind: "builtin",
        supportsCjk: true,
        pinned: false,
      });
    }

    for (const cf of customs) {
      if (!cf.name || seenFamily.has(cf.name)) continue;
      seenFamily.add(cf.name);
      rows.push({
        key: `custom:${cf.id}`,
        family: cf.name,
        label: cf.name,
        kind: "custom",
        customId: cf.id,
        supportsCjk: true,
        pinned: true,
      });
    }

    for (const sf of systemFonts()) {
      if (!sf.family || seenFamily.has(sf.family)) continue;
      seenFamily.add(sf.family);
      rows.push({
        key: `sys:${sf.id}`,
        family: sf.family,
        label: sf.label || sf.family,
        kind: sf.source === "user" ? "user" : "system",
        supportsCjk: sf.supportsCjk,
        pinned: pinnedSet.has(sf.family),
      });
    }

    return rows;
  });

  const filteredRows = computed<ModalFontRow[]>(() => {
    const q = query().trim().toLowerCase();
    const curTab = tab();
    return allRows().filter((row) => {
      if (curTab === "user") {
        if (row.kind !== "user" && row.kind !== "custom") return false;
      } else if (curTab === "recommended") {
        if (
          row.kind !== "builtin" &&
          row.kind !== "custom" &&
          row.kind !== "user" &&
          !row.supportsCjk
        ) {
          return false;
        }
      }
      if (!q) return true;
      return (
        row.label.toLowerCase().includes(q) ||
        row.family.toLowerCase().includes(q)
      );
    });
  });

  async function handleSelectRow(row: ModalFontRow) {
    const sess = activeSession();
    if (!sess) return;
    if (
      row.kind === "builtin" &&
      isOptionalBuiltInFont(row.family) &&
      !builtinFontCached()[row.family]
    ) {
      if (builtinFontLoading()[row.family]) return;
      const ok = await ensureBuiltInFont(row.family);
      if (!ok) {
        notify(`字体「${row.label}」下载失败，请检查网络`, "error");
        return;
      }
    }
    await sess.onSelect(row.family);
    if (sess.pinOnSelect !== false && !isBuiltInFont(row.family) && row.kind !== "custom") {
      await pinSystemFont(row.family);
    }
  }

  async function handleTogglePin(row: ModalFontRow) {
    if (row.pinned) {
      await unpinSystemFont(row.family);
    } else {
      await pinSystemFont(row.family);
    }
  }

  async function handleImportInModal() {
    const sess = activeSession();
    if (!sess || importing()) return;
    importing.set(true);
    try {
      await importCustomFontViaPicker({
        applyToBook: sess.applyImportToBook ?? false,
        onImported: async (font) => {
          await sess.onSelect(font.name);
        },
      });
    } finally {
      importing.set(false);
    }
  }

  const currentLabel = () => {
    const sess = activeSession();
    if (!sess) return "";
    return fontDisplayLabel(sess.currentFont(), bookAppearance().customFonts || []);
  };

  function kindBadgeLabel(kind: ModalFontRow["kind"]): string {
    if (kind === "builtin") return "内置";
    if (kind === "custom") return "已导入";
    if (kind === "user") return "用户已装";
    return "系统";
  }

  return (
    <If when={Boolean(activeSession())}>
      <SipDialog
        testID="system-font-modal"
        onClose={closeFontPickerModal}
        title={() => `选择阅读字体 · ${activeSession()?.title ?? ""}`}
        subtitle={() =>
          systemFonts().length > 0 ? `已检测到 ${systemFonts().length} 款本机字体` : ""
        }
        width={680}
        height={600}
        maxWidth="92%"
        maxHeight="88%"
        bodyClass="flex-1 min-h-0 flex-col"
        headerExtra={
          <View class="flex-row items-center gap-1.5">
            <SipButton
              label="刷新"
              loadingLabel="扫描中…"
              loading={() => systemFontsLoading()}
              icon={RefreshCw}
              size="xs"
              variant="secondary"
              onPress={() => void loadSystemFonts(true)}
            />
            <SipButton
              label="导入字体文件"
              loadingLabel="导入中…"
              loading={() => importing()}
              icon={Upload}
              size="xs"
              variant="secondary"
              onPress={() => void handleImportInModal()}
            />
          </View>
        }
        footerLeft={
          <Text class="text-[12px] text-muted-foreground line-clamp-1">
            当前字体：<Text class="font-medium text-foreground">{currentLabel()}</Text>
          </Text>
        }
        footerRight={
          <SipButton
            testID="system-font-done"
            label="完成"
            size="sm"
            variant="primary"
            onPress={closeFontPickerModal}
          />
        }
      >
        {/* Search & Category Bar */}
        <View class="px-5 py-3 border-b border-border bg-muted gap-2.5 shrink-0">
          <View class="flex-row items-center gap-2 rounded-lg border border-border bg-card px-3 h-9">
            <Ico icon={Search} size={13} class="text-muted-foreground" />
            <View class="flex-1">
              <Input
                testID="system-font-search"
                value={query()}
                onChange={(e) => query.set(e.value)}
                placeholder="搜索本机字体（中英文名均可）"
                class="text-[12.5px] text-foreground"
              />
            </View>
            <If when={query().length > 0}>
              <SipButton
                label="清空"
                size="xs"
                variant="ghost"
                onPress={() => query.set("")}
              />
            </If>
          </View>

          <View class="flex-row items-center justify-between gap-2">
            <View class="flex-row items-center gap-1 rounded-lg bg-background p-0.5 border border-border">
              <Each
                of={[
                  { id: "recommended" as const, label: "中文与已装" },
                  { id: "user" as const, label: "用户已装" },
                  { id: "all" as const, label: "全部字体" },
                ]}
              >
                {(opt) => {
                  const active = () => tab() === opt().id;
                  return (
                    <View
                      testID={`font-tab-${opt().id}`}
                      onPress={() => tab.set(opt().id)}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class={
                        active()
                          ? "rounded-md bg-primary px-2.5 py-1"
                          : "rounded-md px-2.5 py-1 hover:bg-accent active:opacity-75"
                      }
                    >
                      <Text
                        class={
                          active()
                            ? "text-[11.5px] font-medium text-primary-foreground"
                            : "text-[11.5px] text-muted-foreground"
                        }
                      >
                        {opt().label}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            </View>
            <Text
              class="text-[11px] text-muted-foreground"
              style={{ fontVariant: ["tabular-nums"] }}
            >
              显示 {filteredRows().length} 项
            </Text>
          </View>
        </View>

        {/* Virtualized Font List (prevents instantiating 400–800+ distinct NSFont families synchronously) */}
        <View class="flex-1 min-h-0">
          <If
            when={!systemFontsLoading() || filteredRows().length > 0}
            else={
              <View class="py-16 items-center justify-center gap-2">
                <SipSpinner size={18} />
                <Text class="text-[12.5px] text-muted-foreground">
                  正在扫描本机已安装字体…
                </Text>
              </View>
            }
          >
            <If
              when={filteredRows().length > 0}
              else={
                <View class="py-12 px-6 items-center justify-center gap-3">
                  <Text class="text-[13px] font-medium text-foreground text-center">
                    {tab() === "user" && !query().trim()
                      ? "暂未检测到自行安装的本机字体"
                      : "没有匹配的字体"}
                  </Text>
                  <Text class="text-[11.5px] text-muted-foreground text-center leading-relaxed">
                    {tab() === "user" && !query().trim()
                      ? "在系统「字体册」安装后点刷新，或直接导入字体文件。"
                      : "试试更换关键词，或切换到「全部字体」查看系统内嵌字体。"}
                  </Text>
                  <If when={tab() === "user" && !query().trim()}>
                    <SipButton
                      label="导入字体文件"
                      icon={Upload}
                      size="sm"
                      variant="secondary"
                      loading={() => importing()}
                      onPress={() => void handleImportInModal()}
                    />
                  </If>
                </View>
              }
            >
              <List
                class="flex-1 min-h-0"
                each={filteredRows()}
                keyExtractor={(r) => r.key}
                estimatedItemSize={68}
              >
                {(row) => {
                  const active = () => activeSession()?.currentFont() === row().family;
                  const showFamilySub = () => row().label !== row().family;
                  return (
                    <View class="px-3.5 py-1">
                      <View
                        class={
                          active()
                            ? "rounded-xl border border-sip-dot bg-accent px-3.5 py-2.5 flex-row items-center justify-between gap-2"
                            : "rounded-xl border border-border bg-background hover:bg-accent px-3.5 py-2.5 flex-row items-center justify-between gap-2"
                        }
                      >
                        <View
                          testID={`font-row-${row().family}`}
                          onPress={() => void handleSelectRow(row())}
                          role="button"
                          style={{ cursor: "pointer" }}
                          class="flex-1 min-w-0 flex-row items-center justify-between gap-3 active:opacity-80"
                        >
                          <View class="flex-1 min-w-0 gap-1">
                            <View class="flex-row items-center gap-2">
                              <Text class="text-[13px] font-semibold text-foreground line-clamp-1">
                                {row().label}
                              </Text>
                              <View class="rounded-md bg-muted px-1.5 py-0.5">
                                <Text class="text-[10px] text-muted-foreground">
                                  {kindBadgeLabel(row().kind)}
                                </Text>
                              </View>
                              <If when={showFamilySub()}>
                                <Text class="text-[11px] text-muted-foreground line-clamp-1">
                                  {row().family}
                                </Text>
                              </If>
                            </View>
                            <Text
                              class="text-[13.5px] text-foreground line-clamp-1"
                              style={{ fontFamily: resolveFontFamily(row().family) }}
                            >
                              {activeSession()?.previewLanguage === "en"
                                ? "The quick brown fox jumps over 123 · Read Slowly"
                                : "细品慢读，见字如晤 · Sip Reader 123"}
                            </Text>
                          </View>

                          <View class="w-[74px] items-end justify-center shrink-0">
                            <If when={row().kind === "builtin" && Boolean(builtinFontLoading()[row().family])}>
                              <View class="flex-row items-center gap-1 rounded-md bg-muted px-2 py-1">
                                <SipSpinner size={10} />
                                <Text class="text-[10.5px] font-medium text-muted-foreground">
                                  下载中
                                </Text>
                              </View>
                            </If>
                            <If when={active() && !(row().kind === "builtin" && Boolean(builtinFontLoading()[row().family]))}>
                              <View class="flex-row items-center gap-1 rounded-md bg-primary px-2 py-1">
                                <Ico icon={Check} size={11} class="text-primary-foreground" />
                                <Text class="text-[10.5px] font-medium text-primary-foreground">
                                  当前使用
                                </Text>
                              </View>
                            </If>
                          </View>
                        </View>

                        <View class="flex-row items-center gap-1 shrink-0">
                          <If when={row().kind === "user" || row().kind === "system"}>
                            <View
                              accessibilityLabel={row().pinned ? "取消固定常用字体" : "固定到常用字体"}
                              tooltip={<SipTooltip label={() => (row().pinned ? "取消常用置顶" : "固定到常用字体")} />}
                              onPress={() => void handleTogglePin(row())}
                              role="button"
                              style={{ cursor: "pointer" }}
                              class={
                                row().pinned
                                  ? "rounded-md p-1.5 bg-card border border-border active:opacity-75"
                                  : "rounded-md p-1.5 hover:bg-card active:opacity-75"
                              }
                            >
                              <Ico
                                icon={Bookmark}
                                size={12}
                                class={row().pinned ? SIP_ACCENT.icon : "text-muted-foreground"}
                              />
                            </View>
                          </If>

                          <If when={row().kind === "custom" && Boolean(row().customId)}>
                            <View
                              accessibilityLabel="删除导入字体"
                              tooltip={<SipTooltip label="删除导入字体" />}
                              onPress={() => {
                                if (row().customId) void deleteCustomFont(row().customId!);
                              }}
                              role="button"
                              style={{ cursor: "pointer" }}
                              class="rounded-md p-1.5 hover:bg-card active:opacity-75"
                            >
                              <Ico icon={Trash2} size={12} class="text-muted-foreground" />
                            </View>
                          </If>
                        </View>
                      </View>
                    </View>
                  );
                }}
              </List>
            </If>
          </If>
        </View>
      </SipDialog>
    </If>
  );
}
