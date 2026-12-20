/**
 * [INPUT]: SIP_ACCENT 提供品牌橙。depends on nsh primitives, Menu from "nsh/desktop", sipApi, appStore, bookStore, tokens, format, Icons, SipButton, SipArt
 * [OUTPUT]: exports ForYouView unified cross-media recommendation studio (RSS + Video/Podcast + Ebooks) with local privacy-first scoring transparency, explainable reason pills, media-type filters, and More-Like / Not-Interested feedback loop
 * [POS]: Full-width smart editorial feed mounted in SipShell when activeChannel().mode === "recommend"
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { SIP_ACCENT } from "../utils/tokens";
import { computed, effect, Image, Scroll, signal, Text, View } from "nsh";
import { Menu, type MenuItem } from "nsh/desktop";
import { sipApi } from "../api/client";
import {
  activeChannel,
  escapeDismissTick,
  notify,
  openArticle,
  openDiscoverPage,
  openEpisode,
  selectChannel,
  sidebarVisible,
} from "../store/appStore";
import { openBookReader } from "../store/bookStore";
import { getAiMemoryMarkdown, openAiMemoryModal } from "../store/aiMemory";
import type {
  DailyBriefingPayload,
  DiscoverPreviewTarget,
  RecommendFeedPayload,
  RecommendedItem,
} from "../types";
import { formatDuration, formatRelativeTime } from "../utils/format";
import { t } from "../utils/i18n";
import { SIP_LAYOUT } from "../utils/tokens";
import {
  ArrowLeft,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Clock,
  Compass,
  EyeOff,
  Feather,
  Heart,
  Ico,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Rss,
  Shuffle,
  Sun,
  Tv,
} from "./Icons";
import { ArticleReader } from "./ArticleReader";
import { DailyBriefingPanel, type BriefingOpenTarget } from "./DailyBriefingPanel";
import { PreviewDrawer } from "./PreviewDrawer";
import { SipSpinner } from "./SipArt";
import { SipButton } from "./SipButton";
import { SipEmptyState } from "./SipEmptyState";
import { SipTooltip } from "./SipTooltip";

type KindFilter = "all" | "article" | "media" | "book";
type StudioTab = "briefing" | "feed";

export function ForYouView() {
  const studioTab = signal<StudioTab>("briefing");
  const briefing = signal<DailyBriefingPayload | null>(null);
  const briefingDate = signal<string | null>(null);
  const briefingLoading = signal(false);
  const briefingAiUpgrading = signal(false);
  const readingTarget = signal<BriefingOpenTarget | null>(null);
  const kindFilter = signal<KindFilter>("all");
  const loading = signal(false);
  const data = signal<RecommendFeedPayload | null>(null);
  const dismissedIds = signal<Record<string, boolean>>({});
  const likedIds = signal<Record<string, boolean>>({});
  const hiddenFeedCovers = signal<Record<string, boolean>>({});
  const previewTarget = signal<DiscoverPreviewTarget | null>(null);
  let lastForYouEsc = escapeDismissTick();
  effect(() => {
    const tick = escapeDismissTick();
    if (tick !== lastForYouEsc) {
      lastForYouEsc = tick;
      if (previewTarget()) {
        previewTarget.set(null);
      } else if (readingTarget()) {
        readingTarget.set(null);
      }
    }
  });
  const batchSeed = signal(0);
  const seenIdsByKind: Record<KindFilter, Set<string>> = {
    all: new Set(),
    article: new Set(),
    media: new Set(),
    book: new Set(),
  };

  let loadSeq = 0;
  let briefingSeq = 0;

  async function loadBriefing(force = false, targetDate?: string | null) {
    if (force && briefingLoading()) return;
    const seq = ++briefingSeq;
    const dateParam = targetDate !== undefined ? targetDate : briefingDate();
    if (targetDate !== undefined) briefingDate.set(targetDate);
    briefingLoading.set(true);
    try {
      // Phase 1: Instant cached or local-scored 3+10 briefing (< 30ms)
      const res = await sipApi.getDailyBriefing({
        force,
        useAi: force,
        date: dateParam || undefined,
      });
      if (seq !== briefingSeq) return;
      briefing.set(res);
      briefingLoading.set(false);
      if (force) {
        notify(res.generatedByAi ? "已用 AI 重新编排今日细品" : "已为你重新编排今日细品");
        return;
      }
      // Phase 2: Only auto-upgrade today's edition in background (past issues are read-only archive)
      const isViewingPast = Boolean(dateParam && res.availableDates && dateParam !== res.availableDates[res.availableDates.length - 1]);
      if (!isViewingPast && !res.generatedByAi && (res.deepReads.length > 0 || res.briefs.length > 0)) {
        briefingAiUpgrading.set(true);
        void sipApi
          .getDailyBriefing({ force: false, useAi: true, date: dateParam || undefined })
          .then((aiRes) => {
            if (seq === briefingSeq && aiRes.generatedByAi) {
              briefing.set(aiRes);
            }
          })
          .catch(() => {})
          .finally(() => {
            if (seq === briefingSeq) {
              briefingAiUpgrading.set(false);
            }
          });
      }
    } catch (e) {
      if (seq === briefingSeq) {
        notify(`加载今日细品失败：${String(e)}`, "error");
        briefingLoading.set(false);
      }
    }
  }

  async function loadFeed(isNextBatch = false) {
    if (isNextBatch && loading()) return;
    const seq = ++loadSeq;
    loading.set(true);
    const kf = kindFilter();
    const seen = seenIdsByKind[kf];
    try {
      if (isNextBatch) {
        for (const it of data()?.items ?? []) {
          seen.add(it.id);
        }
        batchSeed.update((n) => n + 1);
      }
      const excludeIds = isNextBatch ? Array.from(seen) : [];
      const res = await sipApi.getRecommendFeed({
        limit: 18,
        kind: kf,
        excludeIds,
        seed: batchSeed(),
      });
      if (seq !== loadSeq) return;
      if (res.cycled) {
        seen.clear();
        for (const it of res.items) seen.add(it.id);
      }
      data.set(res);
      if (isNextBatch) {
        notify(res.cycled ? "已看完一轮，为你重新推荐" : "已为你换一批推荐");
      }
    } catch (e) {
      if (seq === loadSeq) {
        notify(`加载推荐失败：${String(e)}`, "error");
      }
    } finally {
      if (seq === loadSeq) {
        loading.set(false);
      }
    }
  }

  let lastMode = "";
  let lastTab: StudioTab = "briefing";
  let lastFilter: KindFilter = "all";
  effect(() => {
    const mode = activeChannel().mode;
    const tab = studioTab();
    const kf = kindFilter();
    if (mode === "recommend") {
      if (tab === "briefing") {
        if (mode !== lastMode || tab !== lastTab || !briefing()) {
          lastMode = mode;
          lastTab = tab;
          void loadBriefing(false);
        }
      } else if (mode !== lastMode || tab !== lastTab || kf !== lastFilter || !data()) {
        lastMode = mode;
        lastTab = tab;
        lastFilter = kf;
        void loadFeed(false);
      }
    } else {
      lastMode = mode;
      readingTarget.set(null);
    }
  });

  const readingNavList = computed(() => {
    const cur = briefing();
    const target = readingTarget();
    if (!cur || !target) return [] as BriefingOpenTarget[];
    if (target.kind === "deep") {
      return cur.deepReads.map((d) => ({
        kind: "deep" as const,
        id: d.id,
        title: d.title,
        badge: d.tag || d.slotNote || "必精读",
      }));
    }
    if (target.kind === "hot") {
      return (cur.hotNews ?? []).map((h) => ({
        kind: "hot" as const,
        id: h.id,
        title: h.headline,
        badge: "24 小时热点",
      }));
    }
    return cur.briefs.map((b) => ({
      kind: "brief" as const,
      id: b.id,
      title: b.headline,
      badge: b.group || "速览展开",
    }));
  });

  const readingNavIndex = computed(() => {
    const target = readingTarget();
    if (!target) return -1;
    return readingNavList().findIndex((it) => it.id === target.id);
  });

  async function openBriefingTargetInPlace(target: BriefingOpenTarget) {
    readingTarget.set(target);
    // Mark read locally in briefing state immediately
    const cur = briefing();
    if (cur) {
      if (target.kind === "deep") {
        briefing.set({
          ...cur,
          deepReads: cur.deepReads.map((d) => (d.id === target.id ? { ...d, isRead: true } : d)),
        });
        void sipApi.markBriefingItemsRead([target.id], true).catch(() => {});
      } else if (target.kind === "brief") {
        const hit = cur.briefs.find((b) => b.id === target.id);
        const ids = hit && hit.articleIds.length > 0 ? hit.articleIds : [target.id];
        briefing.set({
          ...cur,
          briefs: cur.briefs.map((b) => (b.id === target.id ? { ...b, isRead: true } : b)),
        });
        void sipApi.markBriefingItemsRead(ids, true).catch(() => {});
      }
    }
    await openArticle(target.id);
  }

  function stepBriefingReader(delta: -1 | 1) {
    const list = readingNavList();
    const idx = readingNavIndex();
    const next = list[idx + delta];
    if (next) {
      void openBriefingTargetInPlace(next);
    }
  }

  const visibleItems = computed(() => {
    const items = data()?.items ?? [];
    const dis = dismissedIds();
    return items.filter((it) => !dis[it.id]);
  });

  async function openItem(it: RecommendedItem) {
    void sipApi
      .recordBehaviorEvent({
        itemId: it.id,
        itemKind: it.kind,
        sourceId: it.sourceId,
        eventType: "open",
        value: 1,
        metaText: `${it.title} ${it.summary.slice(0, 120)}`,
      })
      .catch(() => {});

    if (it.isExternal && it.actionKind === "preview_rss" && it.actionUrl) {
      previewTarget.set({
        kind: "rss",
        url: it.actionUrl,
        title: it.title,
        subtitle: it.sourceName,
        description: it.summary,
      });
      return;
    }
    if (it.isExternal && it.actionKind === "preview_media" && it.actionUrl) {
      previewTarget.set({
        kind: "media",
        input: it.actionUrl,
        title: it.title,
        subtitle: it.sourceName,
        intro: it.summary,
        cover: it.cover ?? undefined,
      });
      return;
    }
    if (it.isExternal && it.actionKind === "discover_book") {
      openDiscoverPage("books");
      return;
    }

    if (it.kind === "book") {
      await openBookReader(it.id);
      return;
    }
    if (it.kind === "media") {
      await selectChannel({ mode: "media", label: "视频与播客" });
      await openEpisode(it.id);
      return;
    }
    await selectChannel({ mode: "qiaomu", label: "精选栏目" });
    await openArticle(it.id);
  }

  async function markMoreLike(it: RecommendedItem) {
    likedIds.update((m) => ({ ...m, [it.id]: true }));
    try {
      await sipApi.recordBehaviorEvent({
        itemId: it.id,
        itemKind: it.kind,
        sourceId: it.sourceId,
        eventType: "more_like",
        value: 1,
        metaText: `${it.title} ${it.summary.slice(0, 160)}`,
      });
      notify("已记住你的偏好，将推荐更多类似内容");
    } catch {
      // silent
    }
  }

  async function markNotInterested(it: RecommendedItem) {
    dismissedIds.update((m) => ({ ...m, [it.id]: true }));
    try {
      await sipApi.recordBehaviorEvent({
        itemId: it.id,
        itemKind: it.kind,
        sourceId: it.sourceId,
        eventType: "not_interested",
        value: 1,
        metaText: it.title,
      });
      notify(`已减少「${it.sourceName}」相关推荐（72 小时）`);
    } catch {
      // silent
    }
  }

  function openCardContextMenu(it: RecommendedItem, pos: { x: number; y: number }) {
    const items: MenuItem[] = [
      { label: "打开阅读 / 精听", onSelect: () => void openItem(it) },
      { type: "separator" },
      { label: "显示更多类似内容", onSelect: () => void markMoreLike(it) },
      { label: "不感兴趣（减少此类推荐）", onSelect: () => void markNotInterested(it) },
    ];
    void Menu.popup(items, pos);
  }

  function kindBadge(kind: RecommendedItem["kind"]) {
    if (kind === "book") return { label: "电子书", icon: BookOpen, tone: "#8C5E3C" };
    if (kind === "media") return { label: "视听", icon: Tv, tone: "#2B6CB0" };
    return { label: "文章", icon: Rss, tone: SIP_ACCENT.mark };
  }

  return (
    <If
      when={!previewTarget()}
      else={
        <PreviewDrawer
          target={() => previewTarget()!}
          onBack={() => previewTarget.set(null)}
        />
      }
    >
      <If
        when={!readingTarget()}
        else={
          <View testID="briefing-inline-reader" class="flex-1 bg-background flex-col overflow-hidden">
            {/* Dedicated 今日细品 In-Place Editorial Reader Header */}
            <View
              desktop={{ windowDrag: true }}
              class="flex-row items-center justify-between px-4 border-b border-border bg-background"
              style={{
                height: SIP_LAYOUT.TOP_BAR_H,
                paddingLeft: sidebarVisible() ? 16 : SIP_LAYOUT.TRAFFIC_LIGHT_SAFE_LEFT,
              }}
            >
              <View class="flex-row items-center gap-2 min-w-0 flex-1">
                <View
                  onPress={() => sidebarVisible.update((v) => !v)}
                  role="button"
                  accessibilityLabel={sidebarVisible() ? "收起边栏" : "展开边栏"}
                  tooltip={<SipTooltip label={() => (sidebarVisible() ? "收起边栏" : "展开边栏")} />}
                  style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, width: SIP_LAYOUT.TOOLBAR_BTN_H }}
                  class="items-center justify-center rounded-md hover:bg-accent active:opacity-75"
                >
                  <Ico
                    icon={sidebarVisible() ? PanelLeftClose : PanelLeftOpen}
                    size={15}
                    class="text-muted-foreground"
                  />
                </View>

                <View
                  testID="briefing-reader-back-btn"
                  onPress={() => readingTarget.set(null)}
                  role="button"
                  accessibilityLabel="返回今日细品"
                  style={{ cursor: "pointer" }}
                  class="flex-row items-center gap-1.5 rounded-lg px-2.5 py-1.5 hover:bg-secondary active:opacity-75"
                >
                  <Ico icon={ArrowLeft} size={14} class="text-foreground" />
                  <Text class="text-[13px] font-medium text-foreground">返回今日细品</Text>
                </View>

                <Text class="text-[12px] text-border">|</Text>

                <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
                  <View class="rounded-md bg-secondary px-2 py-0.5">
                    <Text class="text-[11px] font-medium text-secondary-foreground">
                      {readingTarget()?.kind === "deep"
                        ? `必精读 ${readingNavIndex() + 1} / ${readingNavList().length}`
                        : readingTarget()?.kind === "hot"
                          ? `24 小时热点 ${readingNavIndex() + 1} / ${readingNavList().length}`
                          : `速览 ${readingNavIndex() + 1} / ${readingNavList().length}`}
                    </Text>
                  </View>
                </View>
              </View>

              <View class="flex-row items-center gap-1.5">
                <View
                  onPress={() => stepBriefingReader(-1)}
                  role="button"
                  accessibilityLabel="上一篇"
                  style={{ cursor: readingNavIndex() > 0 ? "pointer" : "default" }}
                  class={
                    readingNavIndex() > 0
                      ? "flex-row items-center gap-1 rounded-lg border border-border px-2.5 py-1 hover:bg-secondary active:opacity-75"
                      : "flex-row items-center gap-1 rounded-lg border border-border px-2.5 py-1 opacity-40"
                  }
                >
                  <Ico icon={ChevronLeft} size={13} class="text-foreground" />
                  <Text class="text-[11.5px] text-foreground">上一篇</Text>
                </View>
                <View
                  onPress={() => stepBriefingReader(1)}
                  role="button"
                  accessibilityLabel="下一篇"
                  style={{ cursor: readingNavIndex() < readingNavList().length - 1 ? "pointer" : "default" }}
                  class={
                    readingNavIndex() < readingNavList().length - 1
                      ? "flex-row items-center gap-1 rounded-lg border border-border px-2.5 py-1 hover:bg-secondary active:opacity-75"
                      : "flex-row items-center gap-1 rounded-lg border border-border px-2.5 py-1 opacity-40"
                  }
                >
                  <Text class="text-[11.5px] text-foreground">下一篇</Text>
                  <Ico icon={ChevronRight} size={13} class="text-foreground" />
                </View>
              </View>
            </View>

            {/* Full-width native ArticleReader (bilingual, lookup, highlights, AI chat, cards, TTS) */}
            <View class="flex-1 min-h-0">
              <ArticleReader hideSidebarToggle />
            </View>
          </View>
        }
      >
      <View testID="for-you-view" class="flex-1 bg-background flex-col overflow-hidden">
      {/* Unified 48px Top Header aligned to global baseline & traffic-light safe zone */}
      <View
        desktop={{ windowDrag: true }}
        class="flex-row items-center justify-between px-6 border-b border-border bg-background"
        style={{
          height: SIP_LAYOUT.TOP_BAR_H,
          paddingLeft: sidebarVisible() ? 24 : SIP_LAYOUT.TRAFFIC_LIGHT_SAFE_LEFT,
        }}
      >
        <View class="flex-row items-center gap-2.5">
          <View
            onPress={() => sidebarVisible.update((v) => !v)}
            role="button"
            accessibilityLabel={sidebarVisible() ? t("common.collapseSidebar") : t("common.expandSidebar")}
            tooltip={<SipTooltip label={() => (sidebarVisible() ? t("common.collapseSidebar") : t("common.expandSidebar"))} />}
            style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, width: SIP_LAYOUT.TOOLBAR_BTN_H }}
            class="items-center justify-center rounded-md hover:bg-accent active:opacity-75"
          >
            <Ico
              icon={sidebarVisible() ? PanelLeftClose : PanelLeftOpen}
              size={15}
              class="text-muted-foreground"
            />
          </View>
          <Ico icon={Sun} size={15} class={SIP_ACCENT.icon} />
          <Text class="text-[14.5px] font-semibold text-foreground">
            {t("foryou.title")}
          </Text>
          <View class="flex-row items-center rounded-lg bg-secondary border border-border p-0.5 ml-1">
            <View
              onPress={() => studioTab.set("briefing")}
              role="button"
              accessibilityLabel={t("foryou.dailyBriefing")}
              style={{ cursor: "pointer" }}
              class={
                studioTab() === "briefing"
                  ? "rounded-md bg-card px-2.5 py-0.5"
                  : "rounded-md px-2.5 py-0.5 hover:bg-muted/60 active:opacity-75"
              }
            >
              <Text
                class={
                  studioTab() === "briefing"
                    ? "text-[11.5px] font-medium text-foreground"
                    : "text-[11.5px] text-muted-foreground"
                }
              >
                {t("foryou.dailyBriefing")}
              </Text>
            </View>
            <View
              onPress={() => studioTab.set("feed")}
              role="button"
              accessibilityLabel={t("foryou.moreRecommendations")}
              style={{ cursor: "pointer" }}
              class={
                studioTab() === "feed"
                  ? "rounded-md bg-card px-2.5 py-0.5"
                  : "rounded-md px-2.5 py-0.5 hover:bg-muted/60 active:opacity-75"
              }
            >
              <Text
                class={
                  studioTab() === "feed"
                    ? "text-[11.5px] font-medium text-foreground"
                    : "text-[11.5px] text-muted-foreground"
                }
              >
                {t("foryou.moreRecommendations")}
              </Text>
            </View>
          </View>
        </View>

        <View class="flex-row items-center gap-2">
          <SipButton
            testID="for-you-memory-btn"
            label={() => (getAiMemoryMarkdown() ? t("foryou.readingMemoryEnabled") : t("foryou.readingMemory"))}
            size="sm"
            icon={Feather}
            variant="ghost"
            tooltip={() => t("foryou.readingMemoryTooltip")}
            onPress={() => openAiMemoryModal()}
          />
          <If
            when={studioTab() === "briefing"}
            else={
              <SipButton
                label={() => t("foryou.shuffleBatch")}
                loadingLabel={t("foryou.computing")}
                size="sm"
                loading={() => loading()}
                icon={RefreshCw}
                variant="secondary"
                onPress={() => {
                  dismissedIds.set({});
                  void loadFeed(true);
                }}
              />
            }
          >
            <SipButton
              testID="daily-briefing-refresh-btn"
              label={() => t("foryou.regenerate")}
              loadingLabel={t("foryou.regenerating")}
              size="sm"
              loading={() => briefingLoading()}
              icon={RefreshCw}
              variant="secondary"
              tooltip={() => t("foryou.regenerateTooltip")}
              onPress={() => void loadBriefing(true, null)}
            />
          </If>
        </View>
      </View>

      {/* Main Content: 今日细品 (3+10 Daily Briefing) or 更多推荐 (Cross-Media Feed) */}
      <If
        when={studioTab() === "feed"}
        else={
          <DailyBriefingPanel
            briefing={briefing}
            loading={briefingLoading}
            aiUpgrading={briefingAiUpgrading}
            onBriefingChange={(next) => briefing.set(next)}
            onRegenerate={() => void loadBriefing(true, null)}
            onSelectDate={(d) => void loadBriefing(false, d)}
            onOpenArticleInPlace={(t) => void openBriefingTargetInPlace(t)}
          />
        }
      >
      {/* Main Scrollable Editorial Feed */}
      <Scroll class="flex-1" contentStyle={{ paddingHorizontal: 28, paddingVertical: 22, gap: 18 }}>
        {/* Filter Strip + Local Profile Transparency */}
        <View class="flex-row items-center justify-between flex-wrap gap-3">
          <View class="flex-row items-center gap-1.5">
            {(
              [
                ["all", "全部精选"],
                ["article", "文章"],
                ["media", "视频与播客"],
                ["book", "电子书"],
              ] as const
            ).map(([id, label]) => (
              <View
                onPress={() => kindFilter.set(id)}
                role="button"
                accessibilityLabel={label}
                style={{ cursor: "pointer" }}
                class={
                  kindFilter() === id
                    ? "rounded-lg bg-primary px-3 py-1.5"
                    : "rounded-lg bg-secondary hover:bg-muted px-3 py-1.5 active:opacity-75"
                }
              >
                <Text
                  class={
                    kindFilter() === id
                      ? "text-[12px] font-medium text-primary-foreground"
                      : "text-[12px] text-muted-foreground"
                  }
                >
                  {label}
                </Text>
              </View>
            ))}
          </View>

          <If when={Boolean(data())}>
            <Text class="text-[11.5px] text-muted-foreground">
              {data()!.signalCount > 0 ? `基于 ${data()!.signalCount} 条本地阅读偏好` : "本地偏好推荐"}
            </Text>
          </If>
        </View>

        {/* Loading State */}
        <If when={loading() && visibleItems().length === 0}>
          <View class="py-16 items-center justify-center gap-3">
            <SipSpinner size={22} />
            <Text class="text-[12.5px] text-muted-foreground">正在挑选推荐内容…</Text>
          </View>
        </If>

        {/* Empty State */}
        <If when={!loading() && visibleItems().length === 0}>
          <SipEmptyState
            kind="compass"
            title="暂无推荐内容"
            hint="先逛逛精选栏目或书架，这里会自动贴合你的口味"
          />
        </If>

        {/* Unified Cross-Media Recommendation Cards */}
        <View class="gap-3" style={{ maxWidth: 920 }}>
          <Each of={visibleItems()}>
            {(item) => {
              const badge = () => kindBadge(item().kind);
              const isLiked = () => Boolean(likedIds()[item().id]);
              return (
                <View
                  onContextMenu={(e) => openCardContextMenu(item(), e.pagePosition)}
                  class="rounded-2xl border border-border bg-card hover:bg-accent/40 p-4 flex-row gap-4 items-start"
                >
                  <View class="flex-1 min-w-0 gap-2">
                    <View
                      onPress={() => void openItem(item())}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class="gap-2 active:opacity-75"
                    >
                      {/* Top Meta Line: Kind + Source + Explainable Reason Capsule */}
                      <View class="flex-row items-center flex-wrap gap-2">
                        <View class="flex-row items-center gap-1 rounded-md bg-muted px-2 py-0.5">
                          <Ico icon={badge().icon} size={11} class="text-muted-foreground" />
                          <Text class="text-[10.5px] font-medium text-muted-foreground">
                            {badge().label}
                          </Text>
                        </View>

                        <View
                          class={
                            item().serendipity
                              ? "flex-row items-center gap-1 rounded-md bg-[#EEF4F0] dark:bg-[#1B2A22] px-2 py-0.5"
                              : "flex-row items-center gap-1 rounded-md bg-sip-dot/10 px-2 py-0.5"
                          }
                        >
                          <If when={item().isExternal}>
                            <Ico icon={Compass} size={10} class="text-[#3C6E52] dark:text-[#7EC49A]" />
                          </If>
                          <If when={!item().isExternal && item().serendipity}>
                            <Ico icon={Shuffle} size={10} class="text-[#3C6E52] dark:text-[#7EC49A]" />
                          </If>
                          <Text
                            class={
                              item().serendipity
                                ? "text-[10.5px] font-medium text-[#3C6E52] dark:text-[#7EC49A]"
                                : "text-[10.5px] font-medium text-sip-accent"
                            }
                          >
                            {item().reasonTag}
                          </Text>
                        </View>

                        <Text class="text-[11px] text-muted-foreground line-clamp-1">
                          {item().sourceName}
                          {item().publishedTs > 0 ? ` · ${formatRelativeTime(item().publishedTs)}` : ""}
                          {item().durationSec ? ` · ${formatDuration(item().durationSec!)}` : ""}
                        </Text>
                      </View>

                      {/* Title & Optional Chinese Translation */}
                      <View class="gap-0.5">
                        <Text class="line-clamp-2 text-[15px] font-semibold leading-[22px] text-foreground">
                          {item().titleZh || item().title}
                        </Text>
                        <If when={Boolean(item().titleZh && item().titleZh !== item().title)}>
                          <Text class="line-clamp-1 text-[12px] text-muted-foreground">
                            {item().title}
                          </Text>
                        </If>
                      </View>

                      {/* Summary */}
                      <If when={Boolean(item().summary)}>
                        <Text class="line-clamp-2 text-[12.5px] leading-[19px] text-muted-foreground">
                          {item().summary}
                        </Text>
                      </If>
                    </View>

                    {/* Bottom Reason Detail + Quick Local Feedback Controls (Zero Hover Jitter) */}
                    <View class="flex-row items-center justify-between pt-1">
                      <View class="flex-row items-center gap-1.5 flex-1 min-w-0">
                        <Ico icon={Clock} size={11} class="text-muted-foreground" />
                        <Text class="line-clamp-1 text-[11px] text-muted-foreground">
                          {item().reasonDetail}
                        </Text>
                      </View>
                      <View class="flex-row items-center gap-1">
                        <View
                          onPress={() => void markMoreLike(item())}
                          role="button"
                          accessibilityLabel={isLiked() ? "已偏好此类内容" : "显示更多类似内容"}
                          style={{ cursor: "pointer" }}
                          class={
                            isLiked()
                              ? "flex-row items-center gap-1 rounded-md bg-sip-dot/10 px-2 py-1"
                              : "flex-row items-center gap-1 rounded-md hover:bg-accent px-2 py-1 active:opacity-75"
                          }
                        >
                          <Ico
                            icon={Heart}
                            size={11}
                            class={isLiked() ? SIP_ACCENT.text : "text-muted-foreground"}
                          />
                          <Text
                            class={
                              isLiked()
                                ? "text-[11px] font-medium text-sip-accent"
                                : "text-[11px] text-muted-foreground"
                            }
                          >
                            {isLiked() ? "已偏好" : "更多类似"}
                          </Text>
                        </View>
                        <View
                          onPress={() => void markNotInterested(item())}
                          role="button"
                          accessibilityLabel="不感兴趣"
                          style={{ cursor: "pointer" }}
                          class="flex-row items-center gap-1 rounded-md hover:bg-accent px-2 py-1 active:opacity-75"
                        >
                          <Ico icon={EyeOff} size={11} class="text-muted-foreground" />
                          <Text class="text-[11px] text-muted-foreground">不感兴趣</Text>
                        </View>
                      </View>
                    </View>
                  </View>

                  {/* Optional Right Thumbnail (only for HTTP/HTTPS cover URLs) */}
                  <If when={Boolean(item().cover && item().cover!.startsWith("http") && !hiddenFeedCovers()[item().cover!])}>
                    <View
                      onPress={() => void openItem(item())}
                      role="button"
                      style={{ width: 96, height: 72, flexShrink: 0, cursor: "pointer" }}
                      class="rounded-xl overflow-hidden border border-border bg-muted active:opacity-75"
                    >
                      <Image
                        src={item().cover!}
                        onError={() =>
                          hiddenFeedCovers.update((prev) => ({ ...prev, [item().cover!]: true }))
                        }
                        style={{ width: 96, height: 72 }}
                        class="object-cover"
                      />
                    </View>
                  </If>
                </View>
              );
            }}
          </Each>
        </View>
      </Scroll>
      </If>
    </View>
      </If>
    </If>
  );
}
