/**
 * [INPUT]: depends on nsh primitives (cleanup, PanResponder, signal, Text, View), appStore, ttsCatalog, ttsController, Icons, PlaybackControls, Popup, SipSpinner, SipTooltip, TtsVoicePopover
 * [OUTPUT]: Uses platform-specific system voices; exports TtsTransportBar zero-jitter unified read-aloud bar with sentence slider (drag preview, release commit), paused seeking, permanent follow/locate control, searchable voice picker, and live rate switching
 * [POS]: Shared read-aloud transport bar mounted in BookReaderWorkspace, ArticleReader, and DeepReader
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, PanResponder, signal, Text, View } from "nsh";
import { openSettingsPage, updateSipTypography } from "../store/appStore";
import { loadSystemVoices, systemVoices, formatTtsVoiceLabel, type TtsProfile } from "../utils/ttsCatalog";
import { sipTts } from "../utils/ttsController";
import { SIP_ACCENT, SIP_BACKDROP } from "../utils/tokens";
import {
  Compass,
  Headphones,
  Ico,
  Pause,
  Play,
  RotateCcw,
  Settings,
  SkipBack,
  SkipForward,
  Square,
  X,
} from "./Icons";
import { RateMenu } from "./PlaybackControls";
import { Popup, popupAnchor } from "./Popup";
import { SipSpinner } from "./SipArt";
import { SipTooltip } from "./SipTooltip";
import { TtsVoicePopover } from "./TtsVoicePopover";

export interface TtsTransportBarProps {
  /** Compact layout for side-panel readers like DeepReader */
  compact?: boolean;
  /** Optional custom macOS HUD backdrop (e.g. inside BookReaderWorkspace) */
  hudBackdrop?: boolean;
  /** Called when user clicks close/stop */
  onClose: () => void;
  /** Called when user clicks Locate/Return-to-reading */
  onLocate?: () => void;
  showingOriginal?: () => boolean;
  onToggleOriginal?: () => void;
  /** Optional "Read from current page" action (shown when user browsed away) */
  onReadFromHere?: () => void;
  /** Called when user clicks Restart from beginning */
  onRestart?: () => void;
  /** Optional callback after selecting a new voice profile */
  onProfileChange?: (profile: TtsProfile) => void;
  /** Optional helper hint on the right side of the status row */
  statusHint?: string;
}

