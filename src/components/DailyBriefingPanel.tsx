/**
 * [INPUT]: depends on nsh primitives (View, Text, Scroll, Image, If, Each, signal, computed), sipApi, appStore (notify, sipSettings), types (DailyBriefingPayload, BriefingDeepItem, BriefingQuickItem), SIP_ACCENT, resolveFontFamily, BriefingQuickSection, SipSpinner, SipEmptyState, SipTooltip, Icons
 * [OUTPUT]: exports DailyBriefingPanel rendering the crisp Monocle-style "今日细品" magazine (compact left-aligned double-rule masthead with live 2px progress filament, 1+2 asymmetric rounded-2xl card spread fitting all 3 deep reads above the fold with full-bleed 232px lead cover / typographic plate & whole-card click-to-read, de-boxed ghost actions, delegated BriefingQuickSection, and colophon)
 * [POS]: Primary default view inside ForYouView ("今日细品"), balancing print-magazine craft with crisp desktop surface hierarchy
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, effect, Image, Scroll, signal, Text, View } from "nsh";
import { sipApi } from "../api/client";
import { notify, sipSettings } from "../store/appStore";
import {
  briefingAudioExportDone,
  briefingAudioExporting,
  briefingAudioExportStage,
  currentBriefingSegment,
  exportBriefingAudio,
  isBriefingAudioPlaying,
  toggleBriefingAudio,
} from "../store/briefingAudio";
import {
  briefingVideoByDate,
  briefingVideoJobsByDate,
  formatShortDuration,
  getPrimaryVariantForDate,
  loadBriefingVideoContext,
  openBriefingVideoSetup,
  openBriefingVideoStudio,
  videoStageShortLabel,
} from "../store/briefingVideo";
import type { BriefingDeepItem, BriefingQuickItem, DailyBriefingPayload } from "../types";
import { resolveFontFamily } from "../utils/fonts";
import { t } from "../utils/i18n";
import { SIP_ACCENT } from "../utils/tokens";
import { BriefingQuickSection, type GroupedBriefs } from "./BriefingQuickSection";
import { BriefingVideoSetupDialog } from "./BriefingVideoSetupDialog";
import { BriefingVideoStudioDialog } from "./BriefingVideoStudioDialog";
import { FirstTouchShowcase } from "./FirstTouchShowcase";
import {
  BookOpen,
  Check,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Download,
  EyeOff,
  Ico,
  Play,
  RefreshCw,
  Square,
  Volume2,
} from "./Icons";
import { SipSpinner } from "./SipArt";
import { SipEmptyState } from "./SipEmptyState";
import { SipTooltip } from "./SipTooltip";

export interface BriefingOpenTarget {
  kind: "deep" | "brief" | "hot";
  id: string;
  title: string;
  badge: string;
}

interface DailyBriefingPanelProps {
  briefing: () => DailyBriefingPayload | null;
  loading: () => boolean;
  aiUpgrading?: () => boolean;
  onBriefingChange: (next: DailyBriefingPayload) => void;
  onRegenerate: () => void;
  onSelectDate?: (date: string | null) => void;
  onOpenArticleInPlace: (target: BriefingOpenTarget) => void;
}

export function DailyBriefingPanel(props: DailyBriefingPanelProps) {
  const briefMode = signal<"scan" | "detail">("detail");
  const unreadOnly = signal(false);
  const expandedIds = signal<Record<string, boolean>>({});
  const mutedIds = signal<Record<string, boolean>>({});
  const promotedIds = signal<Record<string, boolean>>({});
  const replacingDeepId = signal<string | null>(null);
  const dismissedDeepIds = signal<string[]>([]);
  const markingAll = signal(false);
  const hiddenImages = signal<Record<string, boolean>>({});
  let lastBriefingDate = "";
  effect(() => {
    const d = props.briefing()?.date ?? "";
    if (d && d !== lastBriefingDate) {
      lastBriefingDate = d;
      expandedIds.set({});
      mutedIds.set({});
      promotedIds.set({});
      dismissedDeepIds.set([]);
      unreadOnly.set(false);
    }
  });

  const isSpeakingBriefing = isBriefingAudioPlaying;
  const isItemCurrentlySpoken = (articleId: string) =>
    currentBriefingSegment()?.articleId === articleId;

  function toggleAudioBriefing() {
    toggleBriefingAudio(props.briefing());
  }

  const videoJobForDate = computed(() => {
    const d = props.briefing()?.date;
    if (!d) return null;
    const j = briefingVideoJobsByDate()[d];
    return j?.status === "running" ? j : null;
  });

  const primaryVideoVariant = computed(() => {
    const d = props.briefing()?.date;
    if (!d) return null;
    // Touch reactive signal so UI updates immediately when state loads
    void briefingVideoByDate()[d];
    return getPrimaryVariantForDate(d);
  });

  let lastVideoCtxKey = "";
  effect(() => {
    const cur = props.briefing();
    if (!cur?.date) return;
    const key = `${cur.date}|${cur.generatedByAi ? "1" : "0"}`;
    if (key === lastVideoCtxKey) return;
    lastVideoCtxKey = key;
    void loadBriefingVideoContext(cur);
  });

  // Past-issue archive navigation
  const availableDates = computed(() => props.briefing()?.availableDates ?? []);
  const currentDateIndex = computed(() => {
    const curDate = props.briefing()?.date ?? "";
    const list = availableDates();
    return list.indexOf(curDate);
  });
  const prevIssueDate = computed(() => {
    const idx = currentDateIndex();
    return idx > 0 ? availableDates()[idx - 1] : null;
  });
  const nextIssueDate = computed(() => {
    const idx = currentDateIndex();
    const list = availableDates();
    return idx >= 0 && idx < list.length - 1 ? list[idx + 1] : null;
  });

  function visibleImage(url?: string | null): string | null {
    const clean = url?.trim() ?? "";
    if (!clean || !(clean.startsWith("http://") || clean.startsWith("https://"))) return null;
    if (hiddenImages()[clean]) return null;
    return clean;
  }

  function hideImage(url: string) {
    if (hiddenImages()[url]) return;
    hiddenImages.update((m) => ({ ...m, [url]: true }));
  }

  function handleThumbLoad(
    url: string,
    e: { size?: { width?: number; height?: number } },
    minW = 64,
    minH = 48,
  ) {
    const w = e?.size?.width ?? 0;
    const h = e?.size?.height ?? 0;
    if (w > 0 && h > 0 && (w < minW || h < minH)) {
      hideImage(url);
    }
  }

  const serifFamily = computed(() => resolveFontFamily(sipSettings().fontFamily || "wenkai"));
  const deepReads = computed(() => props.briefing()?.deepReads ?? []);
  const briefs = computed(() => props.briefing()?.briefs ?? []);
  const hotNews = computed(() => props.briefing()?.hotNews ?? []);
  const deepDoneCount = computed(() => deepReads().filter((d) => d.isRead).length);
  const briefDoneCount = computed(() => briefs().filter((b) => b.isRead).length);
  const totalMinutes = computed(() => {
    const deepMins = deepReads().reduce((sum, d) => sum + (d.minutes || 6), 0);
    return deepMins + (briefs().length > 0 ? 3 : 0);
  });

  const progressRatio = computed(() => {
    const total = deepReads().length + briefs().length;
    if (total === 0) return 0;
    return Math.min(1, (deepDoneCount() + briefDoneCount()) / total);
  });

  const allCompleted = computed(() => {
    const dr = deepReads();
    const br = briefs();
    return (dr.length > 0 || br.length > 0) && deepDoneCount() === dr.length && briefDoneCount() === br.length;
  });

  const groupedBriefs = computed<GroupedBriefs[]>(() => {
    const groups: GroupedBriefs[] = [];
    const map = new Map<string, Array<{ item: BriefingQuickItem; index: number }>>();
    const filterUnread = unreadOnly();
    for (const item of briefs()) {
      if (filterUnread && item.isRead) continue;
      const key = item.group || "今日动态";
      if (!map.has(key)) {
        const arr: Array<{ item: BriefingQuickItem; index: number }> = [];
        map.set(key, arr);
        groups.push({ group: key, items: arr });
      }
      map.get(key)!.push({ item, index: 0 });
    }
    // Always assign sequential 01..N numbers AFTER grouping so order never jumps (e.g. 01 -> 02 -> 10)
    let seq = 0;
    for (const g of groups) {
      for (const entry of g.items) {
        seq += 1;
        entry.index = seq;
      }
    }
    return groups;
  });

  function patchDeepRead(id: string, isRead: boolean) {
    const cur = props.briefing();
    if (!cur) return;
    props.onBriefingChange({
      ...cur,
      deepReads: cur.deepReads.map((d) => (d.id === id ? { ...d, isRead } : d)),
    });
  }

  function patchBriefRead(id: string, isRead: boolean) {
    const cur = props.briefing();
    if (!cur) return;
    props.onBriefingChange({
      ...cur,
      briefs: cur.briefs.map((b) => (b.id === id ? { ...b, isRead } : b)),
    });
  }

  async function openDeepArticle(item: BriefingDeepItem) {
    void sipApi
      .recordBehaviorEvent({
        itemId: item.id,
        itemKind: "article",
        sourceId: item.sourceId,
        eventType: "open",
        value: 1,
        metaText: `${item.title} ${item.hook.slice(0, 120)}`,
      })
      .catch(() => {});
    props.onOpenArticleInPlace({
      kind: "deep",
      id: item.id,
      title: item.title,
      badge: item.tag || item.slotNote || "必精读",
    });
  }

  async function toggleDeepReadStatus(item: BriefingDeepItem) {
    const next = !item.isRead;
    patchDeepRead(item.id, next);
    try {
      await sipApi.markBriefingItemsRead([item.id], next);
      notify(next ? `已完成细品：${item.title}` : `已恢复未读：${item.title}`);
    } catch {
      patchDeepRead(item.id, !next);
    }
  }

  async function replaceDeepItem(item: BriefingDeepItem) {
    if (replacingDeepId()) return;
    replacingDeepId.set(item.id);
    const nextExcluded = [...dismissedDeepIds(), item.id];
    dismissedDeepIds.set(nextExcluded);
    try {
      const updated = await sipApi.replaceBriefingDeepItem(item.id, nextExcluded);
      props.onBriefingChange(updated);
      notify(`已减少「${item.sourceName} / ${item.tag}」类推荐，并为你换了一篇`);
    } catch (e) {
      notify(`换篇失败：${String(e)}`, "error");
    } finally {
      replacingDeepId.set(null);
    }
  }

  async function openBriefArticle(item: BriefingQuickItem) {
    promotedIds.update((m) => ({ ...m, [item.id]: true }));
    void sipApi
      .recordBehaviorEvent({
        itemId: item.id,
        itemKind: "article",
        sourceId: item.sources[0] ?? "",
        eventType: "more_like",
        value: 1,
        metaText: `${item.headline} ${item.summary.slice(0, 120)}`,
      })
      .catch(() => {});
    props.onOpenArticleInPlace({
      kind: "brief",
      id: item.id,
      title: item.headline,
      badge: item.group || "速览展开",
    });
  }

  async function toggleBriefReadStatus(item: BriefingQuickItem) {
    const ids = item.articleIds.length > 0 ? item.articleIds : [item.id];
    const next = !item.isRead;
    patchBriefRead(item.id, next);
    try {
      await sipApi.markBriefingItemsRead(ids, next);
      notify(next ? "已标为已阅" : "已恢复未阅");
    } catch {
      patchBriefRead(item.id, !next);
    }
  }

  async function muteBriefItem(item: BriefingQuickItem) {
    const next = !mutedIds()[item.id];
    mutedIds.update((m) => ({ ...m, [item.id]: next }));
    if (next) {
      try {
        await sipApi.recordBehaviorEvent({
          itemId: item.id,
          itemKind: "article",
          sourceId: item.sources[0] ?? "",
          eventType: "not_interested",
          value: 1,
          metaText: item.headline,
        });
        notify("已记录偏好：后续将减少此类推送");
      } catch {
        // silent
      }
    }
  }

  async function markAllBriefsRead() {
    const cur = props.briefing();
    if (!cur || cur.briefs.length === 0 || markingAll()) return;
    const target = !cur.briefs.every((b) => b.isRead);
    const allIds = cur.briefs.flatMap((b) => (b.articleIds.length > 0 ? b.articleIds : [b.id]));
    const prev = cur;
    markingAll.set(true);
    props.onBriefingChange({
      ...cur,
      briefs: cur.briefs.map((b) => ({ ...b, isRead: target })),
    });
    try {
      await sipApi.markBriefingItemsRead(allIds, target);
      notify(target ? "今日速览已全部标为已阅" : "已重置今日速览状态");
    } catch (e) {
      props.onBriefingChange(prev);
      notify(`操作失败：${String(e)}`, "error");
    } finally {
      markingAll.set(false);
    }
  }

  function renderDeepActions(item: BriefingDeepItem, primary: boolean) {
    return (
      <View class="flex-row items-center gap-1">
        <View
          onPress={() => openBriefingVideoSetup(item.id)}
          role="button"
          accessibilityLabel={`将「${item.title}」制作为短视频`}
          tooltip={<SipTooltip label="单篇制作短视频" />}
          style={{ cursor: "pointer" }}
          class="rounded-lg px-2 py-1 hover:bg-secondary active:opacity-75"
        >
          <Ico icon={Clapperboard} size={11.5} class="text-muted-foreground" />
        </View>

        <View
          onPress={() => void replaceDeepItem(item)}
          role="button"
          accessibilityLabel="不感兴趣，换一篇"
          tooltip={<SipTooltip label="不感兴趣 · 换一篇并减少此类推荐" />}
          style={{ cursor: "pointer" }}
          class="flex-row items-center gap-1 rounded-lg px-2 py-1 hover:bg-secondary active:opacity-75"
        >
          <If
            when={replacingDeepId() === item.id}
            else={<Ico icon={EyeOff} size={11.5} class="text-muted-foreground" />}
          >
            <SipSpinner size={10.5} />
          </If>
          <Text class="text-[11px] text-muted-foreground">
            {replacingDeepId() === item.id ? "换篇中…" : "换一篇"}
          </Text>
        </View>

        <View
          onPress={() => void toggleDeepReadStatus(item)}
          role="button"
          accessibilityLabel={item.isRead ? "恢复未读" : "标记已读"}
          style={{ cursor: "pointer" }}
          class="rounded-lg px-2 py-1 hover:bg-secondary active:opacity-75"
        >
          <Text
            class={
              item.isRead
                ? "text-[11px] font-medium text-emerald-600 dark:text-emerald-400"
                : "text-[11px] text-muted-foreground"
            }
          >
            {item.isRead ? "✓ 已细品" : "已读"}
          </Text>
        </View>

        <View
          onPress={() => void openDeepArticle(item)}
          role="button"
          accessibilityLabel={`开始细品 ${item.title}`}
          style={{ cursor: "pointer" }}
          class={
            primary
              ? "flex-row items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 ml-1 hover:opacity-90 active:opacity-75"
              : "flex-row items-center gap-1 rounded-lg bg-secondary px-2.5 py-1 ml-0.5 hover:bg-muted active:opacity-75"
          }
        >
          <If when={primary}>
            <Ico icon={BookOpen} size={12.5} class="text-primary-foreground" />
          </If>
          <Text
            class={
              primary
                ? "text-[11.5px] font-medium text-primary-foreground"
                : "text-[11.5px] font-medium text-foreground"
            }
          >
            开始细品
          </Text>
        </View>
      </View>
    );
  }

  function renderLeadCard(item: BriefingDeepItem) {
    const leadImg = () => visibleImage(item.image);
    const issueNo = () => String(props.briefing()?.issueNumber ?? 1).padStart(2, "0");
    return (
      <View
        class={
          isItemCurrentlySpoken(item.id)
            ? "flex-1 rounded-2xl border border-sip-accent bg-card overflow-hidden justify-between"
            : item.isRead
              ? "flex-1 rounded-2xl border border-border bg-card overflow-hidden justify-between opacity-65"
              : "flex-1 rounded-2xl border border-border bg-card overflow-hidden justify-between"
        }
        style={{ minWidth: 320 }}
      >
        <View
          onPress={() => void openDeepArticle(item)}
          role="button"
          accessibilityLabel={`阅读头条：${item.title}`}
          style={{ cursor: "pointer" }}
          class="flex-1 hover:bg-secondary/20 active:opacity-90"
        >
          <If
            when={Boolean(leadImg())}
            else={
              <View
                style={{ minHeight: 144 }}
                class="w-full bg-secondary/50 border-b border-border/60 px-6 py-5 justify-between gap-3"
              >
                <View class="flex-row items-center justify-between">
                  <Text class={`text-[11px] font-medium ${SIP_ACCENT.text}`}>
                    第 {issueNo()} 期 · 头条导读
                  </Text>
                </View>
                <Text
                  style={{ fontFamily: serifFamily() }}
                  class="text-[15.5px] leading-[25px] text-foreground/85 line-clamp-2"
                >
                  “{item.why}”
                </Text>
              </View>
            }
          >
            <View style={{ height: 244 }} class="w-full bg-muted/60 border-b border-border/55 overflow-hidden">
              <Image
                src={leadImg()!}
                fadeDuration={160}
                onLoad={(e) => handleThumbLoad(leadImg()!, e, 160, 90)}
                onError={() => hideImage(leadImg()!)}
                style={{ width: "100%", height: 244, objectFit: "cover" }}
              />
            </View>
          </If>

          <View class="p-6 pb-4 gap-3.5">
            <View class="flex-row items-center justify-between gap-2">
              <View class="flex-row items-center gap-2">
                <View class="rounded-md px-2 py-0.5 bg-sip-dot/12">
                  <Text class={`text-[11px] font-medium ${SIP_ACCENT.text}`}>{item.slotNote || "今日头条"}</Text>
                </View>
                <Text class="text-[11.5px] text-muted-foreground">{item.tag}</Text>
              </View>
              <Text class="text-[11px] font-mono text-muted-foreground">{item.minutes} 分钟细读</Text>
            </View>

            <View class="gap-2.5">
              <View class="gap-1">
                <Text
                  style={{ fontFamily: serifFamily() }}
                  class={
                    item.isRead
                      ? "text-[24px] leading-[34px] font-semibold text-muted-foreground"
                      : "text-[24px] leading-[34px] font-semibold text-foreground"
                  }
                >
                  {item.title}
                </Text>
                <If when={Boolean(item.titleOrig && item.titleOrig !== item.title)}>
                  <Text class="text-[12px] leading-[18px] text-muted-foreground/75 line-clamp-1">
                    {item.titleOrig}
                  </Text>
                </If>
              </View>
              <Text class="text-[14px] leading-[23px] text-muted-foreground">{item.hook}</Text>
            </View>

            <If when={Boolean(leadImg())}>
              <View class="rounded-xl bg-secondary/55 px-4 py-3 gap-1">
                <Text class="text-[11px] font-medium text-foreground/65">为你挑选</Text>
                <Text class="text-[12.5px] leading-[20px] text-foreground/88">{item.why}</Text>
              </View>
            </If>
          </View>
        </View>

        <View class="px-6 pb-4 pt-1">
          <View class="flex-row items-center justify-between gap-3 pt-3 border-t border-border/65">
            <View
              onPress={() => void openDeepArticle(item)}
              role="button"
              style={{ cursor: "pointer" }}
              class="flex-1 min-w-0 py-0.5"
            >
              <Text class="text-[12px] text-muted-foreground line-clamp-1">{item.sourceName}</Text>
            </View>
            {renderDeepActions(item, true)}
          </View>
        </View>
      </View>
    );
  }

  function renderSecondaryCard(item: BriefingDeepItem, rank: number) {
    const thumbImg = () => visibleImage(item.image);
    return (
      <View
        class={
          isItemCurrentlySpoken(item.id)
            ? "flex-1 rounded-2xl border border-sip-accent bg-card overflow-hidden justify-between"
            : item.isRead
              ? "flex-1 rounded-2xl border border-border bg-card overflow-hidden justify-between opacity-65"
              : "flex-1 rounded-2xl border border-border bg-card overflow-hidden justify-between"
        }
      >
        <View
          onPress={() => void openDeepArticle(item)}
          role="button"
          accessibilityLabel={`开始细品：${item.title}`}
          style={{ cursor: "pointer" }}
          class="flex-1 p-5 pb-3 gap-2.5 hover:bg-secondary/20 active:opacity-90"
        >
          <View class="flex-row items-center justify-between gap-2">
            <View class="flex-row items-center gap-2">
              <Text class={`text-[11px] font-mono font-semibold ${SIP_ACCENT.text}`}>0{rank}</Text>
              <View class="rounded-md bg-secondary px-2 py-0.5">
                <Text class="text-[11px] font-medium text-secondary-foreground">{item.tag}</Text>
              </View>
              <Text class="text-[11px] text-muted-foreground">{item.slotNote}</Text>
            </View>
            <Text class="text-[10.5px] font-mono text-muted-foreground">{item.minutes} MIN</Text>
          </View>

          <View class="flex-row items-start gap-3.5">
            <View class="flex-1 min-w-0 gap-1.5">
              <View class="gap-0.5">
                <Text
                  style={{ fontFamily: serifFamily() }}
                  class={
                    item.isRead
                      ? "text-[16.5px] leading-[24px] font-semibold text-muted-foreground"
                      : "text-[16.5px] leading-[24px] font-semibold text-foreground"
                  }
                >
                  {item.title}
                </Text>
                <If when={Boolean(item.titleOrig && item.titleOrig !== item.title)}>
                  <Text class="text-[11.5px] leading-[17px] text-muted-foreground/80 line-clamp-1">
                    {item.titleOrig}
                  </Text>
                </If>
              </View>

              <Text class="text-[12.5px] leading-[19.5px] text-muted-foreground line-clamp-2">
                {item.hook}
              </Text>
            </View>

            <If when={Boolean(thumbImg())}>
              <View
                style={{ width: 116, height: 86, flexShrink: 0 }}
                class="rounded-xl overflow-hidden border border-border/75 bg-muted/60"
              >
                <Image
                  src={thumbImg()!}
                  fadeDuration={140}
                  onLoad={(e) => handleThumbLoad(thumbImg()!, e, 80, 60)}
                  onError={() => hideImage(thumbImg()!)}
                  style={{ width: 116, height: 86, objectFit: "cover" }}
                />
              </View>
            </If>
          </View>

          <Text class="text-[11.5px] leading-[18px] text-foreground/75 line-clamp-2">
            关联 · {item.why}
          </Text>
        </View>

        <View class="px-5 pb-3.5 pt-1">
          <View class="flex-row items-center justify-between gap-2 pt-2.5 border-t border-border/65">
            <View
              onPress={() => void openDeepArticle(item)}
              role="button"
              style={{ cursor: "pointer" }}
              class="flex-1 min-w-0 py-0.5"
            >
              <Text class="text-[11.5px] text-muted-foreground line-clamp-1">{item.sourceName}</Text>
            </View>
            {renderDeepActions(item, false)}
          </View>
        </View>
      </View>
    );
  }

  return (
    <View class="flex-1 min-h-0">
    <Scroll class="flex-1" contentStyle={{ paddingHorizontal: 28, paddingVertical: 22, gap: 24 }}>
      <View class="w-full gap-7 self-center" style={{ maxWidth: 1000 }}>
        {/* Loading State */}
        <If when={props.loading() && !props.briefing()}>
          <View class="py-20 items-center justify-center gap-3">
            <SipSpinner size={24} />
            <Text style={{ fontFamily: serifFamily() }} class="text-[14px] font-medium text-foreground">
              {t("briefing.building")}
            </Text>
            <Text class="text-[12px] text-muted-foreground">
              {t("briefing.buildingHint")}
            </Text>
          </View>
        </If>

        {/* Empty State */}
        <If when={!props.loading() && (!props.briefing() || (deepReads().length === 0 && briefs().length === 0))}>
          <FirstTouchShowcase
            onToggleAudioBriefing={toggleAudioBriefing}
            isSpeakingBriefing={isSpeakingBriefing}
            hasBriefingContent={() => false}
          />
          <SipEmptyState
            kind="compass"
            title={t("briefing.emptyTitle")}
            hint={t("briefing.emptyHint")}
          />
        </If>

        {/* Loaded Magazine Issue */}
        <If when={Boolean(props.briefing()) && (deepReads().length > 0 || briefs().length > 0)}>
          {/* Compact Left-Aligned Print Masthead with Double Rule + Live 2px Progress */}
          <View class="gap-3">
            <View class="flex-row items-center justify-between flex-wrap gap-2">
              <View class="flex-row items-center gap-2">
                <Text class="text-[12px] font-semibold text-foreground">{t("foryou.title")}</Text>
                <Text class="text-[11px] text-muted-foreground">·</Text>
                <View class="flex-row items-center gap-1">
                  <If when={availableDates().length > 1}>
                    <View
                      onPress={() => {
                        const prev = prevIssueDate();
                        if (prev) props.onSelectDate?.(prev);
                      }}
                      role="button"
                      accessibilityLabel="上一期"
                      tooltip={<SipTooltip label={prevIssueDate() ? `查看前一期 (${prevIssueDate()})` : "已是最早一期"} />}
                      style={{ cursor: prevIssueDate() ? "pointer" : "default" }}
                      class={prevIssueDate() ? "rounded p-0.5 hover:bg-secondary active:opacity-75" : "rounded p-0.5 opacity-30"}
                    >
                      <Ico icon={ChevronLeft} size={13} class="text-muted-foreground" />
                    </View>
                  </If>
                  <Text class="text-[12px] text-muted-foreground">
                    {props.briefing()!.date} {props.briefing()!.weekday}
                  </Text>
                  <If when={availableDates().length > 1}>
                    <View
                      onPress={() => {
                        const next = nextIssueDate();
                        if (next) props.onSelectDate?.(next);
                      }}
                      role="button"
                      accessibilityLabel="下一期"
                      tooltip={<SipTooltip label={nextIssueDate() ? `查看下一期 (${nextIssueDate()})` : "已是最新一期"} />}
                      style={{ cursor: nextIssueDate() ? "pointer" : "default" }}
                      class={nextIssueDate() ? "rounded p-0.5 hover:bg-secondary active:opacity-75" : "rounded p-0.5 opacity-30"}
                    >
                      <Ico icon={ChevronRight} size={13} class="text-muted-foreground" />
                    </View>
                  </If>
                </View>
                <Text class="text-[11px] text-muted-foreground">·</Text>
                <Text class="text-[12px] text-muted-foreground">
                  {t("briefing.issueNo", { n: props.briefing()!.issueNumber })}
                </Text>
              </View>

              <View class="flex-row items-center gap-2.5">
                <If when={Boolean(props.aiUpgrading && props.aiUpgrading())}>
                  <View class="flex-row items-center gap-1.5 rounded-full bg-secondary px-2.5 py-0.5">
                    <SipSpinner size={11} />
                    <Text class="text-[11px] text-foreground">{t("briefing.aiCurating")}</Text>
                  </View>
                </If>
                <View
                  onPress={toggleAudioBriefing}
                  role="button"
                  accessibilityLabel={isSpeakingBriefing() ? t("briefing.stopBriefing") : t("briefing.listenBriefing")}
                  tooltip={<SipTooltip label={() => (isSpeakingBriefing() ? t("briefing.stopBriefing") : t("briefing.listenBriefing"))} />}
                  style={{ cursor: "pointer" }}
                  class={
                    isSpeakingBriefing()
                      ? "flex-row items-center gap-1.5 rounded-full bg-sip-dot/15 px-2.5 py-0.5 active:opacity-75"
                      : "flex-row items-center gap-1.5 rounded-full bg-secondary px-2.5 py-0.5 hover:bg-muted active:opacity-75"
                  }
                >
                  <Ico
                    icon={isSpeakingBriefing() ? Square : Volume2}
                    size={11.5}
                    class={isSpeakingBriefing() ? SIP_ACCENT.text : "text-foreground/80"}
                  />
                  <Text class={isSpeakingBriefing() ? `text-[11px] font-medium ${SIP_ACCENT.text}` : "text-[11px] font-medium text-foreground/85"}>
                    {isSpeakingBriefing() ? t("briefing.stopBriefing") : t("briefing.listenBriefing")}
                  </Text>
                </View>
                <View
                  testID="briefing-masthead-download"
                  onPress={() => void exportBriefingAudio(props.briefing())}
                  role="button"
                  accessibilityLabel={
                    briefingAudioExporting()
                      ? "取消下载完整早报音频"
                      : briefingAudioExportDone()
                        ? "已保存至下载文件夹"
                        : "下载完整早报音频"
                  }
                  tooltip={
                    <SipTooltip
                      label={() =>
                        briefingAudioExporting()
                          ? "正在生成完整音频，点击取消"
                          : briefingAudioExportDone()
                            ? "已保存至「下载」文件夹"
                            : "下载完整早报音频（含章节与响度均衡）"
                      }
                    />
                  }
                  style={{ cursor: "pointer" }}
                  class={
                    briefingAudioExporting()
                      ? "flex-row items-center gap-1.5 rounded-full bg-secondary px-2.5 py-0.5 hover:bg-muted active:opacity-75"
                      : briefingAudioExportDone()
                        ? "flex-row items-center gap-1 rounded-full bg-secondary px-2.5 py-0.5 active:opacity-75"
                        : "flex-row items-center justify-center rounded-full bg-secondary px-2 py-0.5 hover:bg-muted active:opacity-75"
                  }
                >
                  <If
                    when={briefingAudioExporting()}
                    else={
                      <If
                        when={briefingAudioExportDone()}
                        else={<Ico icon={Download} size={11.5} class="text-foreground/80" />}
                      >
                        <Ico icon={Check} size={11.5} class="text-emerald-600 dark:text-emerald-400" />
                        <Text class="text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                          已保存
                        </Text>
                      </If>
                    }
                  >
                    <SipSpinner size={11} />
                    <Text class="text-[11px] font-medium text-foreground/85">
                      {briefingAudioExportStage() || "合成中…"}
                    </Text>
                  </If>
                </View>
                <View
                  testID="briefing-masthead-video"
                  onPress={() => {
                    if (videoJobForDate()) {
                      openBriefingVideoSetup(null);
                      return;
                    }
                    const ready = primaryVideoVariant();
                    if (ready) {
                      openBriefingVideoStudio(ready.key);
                      return;
                    }
                    openBriefingVideoSetup(null);
                  }}
                  role="button"
                  accessibilityLabel={
                    videoJobForDate()
                      ? "查看视频早报制片进度"
                      : primaryVideoVariant()
                        ? "打开本期视频早报放映室"
                        : "生成本期视频早报"
                  }
                  tooltip={
                    <SipTooltip
                      label={() =>
                        videoJobForDate()
                          ? `${videoJobForDate()!.message} · 点击查看详情`
                          : primaryVideoVariant()
                            ? "打开放映室：调分镜、导 MP4 或复制文案"
                            : "生成今日细品视频早报"
                      }
                    />
                  }
                  style={{ cursor: "pointer" }}
                  class={
                    primaryVideoVariant() && !videoJobForDate()
                      ? "flex-row items-center gap-1.5 rounded-full bg-sip-dot/15 px-2.5 py-0.5 active:opacity-75"
                      : "flex-row items-center gap-1.5 rounded-full bg-secondary px-2.5 py-0.5 hover:bg-muted active:opacity-75"
                  }
                >
                  <If
                    when={Boolean(videoJobForDate())}
                    else={
                      <If
                        when={Boolean(primaryVideoVariant())}
                        else={
                          <>
                            <Ico icon={Clapperboard} size={11.5} class="text-foreground/80" />
                            <Text class="text-[11px] font-medium text-foreground/85">
                              视频早报
                            </Text>
                          </>
                        }
                      >
                        <Ico icon={Play} size={11} class={SIP_ACCENT.text} />
                        <Text class={`text-[11px] font-medium ${SIP_ACCENT.text}`}>
                          {`本期视频 · ${formatShortDuration(primaryVideoVariant()!.durationSec)}`}
                        </Text>
                      </If>
                    }
                  >
                    <SipSpinner size={11} />
                    <Text class="text-[11px] font-medium text-foreground/85">
                      {`${videoStageShortLabel(videoJobForDate()?.stage)} ${Math.round((videoJobForDate()?.progress ?? 0.08) * 100)}%`}
                    </Text>
                  </If>
                </View>
                <If when={Boolean(primaryVideoVariant()) && !Boolean(videoJobForDate())}>
                  <View
                    testID="briefing-masthead-video-regen"
                    onPress={() => openBriefingVideoSetup(null)}
                    role="button"
                    accessibilityLabel="重新生成本期视频"
                    tooltip={<SipTooltip label="重新生成本期视频" />}
                    style={{ cursor: "pointer" }}
                    class="flex-row items-center justify-center rounded-full bg-secondary p-1 hover:bg-muted active:opacity-75"
                  >
                    <Ico icon={RefreshCw} size={11} class="text-foreground/80" />
                  </View>
                </If>
                <Text class="text-[11.5px] text-border">|</Text>
                <View class="flex-row items-center gap-1">
                  <Each of={deepReads()}>
                    {(d) => (
                      <View
                        style={{ width: 6.5, height: 6.5, borderRadius: 99 }}
                        class={d().isRead ? "bg-sip-dot" : "bg-border"}
                      />
                    )}
                  </Each>
                </View>
                <Text class="text-[11.5px] font-mono font-medium text-foreground">
                  {t("briefing.progressSummary", {
                    deepDone: deepDoneCount(),
                    deepTotal: deepReads().length,
                    briefDone: briefDoneCount(),
                    briefTotal: briefs().length,
                  })}
                </Text>
                <View class="rounded-full bg-secondary px-2.5 py-0.5">
                  <Text class="text-[11px] text-muted-foreground">
                    {t("briefing.approxMinutes", { n: totalMinutes() })}
                  </Text>
                </View>
              </View>
            </View>

            <View class="gap-2 pt-1 pb-2">
              <Text
                style={{ fontFamily: serifFamily() }}
                class="text-[30px] leading-[41px] font-semibold text-foreground"
              >
                {props.briefing()!.headline}
              </Text>
              <Text class="text-[14px] leading-[23px] text-muted-foreground">
                {props.briefing()!.subhead}
              </Text>
            </View>

            <View class="gap-[3px]">
              <View style={{ height: 2 }} class="w-full bg-foreground/15 overflow-hidden">
                <View
                  style={{ height: 2, width: `${Math.round(progressRatio() * 100)}%` }}
                  class="bg-sip-dot"
                />
              </View>
              <View style={{ height: 1 }} class="w-full bg-border" />
            </View>
          </View>

          <FirstTouchShowcase
            onToggleAudioBriefing={toggleAudioBriefing}
            isSpeakingBriefing={isSpeakingBriefing}
            hasBriefingContent={() => deepReads().length > 0 || briefs().length > 0}
          />

          {/* Section 01: 必精读 · 1 + 2 非对称精致卡片头版（一屏尽览 3 篇） */}
          <If when={deepReads().length > 0}>
            <View class="gap-3.5">
              <View class="flex-row items-baseline justify-between gap-3">
                <View class="flex-row items-baseline gap-2.5">
                  <Text class={`text-[11px] font-mono tracking-wider ${SIP_ACCENT.text}`}>01</Text>
                  <Text class="text-[14.5px] font-semibold text-foreground">必精读</Text>
                </View>
                <Text class="text-[11.5px] font-mono text-muted-foreground">
                  {deepDoneCount() === deepReads().length
                    ? "ALL READ"
                    : `剩余 ${deepReads().length - deepDoneCount()} 篇`}
                </Text>
              </View>

              <View class="flex-row flex-wrap gap-4">
                <View style={{ flex: 7, minWidth: 320 }}>{renderLeadCard(deepReads()[0])}</View>
                <If when={deepReads().length > 1}>
                  <View class="gap-4" style={{ flex: 5, minWidth: 290 }}>
                    <Each of={deepReads().slice(1)}>
                      {(item, idx) => renderSecondaryCard(item(), idx() + 2)}
                    </Each>
                  </View>
                </If>
              </View>
            </View>
          </If>

          {/* Section 02: 速览摘要（精致圆角 2 列杂志短波 / 极简目录切换） */}
          <If when={briefs().length > 0}>
            <BriefingQuickSection
              groups={groupedBriefs}
              totalCount={() => briefs().length}
              doneCount={briefDoneCount}
              mode={briefMode}
              onModeChange={(next) => {
                briefMode.set(next);
                if (next === "scan") expandedIds.set({});
              }}
              unreadOnly={unreadOnly}
              onToggleUnreadOnly={() => unreadOnly.update((v) => !v)}
              expandedIds={expandedIds}
              onToggleExpand={(id) => expandedIds.update((m) => ({ ...m, [id]: !m[id] }))}
              mutedIds={mutedIds}
              promotedIds={promotedIds}
              serifFamily={serifFamily}
              visibleImage={visibleImage}
              onImageLoad={(url, e) => handleThumbLoad(url, e, 64, 48)}
              onImageError={hideImage}
              onOpenBrief={(item) => void openBriefArticle(item)}
              onToggleRead={(item) => void toggleBriefReadStatus(item)}
              onMute={(item) => void muteBriefItem(item)}
              onMarkAllRead={() => void markAllBriefsRead()}
            />
          </If>

          {/* Section 03: 24 小时热点快讯（一句话一条，点击直达阅读详情） */}
          <If when={hotNews().length > 0}>
            <View class="gap-3 pt-1">
              <View class="flex-row items-baseline justify-between gap-3">
                <View class="flex-row items-baseline gap-2.5">
                  <Text class={`text-[11px] font-mono tracking-wider ${SIP_ACCENT.text}`}>03</Text>
                  <Text class="text-[14.5px] font-semibold text-foreground">24 小时热点</Text>
                  <Text class="text-[12px] text-muted-foreground">{hotNews().length} 条快讯</Text>
                </View>
              </View>

              <View class="rounded-2xl border border-border bg-card overflow-hidden">
                <Each of={hotNews()}>
                  {(item, idx) => (
                    <View
                      onPress={() =>
                        props.onOpenArticleInPlace({
                          kind: "hot",
                          id: item().id,
                          title: item().headline,
                          badge: "24 小时热点",
                        })
                      }
                      role="button"
                      accessibilityLabel={`阅读热点：${item().headline}`}
                      style={{ cursor: "pointer" }}
                      class={
                        idx() > 0
                          ? "flex-row items-center gap-3 px-4 py-3 border-t border-border/70 hover:bg-secondary/45 active:opacity-80"
                          : "flex-row items-center gap-3 px-4 py-3 hover:bg-secondary/45 active:opacity-80"
                      }
                    >
                      <View
                        style={{ width: 5, height: 5, borderRadius: 99, flexShrink: 0 }}
                        class="bg-sip-dot/70"
                      />
                      <Text class="flex-1 text-[13.5px] leading-[20px] text-foreground line-clamp-1">
                        {item().headline}
                      </Text>
                      <Text class="text-[11.5px] text-muted-foreground" style={{ flexShrink: 0 }}>
                        {item().sourceName}
                      </Text>
                      <Ico icon={ChevronRight} size={13} class="text-muted-foreground/70" />
                    </View>
                  )}
                </Each>
              </View>
            </View>
          </If>

          {/* Completion Ritual Banner */}
          <If when={allCompleted()}>
            <View class="rounded-2xl border border-border bg-card p-6 items-center gap-1.5">
              <Text class={`text-[10px] font-mono tracking-widest ${SIP_ACCENT.text}`}>
                ISSUE NO.{String(props.briefing()!.issueNumber).padStart(2, "0")} · FINISHED
              </Text>
              <Text style={{ fontFamily: serifFamily() }} class="text-[17px] font-semibold text-foreground">
                今日细品已全部阅毕
              </Text>
              <Text class="text-[12px] text-muted-foreground">
                剩下的时间属于你。明天会自动为你备好下一期。
              </Text>
            </View>
          </If>
        </If>
      </View>
    </Scroll>
    <BriefingVideoSetupDialog briefing={props.briefing} />
    <BriefingVideoStudioDialog
      briefing={props.briefing}
      onOpenArticleInPlace={props.onOpenArticleInPlace}
    />
    </View>
  );
}
