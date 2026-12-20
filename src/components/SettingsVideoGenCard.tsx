/**
 * [INPUT]: VideoChoices 选择制作方式、创作自由度和主副语言。SIP_ACCENT from "../utils/tokens", nsh primitives, Input from "nsh/base", sipApi, appStore (unifiedSettings, notify), videoArtifacts presets, Icons, SipButton
 * [OUTPUT]: 配置制作模式、模型、画幅、时长、配音和字幕。保存与伴读栏共用的风格提示。
 * [POS]: Mounted inside SettingsAiPanel and SettingsAiScenarios right below SettingsImageGenCard
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, effect, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { sipApi } from "../api/client";
import { notify, unifiedSettings } from "../store/appStore";
import { SIP_ACCENT } from "../utils/tokens";
import {
  DEFAULT_PRODUCTION_MODE,
  EXPLORATION_MODES,
  PRODUCTION_MODES,
  readVideoDefaultsFromSettings,
  type Exploration,
  type ProductionMode,
  type VideoLanguage,
  VIDEO_ASPECT_RATIOS,
  VIDEO_DURATION_PRESETS,
  type VideoAspectRatio,
  type VideoQuality,
} from "../utils/videoArtifacts";
import { Clapperboard, Ico, Volume2 } from "./Icons";
import { SipButton } from "./SipButton";
import { VideoChoice, VideoLanguages, VideoStylePicker } from "./VideoChoices";

export function SettingsVideoGenCard() {
  const sub = computed(() => (unifiedSettings()?.subcast ?? {}) as Record<string, unknown>);
  const providers = computed(() => {
    const raw = (sub().providers ?? {}) as Record<string, Record<string, unknown>>;
    return Object.entries(raw)
      .filter(([, cfg]) => cfg && typeof cfg === "object")
      .map(([id, cfg]) => ({
        id,
        name: typeof cfg.name === "string" && cfg.name.trim() ? cfg.name.trim() : id,
        model: typeof cfg.model === "string" ? cfg.model.trim() : "",
        protocol: typeof cfg.protocol === "string" ? cfg.protocol : "",
      }));
  });

  const videoProvider = signal("");
  const videoModel = signal("");
  const aspectRatio = signal<VideoAspectRatio>("9:16");
  const quality = signal<VideoQuality>("1080p");
  const productionMode = signal<ProductionMode>(DEFAULT_PRODUCTION_MODE);
  const exploration = signal<Exploration>("auto");
  const fps = signal<24 | 30>(24);
  const durationSec = signal(0);
  const enableTts = signal(true);
  const showSubtitles = signal(true);
  const bilingualSubtitles = signal(true);
  const primaryLang = signal<VideoLanguage>("zh");
  const secondaryLang = signal<VideoLanguage>("en");
  const creativeStyle = signal("auto");
  const enableKeyArt = signal(true);
  const enableVlmCritique = signal(true);

  const saving = signal(false);
  const savedDone = signal(false);

  let hydrated = false;
  effect(() => {
    const s = sub();
    if (hydrated || !unifiedSettings()) return;
    hydrated = true;
    const defaults = readVideoDefaultsFromSettings(s);
    videoProvider.set(defaults.providerId ?? "");
    videoModel.set(defaults.model ?? "");
    aspectRatio.set(defaults.aspectRatio);
    quality.set(defaults.quality);
    productionMode.set(defaults.productionMode);
    exploration.set(defaults.exploration);
    fps.set(defaults.fps);
    durationSec.set(defaults.durationSec);
    enableTts.set(defaults.enableTts);
    showSubtitles.set(defaults.showSubtitles);
    bilingualSubtitles.set(defaults.bilingualSubtitles);
    primaryLang.set(defaults.primaryLang);
    secondaryLang.set(defaults.secondaryLang);
    creativeStyle.set(defaults.creativeHint);
    enableKeyArt.set(defaults.enableKeyArt ?? true);
    enableVlmCritique.set(defaults.enableVlmCritique ?? true);
  });

  const activeTtsSummary = computed(() => {
    const s = sub();
    const eng = typeof s.ttsEngine === "string" && s.ttsEngine ? s.ttsEngine : "system";
    const voice = typeof s.ttsVoice === "string" && s.ttsVoice ? s.ttsVoice : "默认音色";
    return `${eng} · ${voice}`;
  });

  async function saveVideoConfig() {
    const u = unifiedSettings();
    if (!u || saving()) return;
    saving.set(true);
    try {
      const patchSub: Record<string, unknown> = {
        ...u.subcast,
        videoProvider: videoProvider().trim(),
        videoModel: videoModel().trim(),
        videoAspectRatio: aspectRatio(),
        videoQuality: quality(),
        videoProductionMode: productionMode(),
        videoExploration: exploration(),
        videoPrimaryLang: primaryLang(),
        videoFps: fps(),
        videoDurationSec: durationSec(),
        videoEnableTts: enableTts(),
        videoShowSubtitles: showSubtitles(),
        videoBilingualSubtitles: bilingualSubtitles(),
        videoSecondaryLang: secondaryLang(),
        videoCreativeStyle: creativeStyle(),
        videoEnableKeyArt: enableKeyArt(),
        videoEnableVlmCritique: enableVlmCritique(),
      };
      const saved = await sipApi.saveSettings({ subcast: patchSub });
      unifiedSettings.set(saved);
      savedDone.set(true);
      setTimeout(() => savedDone.set(false), 2200);
      notify("AI 讲解视频配置已保存");
    } catch (e) {
      notify(`保存视频配置失败：${String(e)}`, "error");
    } finally {
      saving.set(false);
    }
  }

  return (
    <View class="rounded-2xl border border-border bg-card p-5 gap-4">
      <View class="flex-row items-center justify-between gap-2">
        <View class="flex-row items-center gap-2">
          <Ico icon={Clapperboard} size={15} class={SIP_ACCENT.icon} />
          <Text class="text-[14px] font-semibold text-foreground">
            AI 讲解视频生成
          </Text>
        </View>
        <Text class="text-[11px] text-muted-foreground">
          本机输出 MP4 · 联网搜索逐次开启
        </Text>
      </View>

      <View class="flex-row gap-2">
        <VideoChoice label="默认制作" items={PRODUCTION_MODES}
          selected={productionMode} onSelect={(value) => productionMode.set(value)} />
        <VideoChoice label="创作自由度" items={EXPLORATION_MODES}
          selected={exploration} onSelect={(value) => exploration.set(value)} />
      </View>
      <Text class="text-[11px] text-muted-foreground">
        {PRODUCTION_MODES.find((item) => item.id === productionMode())?.hint}
      </Text>

      {/* 模型路由 */}
      <View class="gap-2">
        <Text class="text-[12px] font-medium text-foreground">视频生成模型</Text>
        <View class="flex-row flex-wrap gap-1.5">
          <View
            role="button"
            style={{ cursor: "pointer" }}
            class={
              videoProvider() === ""
                ? "px-2.5 py-1.5 rounded-lg border border-primary/50 bg-primary/10 active:opacity-75"
                : "px-2.5 py-1.5 rounded-lg border border-border/70 bg-secondary/30 hover:bg-secondary/60 active:opacity-75"
            }
            onPress={() => {
              videoProvider.set("");
              videoModel.set("");
            }}
          >
            <Text class="text-[12px] font-medium text-foreground">跟随当前对话模型（默认）</Text>
          </View>
          <Each of={providers()}>
            {(p) => (
              <View
                role="button"
                style={{ cursor: "pointer" }}
                class={
                  videoProvider() === p().id
                    ? "px-2.5 py-1.5 rounded-lg border border-primary/50 bg-primary/10 active:opacity-75"
                    : "px-2.5 py-1.5 rounded-lg border border-border/70 bg-secondary/30 hover:bg-secondary/60 active:opacity-75"
                }
                onPress={() => {
                  videoProvider.set(p().id);
                  if (p().model) videoModel.set(p().model);
                }}
              >
                <Text class="text-[12px] font-medium text-foreground">
                  {p().name}
                  {p().protocol === "cli" ? " · CLI" : ""}
                </Text>
              </View>
            )}
          </Each>
        </View>
        <If when={Boolean(videoProvider())}>
          <View class="flex-row items-center gap-2 mt-1">
            <Text class="text-[11px] text-muted-foreground shrink-0">指定模型（可选）：</Text>
            <View class="flex-1 rounded-lg border border-border bg-background px-2.5 py-1">
              <Input
                value={videoModel()}
                onChange={(e) => videoModel.set(e.value)}
                placeholder="留空使用默认模型"
                class="text-[12px] text-foreground"
              />
            </View>
          </View>
        </If>
      </View>

      {/* 画幅比例 + 时长 + 清晰度帧率 */}
      <View class="gap-3 pt-2 border-t border-border/50">
        <View class="gap-1.5">
          <Text class="text-[12px] font-medium text-foreground">默认画幅比例</Text>
          <View class="flex-row flex-wrap gap-1.5">
            {VIDEO_ASPECT_RATIOS.map((r) => (
              <View
                role="button"
                style={{ cursor: "pointer" }}
                class={
                  aspectRatio() === r.id
                    ? "px-3 py-1.5 rounded-lg border border-primary/50 bg-primary/10 active:opacity-75"
                    : "px-3 py-1.5 rounded-lg border border-border/70 bg-secondary/30 hover:bg-secondary/60 active:opacity-75"
                }
                onPress={() => aspectRatio.set(r.id)}
              >
                <Text class="text-[12px] font-medium text-foreground">{r.label}</Text>
                <Text class="text-[10px] text-muted-foreground">{r.hint}</Text>
              </View>
            ))}
          </View>
        </View>

        <View class="flex-row flex-wrap items-center gap-4">
          <View class="gap-1.5">
            <Text class="text-[12px] font-medium text-foreground">默认时长</Text>
            <View class="flex-row gap-1.5">
              {VIDEO_DURATION_PRESETS.map((d) => (
                <View
                  role="button"
                  style={{ cursor: "pointer" }}
                  class={
                    durationSec() === d.sec
                      ? "px-2.5 py-1 rounded-lg border border-primary/50 bg-primary/10 active:opacity-75"
                      : "px-2.5 py-1 rounded-lg border border-border/70 bg-secondary/30 hover:bg-secondary/60 active:opacity-75"
                  }
                  onPress={() => durationSec.set(d.sec)}
                >
                  <Text class="text-[11px] font-medium text-foreground">{d.label}</Text>
                </View>
              ))}
            </View>
          </View>

          <View class="gap-1.5">
            <Text class="text-[12px] font-medium text-foreground">画质与帧率</Text>
            <View class="flex-row gap-1.5">
              {(["720p", "1080p"] as const).map((q) => (
                <View
                  role="button"
                  style={{ cursor: "pointer" }}
                  class={
                    quality() === q
                      ? "px-2.5 py-1 rounded-lg border border-primary/50 bg-primary/10 active:opacity-75"
                      : "px-2.5 py-1 rounded-lg border border-border/70 bg-secondary/30 hover:bg-secondary/60 active:opacity-75"
                  }
                  onPress={() => quality.set(q)}
                >
                  <Text class="text-[11px] font-medium text-foreground">
                    {q === "720p" ? "720p 极速" : "1080p 超清"}
                  </Text>
                </View>
              ))}
              {([24, 30] as const).map((f) => (
                <View
                  role="button"
                  style={{ cursor: "pointer" }}
                  class={
                    fps() === f
                      ? "px-2.5 py-1 rounded-lg border border-primary/50 bg-primary/10 active:opacity-75"
                      : "px-2.5 py-1 rounded-lg border border-border/70 bg-secondary/30 hover:bg-secondary/60 active:opacity-75"
                  }
                  onPress={() => fps.set(f)}
                >
                  <Text class="text-[11px] font-medium text-foreground">{f}fps</Text>
                </View>
              ))}
            </View>
          </View>
        </View>
      </View>

      {/* 声音与双语字幕 */}
      <View class="gap-2.5 pt-2 border-t border-border/50">
        <View class="flex-row items-center justify-between">
          <View class="flex-row items-center gap-1.5">
            <Ico icon={Volume2} size={13} class={SIP_ACCENT.icon} />
            <Text class="text-[12px] font-medium text-foreground">配音与双语字幕</Text>
          </View>
          <Text class="text-[11px] text-muted-foreground">
            {primaryLang() === "zh" ? `朗读语音 · ${activeTtsSummary()}` : "自动匹配音色"}
          </Text>
        </View>
        <VideoLanguages
          primary={primaryLang} secondary={secondaryLang} above
          bilingual={() => showSubtitles() && bilingualSubtitles()} voice={enableTts}
          onChange={(value) => { primaryLang.set(value.primaryLang); secondaryLang.set(value.secondaryLang); }}
        />
        <View class="flex-row flex-wrap items-center gap-2">
          <View
            role="button"
            style={{ cursor: "pointer" }}
            class={
              enableTts()
                ? "px-3 py-1.5 rounded-lg border border-primary/50 bg-primary/10 active:opacity-75"
                : "px-3 py-1.5 rounded-lg border border-border/70 bg-secondary/30 hover:bg-secondary/60 active:opacity-75"
            }
            onPress={() => enableTts.set(!enableTts())}
          >
            <Text class="text-[12px] font-medium text-foreground">
              {enableTts() ? "✓ 开启配音" : "静音模式"}
            </Text>
          </View>
          <View
            role="button"
            style={{ cursor: "pointer" }}
            class={
              showSubtitles()
                ? "px-3 py-1.5 rounded-lg border border-primary/50 bg-primary/10 active:opacity-75"
                : "px-3 py-1.5 rounded-lg border border-border/70 bg-secondary/30 hover:bg-secondary/60 active:opacity-75"
            }
            onPress={() => showSubtitles.set(!showSubtitles())}
          >
            <Text class="text-[12px] font-medium text-foreground">
              {showSubtitles() ? "✓ 显示字幕" : "隐藏字幕"}
            </Text>
          </View>
          <If when={showSubtitles()}>
            <View
              role="button"
              style={{ cursor: "pointer" }}
              class={
                bilingualSubtitles()
                  ? "px-3 py-1.5 rounded-lg border border-primary/50 bg-primary/10 active:opacity-75"
                  : "px-3 py-1.5 rounded-lg border border-border/70 bg-secondary/30 hover:bg-secondary/60 active:opacity-75"
              }
              onPress={() => bilingualSubtitles.set(!bilingualSubtitles())}
            >
              <Text class="text-[12px] font-medium text-foreground">
                {bilingualSubtitles() ? "✓ 双语字幕" : "仅主语言字幕"}
              </Text>
            </View>
          </If>

          <View
            role="button"
            style={{ cursor: "pointer" }}
            class={
              enableKeyArt()
                ? "px-3 py-1.5 rounded-lg border border-primary/50 bg-primary/10 active:opacity-75"
                : "px-3 py-1.5 rounded-lg border border-border/70 bg-secondary/30 hover:bg-secondary/60 active:opacity-75"
            }
            onPress={() => enableKeyArt.set(!enableKeyArt())}
          >
            <Text class="text-[12px] font-medium text-foreground">
              {enableKeyArt() ? "✓ AI 生成插画" : "不生成插画"}
            </Text>
          </View>
          <View
            role="button"
            style={{ cursor: "pointer" }}
            class={
              enableVlmCritique()
                ? "px-3 py-1.5 rounded-lg border border-primary/50 bg-primary/10 active:opacity-75"
                : "px-3 py-1.5 rounded-lg border border-border/70 bg-secondary/30 hover:bg-secondary/60 active:opacity-75"
            }
            onPress={() => enableVlmCritique.set(!enableVlmCritique())}
          >
            <Text class="text-[12px] font-medium text-foreground">
              {enableVlmCritique() ? "✓ AI 视觉审稿" : "不调用视觉审稿模型"}
            </Text>
          </View>
        </View>
      </View>

      {/* 默认创意策略 */}
      <View class="gap-1.5 pt-2 border-t border-border/50">
        <Text class="text-[12px] font-medium text-foreground">
          默认导演提示
        </Text>
        <VideoStylePicker above selected={creativeStyle} onSelect={(hint) => creativeStyle.set(hint)} />
      </View>

      <View class="flex-row items-center justify-end gap-2 pt-1">
        <SipButton
          label="保存视频配置"
          loadingLabel="保存中…"
          doneLabel="✓ 已保存视频配置"
          variant="primary"
          size="sm"
          loading={() => saving()}
          done={() => savedDone()}
          onPress={() => void saveVideoConfig()}
        />
      </View>
    </View>
  );
}
