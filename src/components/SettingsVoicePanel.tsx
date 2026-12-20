/**
 * [INPUT]: recognition 读取本机默认模型。SIP_ACCENT 提供品牌橙。SettingsSegmentedTabs 与 SettingsSecretField 提供子标签切换与已保存密钥安全态。depends on nsh primitives (AudioPlayer, cleanup, computed, effect, signal, Text, View), Input from "nsh/base", sipApi, appStore, ttsCatalog (TTS_VOICE_CATALOG, persistTtsProfile, ttsPreviewTextForVoice), Icons, SipArt (SipSpinner), SipButton, SipTooltip
 * [OUTPUT]: Windows installed voice picker; exports SettingsVoicePanel (ASR + TTS sub-tabs), SettingsAsrSection (local/cloud tabbed switcher), and SettingsTtsSection with state hydration, saved-key masking, click-to-preview voice chips with sequence-token cancellation, and automatic persistence on ready engines
 * [POS]: Mounted as Settings › 语音与朗读 inside SettingsView
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { AudioPlayer, cleanup, computed, effect, openUrl, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { sipApi } from "../api/client";
import {
  activeTasks,
  updateSipTypography,
  sipSettings,
  notify,
  settingsSubTab,
  unifiedSettings,
} from "../store/appStore";
import { sipTts } from "../utils/ttsController";
import { COHERE_ID, recognition } from "../store/transcription";
import { SIP_ACCENT } from "../utils/tokens";
import { t } from "../utils/i18n";
import {
  WINDOWS_TTS, loadSystemVoices, systemVoiceOptions, resolveActiveTtsProfile, speechUrl, windowsVoiceId,
  persistTtsProfile,
  TTS_VOICE_CATALOG,
  ttsPreviewTextForVoice,
  type TtsVoiceOption,
} from "../utils/ttsCatalog";
import { Check, Cloud, Cpu, Download, ExternalLink, Ico, Mic, Square, Volume2 } from "./Icons";
import { SettingsSecretField, SettingsSegmentedTabs } from "./SettingsPrimitives";
import { SipSpinner } from "./SipArt";
import { SipButton } from "./SipButton";
import { SipTooltip } from "./SipTooltip";

export function SettingsAsrSection() {
  const sub = computed(() => (unifiedSettings()?.subcast ?? {}) as Record<string, unknown>);
  const asrEngine = computed(() =>
    unifiedSettings()?.useCohere
      ? "local"
      : (typeof sub().asrEngine === "string" && sub().asrEngine) || "local"
  );
  const asrModel = computed(() => recognition(unifiedSettings(), "local").model);
  const viewMode = signal<"local" | "cloud">(asrEngine() === "local" ? "local" : "cloud");
  const selectedCloudAsr = signal(asrEngine() === "local" ? "doubao" : String(asrEngine()));
  const asrKeyInput = signal("");
  const editingAsrKey = signal(false);
  const saving = signal(false);

  const activeAsrPreset = computed(() =>
    unifiedSettings()?.asrPresets?.find((a) => a.id === selectedCloudAsr())
  );

  effect(() => {
    const eng = asrEngine();
    viewMode.set(eng === "local" ? "local" : "cloud");
    if (eng !== "local") {
      selectedCloudAsr.set(String(eng));
    }
  });

  async function saveAsrMode(engine: string, model?: string) {
    const u = unifiedSettings();
    if (!u) return;
    try {
      const local = engine === "local" ? model || asrModel() : undefined;
      const saved = await sipApi.saveSettings(
        local === COHERE_ID
          ? { useCohere: true }
          : {
              useCohere: false,
              subcast: { ...u.subcast, asrEngine: engine, ...(local ? { asrModel: local } : {}) },
            }
      );
      unifiedSettings.set(saved);
      const choice = recognition(saved);
      notify(choice.unavailable ? "请先配置云端服务，当前使用" + choice.label : "已选择" + choice.label);
    } catch (e) {
      notify("保存失败：" + String(e), "error");
    }
  }

  async function saveCloudAsrKey() {
    const u = unifiedSettings();
    if (!u || saving()) return;
    saving.set(true);
    try {
      const id = selectedCloudAsr();
      const payload: Parameters<typeof sipApi.saveSettings>[0] = {
        useCohere: false,
        subcast: { ...u.subcast, asrEngine: id },
      };
      if (asrKeyInput().trim()) {
        payload.apiKey = { provider: `asr.${id}`, key: asrKeyInput().trim() };
      }
      const saved = await sipApi.saveSettings(payload);
      unifiedSettings.set(saved);
      asrKeyInput.set("");
      editingAsrKey.set(false);
      notify(`云端语音识别服务（${activeAsrPreset()?.name ?? id}）配置已保存`);
    } catch (e) {
      notify(`保存失败：${String(e)}`, "error");
    } finally {
      saving.set(false);
    }
  }

  async function triggerModelDownload(modelId: string) {
    try {
      await sipApi.downloadAsrModel(modelId);
      notify("正在下载模型，完成后可选择使用");
    } catch (e) {
      notify(`下载启动失败：${String(e)}`, "error");
    }
  }

  return (
    <View class="gap-5">
      {/* Mode Switch Cards (Mutually Exclusive Local / Cloud Tabs) */}
      <View class="flex-row gap-3">
        <View
          testID="asr-mode-local"
          onPress={() => {
            viewMode.set("local");
            void saveAsrMode("local");
          }}
          role="button"
          style={{ cursor: "pointer" }}
          class={
            viewMode() === "local"
              ? "flex-1 rounded-2xl border-2 border-sip-dot bg-sip-dot/5 p-4 gap-1 active:opacity-80"
              : "flex-1 rounded-2xl border-2 border-border bg-card hover:bg-accent p-4 gap-1 active:opacity-80"
          }
        >
          <View class="flex-row items-center justify-between gap-2">
            <View class="flex-row items-center gap-2">
              <Ico icon={Cpu} size={15} class={SIP_ACCENT.icon} />
              <Text class="text-[14px] font-semibold text-foreground">本机离线模型</Text>
            </View>
            <If when={viewMode() === "local"}>
              <View class="flex-row items-center gap-1 rounded-full bg-sip-dot/15 px-2 py-0.5">
                <Ico icon={Check} size={10} class={SIP_ACCENT.icon} />
                <Text class={`text-[10.5px] font-medium ${SIP_ACCENT.text}`}>当前使用</Text>
              </View>
            </If>
          </View>
          <Text class="text-[12px] text-muted-foreground">下载后可离线使用</Text>
        </View>
        <View
          testID="asr-mode-cloud"
          onPress={() => {
            viewMode.set("cloud");
          }}
          role="button"
          style={{ cursor: "pointer" }}
          class={
            viewMode() === "cloud"
              ? "flex-1 rounded-2xl border-2 border-sip-dot bg-sip-dot/5 p-4 gap-1 active:opacity-80"
              : "flex-1 rounded-2xl border-2 border-border bg-card hover:bg-accent p-4 gap-1 active:opacity-80"
          }
        >
          <View class="flex-row items-center justify-between gap-2">
            <View class="flex-row items-center gap-2">
              <Ico icon={Cloud} size={15} class={SIP_ACCENT.icon} />
              <Text class="text-[14px] font-semibold text-foreground">云端加速识别</Text>
            </View>
            <If when={viewMode() === "cloud"}>
              <View class="flex-row items-center gap-1 rounded-full bg-sip-dot/15 px-2 py-0.5">
                <Ico icon={Check} size={10} class={SIP_ACCENT.icon} />
                <Text class={`text-[10.5px] font-medium ${SIP_ACCENT.text}`}>当前使用</Text>
              </View>
            </If>
          </View>
          <Text class="text-[12px] text-muted-foreground">
            速度更快，支持豆包、DeepSeek、Groq 等
          </Text>
        </View>
      </View>

      {/* Active Mode Content: Local Models Library OR Cloud ASR Configuration */}
      <If
        when={viewMode() === "local"}
        else={
          <View class="rounded-2xl border border-border bg-card p-5 gap-3.5">
            <View class="flex-row items-center justify-between gap-2">
              <View class="flex-row items-center gap-2">
                <Ico icon={Cloud} size={14} class={SIP_ACCENT.icon} />
                <Text class="text-[14px] font-semibold text-foreground">云端语音识别服务配置</Text>
              </View>
              <If when={activeAsrPreset()?.hasKey}>
                <View class="flex-row items-center gap-1 rounded-full bg-emerald-50 dark:bg-emerald-950/50 px-2.5 py-0.5">
                  <Ico icon={Check} size={11} class="text-emerald-600 dark:text-emerald-400" />
                  <Text class="text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                    已配置密钥
                  </Text>
                </View>
              </If>
            </View>
            <View class="flex-row flex-wrap gap-1.5">
              <Each of={unifiedSettings()?.asrPresets ?? []}>
                {(a) => {
                  const active = () => selectedCloudAsr() === a().id;
                  return (
                    <View
                      onPress={() => {
                        selectedCloudAsr.set(a().id);
                        asrKeyInput.set("");
                        editingAsrKey.set(false);
                      }}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class={
                        active()
                          ? "flex-row items-center justify-center gap-1 rounded-lg border border-transparent bg-primary px-3 py-1.5 active:opacity-75"
                          : "flex-row items-center justify-center gap-1 rounded-lg border border-border bg-sidebar hover:bg-accent px-3 py-1.5 active:opacity-75"
                      }
                    >
                      <Text
                        class={
                          active()
                            ? "text-[12px] font-medium text-primary-foreground"
                            : "text-[12px] text-muted-foreground"
                        }
                      >
                        {a().name}
                      </Text>
                      <If when={a().hasKey || !a().needsKey}>
                        <Ico
                          icon={Check}
                          size={11}
                          class={active() ? "text-emerald-300" : "text-emerald-600"}
                        />
                      </If>
                    </View>
                  );
                }}
              </Each>
            </View>
            <If
              when={activeAsrPreset()?.needsKey !== false}
              else={
                <View class="rounded-lg border border-border bg-sidebar px-3.5 py-2.5">
                  <Text class="text-[12px] text-muted-foreground">
                    免密钥服务 · 将直接调用 {activeAsrPreset()?.name ?? selectedCloudAsr()}
                    {activeAsrPreset()?.baseUrl ? `（${activeAsrPreset()!.baseUrl}）` : ""}
                  </Text>
                </View>
              }
            >
              <SettingsSecretField
                testID="asr-api-key-field"
                label={`${activeAsrPreset()?.name ?? selectedCloudAsr()} API Key`}
                hasSavedKey={() => Boolean(activeAsrPreset()?.hasKey)}
                editing={() => editingAsrKey()}
                onToggleEdit={(v) => editingAsrKey.set(v)}
                value={() => asrKeyInput()}
                onChange={(v) => asrKeyInput.set(v)}
                placeholder={() =>
                  `输入 ${activeAsrPreset()?.name ?? selectedCloudAsr()} 识别服务 API Key`
                }
              />
            </If>
            <View class="flex-row justify-end">
              <SipButton
                label="保存并启用"
                loadingLabel="保存中…"
                size="md"
                variant="primary"
                loading={saving}
                onPress={saveCloudAsrKey}
              />
            </View>
          </View>
        }
      >
        <View class="rounded-2xl border border-border bg-card p-5 gap-3">
          <View class="flex-row items-center gap-2">
            <Ico icon={Mic} size={14} class={SIP_ACCENT.icon} />
            <Text class="text-[14px] font-semibold text-foreground">本机模型库</Text>
          </View>
          <Each of={unifiedSettings()?.localModels ?? []}>
            {(m) => {
              const active = () => m().installed && asrEngine() === "local" && asrModel() === m().id;
              const task = () => activeTasks().find((t) => t.id === "model:" + m().id && !t.done);
              return (
                <View
                  class={
                    active()
                      ? "flex-row items-center justify-between rounded-xl border border-sip-dot/50 bg-sip-dot/10 px-4 py-3 gap-3"
                      : "flex-row items-center justify-between rounded-xl border border-border px-4 py-3 gap-3"
                  }
                >
                  <View
                    onPress={() => {
                      if (m().installed) void saveAsrMode("local", m().id);
                    }}
                    role="button"
                    style={{ cursor: m().installed ? "pointer" : "default" }}
                    class="flex-1 gap-0.5"
                  >
                    <View class="flex-row items-center gap-2">
                      <Text class="text-[13px] font-semibold text-foreground">{m().name}</Text>
                      <Text class="text-[11px] font-mono text-muted-foreground">{m().sizeMb} MB</Text>
                      <If when={active()}>
                        <Text class="text-[10px] font-semibold text-sip-accent">当前选中</Text>
                      </If>
                    </View>
                    <Text class="text-[12px] text-muted-foreground">{m().note}</Text>
                  </View>
                  <If
                    when={m().installed}
                    else={
                      <SipButton
                        label="下载"
                        loading={() => Boolean(task())}
                        loadingLabel={
                          task()?.stage === "checking"
                            ? "校验中"
                            : `下载 ${Math.floor((task()?.progress || 0) * 100)}%`
                        }
                        icon={Download}
                        size="xs"
                        variant="secondary"
                        onPress={() => triggerModelDownload(m().id)}
                      />
                    }
                  >
                    <View class="flex-row items-center gap-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/50 px-2.5 py-1">
                      <Ico icon={Check} size={12} class="text-emerald-700 dark:text-emerald-400" />
                      <Text class="text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                        已就绪
                      </Text>
                    </View>
                  </If>
                </View>
              );
            }}
          </Each>
        </View>
      </If>
    </View>
  );
}

