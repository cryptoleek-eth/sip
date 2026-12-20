/**
 * [INPUT]: SelectionSettings 配置常用、更多和隐藏。ArtRatio/ArtToggle 配置金句海报。FontChipStrip/EnglishFontChipStrip/EnglishSizeOffsetControl 提供中英阅读字体与英文字号偏移切换。depends on nsh primitives (signal, Text, View), Input from "nsh/base", sipApi, appStore, bookStore, Icons, SipButton
 * [OUTPUT]: exports SettingsReadingSection unifying Typography & Layout (including ebook top-bar reading timer visibility toggle), Bilingual & Selection Translation Defaults, Selection Toolbar, and Poster/Card Export Directories (including default card ratio, target count, and brand)
 * [POS]: Mounted as Settings › 阅读、双语与输出 inside SettingsView
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, effect, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { sipApi } from "../api/client";
import {
  invalidateTranslatedTitles,
  notify,
  sipSettings,
  unifiedSettings,
  updateSipTypography,
} from "../store/appStore";
import { bookAppearance, updateBookAppearance } from "../store/bookStore";
import {
  EnglishFontChipStrip,
  EnglishSizeOffsetControl,
  FontChipStrip,
} from "./FontPicker";
import { SIP_ACCENT } from "../utils/tokens";
import {
  resolveEnglishFontFamily,
  resolveEnglishFontSize,
  resolveFontFamily,
} from "../utils/fonts";
import {
  ArtRatio,
  ArtToggle,
  CARD_COUNT_MAX,
  CARD_COUNT_MIN,
  CARD_COUNT_PRESETS,
  isPresetCardCount,
  normalizeCardTargetCount,
} from "./ArtControls";
import {
  DEFAULT_GLOBAL_CLIP_SHORTCUT,
  GLOBAL_CLIP_SHORTCUT_PRESETS,
  formatShortcutLabel,
  globalClipError,
  globalClipRegistered,
} from "../utils/globalClipper";
import {
  Check,
  Columns2,
  FolderOpen,
  Ico,
  ImageIcon,
  Languages,
  Rows2,
  SlidersHorizontal,
} from "./Icons";
import { SelectionSettings } from "./SelectionTools";
import { SipButton } from "./SipButton";
import { ENGLISH_LEVEL_OPTIONS } from "../utils/difficultWords";
import { SubtitleStyleEditor } from "./SubtitleStyleEditor";

export function SettingsReadingSection() {
  const s = sipSettings;
  const cfg = unifiedSettings()?.sip;
  const logo = signal(cfg?.posterShowLogo !== false);
  const auto = signal(cfg?.posterAutoSave === true);
  const ratio = signal(cfg?.posterRatio || "3:4");
  const cardAspectRatio = computed<"3:4" | "4:5" | "1:1" | "16:9" | "9:16">(
    () => sipSettings().cardAspectRatio ?? "3:4"
  );
  const cardTargetCount = computed<number | null>(() =>
    normalizeCardTargetCount(sipSettings().cardTargetCount)
  );
  const customCountOpen = signal(false);
  const customCountInput = signal(
    (() => {
      const n = normalizeCardTargetCount(cfg?.cardTargetCount ?? sipSettings().cardTargetCount);
      return n !== null ? String(n) : "";
    })()
  );
  const isCustomCountActive = computed(
    () => customCountOpen() || (cardTargetCount() !== null && !isPresetCardCount(cardTargetCount()))
  );
  const cardBrandMode = computed<"auto" | "custom" | "hidden">(
    () => sipSettings().cardBrandMode ?? "auto"
  );
  const cardBrandText = signal(cfg?.cardBrandText ?? sipSettings().cardBrandText ?? "");
  const folder = signal(cfg?.posterDirectory || "");
  const cardDirInput = signal(
    typeof unifiedSettings()?.subcast?.sipCardExportDir === "string"
      ? String(unifiedSettings()!.subcast.sipCardExportDir)
      : ""
  );
  const savingExport = signal(false);
  const savedExport = signal(false);
  const blurPreviewRevealed = signal(false);
  let hydratedReading = Boolean(unifiedSettings());

  effect(() => {
    const u = unifiedSettings();
    if (!u || hydratedReading) return;
    hydratedReading = true;
    logo.set(u.sip.posterShowLogo !== false);
    auto.set(u.sip.posterAutoSave === true);
    ratio.set(u.sip.posterRatio || "3:4");
    if (!cardBrandText() && u.sip.cardBrandText) cardBrandText.set(u.sip.cardBrandText);
    if (!folder()) folder.set(u.sip.posterDirectory || "");
    if (!cardDirInput() && typeof u.subcast?.sipCardExportDir === "string") {
      cardDirInput.set(String(u.subcast.sipCardExportDir));
    }
  });

  async function savePosterPatch(patch: {
    posterRatio?: string;
    posterShowLogo?: boolean;
    posterAutoSave?: boolean;
  }) {
    const u = unifiedSettings();
    if (!u) return;
    try {
      const saved = await sipApi.saveSettings({
        sip: { ...u.sip, ...patch },
      });
      unifiedSettings.set(saved);
    } catch (e) {
      notify(`保存失败：${String(e)}`, "error");
    }
  }

  async function saveExportDirs() {
    const u = unifiedSettings();
    if (!u || savingExport()) return;
    savingExport.set(true);
    try {
      const saved = await sipApi.saveSettings({
        sip: {
          ...u.sip,
          posterAutoSave: auto(),
          posterShowLogo: logo(),
          posterRatio: ratio(),
          posterDirectory: folder().trim(),
        },
        subcast: {
          ...u.subcast,
          sipCardExportDir: cardDirInput().trim(),
        },
      });
      unifiedSettings.set(saved);
      savedExport.set(true);
      setTimeout(() => savedExport.set(false), 2400);
      notify("海报与卡片导出设置已保存");
    } catch (e) {
      notify(`保存失败：${String(e)}`, "error");
    } finally {
      savingExport.set(false);
    }
  }

  return (
    <View class="gap-5">
      {/* Typography & Media Layout Card */}
      <View class="rounded-2xl border border-border bg-card p-5 gap-4">
        <View class="flex-row items-center gap-2">
          <Ico icon={SlidersHorizontal} size={14} class={SIP_ACCENT.icon} />
          <Text class="text-[14px] font-semibold text-foreground">正文与字幕排版</Text>
        </View>

        <FontChipStrip
          title="中文字体"
          value={() => s().fontFamily}
          onChange={(fontFamily) => void updateSipTypography({ fontFamily })}
          modalTitle="正文与字幕中文字体"
          showImportButton={true}
          applyImportToBook={false}
        />

        <EnglishFontChipStrip
          title="英文字体"
          scope="global"
          value={() => s().englishFontFamily ?? ""}
          onChange={(englishFontFamily) => void updateSipTypography({ englishFontFamily })}
        />

        <View class="flex-row flex-wrap items-end gap-6 pt-1">
          <View class="gap-1.5">
            <Text class="text-[11px] font-medium text-muted-foreground">正文字号</Text>
            <View class="flex-row items-center gap-2">
              <View
                onPress={() => void updateSipTypography({ fontSize: Math.max(14, s().fontSize - 1) })}
                role="button"
                style={{ cursor: "pointer" }}
                class="rounded-lg border border-border hover:bg-accent active:opacity-75 px-3 py-1"
              >
                <Text class="text-[12px] text-foreground">A-</Text>
              </View>
              <Text class="text-[12px] font-mono text-foreground">{s().fontSize}px</Text>
              <View
                onPress={() => void updateSipTypography({ fontSize: Math.min(24, s().fontSize + 1) })}
                role="button"
                style={{ cursor: "pointer" }}
                class="rounded-lg border border-border hover:bg-accent active:opacity-75 px-3 py-1"
              >
                <Text class="text-[12px] text-foreground">A+</Text>
              </View>
            </View>
          </View>

          <View class="gap-1.5">
            <Text class="text-[11px] font-medium text-muted-foreground">英文字号偏移</Text>
            <EnglishSizeOffsetControl
              testIDPrefix="settings-en-offset"
              value={() => s().englishFontSizeOffset ?? 0}
              onChange={(englishFontSizeOffset) =>
                void updateSipTypography({ englishFontSizeOffset })
              }
            />
          </View>

          <View class="gap-1.5">
            <Text class="text-[11px] font-medium text-muted-foreground">字幕字号</Text>
            <View class="flex-row items-center gap-2">
              <View
                onPress={() =>
                  void updateSipTypography({
                    subtitleFontSize: Math.max(12, (s().subtitleFontSize || 15) - 1),
                  })
                }
                role="button"
                style={{ cursor: "pointer" }}
                class="rounded-lg border border-border hover:bg-accent active:opacity-75 px-3 py-1"
              >
                <Text class="text-[12px] text-foreground">A-</Text>
              </View>
              <Text class="text-[12px] font-mono text-foreground">
                {s().subtitleFontSize || 15}px
              </Text>
              <View
                onPress={() =>
                  void updateSipTypography({
                    subtitleFontSize: Math.min(22, (s().subtitleFontSize || 15) + 1),
                  })
                }
                role="button"
                style={{ cursor: "pointer" }}
                class="rounded-lg border border-border hover:bg-accent active:opacity-75 px-3 py-1"
              >
                <Text class="text-[12px] text-foreground">A+</Text>
              </View>
            </View>
          </View>

          <View class="gap-1.5">
            <Text class="text-[11px] font-medium text-muted-foreground">视频与字幕布局</Text>
            <View class="flex-row flex-wrap items-center gap-2">
              <View
                onPress={() =>
                  void updateSipTypography({
                    videoSubtitleOverlay: !(s().videoSubtitleOverlay !== false),
                  })
                }
                role="button"
                style={{ cursor: "pointer" }}
                class={
                  s().videoSubtitleOverlay !== false
                    ? "flex-row items-center gap-1.5 rounded-lg border border-transparent bg-primary px-3 py-1.5 active:opacity-75"
                    : "flex-row items-center gap-1.5 rounded-lg border border-border bg-sidebar hover:bg-accent px-3 py-1.5 active:opacity-75"
                }
              >
                <If when={s().videoSubtitleOverlay !== false}>
                  <Ico icon={Check} size={11} class="text-emerald-300 dark:text-emerald-700" />
                </If>
                <Text
                  class={
                    s().videoSubtitleOverlay !== false
                      ? "text-[12px] font-medium text-primary-foreground"
                      : "text-[12px] text-muted-foreground"
                  }
                >
                  画面叠加双语字幕
                </Text>
              </View>

              <View
                onPress={() =>
                  void updateSipTypography({
                    mediaLayout: s().mediaLayout === "below" ? "side" : "below",
                  })
                }
                role="button"
                style={{ cursor: "pointer" }}
                class="flex-row items-center gap-1.5 rounded-lg border border-border bg-sidebar hover:bg-accent active:opacity-75 px-3 py-1.5"
              >
                <Ico
                  icon={s().mediaLayout === "below" ? Rows2 : Columns2}
                  size={12}
                  class="text-muted-foreground"
                />
                <Text class="text-[12px] text-muted-foreground">
                  {s().mediaLayout === "below" ? "上播下字幕" : "左播右字幕"}
                </Text>
              </View>
            </View>
          </View>
        </View>

        {/* Live Typography Preview */}
        <View
          testID="settings-typography-preview"
          class="rounded-xl border border-border bg-sidebar/70 p-4 gap-2"
        >
          <View class="flex-row flex-wrap items-center justify-between gap-2">
            <Text class="text-[11px] font-medium text-muted-foreground">实时排版示样</Text>
            <Text class="text-[11px] font-mono text-muted-foreground">
              {`中文 ${s().fontSize}px · 英文 ${resolveEnglishFontSize(s().fontSize, s().englishFontSizeOffset)}px`}
            </Text>
          </View>
          <View class="gap-1">
            <Text
              style={{
                fontFamily: resolveEnglishFontFamily(s().englishFontFamily, s().fontFamily),
                fontSize: resolveEnglishFontSize(s().fontSize, s().englishFontSizeOffset),
                lineHeight: Math.round(
                  resolveEnglishFontSize(s().fontSize, s().englishFontSizeOffset) * 1.6,
                ),
              }}
              class="text-foreground"
            >
              Read slowly, think deeply — every great idea begins with a quiet sentence.
            </Text>
            <Text
              style={{
                fontFamily: resolveFontFamily(s().fontFamily),
                fontSize: s().fontSize,
                lineHeight: Math.round(s().fontSize * 1.65),
              }}
              class="text-foreground"
            >
              慢慢读，深度思考——每一个好想法，都始于一句安静的话。
            </Text>
          </View>
        </View>

        {/* Ebook Top-Bar Reading Timer Toggle */}
        <View class="pt-3 border-t border-border gap-1">
          <ArtToggle
            id="toggle-book-reading-timer"
            label="显示电子书顶栏阅读计时器"
            value={() => bookAppearance().showReadingTimer === true}
            change={(v) => {
              void updateBookAppearance({ showReadingTimer: v });
              notify(v ? "已开启顶栏阅读计时器" : "已隐藏顶栏阅读计时器（后台仍累计时长）");
            }}
          />
          <Text class="text-[11px] text-muted-foreground">
            关闭后仍正常累计阅读时长，也可在读书页「···」切换。
          </Text>
        </View>
      </View>

      {/* Bilingual & Selection Translation Defaults Card */}
      <View class="rounded-2xl border border-border bg-card p-5 gap-3.5">
        <View class="flex-row items-center gap-2">
          <Ico icon={Languages} size={14} class={SIP_ACCENT.icon} />
          <Text class="text-[14px] font-semibold text-foreground">双语对照与划词翻译</Text>
        </View>

        <View class="flex-row flex-wrap items-center justify-between gap-2">
          <View class="gap-0.5">
            <Text class="text-[12.5px] font-medium text-foreground">外文默认显示模式</Text>
            <Text class="text-[11px] text-muted-foreground">
              阅读非中文文章或动态时默认套用，随时可用顶栏或按 T 切换
            </Text>
          </View>
          <View class="flex-row items-center gap-1 rounded-lg bg-muted p-0.5">
            <Each
              of={[
                { id: "bilingual" as const, label: "双语对照" },
                { id: "zh" as const, label: "仅中文" },
                { id: "orig" as const, label: "仅原文" },
              ]}
            >
              {(opt) => {
                const curMode = () =>
                  s().bilingualDefaultMode ?? (s().autoBilingual === false ? "orig" : "bilingual");
                const active = () => curMode() === opt().id;
                return (
                  <View
                    testID={
                      opt().id === "bilingual"
                        ? "toggle-auto-bilingual"
                        : `default-bilingual-${opt().id}`
                    }
                    onPress={() =>
                      void updateSipTypography({
                        bilingualDefaultMode: opt().id,
                        autoBilingual: opt().id !== "orig",
                      })
                    }
                    role="button"
                    style={{ cursor: "pointer" }}
                    class={
                      active()
                        ? "rounded-md bg-card border border-border px-2.5 py-1"
                        : "rounded-md border border-transparent px-2.5 py-1 hover:opacity-85 active:opacity-75"
                    }
                  >
                    <Text
                      class={
                        active()
                          ? "text-[11.5px] font-medium text-foreground"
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
        </View>

        <View class="flex-row flex-wrap items-center justify-between gap-2 pt-2 border-t border-border">
          <Text class="text-[12.5px] text-muted-foreground">默认译文排印样式</Text>
          <View class="flex-row items-center gap-1 rounded-lg bg-muted p-0.5">
            <Each
              of={[
                { id: "subtle" as const, label: "雅致纯排" },
                { id: "tint" as const, label: "温润批注" },
                { id: "paper" as const, label: "柔纸微底" },
                { id: "blur" as const, label: "学习遮罩" },
              ]}
            >
              {(opt) => {
                const active = () => (s().bilingualStyle ?? "subtle") === opt().id;
                return (
                  <View
                    onPress={() => void updateSipTypography({ bilingualStyle: opt().id })}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class={
                      active()
                        ? "rounded-md bg-card border border-border px-2.5 py-1"
                        : "rounded-md border border-transparent px-2.5 py-1 hover:opacity-85 active:opacity-75"
                    }
                  >
                    <Text
                      class={
                        active()
                          ? "text-[11.5px] font-medium text-foreground"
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
        </View>

        <View class="flex-row flex-wrap items-center justify-between gap-2 pt-2 border-t border-border">
          <Text class="text-[12.5px] text-muted-foreground">文章与漫步双语顺序</Text>
          <View class="flex-row items-center gap-1 rounded-lg bg-muted p-0.5">
            <Each
              of={[
                { id: "orig-first" as const, label: "原文在上" },
                { id: "zh-first" as const, label: "中文在上" },
              ]}
            >
              {(opt) => {
                const active = () => (s().bilingualOrder ?? "orig-first") === opt().id;
                return (
                  <View
                    testID={`bilingual-order-${opt().id}`}
                    onPress={() => void updateSipTypography({ bilingualOrder: opt().id })}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class={
                      active()
                        ? "rounded-md bg-card border border-border px-2.5 py-1"
                        : "rounded-md border border-transparent px-2.5 py-1 hover:opacity-85 active:opacity-75"
                    }
                  >
                    <Text
                      class={
                        active()
                          ? "text-[11.5px] font-medium text-foreground"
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
        </View>

        <View class="flex-row flex-wrap items-center justify-between gap-2 pt-2 border-t border-border">
          <View class="gap-0.5">
            <Text class="text-[12.5px] text-muted-foreground">双语 AI 翻译风格</Text>
            <Text class="text-[11px] text-muted-foreground/80">精翻模式采用「翻译即改写」去翻译腔内省校对</Text>
          </View>
          <View class="flex-row items-center gap-1 rounded-lg bg-muted p-0.5">
            <Each
              of={[
                { id: "standard" as const, label: "标准译文" },
                { id: "precision" as const, label: "精翻改写" },
              ]}
            >
              {(opt) => {
                const active = () => (s().bilingualTranslateStyle ?? "standard") === opt().id;
                return (
                  <View
                    onPress={() => void updateSipTypography({ bilingualTranslateStyle: opt().id })}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class={
                      active()
                        ? "rounded-md bg-card border border-border px-2.5 py-1"
                        : "rounded-md border border-transparent px-2.5 py-1 hover:opacity-85 active:opacity-75"
                    }
                  >
                    <Text
                      class={
                        active()
                          ? "text-[11.5px] font-medium text-foreground"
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
        </View>

        {/* Live Bilingual Style & Order Preview */}
        {(() => {
          const mode = () => s().bilingualDefaultMode ?? (s().autoBilingual ? "bilingual" : "orig");
          const order = () => s().bilingualOrder ?? "orig-first";
          const bStyle = () => s().bilingualStyle ?? "subtle";
          const zhPrimary = () => mode() === "zh" || (mode() === "bilingual" && order() === "zh-first");
          const showOrig = () => mode() !== "zh";
          const showZh = () => mode() !== "orig";
          const renderOrig = () => (
            <Text
              style={{
                fontFamily: resolveEnglishFontFamily(s().englishFontFamily, s().fontFamily),
                fontSize: resolveEnglishFontSize(s().fontSize, s().englishFontSizeOffset, 12, 18),
                lineHeight: 24,
                opacity: mode() === "bilingual" && order() === "zh-first" ? 0.72 : 1,
              }}
              class="text-foreground"
            >
              Good tools disappear into the background so your attention stays on the ideas.
            </Text>
          );
          const renderZh = () => {
            if (mode() === "bilingual" && bStyle() === "blur" && !blurPreviewRevealed()) {
              return (
                <View
                  onPress={() => blurPreviewRevealed.set(true)}
                  role="button"
                  style={{ cursor: "pointer", alignSelf: "flex-start" }}
                  class="rounded-lg bg-secondary hover:bg-accent px-3 py-1 active:opacity-75"
                >
                  <Text class="text-[12px] text-muted-foreground">点击显现中文对照（示样可点）</Text>
                </View>
              );
            }
            const zhFs = Math.max(13, Math.round(Math.min(18, s().fontSize) * (zhPrimary() ? 1 : 0.92)));
            const zhNode = (
              <Text
                onPress={bStyle() === "blur" ? () => blurPreviewRevealed.set(false) : undefined}
                style={{
                  fontFamily: resolveFontFamily(s().fontFamily),
                  fontSize: zhFs,
                  lineHeight: Math.round(zhFs * 1.55),
                }}
                class={
                  zhPrimary()
                    ? "text-foreground"
                    : bStyle() === "tint"
                      ? SIP_ACCENT.text
                      : "text-muted-foreground"
                }
              >
                好的工具会隐入背景之中，让你的注意力始终停留在思想本身。
              </Text>
            );
            if (mode() === "bilingual" && bStyle() === "paper") {
              return (
                <View class="rounded-lg border border-border/70 bg-background/80 px-3 py-2">
                  {zhNode}
                </View>
              );
            }
            return zhNode;
          };
          return (
            <View
              testID="settings-bilingual-preview"
              class="rounded-xl border border-border bg-sidebar/70 p-4 gap-1.5"
            >
              <Text class="text-[11px] font-medium text-muted-foreground">双语对照实时示样</Text>
              <View class="gap-1">
                <If when={showZh() && order() === "zh-first" && mode() === "bilingual"}>
                  {renderZh()}
                </If>
                <If when={showOrig()}>{renderOrig()}</If>
                <If when={showZh() && (order() !== "zh-first" || mode() !== "bilingual")}>
                  {renderZh()}
                </If>
              </View>
            </View>
          );
        })()}

        <View class="pt-2 border-t border-border gap-2">
          <View class="gap-0.5">
            <Text class="text-[12.5px] text-muted-foreground">英文难词标注与生词回显（离线词典）</Text>
            <Text class="text-[11px] text-muted-foreground/80">
              {ENGLISH_LEVEL_OPTIONS.find((o) => o.id === (s().englishLevel ?? "off"))?.desc ?? ""}
            </Text>
          </View>
          <View class="flex-row flex-wrap gap-1.5">
            <Each of={ENGLISH_LEVEL_OPTIONS}>
              {(opt) => {
                const active = () => (s().englishLevel ?? "off") === opt().id;
                return (
                  <View
                    onPress={() => void updateSipTypography({ englishLevel: opt().id })}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class={
                      active()
                        ? "rounded-lg bg-card border border-sip-accent/60 px-2.5 py-1"
                        : "rounded-lg bg-muted/70 border border-transparent px-2.5 py-1 hover:opacity-85 active:opacity-75"
                    }
                  >
                    <Text
                      class={
                        active()
                          ? "text-[11.5px] font-medium text-sip-accent"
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
        </View>

        <View class="pt-3 border-t border-border gap-2">
          <Text class="text-[13px] font-semibold text-foreground">视频字幕颜色与样式</Text>
          <SubtitleStyleEditor />
        </View>

        <View class="flex-row flex-wrap items-center justify-between gap-2 pt-2 border-t border-border">
          <Text class="text-[12.5px] text-muted-foreground">划词 / 免费翻译引擎</Text>
          <View class="flex-row flex-wrap gap-1.5">
            {(
              [
                ["auto", "智能切换"],
                ["bilibili", "B 站翻译"],
                ["microsoft", "微软翻译"],
                ["google", "Google 翻译"],
                ["google2", "Google2"],
                ["yandex", "Yandex"],
                ["deepl", "DeepL 免费"],
                ["ai", "AI 语境翻译"],
              ] as const
            ).map(([id, lbl]) => (
              <SipButton
                label={lbl}
                size="xs"
                variant={() => (bookAppearance().translateEngine === id ? "primary" : "secondary")}
                onPress={() => {
                  void updateBookAppearance({ translateEngine: id });
                  if (id !== "ai") {
                    void sipApi
                      .saveSettings({ subcast: { freeTranslateEngine: id } })
                      .then(() => invalidateTranslatedTitles())
                      .catch(() => {});
                  }
                }}
              />
            ))}
          </View>
        </View>

        <View class="flex-row flex-wrap items-center justify-between gap-2">
          <Text class="text-[12.5px] text-muted-foreground">划词目标语言</Text>
          <View class="flex-row flex-wrap gap-1.5">
            {(
              [
                ["zh-CN", "简体中文"],
                ["zh-TW", "繁體中文"],
                ["en", "English"],
                ["ja", "日本語"],
              ] as const
            ).map(([code, lbl]) => (
              <SipButton
                label={lbl}
                size="xs"
                variant={() => (bookAppearance().translateTo === code ? "primary" : "secondary")}
                onPress={() => void updateBookAppearance({ translateTo: code })}
              />
            ))}
          </View>
        </View>
      </View>

      {/* Selection Toolbar Card */}
      <View class="rounded-2xl border border-border bg-card p-5 gap-2">
        <SelectionSettings />
      </View>

      {/* Poster & Card Export Card */}
      <View class="rounded-2xl border border-border bg-card p-5 gap-4">
        <View class="flex-row items-center gap-2">
          <Ico icon={ImageIcon} size={14} class={SIP_ACCENT.icon} />
          <Text class="text-[14px] font-semibold text-foreground">金句海报与卡片导出</Text>
        </View>

        <View class="flex-row items-center justify-between">
          <Text class="text-[12.5px] text-muted-foreground">海报默认比例</Text>
          <ArtRatio
            value={ratio}
            change={(v) => {
              ratio.set(v);
              void savePosterPatch({ posterRatio: v });
            }}
          />
        </View>

        <View class="flex-row flex-wrap items-center justify-between gap-3 pt-2 border-t border-border">
          <Text class="text-[12.5px] text-muted-foreground">知识卡片默认比例</Text>
          <View class="flex-row flex-wrap items-center gap-1">
            {(
              [
                { id: "3:4", label: "3:4 小红书" },
                { id: "4:5", label: "4:5 竖图" },
                { id: "1:1", label: "1:1 方图" },
                { id: "16:9", label: "16:9 横版" },
                { id: "9:16", label: "9:16 长图" },
              ] as const
            ).map((opt) => {
              const active = () => cardAspectRatio() === opt.id;
              return (
                <View
                  testID={`settings-card-ratio-${opt.id}`}
                  onPress={() => void updateSipTypography({ cardAspectRatio: opt.id })}
                  role="button"
                  style={{ cursor: "pointer" }}
                  class={
                    active()
                      ? "rounded-md bg-primary border border-transparent px-2.5 py-1 active:opacity-75"
                      : "rounded-md border border-border bg-sidebar hover:bg-accent px-2.5 py-1 active:opacity-75"
                  }
                >
                  <Text
                    class={
                      active()
                        ? "text-[11px] font-medium text-primary-foreground"
                        : "text-[11px] text-muted-foreground"
                    }
                  >
                    {opt.label}
                  </Text>
                </View>
              );
            })}
          </View>
        </View>

        <View class="gap-2 pt-2 border-t border-border">
          <View class="flex-row flex-wrap items-center justify-between gap-3">
            <Text class="text-[12.5px] text-muted-foreground">知识卡片默认张数</Text>
            <View class="flex-row flex-wrap items-center gap-1">
              {CARD_COUNT_PRESETS.map((opt) => {
                const active = () => !customCountOpen() && cardTargetCount() === opt.value;
                return (
                  <View
                    testID={`settings-card-count-${opt.id}`}
                    onPress={() => {
                      customCountOpen.set(false);
                      void updateSipTypography({ cardTargetCount: opt.value });
                    }}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class={
                      active()
                        ? "rounded-md bg-primary border border-transparent px-2.5 py-1 active:opacity-75"
                        : "rounded-md border border-border bg-sidebar hover:bg-accent px-2.5 py-1 active:opacity-75"
                    }
                  >
                    <Text
                      class={
                        active()
                          ? "text-[11px] font-medium text-primary-foreground"
                          : "text-[11px] text-muted-foreground"
                      }
                    >
                      {opt.label}
                    </Text>
                  </View>
                );
              })}
              <View
                testID="settings-card-count-custom"
                onPress={() => {
                  const cur = cardTargetCount();
                  if (cur !== null) customCountInput.set(String(cur));
                  customCountOpen.set(true);
                }}
                role="button"
                style={{ cursor: "pointer" }}
                class={
                  isCustomCountActive()
                    ? "rounded-md bg-primary border border-transparent px-2.5 py-1 active:opacity-75"
                    : "rounded-md border border-border bg-sidebar hover:bg-accent px-2.5 py-1 active:opacity-75"
                }
              >
                <Text
                  class={
                    isCustomCountActive()
                      ? "text-[11px] font-medium text-primary-foreground"
                      : "text-[11px] text-muted-foreground"
                  }
                >
                  {cardTargetCount() !== null && !isPresetCardCount(cardTargetCount())
                    ? `${cardTargetCount()} 张`
                    : "自定义"}
                </Text>
              </View>
            </View>
          </View>
          <If when={isCustomCountActive()}>
            <View class="flex-row items-center gap-2">
              <View class="flex-1 rounded-xl border border-border bg-sidebar px-3 py-1.5">
                <Input
                  testID="settings-card-count-input"
                  value={customCountInput()}
                  placeholder={`输入 ${CARD_COUNT_MIN}–${CARD_COUNT_MAX} 张（如 8）`}
                  onChange={(e) => customCountInput.set(e.value)}
                  class="text-[12px] text-foreground"
                />
              </View>
              <SipButton
                label="应用"
                size="xs"
                variant="secondary"
                onPress={async () => {
                  const parsed = parseInt(customCountInput().trim(), 10);
                  if (!Number.isFinite(parsed)) {
                    notify(`请输入 ${CARD_COUNT_MIN} 到 ${CARD_COUNT_MAX} 之间的整数`, "error");
                    return;
                  }
                  const clamped = normalizeCardTargetCount(parsed);
                  if (clamped === null) {
                    notify(`请输入 ${CARD_COUNT_MIN} 到 ${CARD_COUNT_MAX} 之间的整数`, "error");
                    return;
                  }
                  customCountInput.set(String(clamped));
                  customCountOpen.set(false);
                  try {
                    await updateSipTypography({ cardTargetCount: clamped });
                    notify(`已将卡片默认张数设为 ${clamped} 张`);
                  } catch (e) {
                    notify(`保存失败：${String(e)}`, "error");
                  }
                }}
              />
            </View>
          </If>
        </View>

        <View class="gap-2">
          <View class="flex-row flex-wrap items-center justify-between gap-3">
            <Text class="text-[12.5px] text-muted-foreground">卡片底部来源品牌</Text>
            <View class="flex-row items-center gap-1">
              {(
                [
                  { id: "auto", label: "自动来源" },
                  { id: "custom", label: "自定义文本" },
                  { id: "hidden", label: "隐藏不显示" },
                ] as const
              ).map((opt) => {
                const active = () => cardBrandMode() === opt.id;
                return (
                  <View
                    testID={`settings-card-brand-${opt.id}`}
                    onPress={() => void updateSipTypography({ cardBrandMode: opt.id })}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class={
                      active()
                        ? "rounded-md bg-primary border border-transparent px-2.5 py-1 active:opacity-75"
                        : "rounded-md border border-border bg-sidebar hover:bg-accent px-2.5 py-1 active:opacity-75"
                    }
                  >
                    <Text
                      class={
                        active()
                          ? "text-[11px] font-medium text-primary-foreground"
                          : "text-[11px] text-muted-foreground"
                      }
                    >
                      {opt.label}
                    </Text>
                  </View>
                );
              })}
            </View>
          </View>
          <If when={cardBrandMode() === "custom"}>
            <View class="flex-row items-center gap-2">
              <View class="flex-1 rounded-xl border border-border bg-sidebar px-3 py-1.5">
                <Input
                  testID="settings-card-brand-input"
                  value={cardBrandText()}
                  placeholder="自定义底部品牌名（如 @向阳乔木）"
                  onChange={(e) => cardBrandText.set(e.value)}
                  class="text-[12px] text-foreground"
                />
              </View>
              <SipButton
                label="应用"
                size="xs"
                variant="secondary"
                onPress={async () => {
                  try {
                    await updateSipTypography({ cardBrandText: cardBrandText().trim() });
                    notify("已更新品牌标识");
                  } catch (e) {
                    notify(`保存失败：${String(e)}`, "error");
                  }
                }}
              />
            </View>
          </If>
        </View>

        <ArtToggle
          id="settings-logo"
          label="默认显示 Sip 标志"
          value={logo}
          change={(v) => {
            logo.set(v);
            void savePosterPatch({ posterShowLogo: v });
          }}
        />
        <ArtToggle
          id="settings-auto"
          label="关闭预览时自动保存最后一张"
          value={auto}
          change={(v) => {
            auto.set(v);
            void savePosterPatch({ posterAutoSave: v });
          }}
        />

        <View class="flex-row gap-3 pt-1 border-t border-border">
          <View class="flex-1 gap-1.5">
            <View class="flex-row items-center justify-between">
              <Text class="text-[11.5px] font-medium text-muted-foreground">海报保存目录</Text>
              <View
                onPress={() => void sipApi.openSystemPath(folder().trim() || "~/Downloads").catch((e) => notify(`打开目录失败：${String(e)}`, "error"))}
                role="button"
                style={{ cursor: "pointer" }}
                class="rounded-md px-1.5 py-0.5 hover:bg-accent active:opacity-75"
              >
                <Text class="text-[11px] font-medium text-sip-accent">在访达中打开</Text>
              </View>
            </View>
            <View class="flex-row items-center gap-1.5">
              <View class="flex-1 min-w-0 rounded-xl border border-border bg-sidebar px-3 py-1.5">
                <Input
                  testID="reading-poster-dir-input"
                  value={folder()}
                  placeholder="~/Downloads"
                  onChange={(e) => folder.set(e.value)}
                  class="text-[12.5px] text-foreground"
                />
              </View>
              <SipButton
                testID="reading-poster-dir-browse"
                label="浏览…"
                icon={FolderOpen}
                size="sm"
                variant="secondary"
                onPress={async () => {
                  try {
                    const { path } = await sipApi.pickLocalFolder("选择金句海报保存目录");
                    if (path) {
                      folder.set(path);
                      await saveExportDirs();
                    }
                  } catch (e) {
                    notify(String(e), "error");
                  }
                }}
              />
            </View>
          </View>

          <View class="flex-1 gap-1.5">
            <View class="flex-row items-center justify-between">
              <Text class="text-[11.5px] font-medium text-muted-foreground">知识卡片导出目录</Text>
              <View
                onPress={() =>
                  void sipApi.openSystemPath(cardDirInput().trim() || "~/Downloads/Sip卡片").catch((e) => notify(`打开目录失败：${String(e)}`, "error"))
                }
                role="button"
                style={{ cursor: "pointer" }}
                class="rounded-md px-1.5 py-0.5 hover:bg-accent active:opacity-75"
              >
                <Text class="text-[11px] font-medium text-sip-accent">在访达中打开</Text>
              </View>
            </View>
            <View class="flex-row items-center gap-1.5">
              <View class="flex-1 min-w-0 rounded-xl border border-border bg-sidebar px-3 py-1.5">
                <Input
                  testID="reading-card-dir-input"
                  value={cardDirInput()}
                  placeholder="~/Downloads/Sip卡片"
                  onChange={(e) => cardDirInput.set(e.value)}
                  class="text-[12.5px] text-foreground"
                />
              </View>
              <SipButton
                testID="reading-card-dir-browse"
                label="浏览…"
                icon={FolderOpen}
                size="sm"
                variant="secondary"
                onPress={async () => {
                  try {
                    const { path } = await sipApi.pickLocalFolder("选择知识卡片导出目录");
                    if (path) {
                      cardDirInput.set(path);
                      await saveExportDirs();
                    }
                  } catch (e) {
                    notify(String(e), "error");
                  }
                }}
              />
            </View>
          </View>
        </View>

        <View class="flex-row justify-end">
          <SipButton
            testID="reading-export-save"
            label="保存导出目录"
            loadingLabel="保存中…"
            doneLabel="已保存"
            size="sm"
            variant="primary"
            loading={savingExport}
            done={savedExport}
            onPress={() => void saveExportDirs()}
          />
        </View>
      </View>

      <View class="rounded-2xl border border-border bg-card p-4 gap-3.5">
        <View class="gap-0.5">
          <Text class="text-[13.5px] font-semibold text-foreground">心流加速与全局剪藏</Text>
          <Text class="text-[11.5px] text-muted-foreground">
            预热下两篇正文与双语，按快捷键静默剪藏
          </Text>
        </View>

        <View class="gap-1">
          <ArtToggle
            id="reading-prefetch-toggle"
            label="零等待静默预热"
            value={() => s().prefetchEnabled !== false}
            change={(v) => void updateSipTypography({ prefetchEnabled: v })}
          />
          <Text class="text-[11px] text-muted-foreground">
            停留时后台预取下 2 篇全文与首屏译文
          </Text>
        </View>

        <View class="h-[1px] bg-border" />

        <View class="gap-1">
          <ArtToggle
            id="reading-global-clip-toggle"
            label="全局快捷键静默剪藏"
            value={() => s().globalClipEnabled !== false}
            change={(v) => void updateSipTypography({ globalClipEnabled: v })}
          />
          <Text class="text-[11px] text-muted-foreground">
            复制链接或文本后，按快捷键后台收入 Sip
          </Text>
        </View>

        <If when={s().globalClipEnabled !== false}>
          <View class="gap-2 pl-0.5">
            <View class="flex-row items-center justify-between gap-2">
              <Text class="text-[11.5px] font-medium text-muted-foreground">触发快捷键</Text>
              <Text
                class={
                  globalClipError()
                    ? "text-[11px] text-red-500"
                    : "text-[11px] text-muted-foreground"
                }
              >
                {globalClipError()
                  ? globalClipError()!
                  : globalClipRegistered()
                    ? `已生效 · ${formatShortcutLabel(globalClipRegistered()!)}`
                    : "待生效"}
              </Text>
            </View>
            <View class="flex-row flex-wrap gap-1.5">
              <Each of={GLOBAL_CLIP_SHORTCUT_PRESETS}>
                {(preset) => {
                  const active = () =>
                    (s().globalClipShortcut || DEFAULT_GLOBAL_CLIP_SHORTCUT).toLowerCase() ===
                    preset().value;
                  return (
                    <View
                      onPress={() =>
                        void updateSipTypography({
                          globalClipShortcut: preset().value,
                        })
                      }
                      role="button"
                      style={{ cursor: "pointer" }}
                      class={
                        active()
                          ? "rounded-lg border border-sip-accent bg-sip-accent/10 px-2.5 py-1"
                          : "rounded-lg border border-border bg-sidebar px-2.5 py-1 hover:bg-accent"
                      }
                    >
                      <Text
                        class={
                          active()
                            ? "text-[11.5px] font-medium text-sip-accent"
                            : "text-[11.5px] text-foreground"
                        }
                      >
                        {preset().label}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            </View>
          </View>
        </If>
      </View>
    </View>
  );
}
