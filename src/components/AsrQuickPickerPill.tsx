/**
 * [INPUT]: depends on nsh primitives (computed, effect, signal, Text, View), sipApi from "../api/client", appStore (escapeDismissTick, notify, openSettingsPage, unifiedSettings), transcription (COHERE_ID, recognition), Popup/popupAnchor, Icons
 * [OUTPUT]: exports AsrQuickPickerPill — a compact single-line missing-transcript status capsule with an inline popover to switch local/cloud ASR models or jump to voice settings
 * [POS]: Replaces verbose multi-line missing-transcript warnings in MediaCompanionPanel Q&A empty state
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, effect, signal, Text, View } from "nsh";
import { sipApi } from "../api/client";
import { escapeDismissTick, notify, openSettingsPage, unifiedSettings } from "../store/appStore";
import { COHERE_ID, recognition } from "../store/transcription";
import { Popup, popupAnchor } from "./Popup";
import { Check, ChevronDown, Ico, Settings } from "./Icons";
import { SIP_ACCENT } from "../utils/tokens";

export function AsrQuickPickerPill(props: {
  autoFetching?: () => boolean;
}) {
  const anchor = popupAnchor();
  const open = signal(false);
  const saving = signal(false);
  let lastEsc = escapeDismissTick();

  effect(() => {
    const t = escapeDismissTick();
    if (t !== lastEsc) {
      lastEsc = t;
      open.set(false);
    }
  });

  const rec = computed(() => recognition(unifiedSettings()));
  const localModels = computed(() =>
    (unifiedSettings()?.localModels ?? []).filter((m) => m.installed)
  );
  const cloudPresets = computed(() => unifiedSettings()?.asrPresets ?? []);

  const cleanName = (s: string) =>
    s.replace(/（[^）]*推荐[^）]*）/g, "").replace(/\s+/g, " ").trim();

  async function selectAsr(engine: string, model?: string) {
    const u = unifiedSettings();
    if (!u || saving()) return;
    saving.set(true);
    try {
      const saved = await sipApi.saveSettings(
        engine === "local" && model === COHERE_ID
          ? { useCohere: true }
          : {
              useCohere: false,
              subcast: {
                ...u.subcast,
                asrEngine: engine,
                ...(engine === "local" && model ? { asrModel: model } : {}),
              },
            }
      );
      unifiedSettings.set(saved);
      open.set(false);
      const next = recognition(saved);
      notify(`语音转写已切换为 ${next.label}`);
    } catch (e) {
      notify(`切换失败：${String(e)}`, "error");
    } finally {
      saving.set(false);
    }
  }

  return (
    <If
      when={Boolean(props.autoFetching?.())}
      else={
        <View class="relative items-center">
          <View
            ref={anchor.ref}
            role="button"
            onPress={() => open.update((v) => !v)}
            style={{ cursor: "pointer", opacity: saving() ? 0.65 : 1 }}
            class="flex-row items-center gap-1.5 rounded-full border border-border/80 bg-secondary/75 hover:bg-accent px-3 py-1 active:opacity-75 max-w-[340px]"
          >
            <If when={rec().unavailable}>
              <View class="w-1.5 h-1.5 rounded-full bg-sip-dot shrink-0" />
            </If>
            <Text class="text-[11.5px] text-muted-foreground line-clamp-1 shrink">
              {rec().unavailable
                ? `尚无逐字稿 · ${rec().requestedName} 未配置`
                : `尚无逐字稿 · 自动用 ${rec().shortLabel} 转写`}
            </Text>
            <View class="flex-row items-center gap-0.5 shrink-0">
              <Text
                class={
                  rec().unavailable
                    ? "text-[11.5px] font-medium text-sip-accent"
                    : "text-[11.5px] font-medium text-foreground/80"
                }
              >
                {rec().unavailable ? "切换模型" : "切换"}
              </Text>
              <Ico
                icon={ChevronDown}
                size={11}
                class={rec().unavailable ? SIP_ACCENT.icon : "text-muted-foreground"}
              />
            </View>
          </View>

          <If when={open()}>
            <Popup anchor={anchor} close={() => open.set(false)}>
              <View
                class="rounded-xl border border-border bg-card overflow-hidden shadow-xl py-1"
                style={{ width: 252 }}
              >
                <If when={localModels().length > 0}>
                  <Text class="px-3 pt-1.5 pb-1 text-[10.5px] font-medium text-muted-foreground">
                    本机语音模型（免费离线）
                  </Text>
                  <Each of={localModels()}>
                    {(m) => {
                      const active = () =>
                        !rec().unavailable && rec().engine === "local" && rec().model === m().id;
                      return (
                        <View
                          role="button"
                          onPress={() => void selectAsr("local", m().id)}
                          style={{ cursor: "pointer" }}
                          class="flex-row items-center justify-between gap-2 px-3 py-1.5 hover:bg-accent active:opacity-75"
                        >
                          <Text class="flex-1 min-w-0 line-clamp-1 text-[12px] text-foreground">
                            {cleanName(m().name)}
                          </Text>
                          <If when={active()}>
                            <Ico icon={Check} size={12} class={SIP_ACCENT.icon} />
                          </If>
                        </View>
                      );
                    }}
                  </Each>
                </If>

                <If when={cloudPresets().length > 0}>
                  <View class="h-px bg-border/60 my-1" />
                  <Text class="px-3 pt-1 pb-1 text-[10.5px] font-medium text-muted-foreground">
                    云端语音识别
                  </Text>
                  <Each of={cloudPresets()}>
                    {(p) => {
                      const ready = () => !p().needsKey || p().hasKey;
                      const active = () => !rec().unavailable && rec().engine === p().id;
                      return (
                        <View
                          role="button"
                          onPress={() => {
                            if (ready()) {
                              void selectAsr(p().id);
                            } else {
                              open.set(false);
                              openSettingsPage("voice");
                            }
                          }}
                          style={{ cursor: "pointer" }}
                          class="flex-row items-center justify-between gap-2 px-3 py-1.5 hover:bg-accent active:opacity-75"
                        >
                          <Text
                            class={
                              ready()
                                ? "flex-1 min-w-0 line-clamp-1 text-[12px] text-foreground"
                                : "flex-1 min-w-0 line-clamp-1 text-[12px] text-muted-foreground"
                            }
                          >
                            {cleanName(p().name)}
                          </Text>
                          <If
                            when={active()}
                            else={
                              <If when={!ready()}>
                                <Text class="text-[10.5px] text-muted-foreground/80">去配置</Text>
                              </If>
                            }
                          >
                            <Ico icon={Check} size={12} class={SIP_ACCENT.icon} />
                          </If>
                        </View>
                      );
                    }}
                  </Each>
                </If>

                <View class="h-px bg-border/60 my-1" />
                <View
                  role="button"
                  onPress={() => {
                    open.set(false);
                    openSettingsPage("voice");
                  }}
                  style={{ cursor: "pointer" }}
                  class="flex-row items-center gap-1.5 px-3 py-1.5 hover:bg-accent active:opacity-75"
                >
                  <Ico icon={Settings} size={12} class="text-muted-foreground" />
                  <Text class="text-[11.5px] text-muted-foreground">语音转写详细设置…</Text>
                </View>
              </View>
            </Popup>
          </If>
        </View>
      }
    >
      <View class="rounded-full border border-border/70 bg-secondary/60 px-3 py-1">
        <Text class="text-[11.5px] text-muted-foreground">正在查找官方与共享字幕…</Text>
      </View>
    </If>
  );
}
