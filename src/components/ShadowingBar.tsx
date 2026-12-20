/**
 * [INPUT]: depends on nsh primitives (cleanup, effect, Each, If, signal, Text, View), sipApi shadow endpoints, shadowing utils, shadowMode/shadowPauseSec/shadowTimerMode signals, Icons, SipButton, SipArt (SipSpinner)
 * [OUTPUT]: exports ShadowingBar, shadowSubMode, shadowPauseSec, shadowListening, shadowScoredWords, and pause synchronization helpers
 * [POS]: Inline shadowing coaching bar mounted inside MediaTranscriptBody when shadowMode() is active (local + cloud DeepSeek/Doubao/OpenAI ASR scoring + smart timed pause)
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, computed, effect, signal, Text, View } from "nsh";
import { sipApi } from "../api/client";
import { notify, unifiedSettings } from "../store/appStore";
import { shadowMode, shadowTriggerSignal } from "../store/study";
import type { ShadowStatus } from "../types";
import {
  compareShadowWords,
  computeSessionDisplay,
  computeShadowWaitMs,
  passesShadow,
  SHADOW_PAUSE_PRESETS,
  shadowWordStats,
  shouldCommitShadowUtterance,
  type ShadowWordHit,
} from "../utils/shadowing";
import { Check, Clock, Ico, Mic, RotateCcw, SkipForward, Volume2 } from "./Icons";
import { SipSpinner } from "./SipArt";
import { SipButton } from "./SipButton";

export const shadowSubMode = signal<"score" | "timed">("score");
export const shadowPauseSec = signal<number>(0); // 0 = smart adaptive

export function ShadowingBar(props: {
  activeText: () => string;
  activeDuration: () => number;
  activeIndex: () => number;
  onReplaySentence: () => void;
  onNextSentence: () => void;
}) {
  const status = signal<ShadowStatus>({ kind: "none" });
  const micOpen = signal(false);
  const micError = signal("");
  const level = signal(0);
  const silentFrames = signal(0);
  const hearing = signal(false);
  const phase = signal<"playing" | "listening" | "passed" | "missed" | "waiting">("playing");
  const words = signal<ShadowWordHit[] | null>(null);
  const lastPct = signal<number | null>(null);
  const bestRatio = signal<number | null>(null);
  const tries = signal(0);
  const saidCount = signal(0);
  const scoreSum = signal(0);
  const waitLeftSec = signal(0);

  let levelTimer: ReturnType<typeof setInterval> | null = null;
  let waitTimer: ReturnType<typeof setInterval> | null = null;
  let lastVoiceAt = 0;
  let heardSinceClear = false;
  let speechFrames = 0;
  let lastTriggerNonce = 0;

  const stopTimers = () => {
    if (levelTimer) {
      clearInterval(levelTimer);
      levelTimer = null;
    }
    if (waitTimer) {
      clearInterval(waitTimer);
      waitTimer = null;
    }
  };

  const stopMic = () => {
    stopTimers();
    if (micOpen()) {
      micOpen.set(false);
      void sipApi.shadowStop().catch(() => {});
    }
  };

  cleanup(() => {
    stopMic();
  });

  const asrModel = () => {
    const sub = (unifiedSettings()?.subcast ?? {}) as Record<string, unknown>;
    return typeof sub.asrModel === "string" ? sub.asrModel : "";
  };

  const refreshStatus = async () => {
    try {
      const st = await sipApi.shadowStatus(asrModel());
      status.set(st);
      if (st.kind === "none") {
        shadowSubMode.set("timed");
      }
      return st;
    } catch {
      status.set({ kind: "none" });
      return { kind: "none" } as ShadowStatus;
    }
  };

  const runHear = async () => {
    if (hearing()) return;
    const target = props.activeText().trim();
    if (!target) return;
    hearing.set(true);
    try {
      const res = await sipApi.shadowHear(asrModel(), "en");
      const hits = compareShadowWords(target, res.text || "");
      words.set(hits);
      const stats = shadowWordStats(hits);
      lastPct.set(stats.pct);
      tries.update((n) => n + 1);
      const prevBest = bestRatio();
      const nextBest = prevBest === null ? stats.ratio : Math.max(prevBest, stats.ratio);
      bestRatio.set(nextBest);
      if (passesShadow(hits)) {
        phase.set("passed");
      } else {
        phase.set("missed");
      }
      void sipApi.shadowClear().catch(() => {});
      heardSinceClear = false;
      speechFrames = 0;
    } catch (e) {
      micError.set(String(e).replace(/^Error:\s*/, ""));
      notify(`跟读识别失败：${String(e)}`, "error");
    } finally {
      hearing.set(false);
    }
  };

  const startMicLoop = async () => {
    micError.set("");
    try {
      await sipApi.shadowStart();
      await sipApi.shadowClear();
      micOpen.set(true);
      silentFrames.set(0);
      lastVoiceAt = 0;
      heardSinceClear = false;
      speechFrames = 0;
      stopTimers();
      levelTimer = setInterval(() => {
        if (!shadowMode() || shadowSubMode() !== "score") return;
        void sipApi
          .shadowLevel()
          .then((r) => {
            const lv = Number(r.level) || 0;
            level.set(lv);
            if (lv > 0.045) {
              silentFrames.set(0);
              lastVoiceAt = Date.now();
              heardSinceClear = true;
              speechFrames += 1;
            } else {
              silentFrames.update((n) => n + 1);
              if (
                shouldCommitShadowUtterance({
                  isListening: phase() === "listening",
                  isHearing: hearing(),
                  heardSinceClear,
                  speechFrames,
                  silentMs: Date.now() - lastVoiceAt,
                })
              ) {
                void runHear();
              }
            }
          })
          .catch(() => {});
      }, 120);
    } catch (e) {
      micOpen.set(false);
      micError.set(String(e).replace(/^Error:\s*/, ""));
      shadowSubMode.set("timed");
    }
  };

  const startTimedCountdown = (durationSec: number) => {
    stopTimers();
    const waitMs = computeShadowWaitMs(durationSec, shadowPauseSec());
    const endAt = Date.now() + waitMs;
    waitLeftSec.set(Math.ceil(waitMs / 1000));
    phase.set("waiting");
    waitTimer = setInterval(() => {
      const rem = Math.max(0, Math.ceil((endAt - Date.now()) / 1000));
      waitLeftSec.set(rem);
      if (Date.now() >= endAt) {
        stopTimers();
        phase.set("playing");
        props.onNextSentence();
      }
    }, 200);
  };

  effect(() => {
    if (!shadowMode()) {
      stopMic();
      phase.set("playing");
      words.set(null);
      bestRatio.set(null);
      return;
    }
    void refreshStatus().then((st) => {
      if (shadowMode() && shadowSubMode() === "score" && st.kind !== "none" && !micOpen()) {
        void startMicLoop();
      }
    });
  });

  effect(() => {
    const trig = shadowTriggerSignal();
    if (!trig || trig.nonce === lastTriggerNonce || !shadowMode()) return;
    lastTriggerNonce = trig.nonce;
    // Commit previous sentence's best score into session summary.
    const prevBest = bestRatio();
    if (prevBest !== null) {
      saidCount.update((n) => n + 1);
      scoreSum.update((s) => s + prevBest);
    }
    words.set(null);
    lastPct.set(null);
    bestRatio.set(null);
    tries.set(0);

    if (shadowSubMode() === "score" && status().kind !== "none") {
      phase.set("listening");
      lastVoiceAt = 0;
      heardSinceClear = false;
      void sipApi.shadowClear().catch(() => {});
      if (!micOpen()) void startMicLoop();
    } else {
      startTimedCountdown(trig.duration);
    }
  });

  const sessionStats = computed(() =>
    computeSessionDisplay(saidCount(), scoreSum(), bestRatio())
  );

  const engineLabel = computed(() => {
    const st = status();
    if (st.kind === "local") return st.id ? `本机 ${st.id}` : "本机模型";
    if (st.kind === "cloud") return `${st.name || st.id || "云端"} ASR`;
    return "未配置模型";
  });

  const retrySentence = () => {
    stopTimers();
    words.set(null);
    lastPct.set(null);
    phase.set("playing");
    void sipApi.shadowClear().catch(() => {});
    props.onReplaySentence();
  };

  const advanceSentence = () => {
    stopTimers();
    const prevBest = bestRatio();
    if (prevBest !== null) {
      saidCount.update((n) => n + 1);
      scoreSum.update((s) => s + prevBest);
      bestRatio.set(null);
    }
    words.set(null);
    lastPct.set(null);
    phase.set("playing");
    props.onNextSentence();
  };

  return (
    <If when={shadowMode()}>
      <View
        testID="shadowing-bar"
        class="border-b border-border bg-sip-dot/8 px-3 py-2 gap-2"
      >
        {/* Header Row: Mode + Engine Badge + Session Stats */}
        <View class="flex-row flex-wrap items-center justify-between gap-2">
          <View class="flex-row items-center gap-1.5">
            <View class="flex-row items-center gap-0.5 rounded-lg bg-muted p-0.5">
              <View
                role="button"
                style={{ cursor: "pointer" }}
                onPress={() => {
                  shadowSubMode.set("score");
                  void refreshStatus().then((st) => {
                    if (st.kind !== "none") void startMicLoop();
                  });
                }}
                class={
                  shadowSubMode() === "score"
                    ? "flex-row items-center gap-1 rounded-md bg-card border border-border px-2 py-0.5 active:opacity-75"
                    : "flex-row items-center gap-1 rounded-md border border-transparent px-2 py-0.5 hover:opacity-85 active:opacity-75"
                }
              >
                <Ico icon={Mic} size={11} class="text-sip-accent" />
                <Text class="text-[11px] font-medium text-foreground">跟读打分</Text>
              </View>
              <View
                role="button"
                style={{ cursor: "pointer" }}
                onPress={() => {
                  stopMic();
                  shadowSubMode.set("timed");
                }}
                class={
                  shadowSubMode() === "timed"
                    ? "flex-row items-center gap-1 rounded-md bg-card border border-border px-2 py-0.5 active:opacity-75"
                    : "flex-row items-center gap-1 rounded-md border border-transparent px-2 py-0.5 hover:opacity-85 active:opacity-75"
                }
              >
                <Ico icon={Clock} size={11} class="text-muted-foreground" />
                <Text class="text-[11px] font-medium text-foreground">定时停顿</Text>
              </View>
            </View>

            <View class="rounded-md bg-muted px-2 py-0.5">
              <Text class="text-[10.5px] text-muted-foreground">{engineLabel()}</Text>
            </View>
          </View>

          <If when={sessionStats().count > 0}>
            <Text
              class="text-[11px] font-medium text-muted-foreground"
              style={{ fontVariant: ["tabular-nums"] }}
            >
              已练 {sessionStats().count} 句 · 均分 {sessionStats().avgPct}%
            </Text>
          </If>
        </View>

        {/* Scoring Mode Panel */}
        <If when={shadowSubMode() === "score"}>
          <If when={status().kind === "none"}>
            <View class="rounded-lg bg-muted/60 px-2.5 py-2 gap-1">
              <Text class="text-[11.5px] text-muted-foreground">
                未检测到可用本地模型或云端语音识别密钥（如 DeepSeek），已切换为手动/定时停顿。
              </Text>
            </View>
          </If>

          <If when={Boolean(micError())}>
            <View class="flex-row flex-wrap items-center justify-between gap-2 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/30 px-2.5 py-1.5">
              <Text class="flex-1 text-[11px] text-red-700 dark:text-red-300">{micError()}</Text>
              <SipButton
                size="xs"
                variant="secondary"
                label="麦克风权限"
                onPress={() => void sipApi.shadowOpenMicSettings()}
              />
            </View>
          </If>

          <If when={status().kind !== "none"}>
            {/* Live Voice Level Meter & Status */}
            <View class="flex-row items-center gap-2">
              <View class="flex-1 h-1.5 rounded-full bg-muted overflow-hidden">
                <View
                  class="h-full rounded-full bg-sip-dot"
                  style={{
                    width: `${Math.min(100, Math.round(level() * 320))}%`,
                  }}
                />
              </View>
              <If when={hearing()} else={
                <Text class="text-[11px] text-muted-foreground">
                  {phase() === "listening"
                    ? "请跟读，停顿后自动识别…"
                    : phase() === "passed"
                      ? `✓ 通过 (${lastPct() ?? 0}%)`
                      : phase() === "missed"
                        ? `继续加油 (${lastPct() ?? 0}%)`
                        : "播放到句末自动停顿"}
                </Text>
              }>
                <View class="flex-row items-center gap-1">
                  <SipSpinner size={11} />
                  <Text class="text-[11px] text-sip-accent font-medium">识别中…</Text>
                </View>
              </If>
            </View>

            {/* Word-by-word match feedback */}
            <If when={Boolean(words()?.length)}>
              <View class="flex-row flex-wrap gap-1 rounded-lg bg-muted/50 px-2.5 py-2">
                <Each of={words() ?? []}>
                  {(w) => (
                    <Text
                      class={
                        w().ok
                          ? "text-[12.5px] font-semibold text-emerald-700 dark:text-emerald-300"
                          : "text-[12.5px] text-muted-foreground/65"
                      }
                    >
                      {w().word}
                    </Text>
                  )}
                </Each>
              </View>
            </If>
          </If>
        </If>

        {/* Timed Pause Selector */}
        <If when={shadowSubMode() === "timed"}>
          <View class="flex-row flex-wrap items-center justify-between gap-2">
            <View class="flex-row items-center gap-1">
              <Each of={[...SHADOW_PAUSE_PRESETS]}>
                {(sec) => {
                  const active = () => shadowPauseSec() === sec();
                  return (
                    <SipButton
                      size="xs"
                      variant={() => (active() ? "primary" : "secondary")}
                      label={sec() === 0 ? "智能停顿" : `${sec()}秒`}
                      onPress={() => shadowPauseSec.set(sec())}
                    />
                  );
                }}
              </Each>
            </View>
            <If when={phase() === "waiting"}>
              <Text class="text-[11.5px] font-medium text-sip-accent tabular-nums">
                停顿倒计时 {waitLeftSec()}s
              </Text>
            </If>
          </View>
        </If>

        {/* Action Row */}
        <View class="flex-row flex-wrap items-center justify-between gap-1.5 pt-1 border-t border-border/70">
          <View class="flex-row items-center gap-1.5">
            <SipButton
              size="xs"
              variant="secondary"
              icon={Volume2}
              label="重听原声"
              onPress={retrySentence}
            />
            <If when={shadowSubMode() === "score" && status().kind !== "none"}>
              <SipButton
                size="xs"
                variant="accent"
                icon={RotateCcw}
                label="立即识别"
                loading={() => hearing()}
                loadingLabel="识别中…"
                onPress={() => void runHear()}
              />
            </If>
          </View>
          <SipButton
            size="xs"
            variant={() => (phase() === "passed" ? "success" : "primary")}
            icon={phase() === "passed" ? Check : SkipForward}
            label="下一句"
            onPress={advanceSentence}
          />
        </View>
      </View>
    </If>
  );
}
