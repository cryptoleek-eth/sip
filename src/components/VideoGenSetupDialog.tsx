/**
 * [INPUT]: depends on nsh primitives (effect, Scroll, signal, Text, Video, View), nsh/base Input, SipDialog, SipButton, SipTooltip, SipSpinner, Icons (zero sparkles), videoArtifacts 的有序风格预设与偏好函数, and ChatVideoJobState
 * [OUTPUT]: exports VideoGenSetupDialog — centered modal modeled after BriefingVideoSetupDialog for configuring explainer videos (preset style gallery + freeform custom style prompt, aspect ratio, duration, production mode, optional per-run topic focus, collapsible language/subtitle/audio/quality/research/source-image drawer) with persistent preferences and live non-blocking progress view
 * [POS]: Shared creation modal mounted in ArticleReader, MediaCompanionPanel, and BookReaderInspector when clicking「生成讲解视频」or opening video setup (direct composer /视频 input bypasses it)
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { effect, Scroll, signal, Text, Video, View } from "nsh";
import { Input } from "nsh/base";
import type { ChatVideoJobState } from "../utils/useChatVideoGen";
import { SIP_ACCENT } from "../utils/tokens";
import {
  EXPLORATION_MODES,
  isPresetVideoStyle,
  PRODUCTION_MODES,
  type ResearchMode,
  VIDEO_ASPECT_RATIOS,
  VIDEO_CREATIVE_STYLES,
  VIDEO_DURATION_PRESETS,
  VIDEO_LANGUAGES,
  videoLanguages,
  videoStyleLabel,
  type VideoAction,
  type VideoAspectRatio,
  type VideoGenOptions,
  type VideoQuality,
} from "../utils/videoArtifacts";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Clapperboard,
  Ico,
  PenLine,
  Play,
  SlidersHorizontal,
} from "./Icons";
import { SipSpinner } from "./SipArt";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";
import { SipTooltip } from "./SipTooltip";

export interface VideoGenSetupDialogProps {
  open: () => boolean;
  onClose: () => void;
  contentTitle: () => string;
  contentKindLabel: () => string;
  sourceLabel: () => string;
  suggestedQuery?: () => string;
  initialTopicPrompt?: () => string;
  options: () => VideoGenOptions;
  onChange: (
    patch: Partial<VideoGenOptions>,
    opts?: { persist?: boolean; immediate?: boolean }
  ) => void;
  onGenerate: (payload: { action: VideoAction; topicPrompt: string }) => void;
  liveJob?: () => ChatVideoJobState | null;
  onCancelJob?: () => void;
  busy?: () => boolean;
}

// 两行共有八个位置。最后一个留给手写提示。所有入口共用预设顺序。
const PRIMARY_STYLES = VIDEO_CREATIVE_STYLES.slice(0, 7);
const SECONDARY_STYLES = VIDEO_CREATIVE_STYLES.slice(PRIMARY_STYLES.length);

const RESEARCH_OPTIONS: ReadonlyArray<{ id: ResearchMode; label: string }> = [
  { id: "off", label: "仅原文" },
  { id: "auto", label: "联网补充" },
  { id: "deep", label: "深度研究" },
];

const CAPTION_OPTIONS: ReadonlyArray<{ id: "off" | "single" | "both"; label: string }> = [
  { id: "off", label: "关闭" },
  { id: "single", label: "单语" },
  { id: "both", label: "双语" },
];

const STAGE_STEPS = [
  { key: "director", label: "编导构思", threshold: 0.14 },
  { key: "audio", label: "配音补画", threshold: 0.34 },
  { key: "rendering", label: "原生渲染", threshold: 0.56 },
  { key: "review", label: "质检交付", threshold: 0.92 },
] as const;

const SHORT_STYLE_SUB: Record<string, string> = {
  "自动匹配": "按原文自动选风格",
  "Vox 调查图解": "暖纸画报 · 动态图表",
  "BBC 科学奇观": "物理隐喻 · 宏观尺度",
  "水墨长卷": "宣纸移步 · 留白朱砂",
  "黏土片场": "贴近主角 · 场景联动",
  "毛毡定格": "纤维成形 · 牵线聚散",
  "透明剖面": "打开外壳 · 观察内层",
  "棚拍光影": "静物表演 · 明暗揭示",
  "逐格手绘": "手绘表情 · 姿势变化",
  "像素漫游": "横向跟拍 · 像素场景",
  "微缩机关": "部件传动 · 接力因果",
  "背光沙画": "推沙成形 · 擦亮留痕",
  "黏土定格": "手作微缩 · 桌面小戏",
  "抖音/TikTok 爆款": "强钩子 · 三色高亮字",
  "Apple 极致广告": "工业微距 · 极简数字",
  "流场追踪": "深空示踪 · 系统流向",
  "微距穿行": "细节潜入 · 远景揭示",
  "彩绘皮影": "镂空剪影 · 灯影因果",
  "王牌综艺感": "弹跳花字 · 吐槽贴纸",
  "Higgsfield 电影感": "35mm 胶片 · 推轨急推",
  "BBC 档案蒙太奇": "档案拼贴 · 冷峻字卡",
  "维伦纽瓦史诗": "巨物空间 · 史诗慢推",
  "韦斯安德森对称": "中心对称 · 复古撞色",
  "纸上孔版火柴人": "双色套印 · 火柴人戏",
};

function chunkRows<T>(items: readonly T[], cols: number): Array<Array<T | null>> {
  const rows: Array<Array<T | null>> = [];
  for (let i = 0; i < items.length; i += cols) {
    const slice: Array<T | null> = items.slice(i, i + cols);
    while (slice.length < cols) slice.push(null);
    rows.push(slice);
  }
  return rows;
}

const SECONDARY_STYLE_ROWS = chunkRows(SECONDARY_STYLES, 4);

function formatShortRatio(ratio: VideoAspectRatio): string {
  return ratio;
}

export function VideoGenSetupDialog(props: VideoGenSetupDialogProps) {
  const customStyleMode = signal(false);
  const customStyleDraft = signal("");
  const showAllStyles = signal(false);
  const topicDraft = signal("");
  const advancedOpen = signal(false);
  const researchMode = signal<ResearchMode>("off");
  const researchQuery = signal("");
  const useSourceImages = signal(false);
  const submitting = signal(false);

  const runningJob = () => {
    const j = props.liveJob?.() ?? null;
    return j?.status === "running" ? j : null;
  };

  // Reset per-run authorizations and hydrate style editor only on open transition
  let wasOpen = false;
  effect(() => {
    const isOpen = props.open();
    if (!isOpen) {
      wasOpen = false;
      submitting.set(false);
      return;
    }
    if (wasOpen) return;
    wasOpen = true;

    const hint = (props.options().creativeHint ?? "").trim();
    const isPreset = isPresetVideoStyle(hint);
    customStyleMode.set(!isPreset);
    customStyleDraft.set(!isPreset ? hint : "");
    showAllStyles.set(SECONDARY_STYLES.some((s) => s.id === hint));
    topicDraft.set(props.initialTopicPrompt?.()?.trim() ?? "");
    advancedOpen.set(false);
    researchMode.set("off");
    researchQuery.set("");
    useSourceImages.set(false);
    submitting.set(false);
  });

  const activePreset = () => {
    if (customStyleMode()) return undefined;
    const hint = props.options().creativeHint.trim() || "auto";
    return VIDEO_CREATIVE_STYLES.find((s) => s.id === hint);
  };

  const missingQuery = () => researchMode() !== "off" && !researchQuery().trim();
  const isPreview = () => props.options().productionMode === "preview";

  function selectPresetStyle(styleId: string) {
    customStyleMode.set(false);
    props.onChange({ creativeHint: styleId }, { persist: true, immediate: true });
  }

  function enableCustomStyle() {
    customStyleMode.set(true);
    const draft = customStyleDraft().trim();
    if (draft) {
      props.onChange({ creativeHint: draft }, { persist: true });
    }
  }

  function tweakPresetAsCustom() {
    const preset = activePreset();
    const seed = preset && preset.id !== "auto" ? preset.id : "";
    customStyleDraft.set(seed);
    customStyleMode.set(true);
    if (seed) {
      props.onChange({ creativeHint: seed }, { persist: true });
    }
  }

  function handleSubmit() {
    if (missingQuery()) {
      advancedOpen.set(true);
      return;
    }
    if (props.busy?.() || submitting()) return;
    submitting.set(true);
    try {
      if (customStyleMode()) {
        props.onChange(
          { creativeHint: customStyleDraft().trim() || "auto" },
          { persist: true, immediate: true }
        );
      }
      props.onGenerate({
        action: {
          mode: "create",
          researchMode: researchMode(),
          researchQuery: researchQuery().trim(),
          useSourceImages: useSourceImages(),
        },
        topicPrompt: topicDraft().trim(),
      });
    } finally {
      submitting.set(false);
    }
  }

  const footerSummary = () => {
    if (missingQuery()) return "请填写公开搜索关键词";
    const opts = props.options();
    const durLabel =
      VIDEO_DURATION_PRESETS.find((d) => d.sec === opts.durationSec)?.label ?? "智能时长";
    const styleTxt = customStyleMode()
      ? customStyleDraft().trim()
        ? "自定义风格"
        : "自动匹配"
      : videoStyleLabel(opts.creativeHint);
    return [
      opts.aspectRatio,
      durLabel,
      styleTxt,
      isPreview() ? "快速预览" : "后台静默制片",
    ].join(" · ");
  };

  function renderPresetCard(style: (typeof VIDEO_CREATIVE_STYLES)[number]) {
    const active = () =>
      !customStyleMode() && (props.options().creativeHint.trim() || "auto") === style.id;
    const sub = SHORT_STYLE_SUB[style.label] ?? style.desc;
    return (
      <View
        role="button"
        testID={`video-setup-style-${style.label}`}
        tooltip={<SipTooltip label={style.desc} />}
        onPress={() => selectPresetStyle(style.id)}
        style={{ cursor: "pointer" }}
        class={
          active()
            ? "flex-1 min-w-0 rounded-xl border border-primary bg-primary/5 px-2.5 py-2 gap-0.5"
            : "flex-1 min-w-0 rounded-xl border border-border bg-card px-2.5 py-2 gap-0.5 hover:bg-secondary/50 active:opacity-75"
        }
      >
        <Text class="text-[11.5px] font-semibold text-foreground line-clamp-1">
          {style.label}
        </Text>
        <Text class="text-[10px] text-muted-foreground line-clamp-1">{sub}</Text>
      </View>
    );
  }

  function renderCustomStyleCard() {
    const active = () => customStyleMode();
    return (
      <View
        role="button"
        testID="video-setup-custom-style-btn"
        tooltip={<SipTooltip label="不使用现有预设，直接用提示词描述画面与叙事风格" />}
        onPress={enableCustomStyle}
        style={{ cursor: "pointer" }}
        class={
          active()
            ? "flex-1 min-w-0 rounded-xl border border-primary bg-primary/5 px-2.5 py-2 gap-0.5"
            : "flex-1 min-w-0 rounded-xl border border-border bg-card px-2.5 py-2 gap-0.5 hover:bg-secondary/50 active:opacity-75"
        }
      >
        <View class="flex-row items-center gap-1 min-w-0">
          <Ico
            icon={PenLine}
            size={11}
            class={active() ? SIP_ACCENT.icon : "text-muted-foreground"}
          />
          <Text class="text-[11.5px] font-semibold text-foreground line-clamp-1">
            自定义提示词
          </Text>
        </View>
        <Text class="text-[10px] text-muted-foreground line-clamp-1">
          不用预设 · 手写风格
        </Text>
      </View>
    );
  }

  return (
    <SipDialog
      open={props.open}
      onClose={props.onClose}
      width={660}
      maxHeight="88%"
      testID="video-gen-setup-dialog"
      title={() => (runningJob() ? "正在制片 · 讲解视频" : "讲解视频 · 视频制片")}
      subtitle={() => {
        const t = props.contentTitle().trim() || "当前内容";
        return `${props.contentKindLabel()} · ${t}`;
      }}
      titleLeading={
        <View class="w-8 h-8 rounded-lg bg-secondary items-center justify-center">
          <Ico icon={Clapperboard} size={15} class={SIP_ACCENT.icon} />
        </View>
      }
      footerLeft={
        <If
          when={Boolean(runningJob())}
          else={<Text class="text-[11px] text-muted-foreground">{footerSummary()}</Text>}
        >
          <SipButton
            size="sm"
            variant="danger"
            label="取消制片"
            onPress={() => props.onCancelJob?.()}
          />
        </If>
      }
      footerRight={
        <If
          when={Boolean(runningJob())}
          else={
            <View class="flex-row items-center gap-2">
              <SipButton
                size="sm"
                variant="secondary"
                label="取消"
                onPress={props.onClose}
              />
              <SipButton
                size="sm"
                variant="primary"
                testID="video-setup-submit"
                icon={Play}
                label={() => (isPreview() ? "生成预览" : "开始制片")}
                loading={() => Boolean(submitting() || props.busy?.())}
                loadingLabel="提交中…"
                disabled={missingQuery}
                onPress={handleSubmit}
              />
            </View>
          }
        >
          <SipButton
            size="sm"
            variant="primary"
            label="后台继续，先去阅读"
            onPress={props.onClose}
          />
        </If>
      }
    >
      {/* Live Non-Blocking Progress View */}
      <If when={Boolean(runningJob())}>
        <View class="gap-4 py-2">
          <View class="rounded-2xl border border-border bg-secondary/25 p-4 gap-3">
            <View class="flex-row items-center justify-between gap-2">
              <View class="flex-row items-center gap-2 flex-1 min-w-0">
                <SipSpinner size={14} />
                <Text class="text-[13px] font-semibold text-foreground line-clamp-1">
                  {runningJob()?.stageMessage || "正在后台生成讲解视频…"}
                </Text>
              </View>
              <Text class="text-[12px] font-mono font-semibold text-foreground">
                {Math.round((runningJob()?.progress ?? 0.08) * 100)}%
              </Text>
            </View>

            <View class="h-2 rounded-full bg-border/80 overflow-hidden">
              <View
                class={`h-full rounded-full ${SIP_ACCENT.dotBg}`}
                style={{
                  width: `${Math.max(4, Math.round((runningJob()?.progress ?? 0.08) * 100))}%`,
                }}
              />
            </View>

            <View class="flex-row items-center justify-between gap-2 pt-1">
              {STAGE_STEPS.map((st) => {
                const active = () => (runningJob()?.progress ?? 0) >= st.threshold - 0.05;
                return (
                  <View class="flex-1 items-center gap-1 rounded-lg bg-background/70 py-1.5 px-2">
                    <Text
                      class={
                        active()
                          ? `text-[11px] font-medium ${SIP_ACCENT.text}`
                          : "text-[11px] text-muted-foreground"
                      }
                    >
                      {st.label}
                    </Text>
                  </View>
                );
              })}
            </View>
          </View>

          <If when={Boolean(runningJob()?.previewPath)}>
            <View class="rounded-xl border border-border bg-black/90 overflow-hidden items-center">
              <Video
                src={
                  runningJob()!.previewPath!.startsWith("file://")
                    ? runningJob()!.previewPath!
                    : `file://${runningJob()!.previewPath}`
                }
                controls={true}
                paused={true}
                style={{ width: "100%", height: 240 }}
              />
              <Text class="text-[11px] text-white/75 py-1.5">
                首镜样片已就绪 · 其余镜头仍在并行合成
              </Text>
            </View>
          </If>

          <Text class="text-[11.5px] leading-[18px] text-muted-foreground">
            你可以直接关掉此弹窗继续阅读。制片会在后台完成编导、配音与渲染，完成后会自动写入当前对话并同步到活动中心。
          </Text>
        </View>
      </If>

      {/* Setup Configuration View */}
      <If when={!runningJob()}>
        <Scroll style={{ maxHeight: 540 }}>
          <View class="gap-4 pr-1">
            {/* 1. Visual Style Gallery + Custom Prompt */}
            <View class="gap-2">
              <View class="flex-row items-center justify-between gap-2">
                <Text class="text-[12px] font-semibold text-foreground">视觉风格</Text>
                <View
                  role="button"
                  testID="video-setup-more-styles"
                  onPress={() => showAllStyles.set(!showAllStyles())}
                  style={{ cursor: "pointer" }}
                  class="flex-row items-center gap-1 rounded-md px-2 py-0.5 hover:bg-secondary/60 active:opacity-75"
                >
                  <Text class="text-[11px] text-muted-foreground">
                    {showAllStyles()
                      ? "收起更多风格"
                      : `展开其余 ${SECONDARY_STYLES.length} 种风格`}
                  </Text>
                  <Ico
                    icon={showAllStyles() ? ChevronUp : ChevronDown}
                    size={12}
                    class="text-muted-foreground"
                  />
                </View>
              </View>

              <View class="gap-2">
                <View class="flex-row gap-2">
                  {PRIMARY_STYLES.slice(0, 4).map((style) => renderPresetCard(style))}
                </View>
                <View class="flex-row gap-2">
                  {PRIMARY_STYLES.slice(4, 7).map((style) => renderPresetCard(style))}
                  {renderCustomStyleCard()}
                </View>
                <If when={showAllStyles()}>
                  <View class="gap-2">
                    {SECONDARY_STYLE_ROWS.map((row) => (
                      <View class="flex-row gap-2">
                        {row.map((style) =>
                          style ? renderPresetCard(style) : <View class="flex-1" />
                        )}
                      </View>
                    ))}
                  </View>
                </If>
              </View>

              <If
                when={customStyleMode()}
                else={
                  <View class="flex-row items-center justify-between gap-2 rounded-xl bg-secondary/35 px-3 py-2">
                    <Text class="flex-1 min-w-0 text-[11px] leading-[16px] text-muted-foreground line-clamp-2">
                      {activePreset()?.desc ?? "交给模型从原文里找画面，自由选择表现手法。"}
                    </Text>
                    <SipButton
                      size="xs"
                      variant="ghost"
                      label={activePreset()?.id === "auto" ? "手写风格" : "基于此微调"}
                      onPress={tweakPresetAsCustom}
                    />
                  </View>
                }
              >
                <View class="rounded-xl border border-border bg-secondary/20 p-2.5 gap-1.5">
                  <View class="flex-row items-center justify-between gap-2">
                    <Text class="text-[11px] font-medium text-foreground">
                      自定义风格提示词
                    </Text>
                    <View class="flex-row items-center gap-2">
                      <Text class="text-[10.5px] text-muted-foreground">
                        留空则自动匹配
                      </Text>
                      <If when={Boolean(customStyleDraft().trim())}>
                        <SipButton
                          size="xs"
                          variant="ghost"
                          label="清空"
                          onPress={() => {
                            customStyleDraft.set("");
                            props.onChange({ creativeHint: "auto" }, { persist: true });
                          }}
                        />
                      </If>
                    </View>
                  </View>
                  <View class="rounded-lg border border-border bg-background px-2.5 py-1.5">
                    <Input
                      multiline
                      testID="video-setup-custom-style-input"
                      value={customStyleDraft()}
                      onChange={(e) => {
                        customStyleDraft.set(e.value);
                        props.onChange(
                          { creativeHint: e.value.trim() || "auto" },
                          { persist: true }
                        );
                      }}
                      placeholder="例如：黑板粉笔手绘风，暖黄灯光，用生活类比把核心原理拆成 3 步，节奏克制、结尾给一句金句…"
                      style={{ height: 74, fontSize: 12, lineHeight: 18 }}
                      class="text-foreground"
                    />
                  </View>
                </View>
              </If>
            </View>

            {/* 2. Aspect Ratio, Duration & Production Mode */}
            <View class="gap-2.5">
              <View class="flex-row items-center justify-between gap-2">
                <Text class="text-[11.5px] text-muted-foreground">输出画幅</Text>
                <View class="flex-row items-center gap-1.5">
                  {VIDEO_ASPECT_RATIOS.map((opt) => {
                    const active = () => props.options().aspectRatio === opt.id;
                    return (
                      <View
                        role="button"
                        testID={`video-setup-ratio-${opt.id}`}
                        tooltip={<SipTooltip label={opt.hint} />}
                        onPress={() =>
                          props.onChange(
                            { aspectRatio: opt.id },
                            { persist: true, immediate: true }
                          )
                        }
                        style={{ cursor: "pointer" }}
                        class={
                          active()
                            ? "rounded-lg border border-primary bg-primary px-2.5 py-1"
                            : "rounded-lg border border-border bg-card px-2.5 py-1 hover:bg-secondary active:opacity-75"
                        }
                      >
                        <Text
                          class={
                            active()
                              ? "text-[11px] font-medium text-primary-foreground"
                              : "text-[11px] font-medium text-foreground"
                          }
                        >
                          {formatShortRatio(opt.id)}
                        </Text>
                      </View>
                    );
                  })}
                </View>
              </View>

              <View class="flex-row items-center justify-between gap-2">
                <Text class="text-[11.5px] text-muted-foreground">目标时长</Text>
                <View class="flex-row items-center gap-1.5">
                  {VIDEO_DURATION_PRESETS.map((preset) => {
                    const active = () => props.options().durationSec === preset.sec;
                    return (
                      <View
                        role="button"
                        testID={`video-setup-duration-${preset.sec}`}
                        onPress={() =>
                          props.onChange(
                            { durationSec: preset.sec },
                            { persist: true, immediate: true }
                          )
                        }
                        style={{ cursor: "pointer" }}
                        class={
                          active()
                            ? "rounded-lg border border-primary bg-primary px-2.5 py-1"
                            : "rounded-lg border border-border bg-card px-2.5 py-1 hover:bg-secondary active:opacity-75"
                        }
                      >
                        <Text
                          class={
                            active()
                              ? "text-[11px] font-medium text-primary-foreground"
                              : "text-[11px] font-medium text-foreground"
                          }
                        >
                          {preset.label}
                        </Text>
                      </View>
                    );
                  })}
                </View>
              </View>

              <View class="gap-1">
                <View class="flex-row items-center justify-between gap-2">
                  <Text class="text-[11.5px] text-muted-foreground">制作档位</Text>
                  <View class="flex-row items-center gap-1.5">
                    {PRODUCTION_MODES.map((m) => {
                      const active = () => props.options().productionMode === m.id;
                      return (
                        <View
                          role="button"
                          testID={`video-setup-mode-${m.id}`}
                          tooltip={<SipTooltip label={m.hint} />}
                          onPress={() =>
                            props.onChange(
                              { productionMode: m.id },
                              { persist: true, immediate: true }
                            )
                          }
                          style={{ cursor: "pointer" }}
                          class={
                            active()
                              ? "rounded-lg border border-primary bg-primary px-2.5 py-1"
                              : "rounded-lg border border-border bg-card px-2.5 py-1 hover:bg-secondary active:opacity-75"
                          }
                        >
                          <Text
                            class={
                              active()
                                ? "text-[11px] font-medium text-primary-foreground"
                                : "text-[11px] font-medium text-foreground"
                            }
                          >
                            {m.label}
                          </Text>
                        </View>
                      );
                    })}
                  </View>
                </View>
                <Text class="text-[10.5px] text-muted-foreground text-right">
                  {PRODUCTION_MODES.find((m) => m.id === props.options().productionMode)?.hint}
                </Text>
              </View>
            </View>

            {/* 3. Optional Per-run Topic Focus */}
            <View class="gap-1.5">
              <View class="flex-row items-center justify-between gap-2">
                <Text class="text-[12px] font-semibold text-foreground">讲解侧重点</Text>
                <Text class="text-[10.5px] text-muted-foreground">
                  可选 · 仅本次生效，留空按原文核心观点自动提炼
                </Text>
              </View>
              <View class="rounded-xl border border-border bg-background px-3 py-2">
                <Input
                  testID="video-setup-topic-input"
                  value={topicDraft()}
                  onChange={(e) => topicDraft.set(e.value)}
                  placeholder="例如：重点讲清底层机制、面向零基础读者、突出三个核心数据…"
                  class="text-[12px] text-foreground"
                />
              </View>
            </View>

            {/* 4. Collapsible Advanced Drawer */}
            <View class="rounded-xl border border-border/80 bg-secondary/15 overflow-hidden">
              <View
                role="button"
                testID="video-setup-advanced-toggle"
                onPress={() => advancedOpen.set(!advancedOpen())}
                style={{ cursor: "pointer" }}
                class="flex-row items-center justify-between px-3 py-2.5 hover:bg-secondary/40 active:opacity-75"
              >
                <View class="flex-row items-center gap-2">
                  <Ico icon={SlidersHorizontal} size={12.5} class="text-muted-foreground" />
                  <Text class="text-[11.5px] font-medium text-foreground">
                    语言、字幕、配音、联网补充与高级参数
                  </Text>
                </View>
                <Ico
                  icon={advancedOpen() ? ChevronUp : ChevronDown}
                  size={13}
                  class="text-muted-foreground"
                />
              </View>

              <If when={advancedOpen()}>
                <View class="gap-3 px-3 pb-3 pt-2 border-t border-border/60">
                  {/* Languages (inline chips so no Popup z-order conflict inside Dialog) */}
                  <View class="gap-1.5">
                    <Text class="text-[11px] text-muted-foreground">主语言</Text>
                    <View class="flex-row flex-wrap gap-1.5">
                      {VIDEO_LANGUAGES.map((lang) => {
                        const active = () => props.options().primaryLang === lang.id;
                        return (
                          <View
                            role="button"
                            testID={`video-setup-primary-${lang.id}`}
                            onPress={() => {
                              const cur = props.options();
                              const next = videoLanguages(
                                lang.id,
                                cur.secondaryLang === lang.id ? cur.primaryLang : cur.secondaryLang
                              );
                              props.onChange(next, { persist: true, immediate: true });
                            }}
                            style={{ cursor: "pointer" }}
                            class={
                              active()
                                ? "rounded-md border border-primary bg-primary px-2 py-0.5"
                                : "rounded-md border border-border bg-card px-2 py-0.5 hover:bg-secondary active:opacity-75"
                            }
                          >
                            <Text
                              class={
                                active()
                                  ? "text-[10.5px] font-medium text-primary-foreground"
                                  : "text-[10.5px] text-foreground"
                              }
                            >
                              {lang.label}
                            </Text>
                          </View>
                        );
                      })}
                    </View>
                    <If when={props.options().primaryLang !== "zh" && props.options().enableTts}>
                      <Text class="text-[10.5px] text-muted-foreground">
                        英语优先用已配置的豆包，其他语言自动匹配 Edge 或系统音色。
                      </Text>
                    </If>
                  </View>

                  {/* Subtitles & Voice */}
                  <View class="flex-row items-center justify-between gap-2 flex-wrap">
                    <View class="flex-row items-center gap-1.5">
                      <Text class="text-[11px] text-muted-foreground mr-1">字幕</Text>
                      {CAPTION_OPTIONS.map((cap) => {
                        const active = () => {
                          const o = props.options();
                          const cur = !o.showSubtitles
                            ? "off"
                            : o.bilingualSubtitles
                              ? "both"
                              : "single";
                          return cur === cap.id;
                        };
                        return (
                          <View
                            role="button"
                            onPress={() =>
                              props.onChange(
                                {
                                  showSubtitles: cap.id !== "off",
                                  bilingualSubtitles: cap.id === "both",
                                },
                                { persist: true, immediate: true }
                              )
                            }
                            style={{ cursor: "pointer" }}
                            class={
                              active()
                                ? "rounded-md border border-primary bg-primary px-2 py-0.5"
                                : "rounded-md border border-border bg-card px-2 py-0.5 hover:bg-secondary active:opacity-75"
                            }
                          >
                            <Text
                              class={
                                active()
                                  ? "text-[10.5px] font-medium text-primary-foreground"
                                  : "text-[10.5px] text-foreground"
                              }
                            >
                              {cap.label}
                            </Text>
                          </View>
                        );
                      })}
                    </View>

                    <SipButton
                      size="xs"
                      variant={props.options().enableTts ? "primary" : "secondary"}
                      label={() => (props.options().enableTts ? "配音已开" : "仅画面")}
                      onPress={() =>
                        props.onChange(
                          { enableTts: !props.options().enableTts },
                          { persist: true, immediate: true }
                        )
                      }
                    />
                  </View>

                  <If when={props.options().showSubtitles && props.options().bilingualSubtitles}>
                    <View class="gap-1.5">
                      <Text class="text-[11px] text-muted-foreground">副字幕语言</Text>
                      <View class="flex-row flex-wrap gap-1.5">
                        {VIDEO_LANGUAGES.filter(
                          (l) => l.id !== props.options().primaryLang
                        ).map((lang) => {
                          const active = () => props.options().secondaryLang === lang.id;
                          return (
                            <View
                              role="button"
                              testID={`video-setup-secondary-${lang.id}`}
                              onPress={() =>
                                props.onChange(
                                  videoLanguages(props.options().primaryLang, lang.id),
                                  { persist: true, immediate: true }
                                )
                              }
                              style={{ cursor: "pointer" }}
                              class={
                                active()
                                  ? "rounded-md border border-primary bg-primary px-2 py-0.5"
                                  : "rounded-md border border-border bg-card px-2 py-0.5 hover:bg-secondary active:opacity-75"
                              }
                            >
                              <Text
                                class={
                                  active()
                                    ? "text-[10.5px] font-medium text-primary-foreground"
                                    : "text-[10.5px] text-foreground"
                                }
                              >
                                {lang.label}
                              </Text>
                            </View>
                          );
                        })}
                      </View>
                    </View>
                  </If>

                  {/* Exploration */}
                  <View class="flex-row items-center gap-1.5">
                    <Text class="text-[11px] text-muted-foreground mr-1">创作自由度</Text>
                    {EXPLORATION_MODES.map((ex) => {
                      const active = () => props.options().exploration === ex.id;
                      return (
                        <View
                          role="button"
                          onPress={() =>
                            props.onChange(
                              { exploration: ex.id },
                              { persist: true, immediate: true }
                            )
                          }
                          style={{ cursor: "pointer" }}
                          class={
                            active()
                              ? "rounded-md border border-primary bg-primary px-2 py-0.5"
                              : "rounded-md border border-border bg-card px-2 py-0.5 hover:bg-secondary active:opacity-75"
                          }
                        >
                          <Text
                            class={
                              active()
                                ? "text-[10.5px] font-medium text-primary-foreground"
                                : "text-[10.5px] text-foreground"
                            }
                          >
                            {ex.label}
                          </Text>
                        </View>
                      );
                    })}
                  </View>

                  {/* Quality / FPS / KeyArt / VLM Critique */}
                  <If when={!isPreview()}>
                    <View class="flex-row items-center justify-between gap-2 flex-wrap">
                      <View class="flex-row items-center gap-1.5">
                        <Text class="text-[11px] text-muted-foreground mr-1">清晰度</Text>
                        {(["1080p", "720p"] as VideoQuality[]).map((q) => {
                          const active = () => props.options().quality === q;
                          return (
                            <View
                              role="button"
                              onPress={() =>
                                props.onChange(
                                  { quality: q },
                                  { persist: true, immediate: true }
                                )
                              }
                              style={{ cursor: "pointer" }}
                              class={
                                active()
                                  ? "rounded-md border border-primary bg-primary px-2 py-0.5"
                                  : "rounded-md border border-border bg-card px-2 py-0.5 hover:bg-secondary active:opacity-75"
                              }
                            >
                              <Text
                                class={
                                  active()
                                    ? "text-[10.5px] font-medium text-primary-foreground"
                                    : "text-[10.5px] text-foreground"
                                }
                              >
                                {q}
                              </Text>
                            </View>
                          );
                        })}
                      </View>
                      <View class="flex-row items-center gap-1.5">
                        <Text class="text-[11px] text-muted-foreground mr-1">帧率</Text>
                        {([24, 30] as const).map((f) => {
                          const active = () => props.options().fps === f;
                          return (
                            <View
                              role="button"
                              onPress={() =>
                                props.onChange(
                                  { fps: f },
                                  { persist: true, immediate: true }
                                )
                              }
                              style={{ cursor: "pointer" }}
                              class={
                                active()
                                  ? "rounded-md border border-primary bg-primary px-2 py-0.5"
                                  : "rounded-md border border-border bg-card px-2 py-0.5 hover:bg-secondary active:opacity-75"
                              }
                            >
                              <Text
                                class={
                                  active()
                                    ? "text-[10.5px] font-medium text-primary-foreground"
                                    : "text-[10.5px] text-foreground"
                                }
                              >
                                {f} fps
                              </Text>
                            </View>
                          );
                        })}
                      </View>
                    </View>

                    <View class="flex-row items-center gap-2 flex-wrap">
                      <SipButton
                        size="xs"
                        variant={props.options().enableKeyArt ? "primary" : "secondary"}
                        label={() =>
                          props.options().enableKeyArt ? "生成插画已开" : "不生成插画"
                        }
                        onPress={() =>
                          props.onChange(
                            { enableKeyArt: !props.options().enableKeyArt },
                            { persist: true, immediate: true }
                          )
                        }
                      />
                      <SipButton
                        size="xs"
                        variant={props.options().enableVlmCritique ? "primary" : "secondary"}
                        label={() =>
                          props.options().enableVlmCritique ? "视觉审稿已开" : "不做视觉审稿"
                        }
                        onPress={() =>
                          props.onChange(
                            { enableVlmCritique: !props.options().enableVlmCritique },
                            { persist: true, immediate: true }
                          )
                        }
                      />
                      <Text class="text-[10.5px] text-muted-foreground">
                        插画与视觉审稿会增加耗时
                      </Text>
                    </View>
                  </If>

                  {/* Per-run Research Authorization (never persisted) */}
                  <View class="rounded-lg border border-border/70 bg-card p-2.5 gap-2">
                    <View class="flex-row items-center justify-between gap-2">
                      <Text class="text-[11px] font-medium text-foreground">
                        资料补充
                      </Text>
                      <Text class="text-[10px] text-muted-foreground">
                        仅本次生效，不记住
                      </Text>
                    </View>
                    <View class="flex-row items-center gap-1.5">
                      {RESEARCH_OPTIONS.map((r) => {
                        const active = () => researchMode() === r.id;
                        return (
                          <View
                            role="button"
                            testID={`video-setup-research-${r.id}`}
                            onPress={() => {
                              researchMode.set(r.id);
                              if (r.id === "off") researchQuery.set("");
                            }}
                            style={{ cursor: "pointer" }}
                            class={
                              active()
                                ? "rounded-md border border-primary bg-primary px-2.5 py-1"
                                : "rounded-md border border-border bg-background px-2.5 py-1 hover:bg-secondary active:opacity-75"
                            }
                          >
                            <Text
                              class={
                                active()
                                  ? "text-[10.5px] font-medium text-primary-foreground"
                                  : "text-[10.5px] text-foreground"
                              }
                            >
                              {r.label}
                            </Text>
                          </View>
                        );
                      })}
                    </View>
                    <If when={researchMode() !== "off"}>
                      <View class="gap-1.5">
                        <View class="flex-row items-center gap-2">
                          <View class="flex-1 min-w-0 rounded-md border border-border bg-background px-2.5 py-1.5">
                            <Input
                              testID="video-setup-query-input"
                              value={researchQuery()}
                              onChange={(e) => researchQuery.set(e.value)}
                              placeholder="公开搜索关键词（必填）"
                              class="text-[11.5px] text-foreground"
                            />
                          </View>
                          <If
                            when={
                              !researchQuery().trim() &&
                              Boolean(props.suggestedQuery?.()?.trim())
                            }
                          >
                            <SipButton
                              size="xs"
                              variant="secondary"
                              label="填入主题"
                              onPress={() => {
                                const hint = props.suggestedQuery?.()?.trim();
                                if (hint) researchQuery.set(hint);
                              }}
                            />
                          </If>
                        </View>
                        <Text class="text-[10.5px] text-muted-foreground">
                          搜索服务仅接收本次关键词，请勿填写隐私。
                        </Text>
                      </View>
                    </If>
                    <If when={researchMode() === "off"}>
                      <Text class="text-[10.5px] text-muted-foreground">
                        已选模型读取{props.sourceLabel()}，不额外联网搜索。
                      </Text>
                    </If>
                  </View>

                  {/* Per-run Source Images Authorization (never persisted) */}
                  <View
                    role="button"
                    testID="video-setup-authorize-images"
                    onPress={() => useSourceImages.set(!useSourceImages())}
                    style={{ cursor: "pointer" }}
                    class="flex-row items-center justify-between gap-2 rounded-lg border border-border/70 bg-card px-2.5 py-2 hover:bg-secondary/40 active:opacity-75"
                  >
                    <View class="flex-row items-center gap-2 flex-1 min-w-0">
                      <View
                        class={
                          useSourceImages()
                            ? "w-4 h-4 items-center justify-center rounded border border-primary bg-primary"
                            : "w-4 h-4 rounded border border-border bg-background"
                        }
                      >
                        <If when={useSourceImages()}>
                          <Ico icon={Check} size={11} class="text-primary-foreground" />
                        </If>
                      </View>
                      <Text class="text-[11px] text-foreground line-clamp-1">
                        本次使用原文配图，我确认有权使用
                      </Text>
                    </View>
                    <Text class="text-[10px] text-muted-foreground">仅本次生效</Text>
                  </View>
                </View>
              </If>
            </View>
          </View>
        </Scroll>
      </If>
    </SipDialog>
  );
}
