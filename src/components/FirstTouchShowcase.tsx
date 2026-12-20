/**
 * [INPUT]: depends on nsh (View, Text, If), appStore (commandOpen, selectChannel), featureTips (isFeatureTipDismissed, dismissFeatureTip), firstTouch (openShowcasePodcast, openShowcasePoster, markShowcaseDone, isShowcaseDone, completedShowcaseCount, showcaseLoadingId), tokens (SIP_ACCENT), Icons, SipArt (SipSpinner), SipTooltip
 * [OUTPUT]: exports FirstTouchShowcase (4-card zero-setup value showcase for DailyBriefingPanel) and FirstTouchQuickBar (compact single-line entry bar for default stream reader)
 * [POS]: High-leverage first-touch experience surfaces letting new users experience Sip's signature capabilities in 30 seconds with zero API key setup
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Text, View } from "nsh";
import { commandOpen, selectChannel } from "../store/appStore";
import { dismissFeatureTip, isFeatureTipDismissed } from "../store/featureTips";
import {
  completedShowcaseCount,
  isShowcaseDone,
  markShowcaseDone,
  openShowcasePodcast,
  openShowcasePoster,
  showcaseLoadingId,
  type ShowcaseCardId,
} from "../store/firstTouch";
import { SIP_ACCENT } from "../utils/tokens";
import {
  Check,
  CommandIcon,
  Headphones,
  Ico,
  Layers,
  Square,
  Subtitles,
  Volume2,
  X,
} from "./Icons";
import { SipSpinner } from "./SipArt";
import { SipButton } from "./SipButton";
import { SipTooltip } from "./SipTooltip";

export const FIRST_TOUCH_TIP_ID = "first_touch_showcase";

export interface FirstTouchShowcaseProps {
  onToggleAudioBriefing?: () => void;
  isSpeakingBriefing?: () => boolean;
  hasBriefingContent?: () => boolean;
}

export function FirstTouchShowcase(props: FirstTouchShowcaseProps) {
  function handleAudioPress() {
    if (props.onToggleAudioBriefing && (!props.hasBriefingContent || props.hasBriefingContent())) {
      props.onToggleAudioBriefing();
      void markShowcaseDone("briefing_audio");
      return;
    }
    void selectChannel({ mode: "recommend", label: "今日细品" });
    void markShowcaseDone("briefing_audio");
  }

  function renderCard(cfg: {
    id: ShowcaseCardId;
    title: string;
    subtitle: string;
    tag: string;
    icon: string;
    active?: () => boolean;
    loadingLabel?: string;
    onPress: () => void;
  }) {
    const busy = () => showcaseLoadingId() === cfg.id;
    const anyBusy = () => showcaseLoadingId() !== null;
    const done = () => isShowcaseDone(cfg.id);
    const active = () => Boolean(cfg.active && cfg.active());

    return (
      <View
        testID={`first-touch-card-${cfg.id}`}
        role="button"
        accessibilityLabel={cfg.title}
        onPress={() => {
          if (anyBusy() && !active()) return;
          cfg.onPress();
        }}
        style={{
          flex: 1,
          minWidth: 220,
          cursor: anyBusy() && !active() ? "default" : "pointer",
          opacity: anyBusy() && !busy() && !active() ? 0.6 : 1,
        }}
        class={
          active()
            ? "rounded-xl border border-sip-dot/45 bg-sip-dot/[0.06] px-3.5 py-3 gap-2 active:opacity-80"
            : "rounded-xl border border-border bg-card px-3.5 py-3 gap-2 hover:bg-secondary/50 hover:border-foreground/15 active:opacity-80"
        }
      >
        <View class="flex-row items-center justify-between gap-2">
          <View class="flex-row items-center gap-2 min-w-0 flex-1">
            <View
              style={{ width: 24, height: 24, flexShrink: 0 }}
              class={
                active()
                  ? "rounded-lg bg-sip-dot/15 items-center justify-center"
                  : "rounded-lg bg-secondary items-center justify-center"
              }
            >
              <If
                when={busy()}
                else={
                  <Ico
                    icon={active() ? Square : cfg.icon}
                    size={13}
                    class={active() ? SIP_ACCENT.text : "text-foreground/80"}
                  />
                }
              >
                <SipSpinner size={12} />
              </If>
            </View>
            <Text class="text-[11px] font-medium text-muted-foreground truncate">
              {busy() ? cfg.loadingLabel ?? "正在载入…" : cfg.tag}
            </Text>
          </View>

          <If when={done()}>
            <View class="flex-row items-center gap-0.5 rounded-full bg-emerald-500/12 px-1.5 py-0.5">
              <Ico icon={Check} size={10} class="text-emerald-600 dark:text-emerald-400" />
              <Text class="text-[10px] font-medium text-emerald-600 dark:text-emerald-400">已试</Text>
            </View>
          </If>
        </View>

        <View class="gap-0.5">
          <Text class="text-[13px] font-semibold text-foreground leading-[19px] truncate">
            {active() ? "正在播报今日早报（点击停止）" : cfg.title}
          </Text>
          <Text class="text-[11.5px] text-muted-foreground leading-[17px] line-clamp-2">
            {cfg.subtitle}
          </Text>
        </View>
      </View>
    );
  }

  return (
    <If when={!isFeatureTipDismissed(FIRST_TOUCH_TIP_ID)}>
      <View
        testID="first-touch-showcase"
        class="rounded-2xl border border-border bg-muted/40 px-4 py-3.5 gap-3"
      >
        {/* Header */}
        <View class="flex-row items-center justify-between gap-2">
          <View class="flex-row items-center gap-2 flex-wrap">
            <Text class={`text-[11.5px] font-semibold ${SIP_ACCENT.text}`}>初见细品</Text>
            <Text class="text-[11px] text-muted-foreground">·</Text>
            <Text class="text-[12px] text-foreground/85">
              免配置开箱即用，试试这些高频体验
            </Text>
            <If when={completedShowcaseCount() > 0}>
              <View class="rounded-full bg-secondary px-2 py-0.5">
                <Text class="text-[10.5px] font-mono text-muted-foreground">
                  已体验 {Math.min(4, completedShowcaseCount())}/4
                </Text>
              </View>
            </If>
          </View>

          <View
            role="button"
            accessibilityLabel="收起初见体验"
            tooltip={<SipTooltip label="收起（可在设置中重置提示）" />}
            onPress={() => void dismissFeatureTip(FIRST_TOUCH_TIP_ID)}
            style={{ width: 24, height: 24, cursor: "pointer", flexShrink: 0 }}
            class="rounded-md items-center justify-center hover:bg-secondary active:opacity-70"
          >
            <Ico icon={X} size={13} class="text-muted-foreground" />
          </View>
        </View>

        {/* 4 Zero-Setup Signature Cards */}
        <View class="flex-row flex-wrap gap-2.5">
          {renderCard({
            id: "zhangxiaojun",
            tag: "中文播客 · 零等待精读",
            title: "张小珺最新一期 · 5 分钟精读",
            subtitle: "长访谈直出中文精读，点时间码跳原声",
            icon: Headphones,
            loadingLabel: "正在打开最新一期…",
            onPress: () => void openShowcasePodcast("zhangxiaojun"),
          })}
          {renderCard({
            id: "lex",
            tag: "英文视频 · 双语点词",
            title: "Lex Fridman · 画面点词精听",
            subtitle: "双语字幕叠加，点词秒弹插画词卡",
            icon: Subtitles,
            loadingLabel: "正在打开最新一期…",
            onPress: () => void openShowcasePodcast("lex"),
          })}
          {renderCard({
            id: "briefing_audio",
            tag: "每日语音 · 即点即听",
            title: "听 1 分钟今日细品早报",
            subtitle: "听今日 3 篇精读 + 10 条速览",
            icon: Volume2,
            active: props.isSpeakingBriefing,
            onPress: handleAudioPress,
          })}
          {renderCard({
            id: "poster",
            tag: "知识出片 · 48 款模板",
            title: "金句海报工坊",
            subtitle: "选一句金句，一键出 3:4 杂志海报",
            icon: Layers,
            onPress: () => openShowcasePoster(),
          })}
        </View>

        {/* Universal Paste-Link Promise */}
        <View class="flex-row items-center justify-between gap-2 pt-0.5">
          <View
            role="button"
            accessibilityLabel="打开全局搜索或粘贴链接"
            onPress={() => commandOpen.set(true)}
            style={{ cursor: "pointer" }}
            class="flex-row items-center gap-1.5 rounded-lg px-1.5 py-0.5 hover:bg-secondary/70 active:opacity-75"
          >
            <Ico icon={CommandIcon} size={11.5} class="text-muted-foreground" />
            <Text class="text-[11.5px] text-muted-foreground">
              按 ⌘K 粘贴任意链接即可精读
            </Text>
          </View>
        </View>
      </View>
    </If>
  );
}

