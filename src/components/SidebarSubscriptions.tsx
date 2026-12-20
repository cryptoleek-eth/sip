/**
 * [INPUT]: appStore 提供订阅源、跨模态分组索引、星标置顶列表（sidebarPinnedKeys）、手动排序映射与侧栏排序/展开状态。sidebarOrder 提供纯排序、重排计算与拖拽命中解析。FeedGroups 与 SettingsObsidianPanel 提供弹窗与整理台直达。SipTooltip 提供自定义悬停提示。
 * [OUTPUT]: exports SidebarSubscriptions（极简 2 按钮顶栏 + 「全部订阅」跨形态入口 + 统一纯未读/未听角标语义 + 播客/视频「全部标为已听/已看」+ 任意源/精选栏目星标置顶一级区 + 可选自定义分组 + 「乔木精选」折叠合集 + 所有未分组多模态订阅源统一平铺与跨组拖拽）
 * [POS]: Sidebar 的「订阅」核心区块，按“主题与人”统一组织所有订阅源（形态筛选交由中间栏 StreamList），严格保持零左竖线与零悬停抖动
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import {
  Clipboard,
  computed,
  effect,
  openUrl,
  Overlay,
  PanResponder,
  signal,
  Text,
  View,
  type ViewRef,
} from "nsh";
import { Input } from "nsh/base";
import { Menu, type MenuItem } from "nsh/desktop";
import { sipApi } from "../api/client";
import {
  activeChannel,
  batchMarkSourcesRead,
  clipArrival,
  deleteFeedFolder,
  deleteMediaShowById,
  deletePersonalFeedById,
  escapeDismissTick,
  feedFolders,
  groupIndex,
  importLocalMediaViaPicker,
  loadCurrentStream,
  markShowAllWatched,
  markSourceAllRead,
  mediaCollections,
  mediaShowGroups,
  moveSubscriptionToFolder,
  notify,
  obsidianSources,
  openDiscoverPage,
  qiaomuSources,
  refreshMediaCollectionsCount,
  refreshSingleSource,
  renameFeedFolder,
  reorderFeedFolders,
  rescanObsidianSource,
  rssPersonalFeeds,
  saveSubscriptionOrderBucket,
  saveSubscriptionOrderMap,
  selectChannel,
  setSidebarExpandedFolders,
  setSidebarSortMode,
  sipSettings,
  socialFeeds,
  subscribedQiaomuSources,
  subscribedShows,
  subscriptionOrder,
  toggleMuteSocialFeed,
  toggleSidebarPin,
  updateQiaomuSourceMeta,
} from "../store/appStore";
import type { SidebarSortMode } from "../types";
import {
  branchBucketKey,
  computeReorderedKeys,
  folderBucketKey,
  makeSubKey,
  resolveSidebarDrop,
  sortSidebarFolders,
  sortSidebarItems,
  type MeasuredDropTarget,
  type ResolvedDrop,
  type SidebarDragItem,
  type SidebarMember,
} from "../utils/sidebarOrder";
import { resolveSocialMediaUrl } from "../utils/socialMeta";
import { t } from "../utils/i18n";
import { SIP_ACCENT } from "../utils/tokens";
import { KubaiIcon } from "./KubaiIcon";
import {
  openSubscriptionManager,
  resolveSiteFaviconUrl,
  subscriptionActionState,
  SubscriptionMark,
  type SubscriptionActionTarget,
} from "./FeedGroups";
import {
  ChevronDown,
  ChevronRight,
  Ellipsis,
  FileAudio,
  Folder,
  FolderOpen,
  FolderSync,
  Globe,
  Headphones,
  Ico,
  Layers,
  Link2,
  Mail,
  MessageCircle,
  Plus,
  Rss,
  Star,
  Tv,
} from "./Icons";
import { PlatformIcon } from "./PlatformIcon";
import { showFolderDialog } from "./SettingsObsidianPanel";
import { SipTooltip } from "./SipTooltip";

const QIAOMU_DIVIDERS = ["微信公众号", "播客", "Newsletter", "博客与资讯"] as const;
const FLAT_BUCKET = "branch:flat";
const PIN_QIAOMU_DIV_PREFIX = "qiaomu-div:";
const PIN_HN_KEY = "hn:frontpage";

const SORT_LABELS: Record<SidebarSortMode, string> = {
  manual: "手动",
  unread: "未读",
  name: "A–Z",
  recent: "最新",
};

function dividerIcon(div: string): string {
  switch (div) {
    case "微信公众号":
      return MessageCircle;
    case "播客":
      return Headphones;
    case "Newsletter":
      return Mail;
    default:
      return Globe;
  }
}

export interface SidebarSubscriptionsProps {
  personalTreeOpen: {
    (): boolean;
    set: (v: boolean) => void;
    update: (fn: (v: boolean) => boolean) => void;
  };
}

export function SidebarSubscriptions(_props: SidebarSubscriptionsProps) {
  const qiaomuCollectionOpen = signal(false);
  const expandedDivider = signal<string | null>(null);
  const allSubsHovered = signal(false);

  const renamingFolder = signal<string | null>(null);
  const renameFolderInput = signal("");

  // Drag-and-drop state
  const activeDrag = signal<SidebarDragItem | null>(null);
  const dragCursor = signal({ x: 0, y: 0 });
  const activeDrop = signal<ResolvedDrop | null>(null);
  let measuredTargets: MeasuredDropTarget[] = [];
  let suppressPressUntil = 0;

  const dropRefs = new Map<
    string,
    { ref: ViewRef; meta: Omit<MeasuredDropTarget, "id" | "top" | "bottom"> }
  >();

  let lastEscTick = escapeDismissTick();
  effect(() => {
    const t = escapeDismissTick();
    if (t !== lastEscTick) {
      lastEscTick = t;
      renamingFolder.set(null);
    }
  });

  const sortMode = computed<SidebarSortMode>(() => sipSettings().sidebarSortMode ?? "manual");
  const expandedSet = computed(() => new Set(sipSettings().sidebarExpandedFolders ?? []));
  const mutedSocialSet = computed(() => new Set(sipSettings().mutedSocialFeedIds ?? []));
  const pinnedKeys = computed(() => sipSettings().sidebarPinnedKeys ?? []);
  const pinnedSet = computed(() => new Set(pinnedKeys()));

  function isFolderExpanded(name: string): boolean {
    return expandedSet().has(name);
  }

  function setFolderExpanded(name: string, expand: boolean) {
    const cur = sipSettings().sidebarExpandedFolders ?? [];
    const next = expand
      ? Array.from(new Set([...cur, name]))
      : cur.filter((f) => f !== name);
    void setSidebarExpandedFolders(next);
  }

  function toggleFolderExpanded(name: string) {
    setFolderExpanded(name, !isFolderExpanded(name));
  }

  function expandOrCollapseAllFolders(expand: boolean) {
    void setSidebarExpandedFolders(expand ? [...feedFolders()] : []);
  }

  // Build unified cross-modal members per custom folder
  function buildFolderMembers(folderName: string): SidebarMember[] {
    const m = groupIndex().get(folderName);
    if (!m) return [];
    const list: SidebarMember[] = [];
    for (const s of m.qiaomu) {
      list.push({
        subKey: makeSubKey("qiaomu", s.id),
        kind: "qiaomu",
        id: s.id,
        title: s.name,
        unread: Math.max(0, s.unreadCount || 0),
        updatedAt: s.latestPublishedTs ?? 0,
        rawQiaomu: s,
      });
    }
    for (const f of m.feeds) {
      list.push({
        subKey: makeSubKey("rss", f.id),
        kind: "rss",
        id: f.id,
        title: f.title,
        unread: Math.max(0, f.unreadCount || 0),
        updatedAt: f.latestPublishedTs ?? f.updatedAt ?? 0,
        rawFeed: f,
      });
    }
    if (sipSettings().showSocial !== false) {
      for (const f of m.socials) {
        list.push({
          subKey: makeSubKey("social", f.id),
          kind: "social",
          id: f.id,
          title: f.title,
          unread: mutedSocialSet().has(f.id) ? 0 : Math.max(0, f.unreadCount || 0),
          updatedAt: f.latestPublishedTs ?? f.updatedAt ?? 0,
          rawFeed: f,
        });
      }
    }
    for (const sh of m.shows) {
      list.push({
        subKey: makeSubKey("show", sh.id),
        kind: "show",
        id: sh.id,
        title: sh.title,
        unread: Math.max(0, sh.unplayed || 0),
        updatedAt: sh.updatedAt || 0,
        rawShow: sh,
      });
    }
    for (const obs of m.obsidian) {
      list.push({
        subKey: makeSubKey("obsidian", obs.id),
        kind: "obsidian",
        id: obs.id,
        title: obs.name,
        unread: Math.max(0, obs.unreadCount || 0),
        updatedAt: obs.lastScanAt || obs.createdAt || 0,
        rawObsidian: obs,
      });
    }
    const bucket = folderBucketKey(folderName);
    return sortSidebarItems(list, sortMode(), subscriptionOrder()[bucket]);
  }

  // Lookup map of every subscribed member (for resolving pinned single sources)
  const allMembersByKey = computed(() => {
    const map = new Map<string, { member: SidebarMember; currentGroup: string }>();
    for (const s of subscribedQiaomuSources()) {
      const subKey = makeSubKey("qiaomu", s.id);
      map.set(subKey, {
        currentGroup: (s.groupName || "").trim(),
        member: {
          subKey,
          kind: "qiaomu",
          id: s.id,
          title: s.name,
          unread: Math.max(0, s.unreadCount || 0),
          updatedAt: s.latestPublishedTs ?? 0,
          rawQiaomu: s,
        },
      });
    }
    for (const f of rssPersonalFeeds()) {
      const subKey = makeSubKey("rss", f.id);
      map.set(subKey, {
        currentGroup: (f.groupName || "").trim(),
        member: {
          subKey,
          kind: "rss",
          id: f.id,
          title: f.title,
          unread: Math.max(0, f.unreadCount || 0),
          updatedAt: f.latestPublishedTs ?? f.updatedAt ?? 0,
          rawFeed: f,
        },
      });
    }
    if (sipSettings().showSocial !== false) {
      for (const f of socialFeeds()) {
        const subKey = makeSubKey("social", f.id);
        map.set(subKey, {
          currentGroup: (f.groupName || "").trim(),
          member: {
            subKey,
            kind: "social",
            id: f.id,
            title: f.title,
            unread: mutedSocialSet().has(f.id) ? 0 : Math.max(0, f.unreadCount || 0),
            updatedAt: f.latestPublishedTs ?? f.updatedAt ?? 0,
            rawFeed: f,
          },
        });
      }
    }
    for (const sh of subscribedShows()) {
      const subKey = makeSubKey("show", sh.id);
      const curGroup = (mediaShowGroups()[sh.id] || "").trim();
      map.set(subKey, {
        currentGroup: curGroup,
        member: {
          subKey,
          kind: "show",
          id: sh.id,
          title: sh.title,
          unread: Math.max(0, sh.unplayed || 0),
          updatedAt: sh.updatedAt || 0,
          rawShow: sh,
        },
      });
    }
    for (const obs of obsidianSources()) {
      const subKey = makeSubKey("obsidian", obs.id);
      map.set(subKey, {
        currentGroup: (obs.groupName || "").trim(),
        member: {
          subKey,
          kind: "obsidian",
          id: obs.id,
          title: obs.name,
          unread: Math.max(0, obs.unreadCount || 0),
          updatedAt: obs.lastScanAt || obs.createdAt || 0,
          rawObsidian: obs,
        },
      });
    }
    return map;
  });

  const folderStatsMap = computed(() => {
    const stats = new Map<string, { unread: number; latestTs: number }>();
    const idx = groupIndex();
    for (const folder of feedFolders()) {
      const g = idx.get(folder);
      let unread = 0;
      let latestTs = 0;
      if (g) {
        for (const s of g.qiaomu) {
          unread += Math.max(0, s.unreadCount || 0);
          const ts = s.latestPublishedTs ?? 0;
          if (ts > latestTs) latestTs = ts;
        }
        for (const f of g.feeds) {
          unread += Math.max(0, f.unreadCount || 0);
          const ts = f.latestPublishedTs ?? f.updatedAt ?? 0;
          if (ts > latestTs) latestTs = ts;
        }
        if (sipSettings().showSocial !== false) {
          const muted = mutedSocialSet();
          for (const s of g.socials) {
            if (!muted.has(s.id)) unread += Math.max(0, s.unreadCount || 0);
            const ts = s.latestPublishedTs ?? s.updatedAt ?? 0;
            if (ts > latestTs) latestTs = ts;
          }
        }
        for (const sh of g.shows) {
          unread += Math.max(0, sh.unplayed || 0);
          if ((sh.updatedAt || 0) > latestTs) latestTs = sh.updatedAt || 0;
        }
        for (const obs of g.obsidian) {
          unread += Math.max(0, obs.unreadCount || 0);
          const ts = obs.lastScanAt || obs.createdAt || 0;
          if (ts > latestTs) latestTs = ts;
        }
      }
      stats.set(folder, { unread, latestTs });
    }
    return stats;
  });

  const orderedFolders = computed(() =>
    sortSidebarFolders(feedFolders(), folderStatsMap(), sortMode())
  );

  // Total unread across all active subscriptions
  const totalUnreadCount = computed(() => {
    let total = 0;
    for (const { member } of allMembersByKey().values()) {
      total += member.unread;
    }
    return total;
  });

  // Flat level-1 list of all ungrouped & unpinned individual subscriptions across all modalities
  const orderedFlatMembers = computed(() => {
    const pinned = pinnedSet();
    const ungrouped = groupIndex().get("");
    const list: SidebarMember[] = [];
    // Local folders (including 网页剪藏) appear first for quick access
    for (const obs of ungrouped?.obsidian ?? []) {
      const subKey = makeSubKey("obsidian", obs.id);
      if (pinned.has(subKey)) continue;
      list.push({
        subKey,
        kind: "obsidian",
        id: obs.id,
        title: obs.name,
        unread: Math.max(0, obs.unreadCount || 0),
        updatedAt: obs.lastScanAt || obs.createdAt || 0,
        rawObsidian: obs,
      });
    }
    for (const f of ungrouped?.feeds ?? []) {
      const subKey = makeSubKey("rss", f.id);
      if (pinned.has(subKey)) continue;
      list.push({
        subKey,
        kind: "rss",
        id: f.id,
        title: f.title,
        unread: Math.max(0, f.unreadCount || 0),
        updatedAt: f.latestPublishedTs ?? f.updatedAt ?? 0,
        rawFeed: f,
      });
    }
    if (sipSettings().showSocial !== false) {
      for (const f of ungrouped?.socials ?? []) {
        const subKey = makeSubKey("social", f.id);
        if (pinned.has(subKey)) continue;
        list.push({
          subKey,
          kind: "social",
          id: f.id,
          title: f.title,
          unread: mutedSocialSet().has(f.id) ? 0 : Math.max(0, f.unreadCount || 0),
          updatedAt: f.latestPublishedTs ?? f.updatedAt ?? 0,
          rawFeed: f,
        });
      }
    }
    for (const sh of ungrouped?.shows ?? []) {
      const subKey = makeSubKey("show", sh.id);
      if (pinned.has(subKey)) continue;
      list.push({
        subKey,
        kind: "show",
        id: sh.id,
        title: sh.title,
        unread: Math.max(0, sh.unplayed || 0),
        updatedAt: sh.updatedAt || 0,
        rawShow: sh,
      });
    }
    return sortSidebarItems(list, sortMode(), subscriptionOrder()[FLAT_BUCKET]);
  });

  function orderedQiaomuByDivider(div: string): SidebarMember[] {
    const list: SidebarMember[] = subscribedQiaomuSources()
      .filter((s) => s.divider === div)
      .map((s) => ({
        subKey: makeSubKey("qiaomu", s.id),
        kind: "qiaomu",
        id: s.id,
        title: s.name,
        unread: Math.max(0, s.unreadCount || 0),
        updatedAt: s.latestPublishedTs ?? 0,
        rawQiaomu: s,
      }));
    return sortSidebarItems(
      list,
      sortMode(),
      subscriptionOrder()[`${branchBucketKey("qiaomu")}:${div}`]
    );
  }

  const qiaomuDividerUnreadMap = computed<Record<string, number>>(() => {
    const map: Record<string, number> = {};
    for (const s of subscribedQiaomuSources()) {
      map[s.divider] = (map[s.divider] ?? 0) + Math.max(0, s.unreadCount || 0);
    }
    return map;
  });

  function qiaomuDividerUnread(div: string): number {
    return qiaomuDividerUnreadMap()[div] ?? 0;
  }

  const qiaomuTotalUnread = computed(() => {
    let total = 0;
    for (const s of subscribedQiaomuSources()) {
      total += Math.max(0, s.unreadCount || 0);
    }
    return total;
  });

  type ResolvedPinnedItem =
    | { type: "member"; key: string; member: SidebarMember; currentGroup: string }
    | { type: "qiaomu-div"; key: string; divider: string; count: number }
    | { type: "hn"; key: string };

  const resolvedPinnedItems = computed<ResolvedPinnedItem[]>(() => {
    const out: ResolvedPinnedItem[] = [];
    const byKey = allMembersByKey();
    for (const key of pinnedKeys()) {
      if (key === PIN_HN_KEY) {
        if (sipSettings().showSocial !== false) {
          out.push({ type: "hn", key });
        }
        continue;
      }
      if (key.startsWith(PIN_QIAOMU_DIV_PREFIX)) {
        const divider = key.slice(PIN_QIAOMU_DIV_PREFIX.length);
        if ((QIAOMU_DIVIDERS as readonly string[]).includes(divider)) {
          const count = qiaomuDividerUnread(divider);
          out.push({ type: "qiaomu-div", key, divider, count });
        }
        continue;
      }
      const hit = byKey.get(key);
      if (hit) {
        out.push({
          type: "member",
          key,
          member: hit.member,
          currentGroup: hit.currentGroup,
        });
      }
    }
    return out;
  });

  const isAllSubsActive = () => activeChannel().mode === "all";

  const isHnChannelActive = () => {
    const ch = activeChannel();
    return ch.mode === "social" && ch.platform === "hn" && !ch.feedId;
  };

  function getBucketKeys(bucket: string): string[] {
    if (bucket.startsWith("folder:")) {
      const name = bucket.slice("folder:".length);
      return buildFolderMembers(name).map((m) => m.subKey);
    }
    if (bucket === FLAT_BUCKET) {
      return orderedFlatMembers().map((m) => m.subKey);
    }
    if (bucket.startsWith(`${branchBucketKey("qiaomu")}:`)) {
      const div = bucket.slice(`${branchBucketKey("qiaomu")}:`.length);
      return orderedQiaomuByDivider(div).map((m) => m.subKey);
    }
    return [];
  }

  async function moveMemberStep(bucket: string, subKey: string, up: boolean) {
    const keys = getBucketKeys(bucket);
    const idx = keys.indexOf(subKey);
    if (idx === -1) return;
    const targetIdx = up ? idx - 1 : idx + 1;
    if (targetIdx < 0 || targetIdx >= keys.length) return;
    const next = [...keys];
    [next[idx], next[targetIdx]] = [next[targetIdx], next[idx]];
    if (sortMode() !== "manual") {
      await setSidebarSortMode("manual");
      notify("已切换为手动排序");
    }
    await saveSubscriptionOrderBucket(bucket, next);
  }

  async function measureDropTargets(): Promise<MeasuredDropTarget[]> {
    const entries = [...dropRefs.entries()];
    const results = await Promise.all(
      entries.map(async ([id, entry]) => {
        try {
          const m = await entry.ref.measure();
          if (!m) return null;
          return {
            ...entry.meta,
            id,
            top: m.pagePosition.y,
            bottom: m.pagePosition.y + m.bounds.size.height,
          } satisfies MeasuredDropTarget;
        } catch {
          return null;
        }
      })
    );
    return results.filter((r): r is MeasuredDropTarget => r !== null);
  }

  async function commitDragDrop(drag: SidebarDragItem, drop: ResolvedDrop) {
    const wasNonManual = sortMode() !== "manual";

    if (drag.dragKind === "folder" && drop.action === "reorder-folder") {
      const currentOrder = orderedFolders();
      const nextFolders = computeReorderedKeys(
        currentOrder,
        drag.folderName,
        drop.targetFolder,
        drop.position
      );
      if (wasNonManual) {
        await setSidebarSortMode("manual");
        notify("已切换为手动排序");
      }
      await reorderFeedFolders(nextFolders);
      return;
    }

    if (drag.dragKind !== "sub") return;

    const targetMeta = { kind: drag.subKind, id: drag.id, title: drag.title };

    if (drop.action === "move-into-folder") {
      if (drag.currentGroup === drop.folderName) return;
      const destBucket = folderBucketKey(drop.folderName);
      const destKeys = getBucketKeys(destBucket);
      const srcKeys = getBucketKeys(drag.sourceBucket).filter((k) => k !== drag.subKey);
      const nextDestKeys = computeReorderedKeys(destKeys, drag.subKey, null, "after");

      if (wasNonManual) {
        await setSidebarSortMode("manual");
        notify("已切换为手动排序");
      }
      const nextOrders: Record<string, string[]> = { ...subscriptionOrder() };
      if (srcKeys.length === 0) delete nextOrders[drag.sourceBucket];
      else nextOrders[drag.sourceBucket] = srcKeys;
      nextOrders[destBucket] = nextDestKeys;

      const ok = await moveSubscriptionToFolder(targetMeta, drop.folderName, true);
      if (ok) {
        setFolderExpanded(drop.folderName, true);
        await saveSubscriptionOrderMap(nextOrders);
        notify(`已移入「${drop.folderName}」`);
      }
      return;
    }

    if (drop.action === "ungroup-sub") {
      if (!drag.currentGroup) return;
      const srcKeys = getBucketKeys(drag.sourceBucket).filter((k) => k !== drag.subKey);
      const nextOrders: Record<string, string[]> = { ...subscriptionOrder() };
      if (srcKeys.length === 0) delete nextOrders[drag.sourceBucket];
      else nextOrders[drag.sourceBucket] = srcKeys;

      const ok = await moveSubscriptionToFolder(targetMeta, "", true);
      if (ok) {
        await saveSubscriptionOrderMap(nextOrders);
        notify("已移出分组");
      }
      return;
    }

    if (drop.action === "insert-sub") {
      const destBucket = drop.bucket;
      const sameBucket = drag.sourceBucket === destBucket;
      if (wasNonManual) {
        await setSidebarSortMode("manual");
        notify("已切换为手动排序");
      }

      if (sameBucket) {
        const currentKeys = getBucketKeys(destBucket);
        const nextKeys = computeReorderedKeys(
          currentKeys,
          drag.subKey,
          drop.targetSubKey,
          drop.position
        );
        await saveSubscriptionOrderBucket(destBucket, nextKeys);
        return;
      }

      const srcKeys = getBucketKeys(drag.sourceBucket).filter((k) => k !== drag.subKey);
      const destKeys = getBucketKeys(destBucket);
      const nextDestKeys = computeReorderedKeys(
        destKeys,
        drag.subKey,
        drop.targetSubKey,
        drop.position
      );
      const nextOrders: Record<string, string[]> = { ...subscriptionOrder() };
      if (srcKeys.length === 0) delete nextOrders[drag.sourceBucket];
      else nextOrders[drag.sourceBucket] = srcKeys;
      nextOrders[destBucket] = nextDestKeys;

      const ok = await moveSubscriptionToFolder(targetMeta, drop.folderName, true);
      if (ok) {
        if (drop.folderName) setFolderExpanded(drop.folderName, true);
        await saveSubscriptionOrderMap(nextOrders);
        notify(drop.folderName ? `已移入「${drop.folderName}」` : "已移出分组");
      }
    }
  }

  function makeDragHandlers(getItem: () => SidebarDragItem) {
    let activeItem: SidebarDragItem | null = null;
    const pan = PanResponder.create({
      onStartShouldSetPanResponder: () => false,
      onMoveShouldSetPanResponder: (_e, g) => Math.abs(g.dy) > 5 || Math.abs(g.dx) > 5,
      onPanResponderTerminationRequest: () => false,
      onShouldBlockNativeResponder: () => true,
      onPanResponderGrant: (_e, g) => {
        activeItem = getItem();
        suppressPressUntil = Date.now() + 250;
        activeDrag.set(activeItem);
        dragCursor.set({ x: g.moveX, y: g.moveY });
        activeDrop.set(null);
        const snapshotDrag = activeItem;
        void measureDropTargets().then((targets) => {
          measuredTargets = targets;
          if (activeDrag() === snapshotDrag) {
            activeDrop.set(resolveSidebarDrop(snapshotDrag, dragCursor().y, targets));
          }
        });
      },
      onPanResponderMove: (_e, g) => {
        if (!activeItem) return;
        dragCursor.set({ x: g.moveX, y: g.moveY });
        if (measuredTargets.length > 0) {
          activeDrop.set(resolveSidebarDrop(activeItem, g.moveY, measuredTargets));
        }
      },
      onPanResponderRelease: () => {
        const drag = activeItem;
        const drop = activeDrop();
        activeItem = null;
        suppressPressUntil = Date.now() + 200;
        activeDrag.set(null);
        activeDrop.set(null);
        measuredTargets = [];
        if (drag && drop) {
          void commitDragDrop(drag, drop);
        }
      },
      onPanResponderTerminate: () => {
        activeItem = null;
        suppressPressUntil = Date.now() + 200;
        activeDrag.set(null);
        activeDrop.set(null);
        measuredTargets = [];
      },
    });
    return pan.panHandlers;
  }

  function useDropTarget(
    getId: () => string,
    getMeta: () => Omit<MeasuredDropTarget, "id" | "top" | "bottom">
  ) {
    let currentEl: ViewRef | null = null;
    let activeId = "";
    effect(() => {
      const id = getId();
      const meta = getMeta();
      activeId = id;
      if (currentEl) {
        dropRefs.set(id, { ref: currentEl, meta });
      }
      return () => {
        dropRefs.delete(id);
      };
    });
    return (el: ViewRef | null) => {
      currentEl = el;
      if (el && activeId) {
        dropRefs.set(activeId, { ref: el, meta: getMeta() });
      } else if (!el && activeId) {
        dropRefs.delete(activeId);
      }
    };
  }

  async function commitRenameFolder() {
    const oldName = renamingFolder();
    const nextName = renameFolderInput().trim();
    renamingFolder.set(null);
    renameFolderInput.set("");
    if (!oldName || !nextName || oldName === nextName) return;
    await renameFeedFolder(oldName, nextName);
  }

  function openMoreMenu(pos: { x: number; y: number }) {
    const cur = sortMode();
    const allExpanded =
      feedFolders().length > 0 && feedFolders().every((f) => isFolderExpanded(f));
    const items: MenuItem[] = [
      {
        label: "手动排序（支持拖拽）",
        checked: cur === "manual",
        onSelect: () => void setSidebarSortMode("manual"),
      },
      {
        label: "未读数优先",
        checked: cur === "unread",
        onSelect: () => void setSidebarSortMode("unread"),
      },
      {
        label: "名称 A–Z",
        checked: cur === "name",
        onSelect: () => void setSidebarSortMode("name"),
      },
      {
        label: "最近更新",
        checked: cur === "recent",
        onSelect: () => void setSidebarSortMode("recent"),
      },
      { type: "separator" },
      {
        label: "批量管理订阅…",
        onSelect: () => openSubscriptionManager({ tab: "subscriptions", kind: "all" }),
      },
      {
        label: "新建或管理分组…",
        onSelect: () => openSubscriptionManager({ tab: "groups" }),
      },
      {
        label: "添加本地 / Obsidian 文件夹…",
        onSelect: () => showFolderDialog(),
      },
      ...(obsidianSources().length > 0
        ? [
            {
              label: "刷新全部本地文件夹",
              onSelect: () => void rescanObsidianSource(),
            },
          ]
        : []),
      ...(feedFolders().length > 0
        ? [
            { type: "separator" as const },
            {
              label: allExpanded ? "折叠全部分组" : "展开全部分组",
              onSelect: () => expandOrCollapseAllFolders(!allExpanded),
            },
          ]
        : []),
    ];
    void Menu.popup(items, pos);
  }

  function openFolderContextMenu(folderName: string, pos: { x: number; y: number }) {
    const folders = orderedFolders();
    const idx = folders.indexOf(folderName);
    const members = buildFolderMembers(folderName);
    const readableIds = members.filter((m) => m.kind !== "show").map((m) => m.id);
    const allExpanded = folders.length > 0 && folders.every((f) => isFolderExpanded(f));

    async function moveFolderStep(up: boolean) {
      const targetIdx = up ? idx - 1 : idx + 1;
      if (idx === -1 || targetIdx < 0 || targetIdx >= folders.length) return;
      const next = [...folders];
      [next[idx], next[targetIdx]] = [next[targetIdx], next[idx]];
      if (sortMode() !== "manual") {
        await setSidebarSortMode("manual");
        notify("已切换为手动排序");
      }
      await reorderFeedFolders(next);
    }

    const items: (MenuItem | false)[] = [
      {
        label: isFolderExpanded(folderName) ? "折叠分组" : "展开分组",
        onSelect: () => toggleFolderExpanded(folderName),
      },
      readableIds.length > 0 && {
        label: "分组全部标为已读",
        onSelect: () => void batchMarkSourcesRead(readableIds),
      },
      {
        label: "重命名分组",
        onSelect: () => {
          renamingFolder.set(folderName);
          renameFolderInput.set(folderName);
        },
      },
      idx > 0 && {
        label: "上移分组",
        onSelect: () => void moveFolderStep(true),
      },
      idx >= 0 &&
        idx < folders.length - 1 && {
          label: "下移分组",
          onSelect: () => void moveFolderStep(false),
        },
      { type: "separator" },
      {
        label: allExpanded ? "折叠全部分组" : "展开全部分组",
        onSelect: () => expandOrCollapseAllFolders(!allExpanded),
      },
      {
        label: "删除分组（保留订阅）",
        onSelect: () => void deleteFeedFolder(folderName, false),
      },
      { type: "separator" },
      {
        label: "管理分组…",
        onSelect: () => openSubscriptionManager({ tab: "groups" }),
      },
    ];
    void Menu.popup(items, pos);
  }

  function openSubscriptionContextMenu(
    member: SidebarMember,
    bucket: string,
    pos: { x: number; y: number }
  ) {
    const folders = feedFolders();
    let target: SubscriptionActionTarget;
    let curGroup = "";
    let openLinkUrl = "";

    if (member.kind === "qiaomu" && member.rawQiaomu) {
      const s = member.rawQiaomu;
      target = {
        kind: "qiaomu",
        id: s.id,
        title: s.name,
        originalName: s.originalName || s.name,
        groupName: s.groupName || "",
      };
      curGroup = (s.groupName || "").trim();
      openLinkUrl = (s.siteUrl || "").trim();
    } else if ((member.kind === "rss" || member.kind === "social") && member.rawFeed) {
      const f = member.rawFeed;
      target = {
        kind: member.kind,
        id: f.id,
        title: f.title,
        groupName: f.groupName || "",
      };
      curGroup = (f.groupName || "").trim();
      openLinkUrl = (f.siteUrl || f.url || "").trim();
    } else if (member.kind === "show" && member.rawShow) {
      const sh = member.rawShow;
      curGroup = (mediaShowGroups()[sh.id] || "").trim();
      target = { kind: "show", id: sh.id, title: sh.title, groupName: curGroup };
      openLinkUrl = (sh.link || sh.feedUrl || "").trim();
    } else if (member.kind === "obsidian" && member.rawObsidian) {
      const obs = member.rawObsidian;
      target = {
        kind: "obsidian",
        id: obs.id,
        title: obs.name,
        groupName: obs.groupName || "",
      };
      curGroup = (obs.groupName || "").trim();
    } else {
      return;
    }

    const bucketKeys = getBucketKeys(bucket);
    const idx = bucketKeys.indexOf(member.subKey);
    const isPinned = pinnedSet().has(member.subKey);

    const moveItems: MenuItem[] = folders.map((folder) => ({
      label: `移至「${folder}」`,
      checked: curGroup === folder,
      onSelect: () => void moveSubscriptionToFolder(target, folder),
    }));
    if (curGroup) {
      moveItems.push({
        label: "移出分组",
        onSelect: () => void moveSubscriptionToFolder(target, ""),
      });
    }

    const items: (MenuItem | false)[] = [
      {
        label: isPinned ? "取消星标置顶" : "星标置顶到顶部",
        onSelect: () => void toggleSidebarPin(member.subKey, member.title),
      },
      { type: "separator" },
      {
        label: "立即刷新",
        onSelect: () => void refreshSingleSource(target.kind, target.id, target.title),
      },
      target.kind === "show"
        ? {
            label:
              member.rawShow?.kind === "youtube" ||
              member.rawShow?.kind === "bilibili" ||
              member.rawShow?.kind === "ted"
                ? "全部标为已看"
                : "全部标为已听",
            onSelect: () =>
              void markShowAllWatched(
                target.id,
                target.title,
                member.rawShow?.kind === "youtube" ||
                  member.rawShow?.kind === "bilibili" ||
                  member.rawShow?.kind === "ted"
              ),
          }
        : {
            label: "全部标为已读",
            onSelect: () =>
              void markSourceAllRead(
                target.kind === "rss" ? "personal" : (target.kind as "qiaomu" | "social" | "obsidian"),
                target.id,
                target.title
              ),
          },
      {
        label: "重命名…",
        onSelect: () => {
          if (member.kind === "obsidian" && member.rawObsidian) {
            showFolderDialog(member.rawObsidian);
          } else {
            subscriptionActionState.set({ mode: "rename", target });
          }
        },
      },
      ...(idx > 0
        ? [
            {
              label: "上移",
              onSelect: () => void moveMemberStep(bucket, member.subKey, true),
            },
          ]
        : []),
      ...(idx >= 0 && idx < bucketKeys.length - 1
        ? [
            {
              label: "下移",
              onSelect: () => void moveMemberStep(bucket, member.subKey, false),
            },
          ]
        : []),
      { type: "separator" },
      ...moveItems,
      {
        label: "新建分组并移入…",
        onSelect: () => subscriptionActionState.set({ mode: "new-folder", target }),
      },
      {
        label: "批量管理订阅…",
        onSelect: () => openSubscriptionManager({ tab: "subscriptions", kind: member.kind }),
      },
      ...(member.kind === "social" && member.rawFeed
        ? [
            { type: "separator" as const },
            {
              label: mutedSocialSet().has(member.rawFeed.id)
                ? "恢复未读红点"
                : "静默（不计未读）",
              onSelect: () => void toggleMuteSocialFeed(member.rawFeed!.id),
            },
          ]
        : []),
      ...(openLinkUrl
        ? [
            { type: "separator" as const },
            {
              label: "在浏览器打开主页",
              onSelect: () => void openUrl(openLinkUrl),
            },
            {
              label: "复制源链接",
              onSelect: () =>
                void Clipboard.write({ text: openLinkUrl }).then(() => notify("已复制链接")),
            },
          ]
        : []),
      { type: "separator" },
      {
        label: "取消订阅",
        onSelect: () => {
          if (member.kind === "qiaomu") {
            void updateQiaomuSourceMeta(member.id, { subscribed: false });
          } else if (member.kind === "rss" || member.kind === "social") {
            void deletePersonalFeedById(member.id);
          } else if (member.kind === "show") {
            void deleteMediaShowById(member.id);
          } else if (member.kind === "obsidian" && member.rawObsidian) {
            showFolderDialog(member.rawObsidian, true);
          }
        },
      },
    ];
    void Menu.popup(items, pos);
  }

  function openQiaomuDividerMenu(divName: string, pos: { x: number; y: number }) {
    const pinKey = `${PIN_QIAOMU_DIV_PREFIX}${divName}`;
    const isPinned = pinnedSet().has(pinKey);
    void Menu.popup(
      [
        {
          label: isPinned ? "取消星标置顶" : "星标置顶到一级",
          onSelect: () => void toggleSidebarPin(pinKey, divName),
        },
        { type: "separator" },
        {
          label: `立即刷新「${divName}」`,
          onSelect: () => {
            void sipApi
              .syncQiaomu({ divider: divName, limit: 80 })
              .then((res) => {
                if (res.sources.length > 0) qiaomuSources.set(res.sources);
                if (activeChannel().mode === "qiaomu") void loadCurrentStream(false);
                const added = typeof res.sync.added === "number" ? res.sync.added : res.sync.count;
                notify(
                  added > 0
                    ? `「${divName}」新增 ${added} 篇新内容`
                    : `「${divName}」已是最新，暂无新内容`
                );
              })
              .catch((err) => notify(`同步失败：${String(err)}`, "error"));
          },
        },
        {
          label: `管理「${divName}」精选源…`,
          onSelect: () => openDiscoverPage("qiaomu", divName),
        },
      ],
      pos
    );
  }

  function openMemberChannel(m: SidebarMember) {
    if (m.kind === "qiaomu") {
      void selectChannel({ mode: "qiaomu", sourceId: m.id, label: m.title });
    } else if (m.kind === "rss") {
      void selectChannel({ mode: "personal", feedId: m.id, label: m.title });
    } else if (m.kind === "social") {
      void selectChannel({ mode: "social", feedId: m.id, label: m.title });
    } else if (m.kind === "show") {
      void selectChannel({ mode: "media", showId: m.id, label: m.title });
    } else {
      void selectChannel({ mode: "obsidian", sourceId: m.id, label: m.title });
    }
  }

  function isMemberActive(m: SidebarMember): boolean {
    const ch = activeChannel();
    if (m.kind === "qiaomu") return ch.mode === "qiaomu" && ch.sourceId === m.id;
    if (m.kind === "rss") return ch.mode === "personal" && ch.feedId === m.id;
    if (m.kind === "social") return ch.mode === "social" && ch.feedId === m.id;
    if (m.kind === "show") return ch.mode === "media" && ch.showId === m.id;
    return ch.mode === "obsidian" && ch.sourceId === m.id;
  }

  function memberIcon(m: SidebarMember): string {
    if (m.kind === "qiaomu" && m.rawQiaomu) return dividerIcon(m.rawQiaomu.divider);
    if (m.kind === "rss") return Rss;
    if (m.kind === "social") return MessageCircle;
    if (m.kind === "show") {
      return m.rawShow?.kind === "youtube" ||
        m.rawShow?.kind === "bilibili" ||
        m.rawShow?.kind === "ted"
        ? Tv
        : Headphones;
    }
    return FolderSync;
  }

  function memberAvatar(m: SidebarMember): string | null {
    if (m.kind === "qiaomu") {
      return resolveSiteFaviconUrl(m.rawQiaomu?.siteUrl);
    }
    let raw: string | null = null;
    if (m.kind === "rss" || m.kind === "social") {
      raw = m.rawFeed?.avatarUrl ?? null;
      if (!raw) {
        return resolveSiteFaviconUrl(
          m.rawFeed?.siteUrl,
          m.kind === "rss" ? m.rawFeed?.url : null
        );
      }
    } else if (m.kind === "show") {
      raw = m.rawShow?.cover ?? null;
    }
    return raw ? resolveSocialMediaUrl(raw, "image") : null;
  }

  function SubMemberRow(p: {
    member: SidebarMember;
    bucket: string;
    currentGroup: string;
    paddingLeft: number;
    draggable?: boolean;
    pinned?: boolean;
    testID?: string;
  }) {
    const m = () => p.member;
    const isDragged = () => {
      const d = activeDrag();
      return d?.dragKind === "sub" && d.subKey === m().subKey;
    };
    const dropPos = () => {
      const drop = activeDrop();
      if (
        drop?.action === "insert-sub" &&
        drop.bucket === p.bucket &&
        drop.targetSubKey === m().subKey
      ) {
        return drop.position;
      }
      return null;
    };
    const rowRef: (el: ViewRef | null) => void =
      p.draggable !== false
        ? useDropTarget(
            () => `sub:${p.bucket}:${m().subKey}`,
            () => ({
              targetKind: "sub",
              bucket: p.bucket,
              folderName: p.currentGroup,
              subKey: m().subKey,
              subKind: m().kind,
            })
          )
        : () => {};
    const dragHandlers =
      p.draggable !== false
        ? makeDragHandlers(() => ({
            dragKind: "sub",
            subKey: m().subKey,
            subKind: m().kind,
            id: m().id,
            title: m().title,
            sourceBucket: p.bucket,
            currentGroup: p.currentGroup,
            label: m().title,
          }))
        : {};

    const isClipArrival = () =>
      m().kind === "obsidian" && clipArrival()?.sourceId === m().id;
    const isClipPulseOn = () => isClipArrival() && Boolean(clipArrival()?.pulse);

    return (
      <View class="relative">
        <If when={dropPos() === "before"}>
          <DropLine />
        </If>
        <View
          testID={p.testID}
          ref={rowRef}
          {...dragHandlers}
          onPress={() => {
            if (Date.now() < suppressPressUntil) return;
            if (isClipArrival()) clipArrival.set(null);
            openMemberChannel(m());
          }}
          onContextMenu={(e) => openSubscriptionContextMenu(m(), p.bucket, e.pagePosition)}
          role="button"
          style={{
            minHeight: 26,
            paddingLeft: p.paddingLeft,
            cursor: "pointer",
            opacity: isDragged() ? 0.32 : 1,
            backgroundColor: isClipArrival()
              ? isClipPulseOn()
                ? "rgba(217, 119, 6, 0.16)"
                : "rgba(217, 119, 6, 0.06)"
              : undefined,
            borderColor: isClipArrival()
              ? isClipPulseOn()
                ? "rgba(217, 119, 6, 0.55)"
                : "rgba(217, 119, 6, 0.22)"
              : undefined,
          }}
          class={
            isMemberActive(m())
              ? "flex-row items-center justify-between gap-1.5 rounded-lg bg-muted border border-transparent pr-2 py-[2.5px]"
              : "flex-row items-center justify-between gap-1.5 rounded-lg border border-transparent pr-2 py-[2.5px] hover:bg-black/[0.04] dark:hover:bg-white/[0.06] active:bg-black/[0.08] dark:active:bg-white/[0.12]"
          }
        >
          <View class="flex-row items-center gap-1.5 flex-1 min-w-0">
            <If
              when={m().kind === "qiaomu" || m().kind === "rss" || m().kind === "social" || m().kind === "show"}
              else={
                <View style={{ flexShrink: 0, width: 15 }} class="items-center justify-center">
                  <Ico
                    icon={memberIcon(m())}
                    size={12.5}
                    class={isMemberActive(m()) || isClipArrival() ? SIP_ACCENT.text : "text-muted-foreground/85"}
                  />
                </View>
              }
            >
              <SubscriptionMark id={m().id} title={m().title} cover={memberAvatar(m())} size={15} />
            </If>
            <Text
              class={
                isMemberActive(m()) || isClipArrival()
                  ? "line-clamp-1 text-[12px] leading-[17px] font-medium text-foreground flex-1 min-w-0"
                  : "line-clamp-1 text-[12px] leading-[17px] font-normal text-muted-foreground flex-1 min-w-0"
              }
            >
              {m().title}
            </Text>
          </View>
          <View class="flex-row items-center gap-1" style={{ flexShrink: 0 }}>
            <If when={isClipArrival()}>
              <View
                class="rounded-full px-1.5 py-[0.5px]"
                style={{
                  backgroundColor: SIP_ACCENT.mark,
                  opacity: isClipPulseOn() ? 1 : 0.72,
                }}
              >
                <Text class="text-[9.5px] font-semibold text-white">+1</Text>
              </View>
            </If>
            <If when={!isClipArrival() && m().unread > 0}>
              <Text class="text-[10.5px] text-muted-foreground/80 px-0.5">
                {String(m().unread)}
              </Text>
            </If>
            <If when={p.pinned}>
              <Ico icon={Star} size={10} class={SIP_ACCENT.text} />
            </If>
          </View>
        </View>
        <If when={dropPos() === "after"}>
          <DropLine bottom />
        </If>
      </View>
    );
  }

  function DropLine(p: { bottom?: boolean }) {
    return (
      <View
        class="flex-row items-center"
        style={{
          pointerEvents: "none",
          position: "absolute",
          left: 8,
          right: 6,
          top: p.bottom ? undefined : -1,
          bottom: p.bottom ? -1 : undefined,
          height: 2,
          zIndex: 30,
        }}
      >
        <View
          style={{
            width: 5,
            height: 5,
            borderRadius: 99,
            backgroundColor: SIP_ACCENT.mark,
          }}
        />
        <View class="flex-1" style={{ height: 1.5, backgroundColor: SIP_ACCENT.mark }} />
      </View>
    );
  }

  const dragGhostText = computed(() => {
    const d = activeDrag();
    if (!d) return "";
    const drop = activeDrop();
    if (drop?.action === "move-into-folder") return `${d.label} → 移入「${drop.folderName}」`;
    if (drop?.action === "ungroup-sub") return `${d.label} → 移出分组`;
    if (
      drop?.action === "insert-sub" &&
      drop.folderName &&
      d.dragKind === "sub" &&
      d.currentGroup !== drop.folderName
    ) {
      return `${d.label} → 移入「${drop.folderName}」`;
    }
    return d.label;
  });

  function HnQuickRow(p: { pinned?: boolean; testID?: string }) {
    return (
      <View
        testID={p.testID}
        role="button"
        style={{ minHeight: 26, paddingLeft: 10, cursor: "pointer" }}
        onPress={() =>
          void selectChannel({
            mode: "social",
            platform: "hn",
            label: "Hacker News 速读",
          })
        }
        onContextMenu={(e) => {
          const isPinned = pinnedSet().has(PIN_HN_KEY);
          void Menu.popup(
            [
              {
                label: isPinned ? "取消星标置顶" : "星标置顶到顶部",
                onSelect: () => void toggleSidebarPin(PIN_HN_KEY, "Hacker News 速读"),
              },
            ],
            e.pagePosition
          );
        }}
        class={
          isHnChannelActive()
            ? "flex-row items-center justify-between gap-1.5 rounded-lg bg-muted border border-transparent pr-2 py-[2.5px]"
            : "flex-row items-center justify-between gap-1.5 rounded-lg border border-transparent pr-2 py-[2.5px] hover:bg-black/[0.04] dark:hover:bg-white/[0.06] active:bg-black/[0.08] dark:active:bg-white/[0.12]"
        }
      >
        <View class="flex-row items-center gap-1.5 flex-1 min-w-0">
          <PlatformIcon platform="hn" size={14} variant="badge" />
          <Text
            class={
              isHnChannelActive()
                ? "line-clamp-1 text-[12px] leading-[17px] font-medium text-foreground flex-1 min-w-0"
                : "line-clamp-1 text-[12px] leading-[17px] text-muted-foreground flex-1 min-w-0"
            }
          >
            Hacker News 速读
          </Text>
        </View>
        <If when={p.pinned}>
          <Ico icon={Star} size={10} class={SIP_ACCENT.text} />
        </If>
      </View>
    );
  }

  return (
    <View class="gap-0.5">
      {/* Minimal 2-Action Section Header: + (Add) & ··· (More: Sort / Manage / Folders / Local) */}
      <View class="flex-row items-center justify-between px-2 pb-1">
        <View class="flex-row items-center gap-1.5 min-w-0">
          <Text class="text-[10.5px] font-semibold tracking-wider text-muted-foreground">{t("nav.subscriptions")}</Text>
          <If when={sortMode() !== "manual"}>
            <View
              onPress={(e) => openMoreMenu(e.pagePosition)}
              role="button"
              style={{ cursor: "pointer" }}
              class="rounded px-1.5 py-[1px] bg-black/[0.05] dark:bg-white/[0.08] hover:bg-accent active:opacity-75"
            >
              <Text class="text-[9.5px] font-medium text-muted-foreground">
                {SORT_LABELS[sortMode()]}
              </Text>
            </View>
          </If>
        </View>
        <View class="flex-row items-center gap-0.5">
          <View
            testID="sidebar-add-btn"
            accessibilityLabel={t("nav.addSubscription")}
            tooltip={<SipTooltip label={() => t("nav.addSubscription")} />}
            onPress={() => openDiscoverPage()}
            onContextMenu={(e) => {
              void Menu.popup(
                [
                  { label: "发现与订阅 RSS / 动态 / 播客…", onSelect: () => openDiscoverPage() },
                  { label: "导入本地音视频文件…", onSelect: () => void importLocalMediaViaPicker("managed") },
                  { label: "添加本地 / Obsidian 文件夹…", onSelect: () => showFolderDialog() },
                  { label: "新建或管理分组…", onSelect: () => openSubscriptionManager({ tab: "groups" }) },
                ],
                e.pagePosition
              );
            }}
            role="button"
            style={{ cursor: "pointer" }}
            class="w-5 h-5 items-center justify-center rounded hover:bg-accent active:opacity-75"
          >
            <Ico icon={Plus} size={12} class="text-muted-foreground" />
          </View>
          <View
            testID="sidebar-more-btn"
            accessibilityLabel={t("nav.sortAndManage")}
            tooltip={<SipTooltip label={() => t("nav.sortAndManage")} />}
            onPress={(e) => openMoreMenu(e.pagePosition)}
            role="button"
            style={{ cursor: "pointer" }}
            class="w-5 h-5 items-center justify-center rounded hover:bg-accent active:opacity-75"
          >
            <Ico
              icon={Ellipsis}
              size={12.5}
              class={sortMode() !== "manual" ? SIP_ACCENT.text : "text-muted-foreground"}
            />
          </View>
        </View>
      </View>

      {/* Primary Entry: 全部订阅 (Cross-modal unified feed; modality filters live in StreamList) */}
      <View
        testID="sidebar-all-subs"
        onPress={() => void selectChannel({ mode: "all", label: t("nav.allSubscriptions") })}
        onMouseEnter={() => allSubsHovered.set(true)}
        onMouseLeave={() => allSubsHovered.set(false)}
        onContextMenu={(e) =>
          void Menu.popup(
            [
              {
                label: "批量管理全部订阅…",
                onSelect: () => openSubscriptionManager({ tab: "subscriptions", kind: "all" }),
              },
            ],
            e.pagePosition
          )
        }
        role="button"
        style={{ minHeight: 28, paddingLeft: 10, cursor: "pointer" }}
        class={
          isAllSubsActive()
            ? "flex-row items-center justify-between gap-1.5 rounded-lg bg-muted border border-transparent pr-2 py-[3px]"
            : "flex-row items-center justify-between gap-1.5 rounded-lg border border-transparent pr-2 py-[3px] hover:bg-black/[0.04] dark:hover:bg-white/[0.06] active:bg-black/[0.08] dark:active:bg-white/[0.12]"
        }
      >
        <View class="flex-row items-center gap-2 flex-1 min-w-0">
          <View style={{ flexShrink: 0, width: 15, height: 15 }} class="items-center justify-center">
            <KubaiIcon
              name="folder"
              size={15}
              active={isAllSubsActive}
              hovered={allSubsHovered}
            />
          </View>
          <Text
            class={
              isAllSubsActive()
                ? "line-clamp-1 text-[12.5px] leading-[18px] font-semibold text-foreground flex-1 min-w-0"
                : "line-clamp-1 text-[12.5px] leading-[18px] font-medium text-foreground/85 flex-1 min-w-0"
            }
          >
            {t("nav.allSubscriptions")}
          </Text>
        </View>
        <If when={totalUnreadCount() > 0}>
          <View
            tooltip={<SipTooltip label={`共 ${totalUnreadCount()} 条未读 / 未听`} />}
            class="rounded-full bg-black/[0.055] dark:bg-white/[0.09] px-1.5 py-[0.5px]"
            style={{ flexShrink: 0 }}
          >
            <Text class="text-[10px] font-semibold text-foreground/75">
              {String(totalUnreadCount())}
            </Text>
          </View>
        </If>
      </View>

      {/* Standalone Media Virtual Collections: 链接导入 + 本地文件 */}
      {(() => {
        const isLinkActive = () => {
          const ch = activeChannel();
          return ch.mode === "media" && ch.collection === "link";
        };
        const isLocalActive = () => {
          const ch = activeChannel();
          return ch.mode === "media" && ch.collection === "local";
        };
        return (
          <View class="gap-[1px] pt-0.5">
            <View
              testID="sidebar-media-link-imports"
              onPress={() => void selectChannel({ mode: "media", collection: "link", label: "链接导入" })}
              onContextMenu={(e) =>
                void Menu.popup(
                  [
                    {
                      label: "粘贴视频 / 播客链接导入…",
                      onSelect: () => openDiscoverPage("media"),
                    },
                    {
                      label: "刷新列表",
                      onSelect: () => {
                        void refreshMediaCollectionsCount();
                        if (isLinkActive()) {
                          void loadCurrentStream(false);
                        }
                      },
                    },
                  ],
                  e.pagePosition
                )
              }
              role="button"
              style={{ minHeight: 28, paddingLeft: 10, cursor: "pointer" }}
              class={
                isLinkActive()
                  ? "flex-row items-center justify-between gap-1.5 rounded-lg bg-muted border border-transparent pr-2 py-[3px]"
                  : "flex-row items-center justify-between gap-1.5 rounded-lg border border-transparent pr-2 py-[3px] hover:bg-black/[0.04] dark:hover:bg-white/[0.06] active:bg-black/[0.08] dark:active:bg-white/[0.12]"
              }
            >
              <View class="flex-row items-center gap-2 flex-1 min-w-0">
                <View style={{ flexShrink: 0, width: 15, height: 15 }} class="items-center justify-center">
                  <Ico
                    icon={Link2}
                    size={13.5}
                    class={isLinkActive() ? SIP_ACCENT.text : "text-muted-foreground"}
                  />
                </View>
                <Text
                  class={
                    isLinkActive()
                      ? "line-clamp-1 text-[12.5px] leading-[18px] font-semibold text-foreground flex-1 min-w-0"
                      : "line-clamp-1 text-[12.5px] leading-[18px] font-medium text-foreground/85 flex-1 min-w-0"
                  }
                >
                  链接导入
                </Text>
              </View>
              <If when={mediaCollections().linkCount > 0}>
                <View
                  tooltip={<SipTooltip label={`已导入 ${mediaCollections().linkCount} 条单集链接`} />}
                  class="rounded-full bg-black/[0.055] dark:bg-white/[0.09] px-1.5 py-[0.5px]"
                  style={{ flexShrink: 0 }}
                >
                  <Text class="text-[10px] font-semibold text-foreground/75">
                    {String(mediaCollections().linkCount)}
                  </Text>
                </View>
              </If>
            </View>

            <View
              testID="sidebar-media-local-files"
              onPress={() => void selectChannel({ mode: "media", collection: "local", label: "本地文件" })}
              onContextMenu={(e) =>
                void Menu.popup(
                  [
                    {
                      label: "导入本地音视频（托管副本）…",
                      onSelect: () => void importLocalMediaViaPicker("managed"),
                    },
                    {
                      label: "仅引用本地文件（不占空间）…",
                      onSelect: () => void importLocalMediaViaPicker("reference"),
                    },
                  ],
                  e.pagePosition
                )
              }
              role="button"
              style={{ minHeight: 28, paddingLeft: 10, cursor: "pointer" }}
              class={
                isLocalActive()
                  ? "flex-row items-center justify-between gap-1.5 rounded-lg bg-muted border border-transparent pr-2 py-[3px]"
                  : "flex-row items-center justify-between gap-1.5 rounded-lg border border-transparent pr-2 py-[3px] hover:bg-black/[0.04] dark:hover:bg-white/[0.06] active:bg-black/[0.08] dark:active:bg-white/[0.12]"
              }
            >
              <View class="flex-row items-center gap-2 flex-1 min-w-0">
                <View style={{ flexShrink: 0, width: 15, height: 15 }} class="items-center justify-center">
                  <Ico
                    icon={FileAudio}
                    size={13.5}
                    class={isLocalActive() ? SIP_ACCENT.text : "text-muted-foreground"}
                  />
                </View>
                <Text
                  class={
                    isLocalActive()
                      ? "line-clamp-1 text-[12.5px] leading-[18px] font-semibold text-foreground flex-1 min-w-0"
                      : "line-clamp-1 text-[12.5px] leading-[18px] font-medium text-foreground/85 flex-1 min-w-0"
                  }
                >
                  本地文件
                </Text>
              </View>
              <If when={mediaCollections().localCount > 0}>
                <View
                  tooltip={<SipTooltip label={`已导入 ${mediaCollections().localCount} 个本地音视频`} />}
                  class="rounded-full bg-black/[0.055] dark:bg-white/[0.09] px-1.5 py-[0.5px]"
                  style={{ flexShrink: 0 }}
                >
                  <Text class="text-[10px] font-semibold text-foreground/75">
                    {String(mediaCollections().localCount)}
                  </Text>
                </View>
              </If>
            </View>
          </View>
        );
      })()}

      {/* Pinned Level-1 Items (Any source, Qiaomu curated column, or HN) */}
      <If when={resolvedPinnedItems().length > 0}>
        <View class="gap-[1px] pt-0.5">
          <Each of={resolvedPinnedItems()}>
            {(item) => {
              const cur = item();
              if (cur.type === "hn") {
                return <HnQuickRow pinned testID="sidebar-pinned-hn" />;
              }
              if (cur.type === "qiaomu-div") {
                const isDivActive = () => {
                  const ch = activeChannel();
                  return ch.mode === "qiaomu" && ch.divider === cur.divider && !ch.sourceId;
                };
                return (
                  <View
                    testID={`sidebar-pinned-div-${cur.divider}`}
                    onPress={() =>
                      void selectChannel({
                        mode: "qiaomu",
                        divider: cur.divider,
                        label: cur.divider,
                      })
                    }
                    onContextMenu={(e) => openQiaomuDividerMenu(cur.divider, e.pagePosition)}
                    role="button"
                    style={{ minHeight: 26, paddingLeft: 10, cursor: "pointer" }}
                    class={
                      isDivActive()
                        ? "flex-row items-center justify-between gap-1.5 rounded-lg bg-muted border border-transparent pr-2 py-[2.5px]"
                        : "flex-row items-center justify-between gap-1.5 rounded-lg border border-transparent pr-2 py-[2.5px] hover:bg-black/[0.04] dark:hover:bg-white/[0.06] active:bg-black/[0.08] dark:active:bg-white/[0.12]"
                    }
                  >
                    <View class="flex-row items-center gap-1.5 flex-1 min-w-0">
                      <View style={{ flexShrink: 0, width: 15 }} class="items-center justify-center">
                        <Ico
                          icon={dividerIcon(cur.divider)}
                          size={13}
                          class={isDivActive() ? SIP_ACCENT.text : "text-muted-foreground"}
                        />
                      </View>
                      <Text
                        class={
                          isDivActive()
                            ? "line-clamp-1 text-[12px] leading-[17px] font-medium text-foreground flex-1 min-w-0"
                            : "line-clamp-1 text-[12px] leading-[17px] text-muted-foreground flex-1 min-w-0"
                        }
                      >
                        {cur.divider}
                      </Text>
                    </View>
                    <View class="flex-row items-center gap-1" style={{ flexShrink: 0 }}>
                      <If when={cur.count > 0}>
                        <Text class="text-[10.5px] text-muted-foreground/75 px-0.5">
                          {String(cur.count)}
                        </Text>
                      </If>
                      <Ico icon={Star} size={10} class={SIP_ACCENT.text} />
                    </View>
                  </View>
                );
              }
              return (
                <SubMemberRow
                  testID={`sidebar-pinned-${cur.member.id}`}
                  member={cur.member}
                  bucket={cur.currentGroup ? folderBucketKey(cur.currentGroup) : FLAT_BUCKET}
                  currentGroup={cur.currentGroup}
                  paddingLeft={10}
                  draggable={false}
                  pinned
                />
              );
            }}
          </Each>
        </View>
      </If>

      {/* Optional Custom Folders (Only shown if user created folders; collapsed by default) */}
      <If when={orderedFolders().length > 0}>
        <View class="gap-0.5 pt-1">
          <Each of={orderedFolders()}>
            {(folder, index) => {
              const members = computed(() => buildFolderMembers(folder()));
              const folderUnread = computed(() => folderStatsMap().get(folder())?.unread ?? 0);
              const expanded = () => isFolderExpanded(folder());
              const isFolderActive = () => {
                const ch = activeChannel();
                return ch.mode === "personal" && ch.groupName === folder();
              };
              const isDraggedFolder = () => {
                const d = activeDrag();
                return d?.dragKind === "folder" && d.folderName === folder();
              };
              const folderReorderPos = () => {
                const drop = activeDrop();
                if (drop?.action === "reorder-folder" && drop.targetFolder === folder()) {
                  return drop.position;
                }
                return null;
              };
              const isDropReceiver = () => {
                const drop = activeDrop();
                return drop?.action === "move-into-folder" && drop.folderName === folder();
              };
              const folderDragHandlers = makeDragHandlers(() => ({
                dragKind: "folder",
                folderName: folder(),
                label: folder(),
              }));

              const folderRef = useDropTarget(
                () => `folder:${folder()}`,
                () => ({
                  targetKind: "folder",
                  folderName: folder(),
                  bucket: folderBucketKey(folder()),
                })
              );

              return (
                <View class="gap-0.5 relative">
                  <If when={folderReorderPos() === "before"}>
                    <DropLine />
                  </If>
                  <If
                    when={renamingFolder() === folder()}
                    else={
                      <View
                        testID={`sidebar-folder-${index()}`}
                        ref={folderRef}
                        {...folderDragHandlers}
                        onContextMenu={(e) => openFolderContextMenu(folder(), e.pagePosition)}
                        style={{
                          minHeight: 27,
                          paddingLeft: 6,
                          cursor: "pointer",
                          opacity: isDraggedFolder() ? 0.32 : 1,
                        }}
                        class={
                          isDropReceiver()
                            ? "flex-row items-center justify-between gap-1 rounded-lg bg-sip-dot/12 border border-sip-dot/50 pr-2 py-[3px]"
                            : isFolderActive()
                              ? "flex-row items-center justify-between gap-1 rounded-lg bg-muted border border-transparent pr-2 py-[3px]"
                              : "flex-row items-center justify-between gap-1 rounded-lg border border-transparent pr-2 py-[3px] hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                        }
                      >
                        <View class="flex-row items-center gap-1 flex-1 min-w-0">
                          <View
                            testID={`sidebar-folder-toggle-${index()}`}
                            onPress={() => {
                              if (Date.now() < suppressPressUntil) return;
                              toggleFolderExpanded(folder());
                            }}
                            role="button"
                            style={{ cursor: "pointer", flexShrink: 0 }}
                            class="w-4 h-4 items-center justify-center rounded hover:bg-black/[0.06] dark:hover:bg-white/[0.08]"
                          >
                            <Ico
                              icon={expanded() ? ChevronDown : ChevronRight}
                              size={10}
                              class="text-muted-foreground/80"
                            />
                          </View>
                          <View
                            onPress={() => {
                              if (Date.now() < suppressPressUntil) return;
                              void selectChannel({
                                mode: "personal",
                                groupName: folder(),
                                label: folder(),
                              });
                            }}
                            role="button"
                            class="flex-row items-center gap-1.5 flex-1 min-w-0"
                          >
                            <Ico
                              icon={expanded() ? FolderOpen : Folder}
                              size={13}
                              class={
                                isFolderActive()
                                  ? SIP_ACCENT.text
                                  : expanded()
                                    ? "text-foreground/75"
                                    : "text-muted-foreground"
                              }
                            />
                            <Text
                              class={
                                isFolderActive()
                                  ? "line-clamp-1 text-[12.5px] leading-[18px] font-semibold text-foreground flex-1 min-w-0"
                                  : "line-clamp-1 text-[12.5px] leading-[18px] font-medium text-foreground/85 flex-1 min-w-0"
                              }
                            >
                              {folder()}
                            </Text>
                          </View>
                        </View>
                        <If when={folderUnread() > 0}>
                          <View
                            class="rounded-full bg-black/[0.055] dark:bg-white/[0.09] px-1.5 py-[0.5px]"
                            style={{ flexShrink: 0 }}
                          >
                            <Text class="text-[10px] font-semibold text-foreground/75">
                              {String(folderUnread())}
                            </Text>
                          </View>
                        </If>
                      </View>
                    }
                  >
                    <View class="mx-1.5 my-0.5 flex-row items-center gap-1 rounded-lg border border-sip-dot bg-card px-2 py-1">
                      <Input
                        value={renameFolderInput()}
                        autoFocus
                        onChange={(e) => renameFolderInput.set(e.value)}
                        onSubmit={() => void commitRenameFolder()}
                        onBlur={() => void commitRenameFolder()}
                        class="flex-1 text-[12px] text-foreground"
                      />
                    </View>
                  </If>

                  <If when={folderReorderPos() === "after"}>
                    <DropLine bottom />
                  </If>

                  <If when={expanded()}>
                    <View class="gap-[1px] pb-1">
                      <Each of={members()}>
                        {(m) => (
                          <SubMemberRow
                            member={m()}
                            bucket={folderBucketKey(folder())}
                            currentGroup={folder()}
                            paddingLeft={24}
                          />
                        )}
                      </Each>
                      <If when={members().length === 0}>
                        <Text class="pl-[24px] py-1 text-[11px] text-muted-foreground/65">
                          拖拽或右键任意订阅移入
                        </Text>
                      </If>
                    </View>
                  </If>
                </View>
              );
            }}
          </Each>
        </View>
      </If>

      {/* Built-in Curated Collection: 乔木精选 (Collapsed by default; right-click any column to pin to Level 1) */}
      <View class="pt-1 gap-[1px]">
        <View
          testID="sidebar-qiaomu-collection"
          onPress={() => qiaomuCollectionOpen.update((v) => !v)}
          onContextMenu={(e) =>
            void Menu.popup(
              [
                {
                  label: "浏览「乔木精选」全部内容",
                  onSelect: () => void selectChannel({ mode: "qiaomu", label: "乔木精选" }),
                },
                {
                  label: "批量管理「乔木精选」订阅…",
                  onSelect: () => openSubscriptionManager({ tab: "subscriptions", kind: "qiaomu" }),
                },
              ],
              e.pagePosition
            )
          }
          role="button"
          style={{ minHeight: 27, paddingLeft: 6, cursor: "pointer" }}
          class="flex-row items-center justify-between gap-1 rounded-lg pr-2 py-[3px] hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
        >
          <View class="flex-row items-center gap-1.5 min-w-0">
            <View class="w-4 h-4 items-center justify-center">
              <Ico
                icon={qiaomuCollectionOpen() ? ChevronDown : ChevronRight}
                size={10}
                class="text-muted-foreground/80"
              />
            </View>
            <Ico icon={Globe} size={13} class="text-muted-foreground" />
            <Text class="text-[12.5px] leading-[18px] font-medium text-muted-foreground">
              乔木精选
            </Text>
          </View>
          <If when={qiaomuTotalUnread() > 0}>
            <Text class="text-[10.5px] text-muted-foreground/65">
              {String(qiaomuTotalUnread())}
            </Text>
          </If>
        </View>

        <If when={qiaomuCollectionOpen()}>
          <View class="gap-[1px] pb-0.5">
            <Each of={QIAOMU_DIVIDERS}>
              {(div) => {
                const isExpanded = () => expandedDivider() === div();
                const subMembers = computed(() => orderedQiaomuByDivider(div()));
                const totalCatalogCount = computed(
                  () => qiaomuSources().filter((s) => s.divider === div()).length
                );
                const isDivActive = () => {
                  const ch = activeChannel();
                  return ch.mode === "qiaomu" && ch.divider === div() && !ch.sourceId;
                };
                const isDivPinned = () => pinnedSet().has(`${PIN_QIAOMU_DIV_PREFIX}${div()}`);
                return (
                  <View class="gap-[1px]">
                    <View
                      onContextMenu={(e) => openQiaomuDividerMenu(div(), e.pagePosition)}
                      style={{ minHeight: 25.5, paddingLeft: 16, cursor: "pointer" }}
                      class={
                        isDivActive()
                          ? "flex-row items-center justify-between gap-1 rounded-lg bg-muted border border-transparent pr-2 py-[2.5px]"
                          : "flex-row items-center justify-between gap-1 rounded-lg border border-transparent pr-2 py-[2.5px] hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                      }
                    >
                      <View class="flex-row items-center gap-1 flex-1 min-w-0">
                        <If
                          when={subMembers().length > 0}
                          else={<View class="w-4 h-4" style={{ flexShrink: 0 }} />}
                        >
                          <View
                            onPress={() => expandedDivider.set(isExpanded() ? null : div())}
                            role="button"
                            style={{ cursor: "pointer", flexShrink: 0 }}
                            class="w-4 h-4 items-center justify-center rounded hover:bg-black/[0.06] dark:hover:bg-white/[0.08]"
                          >
                            <Ico
                              icon={isExpanded() ? ChevronDown : ChevronRight}
                              size={10}
                              class="text-muted-foreground/80"
                            />
                          </View>
                        </If>
                        <View
                          testID={`sidebar-qiaomu-div-${div()}`}
                          onPress={() =>
                            void selectChannel({ mode: "qiaomu", divider: div(), label: div() })
                          }
                          role="button"
                          class="flex-row items-center gap-1.5 flex-1 min-w-0"
                        >
                          <Ico
                            icon={dividerIcon(div())}
                            size={12.5}
                            class={isDivActive() ? SIP_ACCENT.text : "text-muted-foreground/85"}
                          />
                          <Text
                            class={
                              isDivActive()
                                ? "line-clamp-1 text-[12px] leading-[17px] font-medium text-foreground flex-1 min-w-0"
                                : "line-clamp-1 text-[12px] leading-[17px] text-muted-foreground flex-1 min-w-0"
                            }
                          >
                            {div()}
                          </Text>
                        </View>
                      </View>
                      <View class="flex-row items-center gap-1" style={{ flexShrink: 0 }}>
                        <If when={qiaomuDividerUnread(div()) > 0}>
                          <Text class="text-[10.5px] text-muted-foreground/75">
                            {String(qiaomuDividerUnread(div()))}
                          </Text>
                        </If>
                        <If when={isDivPinned()}>
                          <Ico icon={Star} size={9.5} class={SIP_ACCENT.text} />
                        </If>
                      </View>
                    </View>
                    <If when={isExpanded()}>
                      <View class="gap-[1px]">
                        <Each of={subMembers()}>
                          {(m) => (
                            <SubMemberRow
                              member={m()}
                              bucket={`${branchBucketKey("qiaomu")}:${div()}`}
                              currentGroup={m().rawQiaomu?.groupName?.trim() || ""}
                              paddingLeft={34}
                            />
                          )}
                        </Each>
                        <If when={totalCatalogCount() > subMembers().length}>
                          <View
                            onPress={() => openDiscoverPage("qiaomu", div())}
                            role="button"
                            style={{ cursor: "pointer", paddingLeft: 34 }}
                            class="pr-2 py-1 rounded-lg hover:bg-accent"
                          >
                            <Text class="text-[11px] text-muted-foreground">
                              + 更多（目录共 {totalCatalogCount()} 个）
                            </Text>
                          </View>
                        </If>
                      </View>
                    </If>
                  </View>
                );
              }}
            </Each>
          </View>
        </If>
      </View>

      {/* Unified Level-1 Subscriptions (Ungrouped & Unpinned RSS / Social / Shows / Local Folders + HN) */}
      <View class="gap-[1px] pt-0.5">
        <If when={sipSettings().showSocial !== false && !pinnedSet().has(PIN_HN_KEY)}>
          <HnQuickRow testID="sidebar-hn-entry" />
        </If>

        <Each of={orderedFlatMembers()}>
          {(m) => (
            <SubMemberRow
              member={m()}
              bucket={FLAT_BUCKET}
              currentGroup=""
              paddingLeft={10}
            />
          )}
        </Each>

        <If
          when={
            orderedFlatMembers().length === 0 &&
            orderedFolders().length === 0 &&
            resolvedPinnedItems().length === 0
          }
        >
          <View
            onPress={() => openDiscoverPage()}
            role="button"
            style={{ cursor: "pointer" }}
            class="mx-2 my-1 rounded-md border border-dashed border-border px-2.5 py-1.5 hover:bg-accent"
          >
            <Text class="text-[11px] text-muted-foreground">
              + 添加 RSS、博主、播客或本地文件夹
            </Text>
          </View>
        </If>
      </View>

      {/* Floating Drag Ghost */}
      <If when={activeDrag()}>
        <Overlay
          anchor={{ x: dragCursor().x + 14, y: dragCursor().y - 12 }}
          placement="bottom"
          align="start"
        >
          <View
            style={{ pointerEvents: "none" }}
            class="rounded-lg border border-border bg-card px-2.5 py-1 shadow-md"
          >
            <Text class="text-[11.5px] font-medium text-foreground">{dragGhostText()}</Text>
          </View>
        </Overlay>
      </If>
    </View>
  );
}
