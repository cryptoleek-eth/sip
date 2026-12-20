/**
 * [INPUT]: depends on nsh primitives (computed, Image, Text, View), briefingAudio store (activeBriefingPayload, briefingAudioSegments, currentBriefingSegment, isBriefingAudioPlaying, prevBriefingSegment, nextBriefingSegment, togglePauseBriefingAudio), briefingVideo store (briefingAssetsByDate, briefingPictorialOpen, closeBriefingPictorial, openBriefingVideoSetup), appStore (openArticleFromCommand, selectChannel, sipSettings), resolveFontFamily, sipTts, SipDialog, SipButton, Icons (zero sparkles)
 * [OUTPUT]: exports BriefingPictorialDialog — zero-wait interactive Live Pictorial stage synced to Daily Briefing TTS playback with L1 cached high-res artwork, source attribution, serif headline, soft rounded spoken-script card, one-click jump to original article, and direct CTA to export HD MP4
 * [POS]: Mounted globally in SipShell alongside BriefingMiniPlayer so users can visually browse any spoken briefing item instantly without rendering wait
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, Image, Text, View } from "nsh";
import {
  activeBriefingPayload,
  briefingAudioSegments,
  currentBriefingSegment,
  isBriefingAudioPlaying,
  nextBriefingSegment,
  prevBriefingSegment,
  togglePauseBriefingAudio,
} from "../store/briefingAudio";
import {
  briefingAssetsByDate,
  briefingPictorialOpen,
  closeBriefingPictorial,
  openBriefingVideoSetup,
} from "../store/briefingVideo";
import { openArticleFromCommand, selectChannel, sipSettings } from "../store/appStore";
import { resolveFontFamily } from "../utils/fonts";
import { SIP_ACCENT } from "../utils/tokens";
import { sipTts } from "../utils/ttsController";
import {
  BookOpen,
  Clapperboard,
  Ico,
  Pause,
  Play,
  SkipBack,
  SkipForward,
} from "./Icons";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";

export function BriefingPictorialDialog() {
  const briefing = activeBriefingPayload;
  const segments = briefingAudioSegments;
  const seg = currentBriefingSegment;
  const playing = isBriefingAudioPlaying;
  const serifFamily = computed(() => resolveFontFamily(sipSettings().fontFamily || "wenkai"));

  const segIndex = computed(() => {
    const list = segments();
    if (list.length === 0) return 0;
    return Math.max(0, Math.min(sipTts.index(), list.length - 1));
  });

  const artworkUrl = computed<string | null>(() => {
    const s = seg();
    const b = briefing();
    if (!s) return null;
    if (b && s.articleId) {
      const cached = briefingAssetsByDate()[b.date]?.items?.[s.articleId];
      if (cached && cached.length > 0 && cached[0].localUrl) {
        return cached[0].localUrl;
      }
    }
    const raw = s.image?.trim() ?? "";
    return raw.startsWith("http://") || raw.startsWith("https://") || raw.startsWith("file://")
      ? raw
      : null;
  });

  function jumpToOriginal() {
    const s = seg();
    closeBriefingPictorial();
    if (s?.articleId) {
      sipTts.pause();
      void openArticleFromCommand(s.articleId);
      return;
    }
    void selectChannel({ mode: "recommend", label: "今日细品" });
  }

  function exportAsVideo() {
    closeBriefingPictorial();
    void selectChannel({ mode: "recommend", label: "今日细品" });
    setTimeout(() => openBriefingVideoSetup(null), 120);
  }

  return (
    <SipDialog
      open={briefingPictorialOpen}
      onClose={closeBriefingPictorial}
      width={840}
      maxHeight="90%"
      testID="briefing-pictorial-dialog"
      title={() => {
        const b = briefing();
        return b ? `今日细品 · 第 ${b.issueNumber} 期 · 实时画报` : "今日细品 · 实时画报";
      }}
      subtitle={() => {
        const b = briefing();
        const total = Math.max(1, segments().length);
        return b
          ? `${b.date} ${b.weekday} · 第 ${segIndex() + 1} / ${total} 段`
          : "跟着早报同步浏览图文";
      }}
      headerExtra={
        <View class="mr-2">
          <SipButton
            size="xs"
            variant="secondary"
            icon={Clapperboard}
            label="导出高清视频"
            onPress={exportAsVideo}
          />
        </View>
      }
    >
      <View class="gap-4">
        {/* Framed Editorial Image Stage */}
        <View
          class="rounded-2xl border border-border bg-secondary/35 overflow-hidden items-center justify-center"
          style={{ height: 320, position: "relative" }}
        >
          <If
            when={Boolean(artworkUrl())}
            else={
              <View class="flex-1 w-full items-center justify-center px-12 gap-3">
                <Text class={`text-[11px] font-mono tracking-widest ${SIP_ACCENT.text}`}>
                  {seg()?.tag || "今日细品"}
                </Text>
                <Text
                  style={{ fontFamily: serifFamily() }}
                  class="text-[28px] leading-[38px] font-semibold text-foreground text-center"
                >
                  {seg()?.label || briefing()?.headline || "今日细品"}
                </Text>
                <If when={Boolean(seg()?.sourceName)}>
                  <Text class="text-[12px] text-muted-foreground">
                    {seg()?.sourceName}
                  </Text>
                </If>
              </View>
            }
          >
            <Image
              src={artworkUrl()!}
              style={{ width: "100%", height: 320 }}
              class="object-cover"
            />
          </If>

          {/* Subtle Source / Tag Pill (no left vertical bar) */}
          <If when={Boolean(seg()?.tag || seg()?.sourceName)}>
            <View
              class="rounded-full bg-black/55 px-3 py-1"
              style={{ position: "absolute", top: 14, left: 14 }}
            >
              <Text class="text-[11px] font-medium text-white">
                {[seg()?.tag, seg()?.sourceName].filter(Boolean).join(" · ")}
              </Text>
            </View>
          </If>
        </View>

        {/* Headline & Soft Rounded Spoken Script Card (Zero left vertical bar!) */}
        <View class="gap-2.5">
          <Text
            style={{ fontFamily: serifFamily() }}
            class="text-[22px] leading-[31px] font-semibold text-foreground"
          >
            {seg()?.label || briefing()?.headline || "正在播放今日细品…"}
          </Text>

          <View class="rounded-xl bg-secondary/45 px-4 py-3">
            <Text class="text-[13px] leading-[22px] text-foreground/90 line-clamp-4">
              {seg()?.text || ""}
            </Text>
          </View>
        </View>

        {/* Bottom Transport + Original Article Jump */}
        <View class="flex-row items-center justify-between gap-3 pt-1">
          <View class="flex-row items-center gap-1.5">
            <View
              role="button"
              accessibilityLabel="上一条"
              onPress={prevBriefingSegment}
              style={{ cursor: segIndex() > 0 ? "pointer" : "default", opacity: segIndex() > 0 ? 1 : 0.35 }}
              class="w-8 h-8 rounded-lg bg-secondary items-center justify-center hover:bg-muted active:opacity-75"
            >
              <Ico icon={SkipBack} size={14} class="text-foreground" />
            </View>
            <View
              role="button"
              accessibilityLabel={playing() ? "暂停播报" : "继续播报"}
              onPress={togglePauseBriefingAudio}
              style={{ cursor: "pointer" }}
              class="w-9 h-9 rounded-full bg-primary items-center justify-center hover:opacity-90 active:opacity-75"
            >
              <Ico
                icon={playing() ? Pause : Play}
                size={15}
                class="text-primary-foreground"
              />
            </View>
            <View
              role="button"
              accessibilityLabel="下一条"
              onPress={nextBriefingSegment}
              style={{
                cursor: segIndex() + 1 < segments().length ? "pointer" : "default",
                opacity: segIndex() + 1 < segments().length ? 1 : 0.35,
              }}
              class="w-8 h-8 rounded-lg bg-secondary items-center justify-center hover:bg-muted active:opacity-75"
            >
              <Ico icon={SkipForward} size={14} class="text-foreground" />
            </View>
          </View>

          {/* Clickable Segment Dots */}
          <View class="flex-row items-center gap-1.5 flex-wrap justify-center flex-1">
            <Each of={segments()}>
              {(item, idx) => (
                <View
                  role="button"
                  accessibilityLabel={`跳到第 ${idx() + 1} 段`}
                  onPress={() => sipTts.seek(idx())}
                  style={{
                    width: segIndex() === idx() ? 16 : 6,
                    height: 6,
                    borderRadius: 99,
                    cursor: "pointer",
                  }}
                  class={segIndex() === idx() ? SIP_ACCENT.dotBg : "bg-border"}
                />
              )}
            </Each>
          </View>

          <SipButton
            size="sm"
            variant="primary"
            icon={BookOpen}
            label={() => (seg()?.articleId ? "暂停并阅读原文" : "回到今日细品")}
            onPress={jumpToOriginal}
          />
        </View>
      </View>
    </SipDialog>
  );
}
