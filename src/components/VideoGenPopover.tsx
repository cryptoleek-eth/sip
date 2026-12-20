/**
 * [INPUT]: VideoChoices 选择或改写风格。videoArtifacts 提供制作选项。原生播放器读取本地首镜。
 * [OUTPUT]: 导出视频配置、进度和重试面板。联网授权和检索词随本次弹层销毁。
 * [POS]: Shared frontend quick-config popover and progress bar mounted above AI chat composers in ArticleReader, MediaCompanionPanel, and BookReaderInspector
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, Scroll, signal, Text, Video, View } from "nsh";
import { Input } from "nsh/base";
import { SIP_ACCENT } from "../utils/tokens";
import {
  VIDEO_ASPECT_RATIOS,
  PRODUCTION_MODES,
  EXPLORATION_MODES,
  type VideoAction,
  type ResearchMode,
  VIDEO_DURATION_PRESETS,
  type VideoGenOptions,
} from "../utils/videoArtifacts";
import { Check, Clapperboard, Ico, Play, X } from "./Icons";
import { VideoChoice, VideoLanguages, VideoStylePicker } from "./VideoChoices";
import { SipButton } from "./SipButton";

export interface VideoGenPopoverProps {
  options: () => VideoGenOptions;
  onChange: (patch: Partial<VideoGenOptions>) => void;
  onGenerate: (action: VideoAction) => void;
  registerSubmit?: (submit: () => void) => () => void;
  onClose: () => void;
  busy?: () => boolean;
  sourceLabel?: () => string;
  suggestedQuery?: () => string;
}

const RESEARCH = [
  { id: "off", label: "仅原文" },
  { id: "auto", label: "联网补充" },
  { id: "deep", label: "深度研究" },
] as const;
const CAPTIONS = [
  { id: "off", label: "关闭" },
  { id: "single", label: "单语" },
  { id: "both", label: "双语" },
] as const;
const DURATIONS = VIDEO_DURATION_PRESETS.map((d) => ({ id: String(d.sec), label: d.label }));

export function VideoGenPopover(props: VideoGenPopoverProps) {
  const opts = props.options;
  const mode = signal<ResearchMode>("off");
  const query = signal("");
  const useSourceImages = signal(false);
  const advanced = signal(false);
  const missingQuery = () => mode() !== "off" && !query().trim();
  const preview = () => opts().productionMode === "preview";
  function submit() {
    if (missingQuery()) advanced.set(false);
    if (missingQuery() || props.busy?.()) return;
    props.onGenerate({ mode: "create", researchMode: mode(), researchQuery: query().trim(), useSourceImages: useSourceImages() });
  }
  if (props.registerSubmit) cleanup(props.registerSubmit(submit));
  return (
    <View class="mx-3 mb-1 rounded-xl border border-border bg-card p-3 gap-2 shadow-sm">
      <View class="flex-row items-center gap-2">
        <Ico icon={Clapperboard} size={13} class={SIP_ACCENT.icon} />
        <Text class="flex-1 text-[12px] font-semibold text-foreground">讲解视频</Text>
        <SipButton
          size="xs" variant="ghost" label={() => advanced() ? "返回创作" : "配音与画面"}
          onPress={() => advanced.set(!advanced())}
        />
        <View
          role="button" accessibilityLabel="关闭视频配置"
          style={{ cursor: "pointer" }} class="p-1 rounded-md hover:bg-secondary/70 active:opacity-75"
          onPress={() => props.onClose()}
        >
          <Ico icon={X} size={13} class="text-muted-foreground" />
        </View>
      </View>
      <Scroll style={{ height: advanced() || (opts().primaryLang !== "zh" && opts().enableTts) ? 212 : 172 }}>
        <If when={!advanced()}>
          <View class="gap-2">
            <View class="flex-row gap-2">
              <VideoChoice label="制作" testID="video-mode" items={PRODUCTION_MODES} above
                selected={() => opts().productionMode} onSelect={(productionMode) => props.onChange({ productionMode })} />
              <VideoChoice label="创意" items={EXPLORATION_MODES} above
                selected={() => opts().exploration} onSelect={(exploration) => props.onChange({ exploration })} />
            </View>
            <Text class="text-[11px] text-muted-foreground">
              {PRODUCTION_MODES.find((item) => item.id === opts().productionMode)?.hint}
            </Text>
            <View class="flex-row gap-2">
              <VideoChoice label="画幅" items={VIDEO_ASPECT_RATIOS} above
                selected={() => opts().aspectRatio} onSelect={(aspectRatio) => props.onChange({ aspectRatio })} />
              <VideoChoice label="时长" items={DURATIONS} above
                selected={() => String(opts().durationSec)} onSelect={(value) => props.onChange({ durationSec: Number(value) })} />
            </View>
            <VideoLanguages
              primary={() => opts().primaryLang} secondary={() => opts().secondaryLang} above
              bilingual={() => opts().showSubtitles && opts().bilingualSubtitles}
              voice={() => opts().enableTts} onChange={props.onChange}
            />
            <View class="flex-row gap-2">
              <VideoChoice label="资料" testID="video-research" items={RESEARCH} above selected={mode}
                onSelect={(value) => { mode.set(value); if (value === "off") query.set(""); }} />
              <If when={mode() !== "off"}>
                <View class="flex-1 min-w-0 flex-row items-center gap-1">
                  <View class="flex-1 min-w-0 rounded-md border border-border bg-background px-2 justify-center">
                    <Input testID="video-query" value={query()} placeholder="公开关键词（必填）"
                      onChange={(e) => query.set(e.value)}
                      class="text-[11px] text-foreground" />
                  </View>
                  <If when={!query().trim() && Boolean(props.suggestedQuery?.()?.trim())}>
                    <SipButton size="xs" variant="secondary" label="填入主题"
                      onPress={() => {
                        const hint = props.suggestedQuery?.()?.trim();
                        if (hint) query.set(hint);
                      }} />
                  </If>
                </View>
              </If>
            </View>
          </View>
        </If>
        <If when={advanced()}>
          <View class="gap-2">
            <View class="flex-row items-center gap-2">
              <VideoChoice label="字幕" items={CAPTIONS} above
                selected={() => !opts().showSubtitles ? "off" : opts().bilingualSubtitles ? "both" : "single"}
                onSelect={(value) => props.onChange({ showSubtitles: value !== "off", bilingualSubtitles: value === "both" })} />
              <SipButton size="xs" variant="secondary"
                label={() => opts().enableTts ? "配音已开" : "仅画面"}
                onPress={() => props.onChange({ enableTts: !opts().enableTts })} />
            </View>
            <VideoStylePicker above selected={() => opts().creativeHint}
              onSelect={(creativeHint) => props.onChange({ creativeHint })} />
            <View role="button" class="flex-row items-center gap-2 py-1 rounded-md hover:bg-secondary/50 active:opacity-75"
              testID="video-authorize-images" style={{ cursor: "pointer" }}
              onPress={() => useSourceImages.set(!useSourceImages())}>
              <View class={useSourceImages() ? "w-4 h-4 items-center justify-center rounded border border-primary bg-primary" :
                "w-4 h-4 rounded border border-border bg-background"}>
                <If when={useSourceImages()}>
                  <Ico icon={Check} size={12} class="text-primary-foreground" />
                </If>
              </View>
              <Text class="flex-1 text-[11px] text-foreground">本次使用原文配图，我确认有权使用</Text>
            </View>
            <If when={!preview()}>
              <View class="flex-row items-center gap-2">
                <VideoChoice label="清晰度" items={[{ id: "1080p", label: "1080p" }, { id: "720p", label: "720p" }]} above
                  selected={() => opts().quality} onSelect={(value) => props.onChange({ quality: value === "720p" ? "720p" : "1080p" })} />
                <VideoChoice label="帧率" items={[{ id: "24", label: "24 fps" }, { id: "30", label: "30 fps" }]} above
                  selected={() => String(opts().fps)} onSelect={(value) => props.onChange({ fps: value === "30" ? 30 : 24 })} />
              </View>
              <View class="flex-row flex-wrap items-center gap-2">
                <SipButton size="xs" variant="secondary"
                  label={() => opts().enableKeyArt ? "生成插画已开" : "不生成插画"}
                  onPress={() => props.onChange({ enableKeyArt: !opts().enableKeyArt })} />
                <SipButton size="xs" variant="secondary"
                  label={() => opts().enableVlmCritique ? "视觉审稿已开" : "不做视觉审稿"}
                  onPress={() => props.onChange({ enableVlmCritique: !opts().enableVlmCritique })} />
              </View>
              <Text class="text-[11px] text-muted-foreground">插画与视觉审稿会增加耗时，并调用已配置的模型。</Text>
            </If>
          </View>
        </If>
      </Scroll>
      <If when={!advanced() || mode() !== "off"}>
        <Text class="text-[11px] text-muted-foreground">
          {mode() === "off"
            ? `已选模型读取${props.sourceLabel?.() || "原文"}，不额外联网搜索。`
            : "搜索服务仅接收本次关键词，请勿填写隐私。"}
        </Text>
      </If>
      <View class="flex-row items-center justify-between gap-2">
        <Text class="flex-1 min-w-0 text-[11px] text-muted-foreground line-clamp-1">
          {missingQuery() ? "请填写公开关键词" : [preview() ? "预览" : opts().quality,
            opts().enableTts ? "配音" : "静音", RESEARCH.find((r) => r.id === mode())?.label].join(" · ")}
        </Text>
        <SipButton label={() => preview() ? "生成预览" : "开始生成"} loadingLabel="生成中…"
          testID="video-submit" icon={Play} variant="primary" size="xs"
          disabled={missingQuery} loading={() => Boolean(props.busy?.())} onPress={submit} />
      </View>
    </View>
  );
}

export interface VideoGenProgressBarProps {
  message: () => string;
  progress: () => number;
  previewPath: () => string;
  onCancel: () => void;
}

export function VideoGenProgressBar(props: VideoGenProgressBarProps) {
  const previewing = signal(false);
  const previewUrl = () => props.previewPath().startsWith("file://") ? props.previewPath() : "file://" + props.previewPath();
  const pct = () => Math.max(4, Math.min(100, Math.round(props.progress() * 100)));
  return (
    <View class="rounded-xl border border-primary/30 bg-primary/5 px-3 py-2.5 gap-2 my-1">
      <View class="flex-row items-center justify-between gap-2">
        <View class="flex-row items-center gap-1.5 min-w-0 flex-1 overflow-hidden">
          <Ico icon={Clapperboard} size={13} class={SIP_ACCENT.icon} />
          <Text class="flex-1 min-w-0 text-[12px] font-medium text-foreground line-clamp-1">
            {props.message() || "正在生成讲解视频…"}
          </Text>
        </View>
        <View class="flex-row items-center gap-2" style={{ flexShrink: 0 }}>
          <Text class="text-[11px] font-medium text-muted-foreground">{`${pct()}%`}</Text>
          <View
            role="button"
            style={{ cursor: "pointer" }}
            class="px-2 py-0.5 rounded-md bg-secondary/70 hover:bg-secondary active:opacity-75"
            onPress={() => props.onCancel()}
          >
            <Text class="text-[11px] text-foreground">取消</Text>
          </View>
        </View>
      </View>
      <View class="w-full h-1.5 rounded-full bg-secondary/70 overflow-hidden">
        <View
          class="h-full rounded-full"
          style={{
            width: `${pct()}%`,
            backgroundColor: SIP_ACCENT.mark,
          }}
        />
      </View>
      <View class="flex-row items-center gap-1">
        <Text class="flex-1 min-w-0 text-[11px] text-muted-foreground">成片会保存在本对话。</Text>
        <If when={Boolean(props.previewPath())}>
          <SipButton label={() => previewing() ? "收起预览" : "预览首镜"} icon={Play} size="xs"
            variant="secondary" onPress={() => previewing.set(!previewing())} />
        </If>
      </View>
      <If when={previewing() && Boolean(props.previewPath())}>
        <Video src={previewUrl()} controls={true} paused={false} class="w-full" style={{ height: 172 }} />
      </If>
    </View>
  );
}

export function VideoGenErrorCard(props: {
  message: () => string;
  onRetry: () => void;
  onDismiss: () => void;
}) {
  return (
    <View class="rounded-xl border border-red-300/60 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/35 px-3 py-2.5 gap-2 my-1">
      <View class="flex-row items-center justify-between gap-2">
        <Text class="flex-1 min-w-0 text-[11.5px] leading-[17px] text-red-700 dark:text-red-300">
          {props.message()}
        </Text>
        <View class="flex-row items-center gap-1.5" style={{ flexShrink: 0 }}>
          <View
            role="button"
            style={{ cursor: "pointer" }}
            onPress={() => props.onRetry()}
            class="px-2.5 py-1 rounded-md bg-primary hover:opacity-90 active:opacity-75"
          >
            <Text class="text-[11px] font-medium text-primary-foreground">重试</Text>
          </View>
          <View
            role="button"
            style={{ cursor: "pointer" }}
            onPress={() => props.onDismiss()}
            class="px-2 py-1 rounded-md bg-secondary/80 hover:bg-secondary active:opacity-75"
          >
            <Text class="text-[11px] text-foreground">关闭</Text>
          </View>
        </View>
      </View>
    </View>
  );
}