export function TtsTransportBar(props: TtsTransportBarProps) {
  const voiceAnchor = popupAnchor();
  const voiceOpen = signal(false);
  const dragIndex = signal<number | null>(null);
  let trackWidth = 0;
  let dragStartX = 0;

  const total = () => sipTts.items().length;
  const currentIdx = () => {
    const t = total();
    if (t <= 0) return 0;
    return Math.max(0, Math.min(sipTts.index(), t - 1));
  };
  const displayIdx = () => dragIndex() ?? currentIdx();

  const state = () => sipTts.state();
  const isRunning = () => state() === "playing" || state() === "loading";
  const isLoading = () => state() === "loading";

  const statusText = () => {
    switch (state()) {
      case "loading":
        return "准备中";
      case "playing":
        return "朗读中";
      case "paused":
        return "已暂停";
      case "error":
        return "重试";
      case "ended":
        return "读完了";
      default:
        return "就绪";
    }
  };

  const voiceLabel = () => {
    const prof = sipTts.profile();
    return formatTtsVoiceLabel(prof.engine, prof.voice, systemVoices());
  };

  const previewFraction = () => {
    const t = total();
    if (t <= 1) return 1;
    return Math.min(1, Math.max(0, displayIdx() / (t - 1)));
  };

  const xToSentenceIndex = (x: number): number => {
    const t = total();
    if (t <= 1 || trackWidth <= 0) return 0;
    const frac = Math.min(1, Math.max(0, x / trackWidth));
    return Math.round(frac * (t - 1));
  };

  const pan = PanResponder.create({
    onStartShouldSetPanResponder: () => total() > 1,
    onPanResponderGrant: (e) => {
      dragStartX = e.nativeEvent.locationX;
      dragIndex.set(xToSentenceIndex(dragStartX));
    },
    onPanResponderMove: (_, g) => {
      dragIndex.set(xToSentenceIndex(dragStartX + g.dx));
    },
    onPanResponderRelease: () => {
      const target = dragIndex();
      dragIndex.set(null);
      if (target !== null) {
        sipTts.seek(target);
      }
    },
    onPanResponderTerminate: () => {
      dragIndex.set(null);
    },
  });

  cleanup(() => {
    dragIndex.set(null);
    voiceOpen.set(false);
  });

  const iconBtn =
    "w-7 h-7 rounded-md items-center justify-center hover:bg-accent active:opacity-75";

  return (
    <View
      macos={props.hudBackdrop ? SIP_BACKDROP.hud : undefined}
      class={
        props.compact
          ? "px-3 py-2 border-b border-border bg-card/95 gap-1.5"
          : "px-4 py-2 border-b border-border bg-sidebar/90 gap-1.5"
      }
    >
      {/* Row 1: Stable Fixed-Slot Transport Controls (Zero Layout Shift) */}
      <View class="flex-row items-center justify-between gap-2">
        <View class="flex-row items-center gap-1.5 min-w-0">
          {/* Voice Picker Trigger */}
          <View
            ref={voiceAnchor.ref}
            testID="read-voice"
            role="button"
            accessibilityLabel="切换朗读音色"
            tooltip={<SipTooltip label="切换音色与引擎" disabled={voiceOpen} />}
            style={{ cursor: "pointer" }}
            onPress={() => {
              loadSystemVoices();
              voiceOpen.update((v) => !v);
            }}
            class="flex-row items-center gap-1.5 rounded-lg border border-border bg-card px-2 h-7 hover:bg-accent active:opacity-75 max-w-[152px]"
          >
            <Ico icon={Headphones} size={12.5} class={SIP_ACCENT.icon} />
            <Text class="text-[11.5px] font-medium text-foreground line-clamp-1">
              {voiceLabel()}
            </Text>
          </View>

          {/* Previous Sentence */}
          <View
            testID="read-prev"
            role="button"
            accessibilityLabel="上一句"
            tooltip={<SipTooltip label="上一句" />}
            style={{
              cursor: currentIdx() <= 0 ? "default" : "pointer",
              opacity: currentIdx() <= 0 ? 0.38 : 1,
            }}
            class={iconBtn}
            onPress={() => {
              if (currentIdx() > 0) sipTts.skip(-1);
            }}
          >
            <Ico icon={SkipBack} size={14} class="text-muted-foreground" />
          </View>

          {/* Primary Play / Pause / Retry Button (fixed 32x32 circle: zero jitter) */}
          <View
            testID="read-toggle"
            role="button"
            accessibilityLabel={isRunning() ? "暂停朗读" : "继续朗读"}
            tooltip={
              <SipTooltip
                label={() =>
                  isRunning()
                    ? "暂停"
                    : state() === "ended"
                      ? "重新朗读"
                      : state() === "error"
                        ? "重试"
                        : "继续朗读"
                }
              />
            }
            style={{ cursor: "pointer" }}
            class="w-8 h-8 items-center justify-center rounded-full bg-primary hover:opacity-90 active:opacity-75"
            onPress={() => sipTts.toggle()}
          >
            <If
              when={isLoading()}
              else={
                <Ico
                  icon={
                    isRunning()
                      ? Pause
                      : state() === "ended" || state() === "error"
                        ? RotateCcw
                        : Play
                  }
                  size={14}
                  class="text-primary-foreground"
                />
              }
            >
              <SipSpinner size={13} color="#FAF5EC" />
            </If>
          </View>

          {/* Next Sentence */}
          <View
            testID="read-next"
            role="button"
            accessibilityLabel="下一句"
            tooltip={<SipTooltip label="下一句" />}
            style={{
              cursor: currentIdx() >= total() - 1 ? "default" : "pointer",
              opacity: currentIdx() >= total() - 1 ? 0.38 : 1,
            }}
            class={iconBtn}
            onPress={() => {
              if (currentIdx() < total() - 1) sipTts.skip(1);
            }}
          >
            <Ico icon={SkipForward} size={14} class="text-muted-foreground" />
          </View>

          {/* Live Speed Selector */}
          <RateMenu
            rate={sipTts.rate}
            reading
            change={(r) => {
              sipTts.setRate(r);
              void updateSipTypography({ readRate: r });
            }}
          />
        </View>

        {/* Middle (Wide Mode Only): Current Sentence Preview or Error */}
        <If when={!props.compact}>
          <View class="flex-1 min-w-0 px-2">
            <If
              when={Boolean(sipTts.error())}
              else={
                <Text class="line-clamp-1 text-[11.5px] text-muted-foreground">
                  {sipTts.items()[displayIdx()]?.text ?? ""}
                </Text>
              }
            >
              <Text class="line-clamp-1 text-[11.5px] text-[#B91C1C]">
                {sipTts.error()}
              </Text>
            </If>
          </View>
        </If>

        {/* Right Controls: Locate/Follow + Optional Read-Here + Settings + Stop */}
        <View class="flex-row items-center gap-1">
          <If when={Boolean(props.onToggleOriginal)}>
            <View testID="article-toggle-original" role="button"
              class="h-7 px-2 rounded-md justify-center hover:bg-accent"
              style={{ cursor: "pointer" }}
              onPress={() => props.onToggleOriginal?.()}>
              <Text class="text-[12px] text-muted-foreground">
                {props.showingOriginal?.() ? "回到朗读" : "查看原文"}
              </Text>
            </View>
          </If>
          {/* Permanent Follow / Locate Control (never shifts layout) */}
          <View
            testID="read-follow"
            role="button"
            accessibilityLabel={sipTts.follow() ? "正在跟随朗读" : "定位到当前朗读句"}
            tooltip={
              <SipTooltip
                label={() =>
                  sipTts.follow() ? "正在跟随（手动滚动自动解除）" : "回到朗读处并恢复跟随"
                }
              />
            }
            style={{ cursor: "pointer" }}
            class={
              sipTts.follow()
                ? "w-7 h-7 rounded-md items-center justify-center bg-sip-dot/12 hover:bg-sip-dot/20 active:opacity-75"
                : iconBtn
            }
            onPress={() => {
              if (!sipTts.follow()) {
                sipTts.setFollow(true);
                props.onLocate?.();
              } else {
                sipTts.setFollow(false);
              }
            }}
          >
            <Ico
              icon={Compass}
              size={14}
              class={sipTts.follow() ? SIP_ACCENT.icon : "text-muted-foreground"}
            />
          </View>

          <If when={Boolean(props.onReadFromHere) && !props.compact}>
            <View
              role="button"
              accessibilityLabel="从当前页重新朗读"
              tooltip={<SipTooltip label="从当前页读" />}
              style={{ cursor: "pointer" }}
              class="h-7 px-2 rounded-md border border-border bg-card items-center justify-center hover:bg-accent active:opacity-75"
              onPress={() => props.onReadFromHere?.()}
            >
              <Text class="text-[11px] font-medium text-foreground">从当前页读</Text>
            </View>
          </If>

          <If when={Boolean(props.onRestart) && props.compact}>
            <View
              role="button"
              accessibilityLabel="从头朗读"
              tooltip={<SipTooltip label="从头朗读" />}
              style={{ cursor: "pointer" }}
              class={iconBtn}
              onPress={() => props.onRestart?.()}
            >
              <Ico icon={RotateCcw} size={13.5} class="text-muted-foreground" />
            </View>
          </If>

          <View
            role="button"
            accessibilityLabel="朗读与音色设置"
            tooltip={<SipTooltip label="朗读与音色设置" />}
            style={{ cursor: "pointer" }}
            class={iconBtn}
            onPress={() => {
              props.onClose();
              openSettingsPage("tts");
            }}
          >
            <Ico icon={Settings} size={14} class="text-muted-foreground" />
          </View>

          <View
            testID="read-stop"
            role="button"
            accessibilityLabel="停止朗读"
            tooltip={<SipTooltip label="停止朗读" />}
            style={{ cursor: "pointer" }}
            class={iconBtn}
            onPress={props.onClose}
          >
            <Ico
              icon={props.compact ? Square : X}
              size={props.compact ? 13 : 14}
              class="text-muted-foreground"
            />
          </View>
        </View>
      </View>

      {/* Row 2: Sentence-Position Slider + Stable Status Counter */}
      <View class="flex-row items-center gap-2.5 h-5">
        <View
          role="button"
          style={{ cursor: "pointer" }}
          class="flex-row items-center gap-1 rounded px-1 py-0.5 hover:bg-accent/50 active:opacity-75"
          onPress={() => {
            sipTts.setFollow(true);
            props.onLocate?.();
          }}
        >
          <Text
            class={`text-[11px] font-medium ${SIP_ACCENT.text}`}
            style={{ fontVariant: ["tabular-nums"] }}
          >
            {statusText()} · {total() > 0 ? displayIdx() + 1 : 0} / {total()}
          </Text>
        </View>

        {/* Sentence Slider (drag previews sentence index, release seeks) */}
        <View
          testID="read-seek"
          accessibilityLabel="朗读句子进度"
          style={{ cursor: total() > 1 ? "pointer" : "default" }}
          {...pan.panHandlers}
          onLayout={(e) => {
            trackWidth = e.bounds.size.width;
          }}
          class="flex-1 py-1.5 justify-center"
        >
          <View class="h-1.5 rounded-full bg-border overflow-hidden">
            <View
              class="h-full rounded-full bg-sip-dot"
              style={{ width: `${Math.round(previewFraction() * 100)}%` }}
            />
          </View>
        </View>

        <If when={Boolean(props.statusHint)}>
          <Text class="text-[10.5px] text-muted-foreground">{props.statusHint}</Text>
        </If>
      </View>

      {/* Compact Error Row (only expands on actionable error) */}
      <If when={props.compact && Boolean(sipTts.error())}>
        <Text class="text-[11px] text-[#B91C1C] line-clamp-2">{sipTts.error()}</Text>
      </If>

      {/* Searchable Voice Picker Popup */}
      <If when={voiceOpen()}>
        <Popup anchor={voiceAnchor} align="start" close={() => voiceOpen.set(false)}>
          <TtsVoicePopover
            close={() => voiceOpen.set(false)}
            onSelectProfile={props.onProfileChange}
          />
        </Popup>
      </If>
    </View>
  );
}