export function SettingsTtsSection() {
  const sub = computed(() => (unifiedSettings()?.subcast ?? {}) as Record<string, unknown>);
  const selectedEngine = signal<string>("edge");
  const selectedVoice = signal<string>("zh-CN-YunxiNeural");
  const ttsRate = signal<number>(1.0);
  const ttsKeyInput = signal("");
  const editingTtsKey = signal(false);
  const previewBusy = signal(false);
  const playingPreview = signal(false);
  const previewTargetVoice = signal<string | null>(null);
  const saving = signal(false);
  const autoSavedNotice = signal(false);
  let hydrated = false;
  let previewSeq = 0;
  let saveSeq = 0;
  let autoSaveTimer: ReturnType<typeof setTimeout> | null = null;

  effect(() => {
    const s = sub();
    if (hydrated || !unifiedSettings()) return;
    hydrated = true;
    const profile = resolveActiveTtsProfile();
    const eng = WINDOWS_TTS ? profile.engine : (typeof s.ttsEngine === "string" && s.ttsEngine ? s.ttsEngine : "edge");
    selectedEngine.set(eng);
    if (WINDOWS_TTS && eng === "system") loadSystemVoices();
    selectedVoice.set(profile.voice);
    const savedRate = sipSettings().readRate ?? s.ttsRate;
    if (typeof savedRate === "number" && savedRate >= 0.5 && savedRate <= 2.5) {
      ttsRate.set(savedRate);
    }
  });

  let previewAudio: AudioPlayer | null = null;

  function stopPreview() {
    previewSeq += 1;
    if (previewAudio) {
      try {
        previewAudio.pause();
        previewAudio.dispose();
      } catch {
        // ignore
      }
      previewAudio = null;
    }
    previewBusy.set(false);
    playingPreview.set(false);
    previewTargetVoice.set(null);
  }

  cleanup(() => {
    stopPreview();
    if (autoSaveTimer) {
      clearTimeout(autoSaveTimer);
      autoSaveTimer = null;
    }
  });

  const activePreset = computed(() =>
    unifiedSettings()?.ttsPresets?.find((t) => t.id === selectedEngine())
  );

  const engineReady = computed(() => {
    const p = activePreset();
    if (!p) return false;
    return !p.needsKey || Boolean(p.hasKey);
  });

  const activeCatalog = computed(() => TTS_VOICE_CATALOG[selectedEngine()]);

  const voiceSuggestions = computed<TtsVoiceOption[]>(() => {
    if (WINDOWS_TTS && selectedEngine() === "system") return systemVoiceOptions();
    const cat = activeCatalog();
    if (cat && cat.voices.length > 0) return cat.voices;
    const def = activePreset()?.voice;
    return def ? [{ id: def, label: `默认音色 (${def})` }] : [];
  });

  function pickEngine(id: string) {
    stopPreview();
    selectedEngine.set(id);
    const ttsServices = (sub().ttsServices as Record<string, Record<string, unknown>> | undefined) ?? {};
    const savedVoice = ttsServices[id]?.voice;
    const p = unifiedSettings()?.ttsPresets?.find((t) => t.id === id);
    if (WINDOWS_TTS && id === "system") {
      loadSystemVoices();
      selectedVoice.set(windowsVoiceId(savedVoice));
    } else if (typeof savedVoice === "string" && savedVoice) {
      selectedVoice.set(savedVoice);
    } else if (p?.voice) {
      selectedVoice.set(p.voice);
    }
    ttsKeyInput.set("");
    editingTtsKey.set(false);
  }

  async function autoSaveTts(engine: string, voice: string, rate: number) {
    const p = unifiedSettings()?.ttsPresets?.find((t) => t.id === engine);
    if (!p || (p.needsKey && !p.hasKey)) return;
    const mySeq = ++saveSeq;
    try {
      await persistTtsProfile(
        {
          engine,
          voice: WINDOWS_TTS && engine === "system" ? voice.trim() : voice.trim() || p.voice,
          protocol: p.protocol,
          model: p.model,
          baseUrl: p.baseUrl,
          resource: p.resource ?? undefined,
        },
        { rate }
      );
      if (mySeq !== saveSeq) return;
      autoSavedNotice.set(true);
      if (autoSaveTimer) clearTimeout(autoSaveTimer);
      autoSaveTimer = setTimeout(() => {
        autoSavedNotice.set(false);
        autoSaveTimer = null;
      }, 2200);
    } catch {
      // silent fallback: user can still click manual save
    }
  }

  async function saveTtsSettings() {
    const u = unifiedSettings();
    if (!u || saving()) return;
    saving.set(true);
    try {
      const id = selectedEngine();
      const prevServices =
        (u.subcast.ttsServices as Record<string, Record<string, unknown>>) ?? {};
      const nextSubcast = {
        ...u.subcast,
        ttsEngine: id,
        ttsVoice: selectedVoice().trim(),
        ttsRate: ttsRate(),
        ttsServices: {
          ...prevServices,
          [id]: {
            ...(prevServices[id] ?? {}),
            voice: selectedVoice().trim(),
          },
        },
      };
      const payload: Parameters<typeof sipApi.saveSettings>[0] = { subcast: nextSubcast };
      if (ttsKeyInput().trim()) {
        payload.apiKey = { provider: `tts.${id}`, key: ttsKeyInput().trim() };
      }
      const saved = await sipApi.saveSettings(payload);
      unifiedSettings.set(saved);
      ttsKeyInput.set("");
      editingTtsKey.set(false);
      autoSavedNotice.set(false);
      notify(`朗读引擎已保存（${activePreset()?.name ?? id}）`);
    } catch (e) {
      notify(`保存朗读设置失败：${String(e)}`, "error");
    } finally {
      saving.set(false);
    }
  }

  async function playVoicePreview(voiceId: string, rateOverride?: number) {
    stopPreview();
    const mySeq = previewSeq;
    const engine = selectedEngine();
    const p = activePreset();
    const targetVoice = WINDOWS_TTS && engine === "system" ? voiceId.trim() : voiceId.trim() || p?.voice || "";
    const rate = rateOverride ?? ttsRate();
    previewTargetVoice.set(targetVoice);
    previewBusy.set(true);
    try {
      const res = await sipApi.ttsPreview({
        engine,
        protocol: p?.protocol,
        voice: targetVoice,
        model: p?.model,
        baseUrl: p?.baseUrl,
        resource: p?.resource ?? undefined,
        rate: 1,
        text: ttsPreviewTextForVoice(engine, targetVoice),
      });
      if (mySeq !== previewSeq) return;
      const fileUrl = speechUrl(res.path);
      const audio = new AudioPlayer(fileUrl, { rate });
      previewAudio = audio;
      audio.on("end", () => {
        if (mySeq !== previewSeq) return;
        playingPreview.set(false);
        previewTargetVoice.set(null);
      });
      audio.on("error", () => {
        if (mySeq !== previewSeq) return;
        playingPreview.set(false);
        previewTargetVoice.set(null);
      });
      await audio.play();
      if (mySeq !== previewSeq) {
        try {
          audio.pause();
          audio.dispose();
        } catch {
          // ignore
        }
        return;
      }
      previewBusy.set(false);
      playingPreview.set(true);
    } catch (e) {
      if (mySeq !== previewSeq) return;
      previewBusy.set(false);
      playingPreview.set(false);
      previewTargetVoice.set(null);
      notify(`朗读试听失败：${String(e)}`, "error");
    }
  }

  function onPickVoiceChip(voiceId: string) {
    const isSameActive =
      previewTargetVoice() === voiceId && (playingPreview() || previewBusy());
    if (isSameActive) {
      stopPreview();
      return;
    }
    selectedVoice.set(voiceId);
    if (engineReady()) {
      void playVoicePreview(voiceId);
      void autoSaveTts(selectedEngine(), voiceId, ttsRate());
    } else {
      stopPreview();
    }
  }

  function onPickRate(rate: number) {
    const wasPlaying = playingPreview();
    ttsRate.set(rate);
    sipTts.setRate(rate);
    void updateSipTypography({ readRate: rate });
    if (engineReady()) {
      void autoSaveTts(selectedEngine(), selectedVoice().trim(), rate);
      if (wasPlaying) {
        void playVoicePreview(selectedVoice().trim(), rate);
      }
    }
  }

  async function runPreview() {
    if (playingPreview() || previewBusy()) {
      stopPreview();
      return;
    }
    await playVoicePreview(selectedVoice().trim());
  }

  return (
    <View class="gap-5">
      <View class="rounded-2xl border border-border bg-card p-5 gap-4">
        <View class="flex-row items-center justify-between gap-2">
          <View class="flex-row items-center gap-2 flex-1">
            <Ico icon={Volume2} size={14} class={SIP_ACCENT.icon} />
            <Text class="text-[14px] font-semibold text-foreground">朗读引擎</Text>
            <Text class="text-[12px] text-muted-foreground">{WINDOWS_TTS ? "· 系统语音免费离线，Edge 需要联网" : "· 推荐免费的 Edge 在线语音"}</Text>
          </View>
          <SipButton
            label={() => (playingPreview() ? "停止试听" : "试听朗读")}
            loadingLabel="合成中…"
            icon={playingPreview() ? Square : Volume2}
            size="sm"
            variant={() => (playingPreview() ? "accent" : "primary")}
            loading={previewBusy}
            onPress={runPreview}
          />
        </View>

        {/* Engine Chips */}
        <View class="flex-row flex-wrap gap-1.5">
          <Each of={unifiedSettings()?.ttsPresets ?? []}>
            {(t) => {
              const active = () => selectedEngine() === t().id;
              return (
                <View
                  onPress={() => pickEngine(t().id)}
                  role="button"
                  style={{ cursor: "pointer" }}
                  class={
                    active()
                      ? "flex-row items-center justify-center gap-1 rounded-lg border border-transparent bg-primary px-3 py-1.5 active:opacity-75"
                      : "flex-row items-center justify-center gap-1 rounded-lg border border-border bg-sidebar hover:bg-accent px-3 py-1.5 active:opacity-75"
                  }
                >
                  <Text
                    class={
                      active()
                        ? "text-[12px] font-medium text-primary-foreground"
                        : "text-[12px] text-muted-foreground"
                    }
                  >
                    {t().name}
                  </Text>
                  <If when={!t().needsKey || t().hasKey}>
                    <Ico
                      icon={Check}
                      size={11}
                      class={active() ? "text-emerald-300" : "text-emerald-600"}
                    />
                  </If>
                </View>
              );
            }}
          </Each>
        </View>

        {/* Voice Selection */}
        <View class="rounded-xl border border-border bg-sidebar p-4 gap-3">
          <View class="flex-row items-center justify-between gap-2">
            <View class="flex-row items-center gap-1.5 flex-1">
              <Text class="text-[12px] font-semibold text-muted-foreground">
                音色与语速（{activePreset()?.name ?? selectedEngine()}）
              </Text>
              <Text class="text-[11px] text-muted-foreground/80">
                {engineReady() ? "· 点击音色即可试听" : "· 配置密钥后点击音色可试听"}
              </Text>
            </View>
            <If when={Boolean(activeCatalog()?.docsUrl)}>
              <View
                testID="tts-voice-docs-link"
                onPress={() => {
                  const url = activeCatalog()?.docsUrl;
                  if (url) void openUrl(url);
                }}
                role="button"
                tooltip={
                  <SipTooltip
                    label={() => `在浏览器打开 ${activeCatalog()?.docsLabel ?? "官方音色表"}`}
                  />
                }
                style={{ cursor: "pointer" }}
                class="flex-row items-center gap-1 rounded-md px-2 py-0.5 hover:bg-accent active:opacity-75"
              >
                <Text class={`text-[11px] font-medium ${SIP_ACCENT.text}`}>
                  查看全部音色 ID
                </Text>
                <Ico icon={ExternalLink} size={11} class={SIP_ACCENT.icon} />
              </View>
            </If>
          </View>

          <If when={voiceSuggestions().length > 0}>
            <View class="flex-row flex-wrap gap-1.5">
              <Each of={voiceSuggestions()}>
                {(v) => {
                  const isSelected = () => selectedVoice() === v().id;
                  const isLoading = () => previewBusy() && previewTargetVoice() === v().id;
                  const isPlaying = () => playingPreview() && previewTargetVoice() === v().id;
                  return (
                    <View
                      testID={`tts-voice-chip-${v().id}`}
                      onPress={() => onPickVoiceChip(v().id)}
                      role="button"
                      tooltip={
                        <SipTooltip
                          label={() =>
                            isPlaying()
                              ? `点击停止试听 · ${v().id}`
                              : isLoading()
                                ? `正在合成试听 · ${v().id}`
                                : engineReady()
                                  ? `点击试听并选用 · ${v().id}`
                                  : `音色 ID: ${v().id}`
                          }
                        />
                      }
                      style={{ cursor: "pointer" }}
                      class={
                        isPlaying()
                          ? "flex-row items-center gap-1.5 rounded-lg bg-sip-dot/18 border border-sip-dot px-2.5 py-1 active:opacity-75"
                          : isSelected()
                            ? "flex-row items-center gap-1.5 rounded-lg bg-sip-dot/12 border border-sip-dot/40 px-2.5 py-1 active:opacity-75"
                            : "flex-row items-center gap-1.5 rounded-lg border border-border bg-card hover:bg-accent px-2.5 py-1 active:opacity-75"
                      }
                    >
                      <If when={isSelected() || isLoading() || isPlaying()}>
                        <View class="w-3 h-3 items-center justify-center">
                          <If
                            when={isLoading()}
                            else={
                              <If
                                when={isPlaying()}
                                else={<Ico icon={Volume2} size={11} class="text-sip-accent/70" />}
                              >
                                <Ico icon={Square} size={9} class={SIP_ACCENT.icon} />
                              </If>
                            }
                          >
                            <SipSpinner size={11} />
                          </If>
                        </View>
                      </If>
                      <Text class="text-[11px] text-foreground">{v().label}</Text>
                    </View>
                  );
                }}
              </Each>
            </View>
          </If>

          <View class="gap-3">
            <View class="gap-1">
              <Text class="text-[11px] text-muted-foreground">自定义音色 ID</Text>
              <View class="rounded-lg border border-border bg-card px-3 py-1.5">
                <Input
                  value={selectedVoice()}
                  placeholder="输入音色 ID（支持复刻音色）"
                  onChange={(e) => selectedVoice.set(e.value)}
                  class="text-[12px] text-foreground"
                />
              </View>
            </View>
            <View class="gap-1">
              <Text class="text-[11px] text-muted-foreground">默认语速</Text>
              <View class="flex-row flex-wrap items-center gap-1">
                <Each of={[0.85, 1.0, 1.15, 1.3, 1.5, 1.75, 2, ...(WINDOWS_TTS ? [2.25, 2.5] : [])]}>
                  {(r) => (
                    <View
                      onPress={() => onPickRate(r())}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class={
                        ttsRate() === r()
                          ? "rounded-md border border-transparent bg-primary px-2 py-1 items-center justify-center active:opacity-75"
                          : "rounded-md border border-border bg-card hover:bg-accent px-2 py-1 items-center justify-center active:opacity-75"
                      }
                    >
                      <Text
                        class={
                          ttsRate() === r()
                            ? "text-[11px] font-mono text-primary-foreground"
                            : "text-[11px] font-mono text-muted-foreground"
                        }
                      >
                        {r()}x
                      </Text>
                    </View>
                  )}
                </Each>
              </View>
            </View>
          </View>

          <If when={Boolean(activePreset()?.needsKey)}>
            <SettingsSecretField
              testID="tts-api-key-field"
              label="朗读密钥"
              hasSavedKey={() => Boolean(activePreset()?.hasKey)}
              editing={() => editingTtsKey()}
              onToggleEdit={(v) => editingTtsKey.set(v)}
              value={() => ttsKeyInput()}
              onChange={(v) => ttsKeyInput.set(v)}
              placeholder={() => "留空使用同名模型的密钥"}
            />
          </If>

          <View class="flex-row items-center justify-end gap-3">
            <If when={autoSavedNotice()}>
              <View class="flex-row items-center gap-1">
                <Ico icon={Check} size={12} class="text-emerald-600 dark:text-emerald-400" />
                <Text class="text-[11.5px] font-medium text-emerald-700 dark:text-emerald-400">
                  已自动保存
                </Text>
              </View>
            </If>
            <SipButton
              label="保存朗读设置"
              loadingLabel="保存中…"
              size="md"
              variant="primary"
              loading={saving}
              onPress={saveTtsSettings}
            />
          </View>
        </View>
      </View>
    </View>
  );
}

export function SettingsVoicePanel() {
  const activeTab = () => (settingsSubTab() === "tts" ? "tts" : "asr");

  return (
    <View class="gap-4">
      <SettingsSegmentedTabs
        tabs={[
          { id: "asr", label: t("settings.tabs.voiceAsr") },
          { id: "tts", label: t("settings.tabs.voiceTts") },
        ]}
        value={activeTab}
        onChange={(id) => settingsSubTab.set(id)}
      />

      <If when={activeTab() === "tts"} else={<SettingsAsrSection />}>
        <SettingsTtsSection />
      </If>
    </View>
  );
}