/**
 * Compact single-line showcase bar shown in the default curated article reader
 * until dismissed, giving first-time users a 1-click path into Zhang Xiaojun's
 * latest deep-read episode or Today's Briefing.
 */
export function FirstTouchQuickBar() {
  const loadingZhang = () => showcaseLoadingId() === "zhangxiaojun";
  return (
    <If when={!isFeatureTipDismissed(FIRST_TOUCH_TIP_ID)}>
      <View
        testID="first-touch-quick-bar"
        class="border-b border-border bg-muted/45 px-4 py-2 flex-row items-center justify-between gap-2.5"
      >
        <View class="flex-row items-center gap-2 flex-1 min-w-0">
          <Ico icon={Headphones} size={13} class={SIP_ACCENT.text} />
          <Text class="text-[12px] text-foreground/85 flex-1 truncate">
            初见细品？零配置试读播客、英文点词或听今日早报
          </Text>
        </View>

        <View class="flex-row items-center gap-1.5" style={{ flexShrink: 0 }}>
          <SipButton
            testID="first-touch-open-zhang"
            label={loadingZhang() ? "载入中…" : "精读张小珺最新一期"}
            variant="primary"
            size="xs"
            loading={loadingZhang}
            onPress={() => void openShowcasePodcast("zhangxiaojun")}
          />
          <SipButton
            testID="first-touch-open-briefing"
            label="看全部体验"
            variant="ghost"
            size="xs"
            onPress={() => void selectChannel({ mode: "recommend", label: "今日细品" })}
          />
          <View
            role="button"
            accessibilityLabel="收起提示"
            tooltip={<SipTooltip label="不再提示" />}
            onPress={() => void dismissFeatureTip(FIRST_TOUCH_TIP_ID)}
            style={{ width: 22, height: 22, cursor: "pointer", flexShrink: 0 }}
            class="rounded-md items-center justify-center hover:bg-secondary active:opacity-70"
          >
            <Ico icon={X} size={12} class="text-muted-foreground" />
          </View>
        </View>
      </View>
    </If>
  );
}
