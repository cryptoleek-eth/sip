/**
 * [INPUT]: depends on nsh primitives (cleanup, computed, Scroll, signal, Text, View), Input from "nsh/base", sipApi, appStore, ttsCatalog, ttsController, Icons, SipSpinner, SipTooltip
 * [OUTPUT]: Windows and macOS voice selection; exports TtsVoicePopover searchable voice picker with engine tabs, recent 8 voice combinations (credential-free, clearable), macOS native voice loading, lossless audition, and global settings persistence
 * [POS]: Reusable voice picker popup anchored to TtsTransportBar across BookReaderWorkspace, ArticleReader, and DeepReader
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, computed, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { notify, openSettingsPage, unifiedSettings } from "../store/appStore";
import {
  engineDisplayName, SYSTEM_ENGINE, systemVoices, loadingVoices,
  loadSystemVoices, systemVoiceOptions, ttsPreviewTextForVoice,
  formatTtsVoiceLabel,
  getRecentTtsChoices,
  persistRecentTtsChoices,
  persistTtsProfile,
  resolveActiveTtsProfile,
  TTS_VOICE_CATALOG,
  ttsChoiceKey,
  type TtsProfile,
  type TtsRecentChoice,
  type TtsVoiceOption,
} from "../utils/ttsCatalog";
import { sipTts } from "../utils/ttsController";
import { SIP_ACCENT } from "../utils/tokens";
import { Check, History, Ico, Search, Settings, Square, Trash2, Volume2, X } from "./Icons";
import { SipSpinner } from "./SipArt";
import { SipTooltip } from "./SipTooltip";

const ENGINE_ORDER = [
  "edge",
  SYSTEM_ENGINE,
  "local",
  "doubao",
  "qwen",
  "openai",
  "deepseek",
  "mimo",
  "siliconflow",
  "minimax",
  "elevenlabs",
  "custom",
] as const;

function buildProfileFor(engine: string, voice: string, extra?: Partial<TtsRecentChoice>): TtsProfile {
  const u = unifiedSettings();
  const sub = (u?.subcast ?? {}) as Record<string, unknown>;
  const services = (sub.ttsServices as Record<string, Record<string, unknown>> | undefined) ?? {};
  const svc = services[engine] ?? {};
  const preset = u?.ttsPresets?.find((p) => p.id === engine);
  return {
    engine,
    voice,
    protocol: (typeof svc.protocol === "string" && svc.protocol) || preset?.protocol,
    model: extra?.model || (typeof svc.model === "string" && svc.model) || preset?.model,
    baseUrl: extra?.baseUrl || (typeof svc.baseUrl === "string" && svc.baseUrl) || preset?.baseUrl,
    resource: extra?.resource || (typeof svc.resource === "string" && svc.resource) || preset?.resource || undefined,
  };
}

export function TtsVoicePopover(props: {
  close: () => void;
  onSelectProfile?: (profile: TtsProfile) => void;
}) {
  const activeProfile = computed(() => sipTts.profile() || resolveActiveTtsProfile());
  const browseEngine = signal<string>(activeProfile().engine || "edge");
  const query = signal("");
  if (browseEngine() === SYSTEM_ENGINE) loadSystemVoices();

  cleanup(() => {
    sipTts.stopPreview();
  });

  const recentList = computed<TtsRecentChoice[]>(() => getRecentTtsChoices());

  const engineOptions = computed(() => {
    const presets = unifiedSettings()?.ttsPresets ?? [];
    const presetMap = new Map(presets.map((p) => [p.id, p]));
    return ENGINE_ORDER.map((id) => {
      const preset = presetMap.get(id);
      return {
        id,
        label: engineDisplayName(id),
        needsKey: preset?.needsKey ?? false,
        hasKey: preset?.hasKey ?? true,
      };
    });
  });

  const voicesForEngine = computed<TtsVoiceOption[]>(() => {
    const eng = browseEngine();
    if (eng === SYSTEM_ENGINE) return systemVoiceOptions();
    const cat = TTS_VOICE_CATALOG[eng];
    const base = cat ? [...cat.voices] : [];
    const preset = unifiedSettings()?.ttsPresets?.find((p) => p.id === eng);
    if (preset?.voice && !base.some((v) => v.id === preset.voice)) {
      base.unshift({ id: preset.voice, label: `默认音色（${preset.voice}）` });
    }
    const cur = activeProfile();
    if (cur.engine === eng && cur.voice && !base.some((v) => v.id === cur.voice)) {
      base.unshift({ id: cur.voice, label: `${cur.voice}（当前）` });
    }
    return base;
  });

  const filteredVoices = computed<TtsVoiceOption[]>(() => {
    const q = query().trim().toLocaleLowerCase();
    const list = voicesForEngine();
    if (!q) return list;
    return list.filter(
      (v) => v.label.toLocaleLowerCase().includes(q) || v.id.toLocaleLowerCase().includes(q)
    );
  });

  function switchEngine(eng: string) {
    browseEngine.set(eng);
    if (eng === SYSTEM_ENGINE) loadSystemVoices();
  }

  async function selectVoice(profile: TtsProfile) {
    sipTts.stopPreview();
    sipTts.applyProfile(profile);
    props.onSelectProfile?.(profile);
    try {
      await persistTtsProfile(profile);
    } catch (e) {
      notify(`保存音色失败：${String(e)}`, "error");
    }
    props.close();
  }

  function audition(profile: TtsProfile) {
    sipTts.startPreview(profile, ttsPreviewTextForVoice(profile.engine, profile.voice));
  }

  async function clearRecent() {
    try {
      await persistRecentTtsChoices([]);
    } catch (e) {
      notify(`清空历史失败：${String(e)}`, "error");
    }
  }

  return (
    <View class="w-[348px] max-h-[480px] rounded-2xl border border-border bg-card shadow-2xl overflow-hidden flex-col">
      {/* Header */}
      <View class="px-3.5 pt-3 pb-2 border-b border-border gap-2">
        <View class="flex-row items-center justify-between">
          <Text class="text-[13px] font-semibold text-foreground">朗读音色（试听不中断原进度）</Text>
          <View
            onPress={() => {
              sipTts.stopPreview();
              props.close();
            }}
            role="button"
            style={{ cursor: "pointer" }}
            class="w-6 h-6 rounded-md items-center justify-center hover:bg-accent active:opacity-75"
          >
            <Ico icon={X} size={13} class="text-muted-foreground" />
          </View>
        </View>

        {/* Search Input */}
        <View class="flex-row items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 h-8">
          <Ico icon={Search} size={13} class="text-muted-foreground" />
          <Input
            value={query()}
            onChange={(e) => query.set(e.value)}
            placeholder="搜索音色名称或 ID…"
            class="flex-1 text-[12px] text-foreground bg-transparent"
          />
          <If when={query().length > 0}>
            <View
              onPress={() => query.set("")}
              role="button"
              style={{ cursor: "pointer" }}
              class="w-5 h-5 rounded items-center justify-center hover:bg-accent"
            >
              <Ico icon={X} size={11} class="text-muted-foreground" />
            </View>
          </If>
        </View>

        {/* Engine Switcher Chips */}
        <View class="flex-row flex-wrap gap-1">
          <Each of={engineOptions()}>
            {(eng) => {
              const selected = () => browseEngine() === eng().id;
              return (
                <View
                  onPress={() => switchEngine(eng().id)}
                  role="button"
                  style={{ cursor: "pointer" }}
                  class={
                    selected()
                      ? "rounded-md px-2 py-1 bg-sip-dot/15"
                      : "rounded-md px-2 py-1 hover:bg-accent active:opacity-75"
                  }
                >
                  <Text
                    class={
                      selected()
                        ? `text-[11px] font-semibold ${SIP_ACCENT.text}`
                        : "text-[11px] text-muted-foreground"
                    }
                  >
                    {eng().label}
                  </Text>
                </View>
              );
            }}
          </Each>
        </View>
      </View>

      {/* Scrollable Body: Recent + Filtered Voices */}
      <Scroll class="flex-1" contentStyle={{ padding: 12, gap: 10 }}>
        {/* Recent Used Section (hidden while searching) */}
        <If when={recentList().length > 0 && !query().trim()}>
          <View class="gap-1.5">
            <View class="flex-row items-center justify-between px-0.5">
              <View class="flex-row items-center gap-1">
                <Ico icon={History} size={11.5} class="text-muted-foreground" />
                <Text class="text-[11px] font-medium text-muted-foreground">最近使用</Text>
              </View>
              <View
                onPress={() => void clearRecent()}
                role="button"
                tooltip={<SipTooltip label="清空最近使用" />}
                style={{ cursor: "pointer" }}
                class="flex-row items-center gap-1 rounded px-1.5 py-0.5 hover:bg-accent active:opacity-75"
              >
                <Ico icon={Trash2} size={11} class="text-muted-foreground" />
                <Text class="text-[10.5px] text-muted-foreground">清空</Text>
              </View>
            </View>
            <View class="gap-1">
              <Each of={recentList()}>
                {(entry) => {
                  const prof = () =>
                    buildProfileFor(entry().engine, entry().voice, entry());
                  const isActive = () =>
                    ttsChoiceKey(activeProfile()) === ttsChoiceKey(entry());
                  const previewKey = () => `${entry().engine}:${entry().voice}`;
                  const isPreviewing = () => sipTts.previewingVoice() === previewKey();
                  return (
                    <View
                      class={
                        isActive()
                          ? "flex-row items-center justify-between gap-2 rounded-lg bg-sip-dot/12 px-2.5 h-9"
                          : "flex-row items-center justify-between gap-2 rounded-lg bg-muted/40 hover:bg-accent px-2.5 h-9"
                      }
                    >
                      <View
                        onPress={() => void selectVoice(prof())}
                        role="button"
                        style={{ cursor: "pointer" }}
                        class="flex-1 min-w-0 flex-row items-center gap-1.5 h-full"
                      >
                        <If when={isActive()}>
                          <Ico icon={Check} size={12.5} class={SIP_ACCENT.icon} />
                        </If>
                        <Text
                          class={
                            isActive()
                              ? `text-[12px] font-medium ${SIP_ACCENT.text} line-clamp-1`
                              : "text-[12px] text-foreground line-clamp-1"
                          }
                        >
                          {formatTtsVoiceLabel(entry().engine, entry().voice, systemVoices())}
                        </Text>
                      </View>
                      <View
                        onPress={() => audition(prof())}
                        role="button"
                        tooltip={<SipTooltip label={() => (isPreviewing() ? "停止试听" : "试听")} />}
                        style={{ cursor: "pointer" }}
                        class="w-7 h-7 rounded-md items-center justify-center hover:bg-background/70 active:opacity-75"
                      >
                        <If
                          when={isPreviewing() && sipTts.state() === "loading"}
                          else={
                            <Ico
                              icon={isPreviewing() ? Square : Volume2}
                              size={12.5}
                              class={isPreviewing() ? SIP_ACCENT.icon : "text-muted-foreground"}
                            />
                          }
                        >
                          <SipSpinner size={12} />
                        </If>
                      </View>
                    </View>
                  );
                }}
              </Each>
            </View>
          </View>
        </If>

        {/* Engine Voice Catalog */}
        <View class="gap-1.5">
          <Text class="text-[11px] font-medium text-muted-foreground px-0.5">
            {engineDisplayName(browseEngine())} 音色（{filteredVoices().length}）
          </Text>
          <If when={loadingVoices()}>
            <View class="py-4 items-center justify-center flex-row gap-2">
              <SipSpinner size={13} />
              <Text class="text-[12px] text-muted-foreground">正在加载系统音色…</Text>
            </View>
          </If>
          <If when={!loadingVoices() && filteredVoices().length === 0}>
            <Text class="text-[12px] text-muted-foreground py-3 px-1">
              未找到匹配的音色，请尝试其他关键词或切换引擎。
            </Text>
          </If>
          <View class="gap-1">
            <Each of={filteredVoices()}>
              {(item) => {
                const eng = () => browseEngine();
                const prof = () => buildProfileFor(eng(), item().id);
                const isActive = () =>
                  activeProfile().engine === eng() && activeProfile().voice === item().id;
                const previewKey = () => `${eng()}:${item().id}`;
                const isPreviewing = () => sipTts.previewingVoice() === previewKey();
                return (
                  <View
                    class={
                      isActive()
                        ? "flex-row items-center justify-between gap-2 rounded-lg bg-sip-dot/12 px-2.5 h-9"
                        : "flex-row items-center justify-between gap-2 rounded-lg border border-border/60 hover:bg-accent px-2.5 h-9"
                    }
                  >
                    <View
                      onPress={() => void selectVoice(prof())}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class="flex-1 min-w-0 flex-row items-center gap-1.5 h-full"
                    >
                      <If when={isActive()}>
                        <Ico icon={Check} size={12.5} class={SIP_ACCENT.icon} />
                      </If>
                      <Text
                        class={
                          isActive()
                            ? `text-[12px] font-medium ${SIP_ACCENT.text} line-clamp-1`
                            : "text-[12px] text-foreground line-clamp-1"
                        }
                      >
                        {item().label}
                      </Text>
                    </View>
                    <View
                      onPress={() => audition(prof())}
                      role="button"
                      tooltip={<SipTooltip label={() => (isPreviewing() ? "停止试听" : "试听音色")} />}
                      style={{ cursor: "pointer" }}
                      class="w-7 h-7 rounded-md items-center justify-center hover:bg-background/70 active:opacity-75"
                    >
                      <If
                        when={isPreviewing() && sipTts.state() === "loading"}
                        else={
                          <Ico
                            icon={isPreviewing() ? Square : Volume2}
                            size={12.5}
                            class={isPreviewing() ? SIP_ACCENT.icon : "text-muted-foreground"}
                          />
                        }
                      >
                        <SipSpinner size={12} />
                      </If>
                    </View>
                  </View>
                );
              }}
            </Each>
          </View>
        </View>
      </Scroll>

      {/* Footer: Open Full Voice Settings */}
      <View class="px-3 py-2 border-t border-border bg-muted/20 flex-row items-center justify-between">
        <Text class="text-[11px] text-muted-foreground">需配置 API Key 或下载本机模型？</Text>
        <View
          onPress={() => {
            sipTts.stopPreview();
            props.close();
            openSettingsPage("tts");
          }}
          role="button"
          style={{ cursor: "pointer" }}
          class="flex-row items-center gap-1 rounded-md px-2 py-1 hover:bg-accent active:opacity-75"
        >
          <Ico icon={Settings} size={12} class="text-muted-foreground" />
          <Text class="text-[11.5px] font-medium text-foreground">语音设置</Text>
        </View>
      </View>
    </View>
  );
}
