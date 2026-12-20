/**
 * [INPUT]: listedUnreadIds 为菜单数量与操作提供同一范围。appStore 提供 visibleArticles 和 clearStreamSearch。study 保存待播队列。Popup 在根层显示菜单。SipTooltip 提供自定义图标悬停提示。SIP_ACCENT 提供品牌橙。MediaStreamDialogs 提供统一样式的音视频链接导入、单集重命名与本地删除弹窗。PlatformIcon、SocialAvatar、extractArticleThumbnail、extractArticleMediaFlags、resolveSocialMediaUrl 与 dedupeSocialSummary 渲染统一平台品牌图标、媒体微标、防盗链封面代理、摘要去重与多级缩略图。depends on nsh primitives, Input from "nsh/base", appStore signals/actions, formatters, Lucide icons, SipEmptyState, SipSpinner
 * [OUTPUT]: 仅在目标条目离开视口时滚动。回车立即查找，清空后保留输入焦点。文章/动态/收藏/X书签与音视频节目列表统一采用原生虚拟 `<List>` 按视口绘制，滚到底部无感加载下一页（`loadOlderArticles` / `loadOlderEpisodes`），动态条目以矢量品牌图标、媒体微标、去重摘要、兼容紧凑/舒适模式的缩略图与轻文本附件呈现，仅在聚合「全部动态」顶栏轻量化展示发现博主按钮；「链接导入 / 本地文件」将轻量 `+ 导入` 入口收口至顶栏并将链接平台筛选条与动态/书签芯片样式统一，音视频单集封面按视/音比例自适应并经 `resolveSocialMediaUrl` 代理与图标兜底；二级工具栏极简呈现排序分段（`最新 | 推荐` 或 Hacker News `默认 | 高分 | 热议`）、条数与筛选漏斗 Popover（收口未读/收藏/有划线/有字幕/仅原创及一键重置）。exports StreamList quiet Readwise-style triage column with custom icon tooltips, self-evident view customization drawer, and minimalist sort + filter popover bar
 * [POS]: Middle column of SipShell providing calm scannable reading/listening triage with progressive disclosure
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import {enqueue,upNext} from "../store/study";
import { Popup, popupAnchor } from "./Popup";
import { SIP_ACCENT } from "../utils/tokens";
import { t } from "../utils/i18n";
import { cleanup, computed, effect, Image, type InputRef, List, type ListRef, openUrl, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { Menu, type MenuItem } from "nsh/desktop";
import {
  activeChannel,
  articles,
  clearStreamSearch,
  closeStreamSearch,
  visibleArticles,
  deleteMediaEpisodeById,
  episodes,
  escapeDismissTick,
  feedbackStreamArticle,
  groupIndex,
  hnSort,
  importLocalMediaViaPicker,
  isEffectiveMediaView,
  isUnifiedStreamChannel,
  loadCurrentStream,
  loadOlderArticles,
  listedUnreadIds,
  markCurrentAllRead,
  moreArticles,
  muteSourceForRecommendation,
  notify,
  openArticle,
  openDiscoverPage,
  openEpisode, loadOlderEpisodes, moreEpisodes, pagingArticles, pagingEpisodes,
  openSettingsPage,
  queueArticleImpressions,
  registerStreamSearchTimerClearer,
  relocateLocalMediaViaPicker,
  renameMediaEpisodeById,
  rerankRecommendedStream,
  revealLocalMediaById,
  searchOpen,
  searchQuery,
  selectChannel,
  selectedArticleId,
  selectedEpisodeId,
  setStreamModality,
  setStreamSortMode,
  sidebarVisible,
  sipSettings,
  socialFeeds,
  socialPlatformFilter,
  streamError,
  streamFilter,
  streamLoading,
  streamModality,
  streamSortMode,
  streamWidth,
  subscribedShows,
  subscribeSmart,
  supportsRecommendedSort,
  retranslateTitles,
  translatedTitles,
  updateSipTypography,
} from "../store/appStore";
import type { MediaEpisode, StreamModality } from "../types";
import { formatDuration, formatRelativeTime, isEpisodeWatched } from "../utils/format";
import {
  dedupeSocialSummary,
  extractArticleMediaFlags,
  extractArticleThumbnail,
  extractSocialPlainText,
  parseSocialMeta,
  PLATFORM_ORDER,
  platformBadgeMeta,
  resolveSocialMediaUrl,
  stripLegacyQuotedTail,
} from "../utils/socialMeta";
import { PlatformIcon } from "./PlatformIcon";
import { SocialAvatar } from "./SocialAvatar";
import { SipTooltip } from "./SipTooltip";
import { EpubMakerDialog } from "./EpubMakerDialog";
import {
  addEpubBasketItems,
  clearEpubBasket,
  epubBasketItems,
  epubSelectMode,
  exitEpubSelectMode,
  isInEpubBasket,
  openEpubMakerDialog,
  startEpubSelectMode,
  toggleEpubBasketItem,
} from "../store/epubBasket";
import { SIP_BACKDROP, SIP_LAYOUT } from "../utils/tokens";
import {
  BookOpen,
  Bookmark,
  Check,
  CheckCircle2,
  ChevronUp,
  Ellipsis,
  ExternalLink,
  Feather,
  FolderSync,
  Headphones,
  Highlighter,
  Ico,
  ImageIcon,
  Layers,
  Link2,
  MessageSquare,
  Play,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Subtitles,
  Tv,
  X,
} from "./Icons";
import { SipListSkeleton, SipSpinner } from "./SipArt";
import { SipButton } from "./SipButton";
import { MediaDeleteDialog, MediaLinkImportDialog, MediaRenameDialog } from "./MediaStreamDialogs";
import { SipEmptyState } from "./SipEmptyState";
import { xBookmarkCount, xDeleteDialogTarget, xFolders } from "../store/xBookmarks";

export function StreamList() {
  const menuOpenAnchor = popupAnchor();
  const menuOpen = signal(false);
  const filterMenuAnchor = popupAnchor();
  const filterMenuOpen = signal(false);
  const linkPlatformFilter = signal<"all" | "youtube" | "bilibili" | "xiaoyuzhou" | "other">("all");
  let articleListRef: ListRef | null = null;
  let mediaListRef: ListRef | null = null;
  const linkImportOpen = signal(false);
  const linkImportUrl = signal("");
  const linkImportBusy = signal(false);
  const linkImportErr = signal<string | null>(null);
  const renameTarget = signal<MediaEpisode | null>(null);
  const renameDraft = signal("");
  const renameBusy = signal(false);
  const deleteTarget = signal<MediaEpisode | null>(null);
  const deleteBusy = signal(false);
  let lastEscTick = escapeDismissTick();

  const mediaCollection = computed(() => {
    const ch = activeChannel();
    return ch.mode === "media" ? (ch.collection ?? null) : null;
  });

  async function submitLinkImport() {
    const raw = linkImportUrl().trim();
    if (!raw || linkImportBusy()) return;
    linkImportBusy.set(true);
    linkImportErr.set(null);
    try {
      await subscribeSmart(raw, "media", undefined, true);
      linkImportUrl.set("");
      linkImportOpen.set(false);
    } catch (e) {
      linkImportErr.set(String(e));
    } finally {
      linkImportBusy.set(false);
    }
  }

  async function submitRenameEpisode() {
    const target = renameTarget();
    if (!target || renameBusy()) return;
    renameBusy.set(true);
    try {
      const ok = await renameMediaEpisodeById(target.id, renameDraft());
      if (ok) renameTarget.set(null);
    } finally {
      renameBusy.set(false);
    }
  }

  async function submitDeleteEpisode(deleteManagedFile: boolean) {
    const target = deleteTarget();
    if (!target || deleteBusy()) return;
    deleteBusy.set(true);
    try {
      const ok = await deleteMediaEpisodeById(target.id, deleteManagedFile);
      if (ok) deleteTarget.set(null);
    } finally {
      deleteBusy.set(false);
    }
  }

  effect(() => {
    const t = escapeDismissTick();
    if (t !== lastEscTick) {
      lastEscTick = t;
      menuOpen.set(false);
      filterMenuOpen.set(false);
    }
  });

  const isMedia = computed(() => isEffectiveMediaView());
  const isSocial = computed(() => {
    const ch = activeChannel();
    return ch.mode === "social" || (isUnifiedStreamChannel(ch) && streamModality() === "social");
  });
  const isSocialAggregate = computed(() => {
    const ch = activeChannel();
    return (
      (ch.mode === "social" && !ch.feedId && !ch.platform) ||
      (ch.mode === "all" && streamModality() === "social")
    );
  });
  const availableModalities = computed<{ id: StreamModality; label: string }[]>(() => {
    const ch = activeChannel();
    if (!isUnifiedStreamChannel(ch)) return [];
    const specific: { id: StreamModality; label: string }[] = [];
    if (ch.mode === "all") {
      specific.push({ id: "article", label: "文章" });
      if (sipSettings().showSocial !== false && socialFeeds().length > 0) {
        specific.push({ id: "social", label: "动态" });
      }
      if (subscribedShows().length > 0) {
        specific.push({ id: "media", label: "视听" });
      }
    } else if (ch.mode === "personal" && ch.groupName) {
      const m = groupIndex().get(ch.groupName);
      if (!m) return [];
      if (m.qiaomu.length + m.feeds.length + m.obsidian.length > 0) {
        specific.push({ id: "article", label: "文章" });
      }
      if (sipSettings().showSocial !== false && m.socials.length > 0) {
        specific.push({ id: "social", label: "动态" });
      }
      if (m.shows.length > 0) {
        specific.push({ id: "media", label: "视听" });
      }
    }
    if (specific.length < 2) return [];
    return [{ id: "all", label: "全部" }, ...specific];
  });
  const isCompact = computed(() => sipSettings().listDensity === "compact");

  const activeHnFeed = computed(() => {
    const ch = activeChannel();
    if (ch.mode !== "social") return null;
    if (ch.feedId) {
      const f = socialFeeds().find((p) => p.id === ch.feedId);
      if (f?.platform === "hn") return f;
    }
    if (ch.platform === "hn") return { id: undefined, url: "", title: ch.label };
    return null;
  });
  const isHnView = computed(
    () => Boolean(activeHnFeed()) || (isSocial() && socialPlatformFilter() === "hn")
  );

  let lastScrolledArtId: string | null = null;
  let lastScrolledEpId: string | null = null;
  let visibleArticleIds = new Set<string>();
  let visibleEpisodeIds = new Set<string>();
  let lastChannel: ReturnType<typeof activeChannel> | null = null;
  effect(() => {
    const ch = activeChannel();
    if (ch !== lastChannel) {
      lastChannel = ch;
      lastScrolledArtId = lastScrolledEpId = null;
      visibleArticleIds.clear();
      visibleEpisodeIds.clear();
      hnSort.set("default");
      linkPlatformFilter.set("all");
      articleListRef?.scrollTo({ y: 0, animated: false });
      mediaListRef?.scrollTo({ y: 0, animated: false });
    }
  });

  let searchRef: InputRef | null = null;
  let streamSearchTimer: ReturnType<typeof setTimeout> | null = null;
  const clearStreamSearchTimer = () => {
    if (streamSearchTimer) {
      clearTimeout(streamSearchTimer);
      streamSearchTimer = null;
    }
  };
  registerStreamSearchTimerClearer(clearStreamSearchTimer);
  cleanup(() => {
    clearStreamSearchTimer();
    registerStreamSearchTimerClearer(null);
  });

  // 已经看得见的行不移动，连续按键时避开原生滚动动画排队。
  effect(() => {
    const id = selectedArticleId();
    const list = visibleArticles();
    if (!id || id === lastScrolledArtId) return;
    const index = list.findIndex((article) => article.id === id);
    if (index < 0 || !articleListRef) return;
    lastScrolledArtId = id;
    if (!visibleArticleIds.has(id)) {
      articleListRef.scrollToIndex({ index, animated: false, viewPosition: 0.3 });
    }
  });

  effect(() => {
    const id = selectedEpisodeId();
    const list = filteredEpisodes();
    if (!id || id === lastScrolledEpId) return;
    const index = list.findIndex((ep) => ep.id === id);
    if (index < 0 || !mediaListRef) return;
    lastScrolledEpId = id;
    if (!visibleEpisodeIds.has(id)) {
      mediaListRef.scrollToIndex({ index, animated: false, viewPosition: 0.3 });
    }
  });

  const subscribedPlatforms = computed(() => {
    const present = new Set<string>();
    for (const f of socialFeeds()) {
      if (f.platform) present.add(f.platform.toLowerCase());
    }
    return PLATFORM_ORDER.filter((p) => present.has(p));
  });

  const platformUnreadMap = computed(() => {
    const map: Record<string, number> = {};
    for (const art of articles()) {
      if (art.isRead) continue;
      const p = parseSocialMeta(art.socialMetaJson)?.platform;
      if (p) map[p] = (map[p] ?? 0) + 1;
    }
    return map;
  });

  const showFilterRow = computed(() => {
    if (searchOpen()) return false;
    const m = activeChannel().mode;
    return m !== "bookmarks";
  });

  const canRecommendSort = computed(
    () =>
      !isMedia() &&
      !isHnView() &&
      !searchOpen() &&
      !searchQuery().trim() &&
      supportsRecommendedSort(activeChannel())
  );

  const reranking = signal(false);

  function SortModeSegmented() {
    return (
      <View class="flex-row items-center gap-1">
        <View class="flex-row items-center rounded-md bg-muted/75 p-0.5 border border-border/60">
          <View
            testID="stream-sort-latest"
            role="button"
            style={{ cursor: "pointer" }}
            onPress={() => void setStreamSortMode("latest")}
            class={
              streamSortMode() === "latest"
                ? "rounded px-1.5 py-0.5 bg-card border border-border/80"
                : "rounded px-1.5 py-0.5 border border-transparent hover:bg-black/[0.04] dark:hover:bg-white/[0.06] active:opacity-75"
            }
          >
            <Text
              class={
                streamSortMode() === "latest"
                  ? "text-[10.5px] font-medium text-foreground"
                  : "text-[10.5px] text-muted-foreground"
              }
            >
              {t("stream.latest")}
            </Text>
          </View>
          <View
            testID="stream-sort-recommended"
            role="button"
            style={{ cursor: "pointer" }}
            onPress={() => void setStreamSortMode("recommended")}
            class={
              streamSortMode() === "recommended"
                ? "rounded px-1.5 py-0.5 bg-card border border-border/80"
                : "rounded px-1.5 py-0.5 border border-transparent hover:bg-black/[0.04] dark:hover:bg-white/[0.06] active:opacity-75"
            }
          >
            <Text
              class={
                streamSortMode() === "recommended"
                  ? "text-[10.5px] font-medium text-sip-accent"
                  : "text-[10.5px] text-muted-foreground"
              }
            >
              {t("stream.recommended")}
            </Text>
          </View>
        </View>
        <If when={streamSortMode() === "recommended"}>
          <View
            testID="stream-sort-rerank"
            role="button"
            tooltip={<SipTooltip label={() => t("stream.rerankTooltip")} placement="bottom" />}
            style={{ cursor: reranking() ? "default" : "pointer" }}
            onPress={() => {
              if (reranking()) return;
              reranking.set(true);
              void rerankRecommendedStream().finally(() => reranking.set(false));
            }}
            class={
              reranking()
                ? "rounded-md p-1 opacity-50"
                : "rounded-md p-1 hover:bg-accent active:opacity-75"
            }
          >
            <Ico icon={RefreshCw} size={11} class="text-muted-foreground" />
          </View>
        </If>
      </View>
    );
  }

  const unreadArticleCount = () => listedUnreadIds().length;

  const filteredEpisodes = computed(() => {
    const q = searchQuery().trim().toLowerCase();
    const f = streamFilter();
    const col = mediaCollection();
    const plat = linkPlatformFilter();
    return episodes().filter((ep) => {
      if (f === "transcribed" && !ep.hasTranscript) return false;
      if (f === "unread" && isEpisodeWatched(ep)) return false;
      if (col === "link" && plat !== "all") {
        const p = (ep.platform ?? "").toLowerCase();
        if (plat === "other") {
          if (p === "youtube" || p === "bilibili" || p === "xiaoyuzhou") return false;
        } else if (p !== plat) {
          return false;
        }
      }
      if (q) {
        const hay = `${ep.title} ${translatedTitles()[ep.id] ?? ""} ${ep.showTitle ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  });

  const hasActiveFilter = computed(
    () =>
      streamFilter() !== "all" ||
      (isSocial() && Boolean(sipSettings().socialOriginalOnly)) ||
      (mediaCollection() === "link" && linkPlatformFilter() !== "all")
  );

  const activeFilterTooltip = computed(() => {
    const parts: string[] = [];
    const f = streamFilter();
    if (f === "unread") parts.push(t("stream.unreadOnly"));
    else if (f === "bookmarked") parts.push(t("stream.bookmarkedOnly"));
    else if (f === "highlighted") parts.push(t("stream.withHighlights"));
    else if (f === "transcribed") parts.push(t("stream.withSubtitles"));
    if (isSocial() && sipSettings().socialOriginalOnly) parts.push(t("stream.originalOnly"));
    if (mediaCollection() === "link" && linkPlatformFilter() !== "all") {
      const platNames: Record<string, string> = {
        youtube: "YouTube",
        bilibili: t("stream.platformBilibili"),
        xiaoyuzhou: t("stream.platformXiaoyuzhou"),
        other: t("stream.platformOther"),
      };
      parts.push(platNames[linkPlatformFilter()] ?? linkPlatformFilter());
    }
    return parts.length > 0 ? t("stream.filterActive", { items: parts.join(" · ") }) : t("stream.filterList");
  });

  const streamCountText = computed(() =>
    streamLoading()
      ? t("stream.syncing")
      : isMedia()
        ? t("stream.episodesCount", { n: filteredEpisodes().length })
        : isSocial()
          ? t("stream.postsCount", { n: visibleArticles().length })
          : t("stream.articlesCount", { n: visibleArticles().length })
  );

  function FilterMenuRow(props: {
    id: "all" | "unread" | "bookmarked" | "transcribed" | "highlighted";
    label: string;
    testID?: string;
  }) {
    const active = () => streamFilter() === props.id;
    return (
      <View
        testID={props.testID}
        onPress={() => {
          streamFilter.set(props.id);
          if (!isMedia()) void loadCurrentStream(false);
        }}
        role="button"
        style={{ cursor: "pointer" }}
        class={
          active()
            ? "flex-row items-center justify-between rounded-md bg-muted/70 px-2 py-1.5"
            : "flex-row items-center justify-between rounded-md px-2 py-1.5 hover:bg-accent active:opacity-75"
        }
      >
        <Text
          class={
            active()
              ? "text-[12px] font-medium text-foreground"
              : "text-[12px] text-foreground/90"
          }
        >
          {props.label}
        </Text>
        <If when={active()}>
          <Ico icon={Check} size={12} class={SIP_ACCENT.icon} />
        </If>
      </View>
    );
  }

  return (
    <View
      class="bg-sidebar flex-col relative"
      style={{ width: streamWidth(), flexShrink: 0 }}
    >
      {/* Stream Header: Unified 48px baseline + Traffic-Light Safe Inset + Native Header Vibrancy */}
      <View
        macos={SIP_BACKDROP.header}
        desktop={{ windowDrag: true }}
        class="bg-sidebar/90 flex-col justify-center"
      >
        <View
          class="flex-row items-center justify-between gap-2 pr-3 border-b border-border"
          style={{
            height: SIP_LAYOUT.TOP_BAR_H,
            paddingLeft: sidebarVisible() ? 14 : SIP_LAYOUT.TRAFFIC_LIGHT_SAFE_LEFT,
          }}
        >
          <Text class="line-clamp-1 text-[14.5px] font-semibold tracking-tight text-foreground flex-1">
            {activeChannel().label}
          </Text>
          <View class="flex-row items-center gap-0.5">
            <If when={mediaCollection() === "link" || mediaCollection() === "local"}>
              <View
                testID="media-collection-import-btn"
                onPress={() => {
                  if (mediaCollection() === "local") {
                    void importLocalMediaViaPicker("managed");
                  } else {
                    linkImportErr.set(null);
                    linkImportOpen.set(true);
                  }
                }}
                role="button"
                tooltip={
                  <SipTooltip
                    label={() =>
                      mediaCollection() === "local"
                        ? t("stream.importLocalMediaTooltip")
                        : t("stream.importUrlTooltip")
                    }
                  />
                }
                style={{ cursor: "pointer", height: 24 }}
                class="flex-row items-center gap-1 rounded-md border border-border bg-card px-2 mr-1 hover:bg-accent active:opacity-75"
              >
                <Ico icon={Plus} size={12} class="text-foreground/80" />
                <Text class="text-[11.5px] font-medium text-foreground">{t("stream.import")}</Text>
              </View>
            </If>
            <If when={isSocialAggregate()}>
              <View
                testID="social-add-btn"
                onPress={() => openDiscoverPage("social")}
                role="button"
                tooltip={<SipTooltip label={() => t("stream.discoverCreatorsTooltip")} />}
                style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, width: SIP_LAYOUT.TOOLBAR_BTN_H }}
                class="items-center justify-center rounded-md hover:bg-black/[0.05] dark:hover:bg-white/[0.08] active:opacity-75"
              >
                <Ico icon={Plus} size={14} class="text-muted-foreground" />
              </View>
            </If>
            <If when={isSocial()}>
              <View
                testID="social-view-cards-btn"
                onPress={() => {
                  void updateSipTypography({ socialViewMode: "cards" });
                  if (activeChannel().mode !== "social") {
                    void selectChannel({ mode: "social", label: t("nav.allSocial") });
                  }
                }}
                role="button"
                tooltip={<SipTooltip label={() => t("stream.switchCardViewTooltip")} />}
                style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, width: SIP_LAYOUT.TOOLBAR_BTN_H }}
                class="items-center justify-center rounded-md hover:bg-black/[0.05] dark:hover:bg-white/[0.08] active:opacity-75"
              >
                <Ico icon={Layers} size={14} class="text-muted-foreground" />
              </View>
            </If>
            <View
              onPress={() => {
                menuOpen.set(false);
                filterMenuOpen.set(false);
                if (searchOpen()) {
                  closeStreamSearch();
                } else {
                  searchOpen.set(true);
                }
              }}
              role="button"
              testID="stream-search-toggle"
              accessibilityLabel={searchOpen() ? t("stream.closeSearch") : t("stream.searchCurrentList")}
              tooltip={<SipTooltip label={() => (searchOpen() ? t("stream.closeSearch") : t("stream.searchCurrentList"))} shortcut={() => searchOpen() ? "Esc" : isMedia() ? "/" : "Mod+F"} />}
              style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, width: SIP_LAYOUT.TOOLBAR_BTN_H }}
              class="items-center justify-center rounded-md hover:bg-black/[0.05] dark:hover:bg-white/[0.08] active:opacity-75"
            >
              <Ico
                icon={searchOpen() ? X : Search}
                size={14}
                class="text-muted-foreground"
              />
            </View>
            <View
              onPress={() => {
                if (streamLoading()) return;
                void loadCurrentStream(true);
              }}
              role="button"
              tooltip={<SipTooltip label={() => (streamLoading() ? t("stream.refreshing") : t("stream.refreshCurrentList"))} />}
              style={{ cursor: streamLoading() ? "default" : "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, width: SIP_LAYOUT.TOOLBAR_BTN_H }}
              class="items-center justify-center rounded-md hover:bg-black/[0.05] dark:hover:bg-white/[0.08] active:opacity-75"
            >
              <If
                when={streamLoading()}
                else={<Ico icon={RefreshCw} size={14} class="text-muted-foreground" />}
              >
                <SipSpinner size={13} color={SIP_ACCENT.mark} trackColor="rgba(233,111,26,0.22)" />
              </If>
            </View>
            <View ref={menuOpenAnchor.ref} testID="stream-options"
              onPress={() => {
                filterMenuOpen.set(false);
                menuOpen.update((v) => !v);
              }}
              role="button"
              tooltip={<SipTooltip label={() => t("stream.listViewAndBatch")} disabled={menuOpen} />}
              style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, width: SIP_LAYOUT.TOOLBAR_BTN_H }}
              class={
                menuOpen()
                  ? "items-center justify-center rounded-md bg-black/[0.07] dark:bg-white/[0.12]"
                  : "items-center justify-center rounded-md hover:bg-black/[0.05] dark:hover:bg-white/[0.08] active:opacity-75"
              }
            >
              <Ico icon={Ellipsis} size={14} class="text-muted-foreground" />
            </View>
          </View>
        </View>

        {/* Floating List View Customization & Bulk Actions Menu (Zero Layout Shift!) */}
        <If when={menuOpen()}>
          <Popup anchor={menuOpenAnchor} close={()=>menuOpen.set(false)}>
            <View
              class="rounded-xl border border-border bg-card p-2.5 gap-2 shadow-lg"
              style={{ width: 244 }}
            >
              <View class="flex-row items-center justify-between">
                <Text class="text-[11px] text-muted-foreground">{t("stream.listDensity")}</Text>
                <View class="flex-row items-center gap-1 rounded-md bg-muted p-0.5">
                  <View
                    onPress={() => void updateSipTypography({ listDensity: "comfortable" })}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class={
                      !isCompact()
                        ? "rounded bg-background px-2 py-0.5 active:opacity-75"
                        : "rounded px-2 py-0.5 hover:bg-background/60 active:opacity-75"
                    }
                  >
                    <Text class="text-[11px] text-foreground">{t("stream.densityComfortable")}</Text>
                  </View>
                  <View
                    onPress={() => void updateSipTypography({ listDensity: "compact" })}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class={
                      isCompact()
                        ? "rounded bg-background px-2 py-0.5 active:opacity-75"
                        : "rounded px-2 py-0.5 hover:bg-background/60 active:opacity-75"
                    }
                  >
                    <Text class="text-[11px] text-foreground">{t("stream.densityCompact")}</Text>
                  </View>
                </View>
              </View>

              <View class="flex-row items-center justify-between gap-2">
                <View
                  onPress={() =>
                    void updateSipTypography({ showThumbnails: !sipSettings().showThumbnails })
                  }
                  role="button"
                  style={{ cursor: "pointer" }}
                  class="flex-1 flex-row items-center justify-between rounded-md border border-border px-2.5 py-1 hover:bg-accent active:opacity-75"
                >
                  <Text class="text-[11px] text-muted-foreground">{t("stream.coverThumbnails")}</Text>
                  <If when={sipSettings().showThumbnails}>
                    <Ico icon={Check} size={11} class={SIP_ACCENT.icon} />
                  </If>
                </View>
                <View
                  onPress={() =>
                    void updateSipTypography({ showSummary: !sipSettings().showSummary })
                  }
                  role="button"
                  style={{ cursor: "pointer" }}
                  class="flex-1 flex-row items-center justify-between rounded-md border border-border px-2.5 py-1 hover:bg-accent active:opacity-75"
                >
                  <Text class="text-[11px] text-muted-foreground">{t("stream.articleSummary")}</Text>
                  <If when={sipSettings().showSummary}>
                    <Ico icon={Check} size={11} class={SIP_ACCENT.icon} />
                  </If>
                </View>
              </View>

              <View class="border-t border-border pt-1.5 gap-0.5">
                <If when={!isMedia() && activeChannel().mode !== "bookmarks"}>
                  <View
                    onPress={() => {
                      if (unreadArticleCount() === 0) return;
                      menuOpen.set(false);
                      void markCurrentAllRead("listed");
                    }}
                    testID="stream-mark-read"
                    role="button"
                    accessibilityState={{ disabled: unreadArticleCount() === 0 }}
                    style={{ cursor: unreadArticleCount() === 0 ? "not-allowed" : "pointer" }}
                    class={
                      unreadArticleCount() === 0
                        ? "flex-row items-center gap-2 rounded-md px-2 py-1.5 opacity-45"
                        : "flex-row items-center gap-2 rounded-md px-2 py-1.5 hover:bg-accent active:opacity-75"
                    }
                  >
                    <Ico icon={CheckCircle2} size={13} class="text-muted-foreground" />
                    <Text class="text-[12px] text-foreground">
                      {t("stream.markUnreadRead", { n: unreadArticleCount() })}
                    </Text>
                  </View>
                </If>
                <If when={mediaCollection() === "link"}>
                  <View
                    onPress={() => {
                      menuOpen.set(false);
                      linkImportErr.set(null);
                      linkImportOpen.set(true);
                    }}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class="flex-row items-center gap-2 rounded-md px-2 py-1.5 hover:bg-accent active:bg-muted"
                  >
                    <Ico icon={Link2} size={13} class="text-muted-foreground" />
                    <Text class="text-[12px] text-foreground">{t("stream.pasteMediaUrl")}</Text>
                  </View>
                </If>
                <If when={mediaCollection() === "local"}>
                  <View
                    onPress={() => {
                      menuOpen.set(false);
                      void importLocalMediaViaPicker("managed");
                    }}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class="flex-row items-center gap-2 rounded-md px-2 py-1.5 hover:bg-accent active:bg-muted"
                  >
                    <Ico icon={Plus} size={13} class="text-muted-foreground" />
                    <Text class="text-[12px] text-foreground">{t("stream.pickLocalMedia")}</Text>
                  </View>
                  <View
                    onPress={() => {
                      menuOpen.set(false);
                      void importLocalMediaViaPicker("reference");
                    }}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class="flex-row items-center gap-2 rounded-md px-2 py-1.5 hover:bg-accent active:bg-muted"
                  >
                    <Ico icon={FolderSync} size={13} class="text-muted-foreground" />
                    <Text class="text-[12px] text-foreground">{t("stream.linkLocalMedia")}</Text>
                  </View>
                </If>
                <View
                  onPress={() => {
                    menuOpen.set(false);
                    startEpubSelectMode();
                  }}
                  testID="stream-make-epub"
                  role="button"
                  style={{ cursor: "pointer" }}
                  class="flex-row items-center gap-2 rounded-md px-2 py-1.5 hover:bg-accent active:opacity-75"
                >
                  <Ico icon={BookOpen} size={13} class="text-muted-foreground" />
                  <Text class="text-[12px] text-foreground">制作电子书（EPUB）…</Text>
                </View>
                <View
                  onPress={() => {
                    menuOpen.set(false);
                    openDiscoverPage(isSocial() ? "social" : undefined);
                  }}
                  role="button"
                  style={{ cursor: "pointer" }}
                  class="flex-row items-center gap-2 rounded-md px-2 py-1.5 hover:bg-accent active:bg-muted"
                >
                  <Ico icon={Plus} size={13} class="text-muted-foreground" />
                  <Text class="text-[12px] text-foreground">
                    {isSocial() ? t("stream.discoverMoreCreators") : t("stream.addNewSource")}
                  </Text>
                </View>
              </View>
            </View>
          </Popup>
        </If>

        {/* Unified Modality Filter Bar (全部 | 文章 | 动态 | 视听) for 全部订阅 & Multi-Modal Folders */}
        <If when={availableModalities().length > 0}>
          <View class="px-3 py-1.5 border-b border-border bg-sidebar/50">
            <View class="flex-row items-center gap-0.5 rounded-lg bg-muted/75 p-0.5 border border-border/60">
              <Each of={availableModalities()}>
                {(tab) => {
                  const active = () => streamModality() === tab().id;
                  return (
                    <View
                      testID={`stream-modality-${tab().id}`}
                      onPress={() => void setStreamModality(tab().id)}
                      role="button"
                      style={{ cursor: "pointer", minHeight: 24 }}
                      class={
                        active()
                          ? "flex-1 flex-row items-center justify-center rounded-md bg-card border border-border/80 px-2 py-0.5 shadow-xs"
                          : "flex-1 flex-row items-center justify-center rounded-md border border-transparent px-2 py-0.5 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] active:opacity-75"
                      }
                    >
                      <Text
                        class={
                          active()
                            ? "text-[11.5px] font-medium text-foreground"
                            : "text-[11.5px] text-muted-foreground"
                        }
                      >
                        {tab().label}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            </View>
          </View>
        </If>

        {/* Saved Hub Tabs (站内收藏 | X 书签) */}
        <If when={(activeChannel().mode === "bookmarks" || activeChannel().mode === "x_bookmarks") && sipSettings().showXBookmarks !== false}>
          <View class="px-3 py-1.5 border-b border-border bg-sidebar/50">
            <View class="flex-row items-center gap-0.5 rounded-lg bg-muted/75 p-0.5 border border-border/60">
              <View
                testID="saved-tab-bookmarks"
                onPress={() => void selectChannel({ mode: "bookmarks", label: t("nav.saved") })}
                role="button"
                style={{ cursor: "pointer", minHeight: 25 }}
                class={
                  activeChannel().mode === "bookmarks"
                    ? "flex-1 flex-row items-center justify-center gap-1 rounded-md bg-card border border-border/80 px-2 py-0.5 shadow-xs"
                    : "flex-1 flex-row items-center justify-center gap-1 rounded-md border border-transparent px-2 py-0.5 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] active:opacity-75"
                }
              >
                <Text
                  class={
                    activeChannel().mode === "bookmarks"
                      ? "text-[11.5px] font-medium text-foreground"
                      : "text-[11.5px] text-muted-foreground"
                  }
                >
                  {t("nav.siteSaved")}
                </Text>
              </View>
              <View
                testID="saved-tab-x-bookmarks"
                onPress={() => void selectChannel({ mode: "x_bookmarks", label: t("nav.xBookmarks") })}
                role="button"
                style={{ cursor: "pointer", minHeight: 25 }}
                class={
                  activeChannel().mode === "x_bookmarks"
                    ? "flex-1 flex-row items-center justify-center gap-1 rounded-md bg-card border border-border/80 px-2 py-0.5 shadow-xs"
                    : "flex-1 flex-row items-center justify-center gap-1 rounded-md border border-transparent px-2 py-0.5 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] active:opacity-75"
                }
              >
                <Text
                  class={
                    activeChannel().mode === "x_bookmarks"
                      ? "text-[11.5px] font-medium text-foreground"
                      : "text-[11.5px] text-muted-foreground"
                  }
                >
                  {t("nav.xBookmarks")}
                </Text>
                <If when={xBookmarkCount() > 0}>
                  <Text class="text-[10.5px] text-muted-foreground/80">
                    {String(xBookmarkCount())}
                  </Text>
                </If>
              </View>
            </View>
          </View>
        </If>

        {/* 按需展开搜索框 */}
        <If when={searchOpen()}>
          <View class="px-3.5 py-2 border-b border-border gap-1.5">
            <View class="flex-row items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 py-1.5">
              <Ico icon={Search} size={13} class="text-muted-foreground" />
              <Input
                testID="stream-search-input"
                ref={(r: InputRef) => { searchRef = r; }}
                value={searchQuery()}
                placeholder={
                  isMedia()
                    ? t("stream.searchEpisodesPlaceholder")
                    : t("stream.searchArticlesPlaceholder")
                }
                autoFocus
                onChange={(e) => {
                  const prev = searchQuery().trim();
                  const next = e.value.trim();
                  searchQuery.set(e.value);
                  if (isMedia() || next === prev) return;
                  clearStreamSearchTimer();
                  if (!next) {
                    void loadCurrentStream(false, selectedArticleId() ?? undefined);
                    return;
                  }
                  streamSearchTimer = setTimeout(() => {
                    streamSearchTimer = null;
                    void loadCurrentStream(false);
                  }, 160);
                }}
                onSubmit={() => {
                  if (!streamSearchTimer) return;
                  clearStreamSearchTimer();
                  void loadCurrentStream(false);
                }}
                class="flex-1 text-[12px] text-foreground"
              />
              <If when={searchQuery().length > 0}>
                <View
                  testID="stream-search-clear"
                  role="button"
                  accessibilityLabel={t("common.clearSearch")}
                  onPress={() => { clearStreamSearch(); searchRef?.focus(); }}
                  class="rounded-md p-1 hover:bg-accent active:opacity-75"
                  style={{ cursor: "pointer" }}
                >
                  <Ico icon={X} size={13} class="text-muted-foreground" />
                </View>
              </If>
            </View>
          </View>
        </If>

        {/* Minimalist Sort & Filter Bar (all filters tucked into popover) */}
        <If when={showFilterRow()}>
          <View class="flex-row items-center gap-1.5 px-3.5 py-1.5 border-b border-border">
            <If when={canRecommendSort()}>
              <SortModeSegmented />
            </If>
            <If when={!canRecommendSort() && isHnView()}>
              <View class="flex-row items-center rounded-md bg-muted/75 p-0.5 border border-border/60">
                <Each of={[{ id: "default", label: () => t("stream.hnDefault") }, { id: "points", label: () => t("stream.hnTop") }, { id: "comments", label: () => t("stream.hnHot") }] as const}>
                  {(s) => {
                    const active = () => hnSort() === s().id;
                    return (
                      <View
                        role="button"
                        style={{ cursor: "pointer" }}
                        onPress={() => hnSort.set(s().id)}
                        class={
                          active()
                            ? "rounded px-1.5 py-0.5 bg-card border border-border/80"
                            : "rounded px-1.5 py-0.5 border border-transparent hover:bg-black/[0.04] dark:hover:bg-white/[0.06] active:opacity-75"
                        }
                      >
                        <Text class={active() ? "text-[10.5px] font-medium text-foreground" : "text-[10.5px] text-muted-foreground"}>
                          {s().label()}
                        </Text>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </If>
            <If when={!canRecommendSort() && !isHnView()}>
              <Text class="text-[11px] text-muted-foreground">
                {streamCountText()}
              </Text>
            </If>
            <View class="flex-1" />
            <If when={canRecommendSort() || isHnView()}>
              <Text class="text-[11px] text-muted-foreground">
                {streamCountText()}
              </Text>
            </If>
            <View
              ref={filterMenuAnchor.ref}
              testID="stream-filter-btn"
              role="button"
              tooltip={<SipTooltip label={activeFilterTooltip} placement="bottom" disabled={filterMenuOpen} />}
              style={{ cursor: "pointer", height: 22, width: 22 }}
              onPress={() => {
                menuOpen.set(false);
                filterMenuOpen.update((v) => !v);
              }}
              class={
                filterMenuOpen() || hasActiveFilter()
                  ? "relative items-center justify-center rounded-md bg-sip-accent/10 border border-sip-accent/30"
                  : "relative items-center justify-center rounded-md border border-transparent hover:bg-black/[0.05] dark:hover:bg-white/[0.08] active:opacity-75"
              }
            >
              <Ico
                icon={SlidersHorizontal}
                size={12}
                class={hasActiveFilter() ? SIP_ACCENT.icon : "text-muted-foreground"}
              />
              <If when={hasActiveFilter()}>
                <View
                  class="absolute rounded-full"
                  style={{
                    width: 5,
                    height: 5,
                    top: 2,
                    right: 2,
                    backgroundColor: SIP_ACCENT.mark,
                  }}
                />
              </If>
            </View>
          </View>
        </If>
        <If when={filterMenuOpen()}>
          <Popup anchor={filterMenuAnchor} close={() => filterMenuOpen.set(false)}>
            <View
              class="rounded-xl border border-border bg-card p-2 gap-1 shadow-lg"
              style={{ width: 176 }}
            >
              <View class="flex-row items-center justify-between px-2 py-0.5">
                <Text class="text-[11px] font-medium text-muted-foreground">{t("stream.filterLabel")}</Text>
                <If when={hasActiveFilter()}>
                  <View
                    testID="stream-filter-reset"
                    role="button"
                    style={{ cursor: "pointer" }}
                    onPress={() => {
                      streamFilter.set("all");
                      if (mediaCollection() === "link") {
                        linkPlatformFilter.set("all");
                      }
                      if (isSocial() && sipSettings().socialOriginalOnly) {
                        void updateSipTypography({ socialOriginalOnly: false });
                      }
                      if (!isMedia()) void loadCurrentStream(false);
                    }}
                    class="rounded px-1 py-0.5 hover:bg-accent active:opacity-75"
                  >
                    <Text class="text-[11px] font-medium text-sip-accent">{t("stream.reset")}</Text>
                  </View>
                </If>
              </View>
              <FilterMenuRow id="all" label={t("stream.all")} testID="stream-filter-all" />
              <FilterMenuRow id="unread" label={t("stream.unreadOnly")} testID="stream-filter-unread" />
              <If when={activeChannel().mode === "obsidian"}>
                <FilterMenuRow id="highlighted" label={t("stream.withHighlights")} testID="stream-filter-highlighted" />
              </If>
              <If when={isMedia()} else={<FilterMenuRow id="bookmarked" label={t("stream.bookmarkedOnly")} testID="stream-filter-bookmarked" />}>
                <FilterMenuRow id="transcribed" label={t("stream.withSubtitles")} testID="stream-filter-transcribed" />
              </If>
              <If when={isSocial()}>
                <View class="border-t border-border pt-1 mt-0.5">
                  <View
                    testID="social-original-only-btn"
                    onPress={() =>
                      void updateSipTypography({
                        socialOriginalOnly: !sipSettings().socialOriginalOnly,
                      })
                    }
                    role="button"
                    style={{ cursor: "pointer" }}
                    class={
                      sipSettings().socialOriginalOnly
                        ? "flex-row items-center justify-between rounded-md bg-muted/70 px-2 py-1.5"
                        : "flex-row items-center justify-between rounded-md px-2 py-1.5 hover:bg-accent active:opacity-75"
                    }
                  >
                    <Text
                      class={
                        sipSettings().socialOriginalOnly
                          ? "text-[12px] font-medium text-foreground"
                          : "text-[12px] text-foreground/90"
                      }
                    >
                      {t("stream.originalOnly")}
                    </Text>
                    <If when={sipSettings().socialOriginalOnly}>
                      <Ico icon={Check} size={12} class={SIP_ACCENT.icon} />
                    </If>
                  </View>
                </View>
              </If>
            </View>
          </Popup>
        </If>
        <If when={!showFilterRow() && canRecommendSort()}>
          <View class="flex-row items-center justify-between px-3.5 py-1.5 border-b border-border">
            <SortModeSegmented />
            <Text class="text-[11px] text-muted-foreground">
              {streamLoading() ? t("stream.syncing") : t("stream.articlesCount", { n: visibleArticles().length })}
            </Text>
          </View>
        </If>
        {/* Dynamic Platform Filter Chips in Social Mode (only shows platforms actually subscribed!) */}
        <If when={(() => { const ch = activeChannel(); return ((ch.mode === "social" && !ch.feedId && !ch.platform) || (ch.mode === "all" && streamModality() === "social")) && subscribedPlatforms().length >= 2; })()}>
          <View class="flex-row items-center flex-wrap gap-1 px-3.5 py-1.5 border-b border-border">
            <View
              role="button"
              style={{ cursor: "pointer" }}
              onPress={() => socialPlatformFilter.set("all")}
              class={
                socialPlatformFilter() === "all"
                  ? "rounded-md bg-card border border-border px-2 py-0.5"
                  : "rounded-md border border-transparent px-2 py-0.5 hover:bg-accent"
              }
            >
              <Text class={socialPlatformFilter() === "all" ? "text-[11px] font-medium text-foreground" : "text-[11px] text-muted-foreground"}>全部平台</Text>
            </View>
            <Each of={subscribedPlatforms()}>
              {(pid) => {
                const badge = () => platformBadgeMeta(pid());
                const on = () => socialPlatformFilter() === pid();
                const unread = () => platformUnreadMap()[pid()] ?? 0;
                return (
                  <View
                    role="button"
                    style={{ cursor: "pointer" }}
                    onPress={() => socialPlatformFilter.set(pid())}
                    class={
                      on()
                        ? "rounded-md bg-card border border-border px-2 py-0.5 flex-row items-center gap-1"
                        : "rounded-md border border-transparent px-2 py-0.5 hover:bg-accent flex-row items-center gap-1"
                    }
                  >
                    <PlatformIcon
                      platform={pid()}
                      size={11}
                      variant="glyph"
                      class={on() ? "text-foreground" : "text-muted-foreground"}
                    />
                    <Text class={on() ? "text-[11px] font-medium text-foreground" : "text-[11px] text-muted-foreground"}>
                      {unread() > 0 ? `${badge().label} ${unread()}` : badge().label}
                    </Text>
                  </View>
                );
              }}
            </Each>
          </View>
        </If>
        {/* X Bookmarks Folder Filter Chips */}
        <If when={activeChannel().mode === "x_bookmarks" && xFolders().length > 0}>
          <View class="flex-row items-center flex-wrap gap-1 px-3.5 py-1.5 border-b border-border">
            <View
              role="button"
              style={{ cursor: "pointer" }}
              onPress={() => void selectChannel({ mode: "x_bookmarks", label: "X 书签" })}
              class={
                activeChannel().mode === "x_bookmarks" && !(activeChannel() as { folder?: string }).folder
                  ? "rounded-md bg-card border border-border px-2 py-0.5"
                  : "rounded-md border border-transparent px-2 py-0.5 hover:bg-accent"
              }
            >
              <Text class={activeChannel().mode === "x_bookmarks" && !(activeChannel() as { folder?: string }).folder ? "text-[11px] font-medium text-foreground" : "text-[11px] text-muted-foreground"}>全部文件夹</Text>
            </View>
            <Each of={xFolders().slice(0, 8)}>
              {(f) => {
                const active = () =>
                  activeChannel().mode === "x_bookmarks" &&
                  (activeChannel() as { folder?: string }).folder === f().name;
                return (
                  <View
                    role="button"
                    style={{ cursor: "pointer" }}
                    onPress={() =>
                      void selectChannel({
                        mode: "x_bookmarks",
                        folder: f().name,
                        label: `X 书签 · ${f().name}`,
                      })
                    }
                    class={
                      active()
                        ? "rounded-md bg-card border border-border px-2 py-0.5"
                        : "rounded-md border border-transparent px-2 py-0.5 hover:bg-accent"
                    }
                  >
                    <Text class={active() ? "text-[11px] font-medium text-foreground" : "text-[11px] text-muted-foreground"}>
                      {f().name} ({f().count})
                    </Text>
                  </View>
                );
              }}
            </Each>
          </View>
        </If>
        {/* Quiet Platform Filter Strip for 链接导入 (matches Social & X Bookmarks chip aesthetic) */}
        <If when={mediaCollection() === "link" && episodes().length > 0}>
          <View class="flex-row items-center flex-wrap gap-1 px-3.5 py-1.5 border-b border-border">
            {(
              [
                ["all", "全部"],
                ["youtube", "YouTube"],
                ["bilibili", "B站"],
                ["xiaoyuzhou", "小宇宙"],
                ["other", "其他"],
              ] as const
            ).map(([key, label]) => (
              <View
                role="button"
                style={{ cursor: "pointer" }}
                onPress={() => linkPlatformFilter.set(key)}
                class={
                  linkPlatformFilter() === key
                    ? "rounded-md bg-card border border-border px-2 py-0.5"
                    : "rounded-md border border-transparent px-2 py-0.5 hover:bg-accent active:opacity-75"
                }
              >
                <Text
                  class={
                    linkPlatformFilter() === key
                      ? "text-[11px] font-medium text-foreground"
                      : "text-[11px] text-muted-foreground"
                  }
                >
                  {label}
                </Text>
              </View>
            ))}
          </View>
        </If>
      </View>

      {/* Cross-Channel & Cross-Modality EPUB Curation Basket Bar */}
      <If when={epubSelectMode()}>
        <View
          testID="epub-basket-bar"
          class="bg-muted/85 border-b border-border px-3 py-2 gap-1.5"
        >
          <View class="flex-row items-center justify-between gap-2">
            <View class="flex-row items-center gap-1.5 flex-1 min-w-0">
              <Ico icon={BookOpen} size={13} class={SIP_ACCENT.icon} />
              <Text class="text-[12px] font-semibold text-foreground">
                制书篮 · 已选 {epubBasketItems().length} 篇
              </Text>
              <Text class="text-[10.5px] text-muted-foreground line-clamp-1">
                可切其他栏目继续加选
              </Text>
            </View>
            <SipButton
              size="xs"
              variant="primary"
              label={() => `制作电子书 (${epubBasketItems().length})`}
              disabled={() => epubBasketItems().length === 0}
              onPress={openEpubMakerDialog}
            />
          </View>
          <View class="flex-row items-center gap-1.5 flex-wrap">
            <SipButton
              size="xs"
              variant="secondary"
              label="全选本栏"
              onPress={() => {
                if (isMedia()) {
                  const eligible = filteredEpisodes().filter((e) => e.deep || e.hasTranscript);
                  if (eligible.length === 0) {
                    notify("当前栏目暂无已转写或已精读的音视频");
                    return;
                  }
                  addEpubBasketItems(
                    eligible.map((e) => ({
                      kind: "episode" as const,
                      id: e.id,
                      title: e.title,
                      sourceName: e.showTitle || "播客与视频",
                      publishedTs: (e.published || 0) * 1000,
                      badge: e.deep ? "精读" : "字幕",
                    }))
                  );
                } else {
                  addEpubBasketItems(
                    visibleArticles().map((a) => ({
                      kind: "article" as const,
                      id: a.id,
                      title: a.titleZh || a.title,
                      sourceName: a.sourceName || "文章",
                      publishedTs: a.publishedTs || 0,
                      badge: "文章",
                    }))
                  );
                }
              }}
            />
            <SipButton
              size="xs"
              variant="ghost"
              label="清空"
              disabled={() => epubBasketItems().length === 0}
              onPress={clearEpubBasket}
            />
            <SipButton
              size="xs"
              variant="ghost"
              label="退出"
              onPress={exitEpubSelectMode}
            />
          </View>
        </View>
      </If>

      {/* Error Strip */}
      <If when={streamError()}>
        {(err) => (
          <View class="bg-red-50 dark:bg-red-950/50 border-b border-red-200 dark:border-red-900 px-3 py-2 flex-col gap-2">
            <Text class="text-[12px] text-red-700 dark:text-red-300 leading-[17px]">{err()}</Text>
            <View class="flex-row items-center gap-1.5">
              <SipButton
                label="重试"
                size="xs"
                variant="secondary"
                icon={RefreshCw}
                onPress={() => void loadCurrentStream(false)}
              />
              <SipButton
                label="关闭"
                size="xs"
                variant="ghost"
                onPress={() => streamError.set(null)}
              />
            </View>
          </View>
        )}
      </If>

      {/* Feed / Episode Rows (Airy floating cards — zero left vertical bar!) */}
      <If when={isMedia()} else={
          <If
            when={visibleArticles().length > 0}
            else={
              <Scroll class="flex-1" contentClass="py-1.5 pb-10">
                <If
                  when={streamLoading()}
                  else={
                    <If
                      when={
                        streamFilter() !== "all" ||
                        searchQuery().trim() !== "" ||
                        (isSocial() && (socialPlatformFilter() !== "all" || Boolean(sipSettings().socialOriginalOnly)))
                      }
                      else={
                        <SipEmptyState
                          compact
                          kind={activeChannel().mode === "bookmarks" ? "bookmarks" : "inbox"}
                          title={
                            activeChannel().mode === "x_bookmarks"
                              ? "尚未同步 X 书签"
                              : activeChannel().mode === "social"
                                ? "还没有动态"
                                : activeChannel().mode === "bookmarks"
                                  ? "收藏夹为空"
                                  : "暂无内容"
                          }
                          hint={
                            activeChannel().mode === "x_bookmarks"
                              ? "连接乔木剪藏扩展、本机 CLI 或 X API v2 自动导入"
                              : activeChannel().mode === "social"
                                ? "feedId" in activeChannel() && (activeChannel() as { feedId?: string }).feedId
                                  ? "该博主暂时还没有可显示的动态"
                                  : "前往「探索发现」订阅 X / 微博 / Bluesky / 即刻"
                                : activeChannel().mode === "bookmarks"
                                  ? "阅读时按 S 收藏好文"
                                  : "换个筛选或去「探索发现」订阅"
                          }
                        >
                          <If when={activeChannel().mode === "x_bookmarks"}>
                            <View
                              onPress={() => openSettingsPage("x_bookmarks")}
                              role="button"
                              style={{ cursor: "pointer" }}
                              class="rounded-lg bg-primary hover:opacity-90 active:opacity-75 px-3.5 py-1.5"
                            >
                              <Text class="text-[12px] font-medium text-primary-foreground">
                                配置 X 书签同步
                              </Text>
                            </View>
                          </If>
                        </SipEmptyState>
                      }
                    >
                      <SipEmptyState
                        compact
                        kind={activeChannel().mode === "bookmarks" ? "bookmarks" : "inbox"}
                        title="没有匹配的内容"
                        hint="当前筛选或搜索条件下暂无结果"
                      >
                        <SipButton
                          label="重置筛选"
                          size="sm"
                          variant="secondary"
                          onPress={() => {
                            streamFilter.set("all");
                            socialPlatformFilter.set("all");
                            clearStreamSearchTimer();
                            searchQuery.set("");
                            searchOpen.set(false);
                            if (isSocial() && sipSettings().socialOriginalOnly) {
                              void updateSipTypography({ socialOriginalOnly: false });
                            }
                            void loadCurrentStream(false);
                          }}
                        />
                      </SipEmptyState>
                    </If>
                  }
                >
                  <SipListSkeleton rows={6} />
                </If>
              </Scroll>
            }
          >
            <List
              ref={(r) => { articleListRef = r; }}
              class="flex-1"
              testID="article-stream-list"
              viewabilityConfig={{ itemVisibleThreshold: 0.95 }}
              onViewableItemsChange={({ viewableItems }) => {
                visibleArticleIds = new Set(viewableItems.map((row) => row.key));
              }}
              contentClass="py-1.5 pb-10"
              each={visibleArticles()}
              keyExtractor={(a) => a.id}
              estimatedItemSize={isCompact() ? 76 : 104}
              onLoadMore={() => void loadOlderArticles()}
              footer={
                <If when={moreArticles()}>
                  <View
                    testID="article-load-more-btn"
                    role="button"
                    style={{ cursor: pagingArticles() ? "default" : "pointer" }}
                    class="py-4 items-center flex-row justify-center gap-1.5 hover:opacity-85 active:opacity-75"
                    onPress={() => void loadOlderArticles()}
                  >
                    <If when={pagingArticles()}>
                      <SipSpinner size={12} color={SIP_ACCENT.mark} />
                    </If>
                    <Text class="text-[12px] text-muted-foreground">
                      {pagingArticles() ? "加载中…" : "加载更多"}
                    </Text>
                  </View>
                </If>
              }
            >
              {(item) => {
                  const selected = () => selectedArticleId() === item().id;
                  const sMeta = computed(() => parseSocialMeta(item().socialMetaJson));
                  const isSingleSocialAuthor = () => {
                    const ch = activeChannel();
                    return ch.mode === "social" && Boolean(ch.feedId);
                  };
                  const cleanSummary = computed(() => {
                    const m = sMeta();
                    if (m) {
                      if (
                        m.platform === "hn" &&
                        (item().summary || "").includes("中文翻译暂未准备")
                      ) {
                        return "";
                      }
                      const rawPlain = extractSocialPlainText(
                        stripLegacyQuotedTail(item().summary || item().contentHtml || "", Boolean(m.quoted))
                      );
                      const deduped = dedupeSocialSummary(item().title, rawPlain);
                      const zhTitle = item().titleZh || translatedTitles()[item().id];
                      return zhTitle && zhTitle !== item().title
                        ? dedupeSocialSummary(zhTitle, deduped)
                        : deduped;
                    }
                    return item().origin === "obsidian"
                      ? item().summary.replace(/\[([^\]]+)\]\([^)]*(?:\)|$)/g, "$1").replace(/<\/?mark\b[^>]*>/gi, "")
                      : item().summary;
                  });
                  const thumbInfo = computed(() => extractArticleThumbnail(item(), sMeta()));
                  const mediaFlags = computed(() => extractArticleMediaFlags(item(), sMeta()));
                  const linkDomain = () => sMeta()?.linkCard?.domain || sMeta()?.links?.[0]?.domain || "";
                  const durationLabel = () => {
                    const ms = mediaFlags().videoDurationMs;
                    if (!ms || ms <= 0) return "";
                    return formatDuration(Math.round(ms / 1000));
                  };
                  // Real viewport dwell impression (800ms) for virtualized <List> rows in recommended mode
                  effect(() => {
                    if (streamSortMode() !== "recommended" || !canRecommendSort()) return;
                    const art = item();
                    if (!art.id) return;
                    const timer = setTimeout(() => {
                      queueArticleImpressions([{ id: art.id, sourceId: art.sourceId }]);
                    }, 800);
                    cleanup(() => clearTimeout(timer));
                  });
                  const inBasket = () => epubSelectMode() && isInEpubBasket("article", item().id);
                  return (
                    <View class="px-2 py-0.5">
                      <View
                        onPress={() => {
                          if (epubSelectMode()) {
                            const art = item();
                            toggleEpubBasketItem({
                              kind: "article",
                              id: art.id,
                              title: art.titleZh || art.title,
                              sourceName: art.sourceName || "文章",
                              publishedTs: art.publishedTs || 0,
                              badge: "文章",
                            });
                            return;
                          }
                          void openArticle(item().id);
                        }}
                        onContextMenu={(e) => {
                          const art = item();
                          const epubMenuItem: MenuItem = {
                            label: "制作电子书（EPUB）…",
                            onSelect: () =>
                              startEpubSelectMode({
                                kind: "article",
                                id: art.id,
                                title: art.titleZh || art.title,
                                sourceName: art.sourceName || "文章",
                                publishedTs: art.publishedTs || 0,
                                badge: "文章",
                              }),
                          };
                          if (art.origin === "x_bookmark") {
                            const items: MenuItem[] = [
                              epubMenuItem,
                              { type: "separator" },
                              {
                                label: "在 X 查看原帖",
                                onSelect: () => {
                                  if (art.link) void openUrl(art.link);
                                },
                              },
                              { type: "separator" },
                              {
                                label: "移除 / 取消 X 书签…",
                                onSelect: () => xDeleteDialogTarget.set(art),
                              },
                              { type: "separator" },
                              {
                                label: "X 书签同步设置…",
                                onSelect: () => openSettingsPage("x_bookmarks"),
                              },
                            ];
                            void Menu.popup(items, e.pagePosition);
                            return;
                          }
                          const items: MenuItem[] = [
                            epubMenuItem,
                            { type: "separator" },
                            {
                              label: "多看这类内容",
                              onSelect: () => void feedbackStreamArticle(art, "more_like"),
                            },
                            {
                              label: "少看这类 / 隐藏此条",
                              onSelect: () => void feedbackStreamArticle(art, "not_interested"),
                            },
                            {
                              label: `暂不看「${art.sourceName}」`,
                              onSelect: () => void muteSourceForRecommendation(art),
                            },
                          ];
                          if (!art.titleZh && (translatedTitles()[art.id] || /[A-Za-z]{4,}/.test(art.title))) {
                            items.push({
                              label: "重新翻译标题",
                              onSelect: () =>
                                void retranslateTitles([{ id: art.id, text: art.title }]),
                            });
                          }
                          if (art.link) {
                            items.push(
                              { type: "separator" },
                              {
                                label: "在浏览器打开原文",
                                onSelect: () => void openUrl(art.link),
                              }
                            );
                          }
                          void Menu.popup(items, e.pagePosition);
                        }}
                        role="button"
                        class={
                          inBasket()
                            ? "rounded-xl bg-card border border-[#C2410C]/60 px-3 active:opacity-85"
                            : selected()
                              ? "rounded-xl bg-card border border-border px-3 active:opacity-85"
                              : "rounded-xl border border-transparent hover:bg-accent active:opacity-80 px-3"
                        }
                        style={{
                          cursor: "pointer",
                          paddingTop: isCompact() ? 8 : 11,
                          paddingBottom: isCompact() ? 8 : 11,
                        }}
                      >
                        <View class="flex-row items-start gap-2.5">
                          <If when={epubSelectMode()}>
                            <View
                              class={
                                inBasket()
                                  ? "mt-0.5 h-4 w-4 rounded items-center justify-center bg-[#C2410C] shrink-0"
                                  : "mt-0.5 h-4 w-4 rounded border border-border bg-background shrink-0"
                              }
                            >
                              <If when={inBasket()}>
                                <Ico icon={Check} size={11} class="text-white" />
                              </If>
                            </View>
                          </If>
                          <View class="flex-1 min-w-0 gap-1">
                          {/* Quiet Meta Line: Social rows anchor cleanly on SocialAvatar; RSS rows align on unread dot + source */}
                          <View class="flex-row items-center justify-between gap-2">
                            <If
                              when={Boolean(sMeta())}
                              else={
                                <View class="flex-row items-center gap-1.5 flex-1 min-w-0">
                                  <If when={!item().isRead}>
                                    <View
                                      class="rounded-full bg-sip-dot"
                                      style={{ width: 5, height: 5, flexShrink: 0 }}
                                    />
                                  </If>
                                  <Text
                                    class={
                                      selected()
                                        ? "line-clamp-1 text-[11px] font-medium text-sip-accent flex-1 min-w-0"
                                        : "line-clamp-1 text-[11px] font-medium text-muted-foreground flex-1 min-w-0"
                                    }
                                  >
                                    {item().sourceName}
                                  </Text>
                                </View>
                              }
                            >
                              <View class="flex-row items-center gap-1.5 flex-1 min-w-0">
                                <If
                                  when={!isSingleSocialAuthor()}
                                  else={
                                    <View testID="stream-single-author-badge">
                                      <PlatformIcon
                                        platform={sMeta()?.platform ?? "rss"}
                                        size={15}
                                        variant="badge"
                                      />
                                    </View>
                                  }
                                >
                                  <SocialAvatar
                                    avatar={sMeta()?.avatar}
                                    author={sMeta()?.author || item().sourceName}
                                    platform={sMeta()?.platform ?? "rss"}
                                    size={20}
                                    ringBgClass={
                                      selected()
                                        ? "border-white dark:border-[#232220]"
                                        : "border-[#FAF9F7] dark:border-[#141413]"
                                    }
                                  />
                                </If>
                                <If when={!isSingleSocialAuthor() || Boolean(sMeta()?.isRepost)}>
                                  <Text
                                    class={
                                      selected()
                                        ? "line-clamp-1 text-[11.5px] font-medium text-sip-accent flex-1 min-w-0"
                                        : "line-clamp-1 text-[11.5px] font-medium text-muted-foreground flex-1 min-w-0"
                                    }
                                  >
                                    {isSingleSocialAuthor()
                                      ? "转发"
                                      : sMeta()?.author || item().sourceName}
                                  </Text>
                                </If>
                              </View>
                            </If>
                            <View class="flex-row items-center gap-1.5" style={{ flexShrink: 0 }}>
                              <If when={Boolean(sMeta()) && !item().isRead}>
                                <View
                                  class="rounded-full bg-sip-dot"
                                  style={{ width: 5, height: 5 }}
                                />
                              </If>
                              <If when={mediaFlags().hasVideo}>
                                <View class="flex-row items-center gap-0.5">
                                  <Ico icon={Play} size={9.5} class="text-muted-foreground" />
                                  <If when={Boolean(durationLabel())}>
                                    <Text class="text-[10px] text-muted-foreground font-mono">
                                      {durationLabel()}
                                    </Text>
                                  </If>
                                </View>
                              </If>
                              <If when={mediaFlags().imageCount > 0}>
                                <View class="flex-row items-center gap-0.5">
                                  <Ico icon={ImageIcon} size={10} class="text-muted-foreground" />
                                  <If when={mediaFlags().imageCount > 1}>
                                    <Text class="text-[10px] text-muted-foreground font-mono">
                                      {`${mediaFlags().imageCount}`}
                                    </Text>
                                  </If>
                                </View>
                              </If>
                              <If when={mediaFlags().hasAudio}>
                                <Ico icon={Headphones} size={10} class="text-muted-foreground" />
                              </If>
                              <If when={item().isBookmarked}>
                                <Ico
                                  icon={Bookmark}
                                  size={10}
                                  class={SIP_ACCENT.text}
                                />
                              </If>
                              <Text class="text-[11px] text-muted-foreground">
                                {formatRelativeTime(item().publishedTs)}
                              </Text>
                            </View>
                          </View>

                          {/* Title + Optional Summary + Crisp Framed Thumbnail */}
                          <View class="flex-row gap-2.5 items-start">
                            <View class="flex-1 min-w-0 gap-1">
                              <Text
                                class={
                                  item().isRead && !selected()
                                    ? "line-clamp-2 text-[13.5px] leading-[19.5px] text-[#6B6862] dark:text-muted-foreground"
                                    : "line-clamp-2 text-[13.5px] leading-[19.5px] font-semibold text-foreground"
                                }
                              >
                                {item().titleZh || translatedTitles()[item().id] || item().title}
                              </Text>
                              <If
                                when={
                                  Boolean(item().titleZh || translatedTitles()[item().id]) &&
                                  (item().titleZh || translatedTitles()[item().id]) !== item().title
                                }
                              >
                                <Text class="line-clamp-1 text-[11px] leading-[15px] text-muted-foreground">
                                  {item().title}
                                </Text>
                              </If>
                              <If
                                when={
                                  !isCompact() &&
                                  sipSettings().showSummary &&
                                  cleanSummary() !== "" &&
                                  cleanSummary() !== item().title
                                }
                              >
                                <Text class="line-clamp-2 text-[12px] leading-[17px] text-muted-foreground">
                                  {cleanSummary()}
                                </Text>
                              </If>
                              <If when={Boolean(sMeta()?.quoted) || Boolean(linkDomain()) || sMeta()?.platform === "hn"}>
                                <View class="flex-row items-center justify-between gap-1.5 pt-0.5 min-w-0">
                                  <View class="flex-row items-center gap-1.5 flex-wrap flex-1 min-w-0">
                                    <If when={Boolean(sMeta()?.quoted)}>
                                      <Text class="line-clamp-1 text-[11px] text-muted-foreground">
                                        {`↳ ${sMeta()?.quoted?.author || sMeta()?.quoted?.handle || ""}`}
                                      </Text>
                                    </If>
                                    <If when={Boolean(linkDomain())}>
                                      <View class="flex-row items-center gap-0.5 min-w-0">
                                        <Ico icon={Link2} size={10} class="text-muted-foreground" />
                                        <Text class="line-clamp-1 text-[11px] text-muted-foreground">
                                          {linkDomain()}
                                        </Text>
                                      </View>
                                    </If>
                                    <If when={sMeta()?.platform === "hn"}>
                                      <View class="flex-row items-center gap-2">
                                        <View class="flex-row items-center gap-0.5">
                                          <Ico icon={ChevronUp} size={11.5} class="text-muted-foreground" />
                                          <Text class="text-[11px] tabular-nums text-muted-foreground">
                                            {`${sMeta()?.likes ?? 0}`}
                                          </Text>
                                        </View>
                                        <View class="flex-row items-center gap-1">
                                          <Ico icon={MessageSquare} size={10} class="text-muted-foreground" />
                                          <Text class="text-[11px] tabular-nums text-muted-foreground">
                                            {`${sMeta()?.replies ?? 0}`}
                                          </Text>
                                        </View>
                                      </View>
                                      <If when={Boolean(sMeta()?.hn?.articleReady)}>
                                        <View class="rounded bg-[#FFF3EB] dark:bg-[#2F2117] px-1.5 py-0.5">
                                          <Text class="text-[10px] font-medium text-[#C85A17] dark:text-[#FFA266]">
                                            速读
                                          </Text>
                                        </View>
                                      </If>
                                      <If when={Boolean(sMeta()?.hn?.reason)}>
                                        <View class="rounded bg-muted px-1.5 py-0.5">
                                          <Text class="text-[10px] text-muted-foreground">
                                            {sMeta()?.hn?.reason ?? ""}
                                          </Text>
                                        </View>
                                      </If>
                                    </If>
                                  </View>
                                  <If when={sMeta()?.platform === "hn" && Boolean(item().link)}>
                                    <View
                                      role="button"
                                      tooltip={<SipTooltip label="在浏览器打开原文" placement="top" />}
                                      style={{ cursor: "pointer", flexShrink: 0 }}
                                      onPress={() => {
                                        void openUrl(item().link);
                                      }}
                                      class="rounded-md p-1 hover:bg-black/[0.06] dark:hover:bg-white/[0.08] active:opacity-75"
                                    >
                                      <Ico icon={ExternalLink} size={11} class="text-muted-foreground" />
                                    </View>
                                  </If>
                                </View>
                              </If>
                              <If
                                when={
                                  Boolean(streamSortMode() === "recommended" && item().recommendReason) ||
                                  item().origin === "obsidian" ||
                                  (item().highlightCount ?? 0) > 0 ||
                                  (item().origin !== "social" && (item().labels?.length ?? 0) > 0)
                                }
                              >
                                <View class="flex-row items-center flex-wrap gap-1.5 pt-0.5">
                                  <If when={streamSortMode() === "recommended" && Boolean(item().recommendReason)}>
                                    <View
                                      testID="stream-recommend-reason"
                                      class="rounded bg-[#FFF3EB] dark:bg-[#2F2117] px-1.5 py-0.5"
                                    >
                                      <Text class="text-[10px] font-medium text-[#C85A17] dark:text-[#FFA266]">
                                        {item().recommendReason ?? ""}
                                      </Text>
                                    </View>
                                  </If>
                                  <If when={item().origin === "obsidian"}>
                                    <View class="flex-row items-center gap-1 rounded bg-muted px-1.5 py-0.5">
                                      <Ico icon={FolderSync} size={9.5} class="text-muted-foreground" />
                                      <Text class="text-[10px] text-muted-foreground">
                                        本地
                                        {(item().readingMinutes ?? 0) > 0
                                          ? ` · ${item().readingMinutes}m`
                                          : ""}
                                      </Text>
                                    </View>
                                  </If>
                                  <If when={(item().highlightCount ?? 0) > 0}>
                                    <View class="flex-row items-center gap-0.5 rounded bg-muted px-1.5 py-0.5">
                                      <Ico
                                        icon={Highlighter}
                                        size={9.5}
                                        class="text-muted-foreground"
                                      />
                                      <Text class="text-[10px] font-medium text-muted-foreground">
                                        {item().highlightCount}
                                      </Text>
                                    </View>
                                  </If>
                                  <If when={item().origin !== "social"}>
                                    <Each of={(item().labels ?? []).slice(0, 3)}>
                                      {(lb) => (
                                        <View class="rounded bg-muted px-1.5 py-0.5">
                                          <Text class="text-[10px] text-muted-foreground">
                                            #{lb()}
                                          </Text>
                                        </View>
                                      )}
                                    </Each>
                                  </If>
                                </View>
                              </If>
                            </View>
                            <If
                              when={
                                sipSettings().showThumbnails &&
                                Boolean(thumbInfo())
                              }
                            >
                              {(() => {
                                const isVisual =
                                  Boolean(sMeta()) &&
                                  platformBadgeMeta(sMeta()?.platform ?? "rss").displayHint === "visual";
                                const thumbSide = isCompact() ? 42 : isVisual ? 64 : 56;
                                return (
                                  <View
                                    testID="stream-entry-thumb"
                                    class="rounded-lg overflow-hidden border border-border bg-muted relative"
                                    style={{ width: thumbSide, height: thumbSide, flexShrink: 0 }}
                                  >
                                    <Image
                                      src={thumbInfo()?.url ?? ""}
                                      class="object-cover"
                                      style={{ width: thumbSide, height: thumbSide }}
                                    />
                                    <If when={thumbInfo()?.kind === "video"}>
                                      <View
                                        class="absolute inset-0 items-center justify-center"
                                        style={{ backgroundColor: "rgba(18, 17, 15, 0.28)" }}
                                      >
                                        <View
                                          class="rounded-full items-center justify-center"
                                          style={{
                                            width: isCompact() ? 18 : 22,
                                            height: isCompact() ? 18 : 22,
                                            backgroundColor: "rgba(24, 23, 21, 0.72)",
                                          }}
                                        >
                                          <Ico icon={Play} size={isCompact() ? 9 : 11} class="text-white" />
                                        </View>
                                      </View>
                                    </If>
                                    <If when={thumbInfo()?.kind === "image" && (thumbInfo()?.extraCount ?? 0) > 0}>
                                      <View class="absolute right-0.5 bottom-0.5 rounded bg-black/65 px-1">
                                        <Text class="text-[9px] text-white font-medium">{`+${thumbInfo()?.extraCount ?? 0}`}</Text>
                                      </View>
                                    </If>
                                    <If when={thumbInfo()?.kind === "quoted"}>
                                      <View class="absolute right-0.5 bottom-0.5 rounded bg-black/65 px-1">
                                        <Text class="text-[9px] text-white font-medium">
                                          {(thumbInfo()?.extraCount ?? 0) > 0 ? `↳ +${thumbInfo()?.extraCount ?? 0}` : "↳"}
                                        </Text>
                                      </View>
                                    </If>
                                  </View>
                                );
                              })()}
                            </If>
                          </View>
                        </View>
                      </View>
                      </View>
                    </View>
                  );
                }}
            </List>
          </If>
      }>
          {/* Media Episode List (Floating rounded cards — zero left vertical bar!) */}
          <If
            when={filteredEpisodes().length > 0}
            else={
              <If
                when={streamLoading()}
                else={
                  <If
                    when={
                      streamFilter() !== "all" ||
                      searchQuery().trim() !== "" ||
                      (mediaCollection() === "link" && linkPlatformFilter() !== "all")
                    }
                    else={
                      <SipEmptyState
                        compact
                        kind="media"
                        title={
                          mediaCollection() === "local"
                            ? "还没有本地音视频"
                            : mediaCollection() === "link"
                              ? "还没有链接导入单集"
                              : "暂无节目单集"
                        }
                        hint={
                          mediaCollection() === "local"
                            ? "导入 MP3 / M4A / WAV / MP4 / MOV，支持离线播放与字幕转写"
                            : mediaCollection() === "link"
                              ? "粘贴 YouTube、B站、小宇宙、TED、Vimeo、X 等单集链接即可导入"
                              : "去「探索发现」订阅 YouTube 或播客"
                        }
                      >
                        <View
                          onPress={() => {
                            if (mediaCollection() === "local") {
                              void importLocalMediaViaPicker("managed");
                            } else if (mediaCollection() === "link") {
                              linkImportErr.set(null);
                              linkImportOpen.set(true);
                            } else {
                              openDiscoverPage();
                            }
                          }}
                          role="button"
                          style={{ cursor: "pointer" }}
                          class="rounded-lg bg-primary hover:opacity-90 active:opacity-75 px-3.5 py-1.5"
                        >
                          <Text class="text-[12px] font-medium text-primary-foreground">
                            {mediaCollection() === "local"
                              ? "选择本地音视频…"
                              : mediaCollection() === "link"
                                ? "粘贴链接导入…"
                                : "探索发现"}
                          </Text>
                        </View>
                      </SipEmptyState>
                    }
                  >
                    <SipEmptyState
                      compact
                      kind="media"
                      title="没有匹配的节目"
                      hint="当前筛选或搜索条件下暂无单集"
                    >
                      <SipButton
                        label="重置筛选"
                        size="sm"
                        variant="secondary"
                        onPress={() => {
                          streamFilter.set("all");
                          linkPlatformFilter.set("all");
                          searchQuery.set("");
                          searchOpen.set(false);
                        }}
                      />
                    </SipEmptyState>
                  </If>
                }
              >
                <SipListSkeleton rows={5} />
              </If>
            }
          >
            <List ref={(r) => { mediaListRef = r; }} class="flex-1" each={filteredEpisodes()} keyExtractor={ep=>ep.id}
              viewabilityConfig={{ itemVisibleThreshold: 0.95 }}
              onViewableItemsChange={({ viewableItems }) => {
                visibleEpisodeIds = new Set(viewableItems.map((row) => row.key));
              }}
              estimatedItemSize={108} onLoadMore={()=>void loadOlderEpisodes()}
              footer={<If when={moreEpisodes()}><View role="button" style={{ cursor: pagingEpisodes() ? "default" : "pointer" }} class="py-4 items-center flex-row justify-center gap-1.5 hover:opacity-85 active:opacity-75" onPress={()=>void loadOlderEpisodes()}>
                <If when={pagingEpisodes()}><SipSpinner size={12} color={SIP_ACCENT.mark} /></If>
                <Text class="text-[12px] text-muted-foreground">{pagingEpisodes()?"加载中…":"加载更多"}</Text>
              </View></If>}>
              {(ep) => {
                const selected = () => selectedEpisodeId() === ep().id;
                const eligible = () => Boolean(ep().deep || ep().hasTranscript);
                const inBasket = () => epubSelectMode() && isInEpubBasket("episode", ep().id);
                return (
                  <View class="px-2 py-0.5">
                    <View
                      onPress={() => {
                        if (epubSelectMode()) {
                          const item = ep();
                          if (!item.deep && !item.hasTranscript) {
                            notify("该节目尚未转写或生成精读，请先打开转写/精读后再加入电子书");
                            return;
                          }
                          toggleEpubBasketItem({
                            kind: "episode",
                            id: item.id,
                            title: item.title,
                            sourceName: item.showTitle || "播客与视频",
                            publishedTs: (item.published || 0) * 1000,
                            badge: item.deep ? "精读" : "字幕",
                          });
                          return;
                        }
                        void openEpisode(ep().id);
                      }}
                      onContextMenu={(e) => {
                        const item = ep();
                        const isLocal = item.origin === "local" || item.guid.startsWith("local:");
                        const isSingle = item.showId === "single";
                        const inQueue = upNext().some((e) => e.id === item.id);
                        const menuItems: MenuItem[] = [];
                        if (item.deep || item.hasTranscript) {
                          menuItems.push({
                            label: "制作电子书（EPUB）…",
                            onSelect: () =>
                              startEpubSelectMode({
                                kind: "episode",
                                id: item.id,
                                title: item.title,
                                sourceName: item.showTitle || "播客与视频",
                                publishedTs: (item.published || 0) * 1000,
                                badge: item.deep ? "精读" : "字幕",
                              }),
                          });
                        }
                        if (!selected()) {
                          menuItems.push({
                            label: inQueue ? "移出待播队列" : "加入待播队列",
                            onSelect: () => {
                              if (inQueue) {
                                upNext.set(upNext().filter((e) => e.id !== item.id));
                              } else {
                                enqueue({ id: item.id, title: item.title }, true);
                              }
                            },
                          });
                        }
                        menuItems.push({
                          label: "重命名标题…",
                          onSelect: () => {
                            renameTarget.set(item);
                            renameDraft.set(item.title);
                          },
                        });
                        if (
                          translatedTitles()[item.id] ||
                          /[A-Za-z]{4,}/.test(item.title)
                        ) {
                          menuItems.push({
                            label: "重新翻译标题",
                            onSelect: () =>
                              void retranslateTitles([{ id: item.id, text: item.title }]),
                          });
                        }
                        if (isLocal) {
                          menuItems.push(
                            {
                              label: "在 Finder 中显示文件",
                              onSelect: () => void revealLocalMediaById(item.id),
                            },
                            {
                              label: "重新定位本地文件…",
                              onSelect: () => void relocateLocalMediaViaPicker(item.id),
                            }
                          );
                        } else if (item.link) {
                          menuItems.push({
                            label: "在浏览器打开原链接",
                            onSelect: () => {
                              if (item.link) void openUrl(item.link);
                            },
                          });
                        }
                        if (isSingle) {
                          menuItems.push(
                            { type: "separator" },
                            {
                              label: isLocal ? "移除本地条目…" : "从链接导入中移除",
                              onSelect: () => {
                                if (isLocal) {
                                  deleteTarget.set(item);
                                } else {
                                  void deleteMediaEpisodeById(item.id, false);
                                }
                              },
                            }
                          );
                        }
                        void Menu.popup(menuItems, e.pagePosition);
                      }}
                      role="button"
                      class={
                        inBasket()
                          ? "rounded-xl bg-card border border-[#C2410C]/60 px-3 active:opacity-85"
                          : epubSelectMode() && !eligible()
                            ? "rounded-xl border border-transparent opacity-55 px-3"
                            : selected()
                              ? "rounded-xl bg-card border border-border px-3 active:opacity-85"
                              : "rounded-xl border border-transparent hover:bg-accent active:opacity-80 px-3"
                      }
                      style={{
                        cursor: epubSelectMode() && !eligible() ? "not-allowed" : "pointer",
                        paddingTop: isCompact() ? 8 : 11,
                        paddingBottom: isCompact() ? 8 : 11,
                      }}
                    >
                      <View class="flex-row items-start gap-2.5">
                        <If when={epubSelectMode()}>
                          <View
                            class={
                              inBasket()
                                ? "mt-0.5 h-4 w-4 rounded items-center justify-center bg-[#C2410C] shrink-0"
                                : eligible()
                                  ? "mt-0.5 h-4 w-4 rounded border border-border bg-background shrink-0"
                                  : "mt-0.5 h-4 w-4 rounded border border-border bg-muted opacity-50 shrink-0"
                            }
                          >
                            <If when={inBasket()}>
                              <Ico icon={Check} size={11} class="text-white" />
                            </If>
                          </View>
                        </If>
                        <View class="flex-1 min-w-0 gap-1">
                          <If when={epubSelectMode() && !eligible()}>
                            <View class="self-start rounded bg-muted px-1.5 py-0.5">
                              <Text class="text-[9.5px] text-muted-foreground">需先转写或生成精读</Text>
                            </View>
                          </If>
                        <View class="flex-row items-center justify-between gap-2">
                          <View class="flex-row items-center gap-1.5 flex-1 overflow-hidden">
                            <Ico
                              icon={ep().videoId ? Tv : Headphones}
                              size={11}
                              class={
                                selected()
                                  ? SIP_ACCENT.text
                                  : "text-muted-foreground"
                              }
                            />
                            <Text
                              class={
                                selected()
                                  ? "line-clamp-1 text-[11px] font-medium text-sip-accent flex-1"
                                  : "line-clamp-1 text-[11px] font-medium text-muted-foreground flex-1"
                              }
                            >
                              {ep().showTitle || "单集"}
                            </Text>
                          </View>
                          <Text class="text-[11px] text-muted-foreground">
                            {formatRelativeTime(ep().published)}
                          </Text>
                        </View>

                        <View class="flex-row gap-2.5 items-start">
                          <View class="flex-1 min-w-0 gap-1">
                            <Text class="line-clamp-2 text-[13.5px] leading-[19.5px] font-semibold text-foreground">
                              {translatedTitles()[ep().id] || ep().title}
                            </Text>
                            <If
                              when={
                                Boolean(translatedTitles()[ep().id]) &&
                                translatedTitles()[ep().id] !== ep().title
                              }
                            >
                              <Text class="line-clamp-1 text-[11px] leading-[15px] text-muted-foreground">
                                {ep().title}
                              </Text>
                            </If>
                            <View class="flex-row items-center gap-2">
                              <If when={Boolean(ep().duration)}>
                                <Text class="text-[11px] font-mono text-muted-foreground">
                                  {formatDuration(ep().duration)}
                                </Text>
                              </If>
                              <If when={ep().hasTranscript}>
                                <Ico icon={Subtitles} size={11} class="text-muted-foreground" />
                              </If>
                              <If when={ep().deep}>
                                <Ico
                                  icon={Feather}
                                  size={11}
                                  class={SIP_ACCENT.text}
                                />
                              </If>
                            </View>
                          </View>
                          <If
                            when={
                              sipSettings().showThumbnails &&
                              Boolean(ep().cover)
                            }
                          >
                            {(() => {
                              const isVideo = Boolean(ep().videoId);
                              const thumbW = isVideo ? (isCompact() ? 52 : 64) : (isCompact() ? 40 : 48);
                              const thumbH = isVideo ? (isCompact() ? 34 : 40) : (isCompact() ? 40 : 48);
                              const coverSrc = resolveSocialMediaUrl(ep().cover, "image");
                              return (
                                <View
                                  class="relative rounded-lg overflow-hidden border border-border/80 bg-muted/70 items-center justify-center"
                                  style={{ width: thumbW, height: thumbH, flexShrink: 0 }}
                                >
                                  <Ico
                                    icon={isVideo ? Tv : Headphones}
                                    size={15}
                                    class="text-muted-foreground/45"
                                  />
                                  <If when={Boolean(coverSrc)}>
                                    <Image
                                      src={coverSrc}
                                      class="absolute inset-0 object-cover"
                                      style={{ width: thumbW, height: thumbH }}
                                    />
                                  </If>
                                </View>
                              );
                            })()}
                          </If>
                        </View>
                      </View>
                    </View>
                    </View>
                  </View>
                );
              }}
            </List>
          </If>
          <If when={!filteredEpisodes().length && moreEpisodes()}>
            <View
              onPress={() => void loadOlderEpisodes()}
              role="button"
              style={{ cursor: pagingEpisodes() ? "default" : "pointer" }}
              class="py-4 items-center flex-row justify-center gap-1.5 hover:opacity-85 active:opacity-75"
            >
              <If when={pagingEpisodes()}><SipSpinner size={12} color={SIP_ACCENT.mark} /></If>
              <Text class="text-[12px] text-muted-foreground">{pagingEpisodes() ? "加载中…" : "查看更早的节目"}</Text>
            </View>
          </If>
        </If>

        <MediaLinkImportDialog
          open={linkImportOpen}
          url={linkImportUrl}
          busy={linkImportBusy}
          error={linkImportErr}
          onSubmit={() => void submitLinkImport()}
        />

        <MediaRenameDialog
          target={renameTarget}
          draft={renameDraft}
          busy={renameBusy}
          onSubmit={() => void submitRenameEpisode()}
        />

        <MediaDeleteDialog
          target={deleteTarget}
          busy={deleteBusy}
          onDelete={(deleteManagedCopy) => void submitDeleteEpisode(deleteManagedCopy)}
        />

        <EpubMakerDialog />
    </View>
  );
}
