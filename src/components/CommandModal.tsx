/**
 * [INPUT]: depends on nsh primitives (computed, effect, keymap, Scroll, signal, Text, View), Dialog/Input from "nsh/base", sipApi, appStore, bookStore, hackerBooks, discoverSearch, commandCatalog, CommandSearchCanvas, PreviewDrawer, SipArt (SipSpinner), Icons, format utilities, tokens
 * [OUTPUT]: 形态 2 宽屏 Spotlight 搜索浮层与命令面板（按需挂载 + animation="none" 瞬时唤起 + 紧凑态固定 620×520 防首帧高度跳变；空输入/> 为紧凑命令面板且支持 keywords 隐藏词检索；输入关键词平滑展开为 920×680 书店式全站+全网发现搜索画布，支持 ↑/↓/回车 全键盘选择并打开或预览结果，点击金句直达目标金句定位，点击预览在浮层内切入 PreviewDrawer 并可按 Esc 分层返回搜索结果，订阅原地生效不关窗）。exports CommandModal, dismissCommandStep
 * [POS]: SipShell 内的全局搜索。输入变化即作废上一次请求，同词并发提交只查一次。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, computed, effect, keymap, Scroll, signal, Text, View, type ViewRef } from "nsh";
import { Dialog, Input } from "nsh/base";
import { sipApi } from "../api/client";
import {
  commandOpen,
  mediaShows,
  notify,
  openArticleFromCommand,
  openDiscoverBookFromCommand,
  openDiscoverPage,
  openEpisodeFromCommand,
  openHighlightFromCommand,
  openSingleUrlInReader,
  personalFeeds,
  qiaomuSources,
  selectChannel,
  sipSettings,
  subscribeSmart,
  tryPromptSocialLogin,
  updateQiaomuSourceMeta,
} from "../store/appStore";
import { openBookReader } from "../store/bookStore";
import type {
  BrainSearchHit,
  DiscoverPreviewTarget,
  DiscoveryItem,
  HackerBookEntry,
  MediaSearchResult,
  QiaomuSource,
  SocialSearchPerson,
} from "../types";
import { buildLinkDirectSpec, type CommandSearchScope, normDiscoverUrl } from "../utils/discoverSearch";
import { looksLikeLink } from "../utils/format";
import { SIP_ACCENT } from "../utils/tokens";
import { buildCommandCatalog, type CommandAction } from "./commandCatalog";
import { type CommandNavItem, CommandSearchCanvas } from "./CommandSearchCanvas";
import { loadCatalog, matchesBookName, type Catalog } from "./hackerBooks";
import { CommandIcon, Ico, Link2, Search, X } from "./Icons";
import { PreviewDrawer } from "./PreviewDrawer";
import { SipSpinner } from "./SipArt";

let activeCommandStepDismisser: (() => boolean) | null = null;

export function dismissCommandStep(): boolean {
  if (!commandOpen()) return false;
  if (activeCommandStepDismisser) return activeCommandStepDismisser();
  commandOpen.set(false);
  return true;
}

export function CommandModal() {
  const query = signal("");
  const localCatalogQuery = signal("");
  const previewTarget = signal<DiscoverPreviewTarget | null>(null);
  const linkSubscribing = signal(false);
  const wechatDajialaConfigured = signal(false);
  const wechatMpConfigured = signal(false);
  const knowledgeHits = signal<BrainSearchHit[]>([]);
  const knowledgeTotal = signal(0);
  const liveMediaResults = signal<MediaSearchResult[]>([]);
  const curatedMediaResults = signal<MediaSearchResult[]>([]);
  const mediaWarning = signal<string | null>(null);
  const socialResults = signal<SocialSearchPerson[]>([]);
  const rssResults = signal<DiscoveryItem[]>([]);
  const hbCatalog = signal<Catalog | null>(null);
  const searchingLocal = signal(false);
  const searchingSocial = signal(false);
  const searchingMedia = signal(false);
  const searchingRss = signal(false);
  const loadingMoreScope = signal<string | null>(null);
  const deepFetchedKeys = signal<Record<string, boolean>>({});
  const subscribingKey = signal<string | null>(null);
  const selectedCmdIdx = signal(0);
  const cmdNavigated = signal(false);
  const wideNavItems = signal<CommandNavItem[]>([]);
  const wideNavIdx = signal(-1);
  const searchPending = signal(false);
  const cmdItemRefs = new Map<string, ViewRef>();

  const mediaResults = computed<MediaSearchResult[]>(() => {
    const base = liveMediaResults();
    const seenUrls = new Set(base.map((r) => normDiscoverUrl(r.feedUrl)));
    return [
      ...base,
      ...curatedMediaResults().filter((it) => !seenUrls.has(normDiscoverUrl(it.feedUrl))),
    ];
  });
  const searchingDiscover = computed(
    () => searchingSocial() || searchingMedia() || searchingRss()
  );

  let searchSeq = 0;
  let runningQuery = "";
  let searchTimer: ReturnType<typeof setTimeout> | null = null;
  let localQueryTimer: ReturnType<typeof setTimeout> | null = null;
  let socialConfigFetched = false;

  function clearTimer() {
    if (searchTimer) {
      clearTimeout(searchTimer);
      searchTimer = null;
    }
    if (localQueryTimer) {
      clearTimeout(localQueryTimer);
      localQueryTimer = null;
    }
  }

  function clearSearchResults() {
    clearTimer();
    searchSeq++;
    runningQuery = "";
    knowledgeHits.set([]);
    knowledgeTotal.set(0);
    liveMediaResults.set([]);
    curatedMediaResults.set([]);
    mediaWarning.set(null);
    socialResults.set([]);
    rssResults.set([]);
    searchingLocal.set(false);
    searchingSocial.set(false);
    searchingMedia.set(false);
    searchingRss.set(false);
    searchPending.set(false);
    loadingMoreScope.set(null);
    deepFetchedKeys.set({});
  }

  function closeModal() {
    clearSearchResults();
    previewTarget.set(null);
    commandOpen.set(false);
    query.set("");
    localCatalogQuery.set("");
    linkSubscribing.set(false);
    selectedCmdIdx.set(0);
    cmdNavigated.set(false);
    wideNavItems.set([]);
    wideNavIdx.set(-1);
  }

  const dismissStep = () => {
    if (previewTarget()) {
      previewTarget.set(null);
      return true;
    }
    if (linkSubscribing()) return true;
    closeModal();
    return true;
  };

  activeCommandStepDismisser = dismissStep;
  cleanup(() => {
    clearTimer();
    searchSeq++;
    if (activeCommandStepDismisser === dismissStep) activeCommandStepDismisser = null;
  });

  effect(() => {
    if (!commandOpen()) {
      clearSearchResults();
      previewTarget.set(null);
      query.set("");
      localCatalogQuery.set("");
      linkSubscribing.set(false);
      subscribingKey.set(null);
      selectedCmdIdx.set(0);
      cmdNavigated.set(false);
      wideNavItems.set([]);
      wideNavIdx.set(-1);
      return;
    }
    if (!socialConfigFetched) {
      socialConfigFetched = true;
      void sipApi
        .getSocialConfig()
        .then((c) => {
          wechatDajialaConfigured.set(Boolean(c.wechatDajialaConfigured));
          wechatMpConfigured.set(Boolean(c.wechatMpConfigured));
        })
        .catch(() => {
          socialConfigFetched = false;
        });
    }
    if (!hbCatalog()) {
      void loadCatalog()
        .then((cat) => hbCatalog.set(cat))
        .catch(() => {});
    }
  });

  const allCommands = computed<CommandAction[]>(() => buildCommandCatalog());
  const isCommandOnlyMode = computed(() => query().trim().startsWith(">"));
  const isLinkMode = computed(() => {
    const raw = query().trim();
    return Boolean(raw) && !raw.startsWith(">") && looksLikeLink(raw);
  });
  const isWideSearchMode = computed(
    () => Boolean(previewTarget()) || (query().trim() !== "" && !isCommandOnlyMode())
  );

  const ESSENTIAL_COMMAND_IDS = [
    "nav-inbox",
    "nav-recommend",
    "nav-bookshelf",
    "act-activity-center",
    "act-ai-memory",
    "act-manage-subscriptions",
  ];

  const visibleCommands = computed<CommandAction[]>(() => {
    const raw = query().trim();
    const list = allCommands();
    if (!raw) {
      const byId = new Map(list.map((c) => [c.id, c]));
      const picked = ESSENTIAL_COMMAND_IDS.map((id) => byId.get(id)).filter(
        (c): c is CommandAction => Boolean(c)
      );
      return picked.length > 0 ? picked : list.slice(0, 6);
    }
    if (!raw.startsWith(">")) return [];
    const q = raw.slice(1).trim().toLowerCase();
    if (!q) return list.slice(0, 22);
    const matched = list.filter(
      (c) =>
        c.label.toLowerCase().includes(q) ||
        c.group.toLowerCase().includes(q) ||
        (c.keywords ?? "").toLowerCase().includes(q)
    );
    const strong = matched.filter((c) => {
      const lbl = c.label.toLowerCase();
      return lbl === q || lbl.startsWith(q);
    });
    return [...strong, ...matched.filter((c) => !strong.includes(c))].slice(0, 24);
  });

  const qiaomuMatches = computed<QiaomuSource[]>(() => {
    const q = localCatalogQuery().trim().toLowerCase();
    if (!q || isCommandOnlyMode() || isLinkMode()) return [];
    return qiaomuSources()
      .filter((s) => `${s.name} ${s.originalName ?? ""} ${s.divider} ${s.category}`.toLowerCase().includes(q))
      .slice(0, 24);
  });

  const bookMatches = computed<HackerBookEntry[]>(() => {
    const q = localCatalogQuery().trim().toLowerCase();
    if (!q || isCommandOnlyMode() || isLinkMode()) return [];
    const matches: HackerBookEntry[] = [];
    for (const book of hbCatalog()?.entries ?? []) {
      if (!matchesBookName(book, q)) continue;
      matches.push(book);
      if (matches.length === 24) break;
    }
    return matches;
  });

  async function runUnifiedSearch(rawQ: string) {
    const q = rawQ.trim();
    clearTimer();
    if (!q || q.startsWith(">") || looksLikeLink(q)) {
      clearSearchResults();
      return;
    }
    if (runningQuery === q) return;
    runningQuery = q;
    const seq = ++searchSeq;
    const socialOn = sipSettings().showSocial !== false;
    searchPending.set(false);
    searchingLocal.set(true);
    searchingRss.set(true);
    searchingMedia.set(true);
    searchingSocial.set(socialOn);
    mediaWarning.set(null);
    loadingMoreScope.set(null);
    deepFetchedKeys.set({});

    const localPromise = sipApi
      .hybridSearchKnowledge({ query: q, limit: 12 })
      .then((res) => {
        if (seq !== searchSeq) return;
        knowledgeHits.set(res.hits ?? []);
        knowledgeTotal.set(res.total ?? (res.hits ?? []).length);
      })
      .catch(() => {
        if (seq === searchSeq) {
          knowledgeHits.set([]);
          knowledgeTotal.set(0);
        }
      })
      .finally(() => {
        if (seq === searchSeq) searchingLocal.set(false);
      });

    const discoveryPromise = sipApi
      .queryDiscovery("all", q, 30)
      .then((dRes) => {
        if (seq !== searchSeq) return;
        const items = dRes.items ?? [];
        rssResults.set(items.filter((it) => it.kind === "rss"));
        curatedMediaResults.set(
          items
            .filter((it) => it.kind === "media")
            .map((it) => ({
              title: it.name,
              origTitle: it.name,
              author: it.subtitle,
              intro: it.description,
              cover: it.cover ?? null,
              feedUrl: it.url,
              source: it.isVideo ? "youtube" : "podcast",
              isVideo: it.isVideo,
              hasDeep: it.hasDeep,
              curated: true,
              subscribed: false,
            }))
        );
      })
      .catch(() => {
        if (seq === searchSeq) {
          rssResults.set([]);
          curatedMediaResults.set([]);
        }
      })
      .finally(() => {
        if (seq === searchSeq) searchingRss.set(false);
      });

    const socialPromise = socialOn
      ? sipApi
          .searchSocialPeople(q, "all", 36)
          .then((sRes) => {
            if (seq !== searchSeq) return;
            socialResults.set(sRes.results ?? []);
          })
          .catch(() => {
            if (seq === searchSeq) socialResults.set([]);
          })
          .finally(() => {
            if (seq === searchSeq) searchingSocial.set(false);
          })
      : Promise.resolve();

    const mediaPromise = Promise.all([
      sipApi.searchMedia(q).catch(() => ({
        results: [] as MediaSearchResult[],
        warning: "音视频暂时无法加载，请稍后重试",
      })),
      sipApi.bilibiliSearch(q, "channel", 8).catch(() => ({ results: [], signedIn: false })),
      sipApi.youtubeSearch(q, "channel", 8).catch(() => ({ results: [], signedIn: false })),
    ])
      .then(([mRes, biliRes, ytRes]) => {
        if (seq !== searchSeq) return;
        const merged: MediaSearchResult[] = [];
        const seen = new Set<string>();
        const pushRow = (row: MediaSearchResult) => {
          const key = row.feedUrl.trim().toLowerCase().replace(/\/+$/, "");
          if (!key || seen.has(key)) return;
          seen.add(key);
          merged.push(row);
        };
        for (const b of biliRes.results ?? []) {
          pushRow({
            title: b.title,
            origTitle: b.title,
            author: b.author,
            intro: b.intro ?? "",
            cover: b.cover ?? null,
            feedUrl: b.feedUrl,
            genre: "B 站 UP 主",
            episodes: b.episodes ?? null,
            source: "bilibili",
            isVideo: true,
            hasDeep: false,
            curated: false,
            subscribed: b.subscribed,
          });
        }
        for (const y of ytRes.results ?? []) {
          pushRow({
            title: y.title,
            origTitle: y.title,
            author: y.author,
            intro: y.intro ?? "",
            cover: y.cover ?? null,
            feedUrl: y.feedUrl,
            genre: "YouTube 频道",
            episodes: null,
            source: "youtube",
            isVideo: true,
            hasDeep: false,
            curated: false,
            subscribed: y.subscribed,
          });
        }
        for (const r of mRes.results ?? []) {
          pushRow(r);
        }
        liveMediaResults.set(merged);
        mediaWarning.set(merged.length > 0 ? null : (mRes.warning ?? null));
      })
      .finally(() => {
        if (seq === searchSeq) searchingMedia.set(false);
      });

    try {
      await Promise.all([localPromise, discoveryPromise, socialPromise, mediaPromise]);
    } finally {
      if (seq === searchSeq) runningQuery = "";
    }
  }

  async function handleLoadMore(scope: CommandSearchScope, socialPlatform: string) {
    const q = query().trim();
    if (!q) return;
    const key = scope === "social" ? `social:${socialPlatform}` : scope;
    if (loadingMoreScope() || deepFetchedKeys()[key]) return;
    const seq = searchSeq;
    loadingMoreScope.set(key);
    try {
      if (scope === "social") {
        const res = await sipApi.searchSocialPeople(
          q,
          socialPlatform === "all" ? "all" : socialPlatform,
          50
        );
        if (seq !== searchSeq) return;
        const existing = socialResults();
        const seen = new Set(existing.map((p) => normDiscoverUrl(p.inputUrl)));
        const appended = (res.results ?? []).filter(
          (p) => !seen.has(normDiscoverUrl(p.inputUrl))
        );
        if (appended.length > 0) {
          socialResults.set([...existing, ...appended]);
        }
        deepFetchedKeys.set({ ...deepFetchedKeys(), [key]: true });
      } else if (scope === "local") {
        const res = await sipApi.hybridSearchKnowledge({ query: q, limit: 30 });
        if (seq !== searchSeq) return;
        knowledgeHits.set(res.hits ?? []);
        knowledgeTotal.set(res.total ?? (res.hits ?? []).length);
        deepFetchedKeys.set({ ...deepFetchedKeys(), [key]: true });
      } else if (scope === "rss") {
        const res = await sipApi.queryDiscovery("all", q, 60);
        if (seq !== searchSeq) return;
        rssResults.set((res.items ?? []).filter((it) => it.kind === "rss"));
        deepFetchedKeys.set({ ...deepFetchedKeys(), [key]: true });
      }
    } catch {
      // Keep current results intact on transient failure
    } finally {
      if (seq === searchSeq && loadingMoreScope() === key) loadingMoreScope.set(null);
    }
  }

  effect(() => {
    if (!commandOpen()) return;
    const rawQ = query().trim();
    selectedCmdIdx.set(0);
    cmdNavigated.set(false);
    wideNavIdx.set(-1);
    // 在等待新词输入完成前，让旧词的所有响应和键盘目标失效。
    localCatalogQuery.set("");
    clearSearchResults();
    if (!rawQ || rawQ.startsWith(">") || looksLikeLink(rawQ)) return;
    searchPending.set(true);
    localQueryTimer = setTimeout(() => {
      localCatalogQuery.set(rawQ);
    }, 80);
    searchTimer = setTimeout(() => {
      localCatalogQuery.set(rawQ);
      void runUnifiedSearch(rawQ);
    }, 220);
  });

  effect(() => {
    if (!commandOpen() || previewTarget() || isWideSearchMode()) return;
    const list = visibleCommands();
    const cur = list[selectedCmdIdx()];
    if (cur && cmdNavigated()) {
      cmdItemRefs.get(cur.id)?.reveal({ vertical: "nearest", animated: true });
    }
  });

  effect(() => {
    if (!commandOpen() || previewTarget()) return;
    return keymap.bind(
      {
        down: () => {
          if (isWideSearchMode()) {
            const len = wideNavItems().length;
            if (len === 0) return;
            wideNavIdx.update((i) => (i < 0 ? 0 : (i + 1) % len));
            return;
          }
          const len = visibleCommands().length;
          if (len === 0) return;
          cmdNavigated.set(true);
          selectedCmdIdx.update((i) => (i + 1) % len);
        },
        up: () => {
          if (isWideSearchMode()) {
            const len = wideNavItems().length;
            if (len === 0) return;
            wideNavIdx.update((i) => (i <= 0 ? len - 1 : i - 1));
            return;
          }
          const len = visibleCommands().length;
          if (len === 0) return;
          cmdNavigated.set(true);
          selectedCmdIdx.update((i) => (i - 1 + len) % len);
        },
      },
      { when: "always", repeat: true }
    );
  });

  effect(() => {
    if (!commandOpen() || previewTarget()) return;
    return keymap.bind(
      "enter",
      () => {
        handleSubmit();
      },
      { when: "notEditing" }
    );
  });

  function runCommand(cmd: CommandAction) {
    closeModal();
    cmd.run();
  }

  function handleSubmit() {
    if (!isWideSearchMode()) {
      const list = visibleCommands();
      const target = list[selectedCmdIdx()] ?? list[0];
      if (target) runCommand(target);
      return;
    }
    if (isLinkMode()) {
      const idx = wideNavIdx();
      const navList = wideNavItems();
      if (idx >= 0 && navList[idx]) {
        navList[idx]!.run();
        return;
      }
      const raw = query().trim();
      const spec = buildLinkDirectSpec(raw, sipSettings().showSocial !== false);
      if (spec.isSinglePost) {
        closeModal();
        void openSingleUrlInReader(raw);
      } else {
        previewTarget.set(spec.previewTarget);
      }
      return;
    }
    const navList = wideNavItems();
    const idx = wideNavIdx();
    if (idx >= 0 && navList[idx]) {
      navList[idx]!.run();
      return;
    }
    localCatalogQuery.set(query().trim());
    void runUnifiedSearch(query());
  }

  function handleOpenLocalHit(h: BrainSearchHit) {
    const qSnap = query().trim();
    closeModal();
    if (h.kind === "book") {
      void openBookReader(h.id);
    } else if (h.kind === "highlight") {
      void openHighlightFromCommand(h.id, qSnap);
    } else if (h.kind === "episode") {
      void openEpisodeFromCommand(h.id);
    } else {
      void openArticleFromCommand(h.id, h.sourceKind);
    }
  }

  async function handleSubscribeSource(
    opts: {
      key: string;
      kind: "media" | "rss" | "social" | "qiaomu";
      url: string;
      label: string;
      group?: string;
      qiaomuSourceId?: string;
    },
    retried = false
  ) {
    if (subscribingKey()) return;
    subscribingKey.set(opts.key);
    try {
      if (opts.kind === "qiaomu" && opts.qiaomuSourceId) {
        await updateQiaomuSourceMeta(opts.qiaomuSourceId, { subscribed: true });
      } else if (opts.kind !== "qiaomu" && opts.url) {
        await subscribeSmart(opts.url, opts.kind, opts.group, false);
      }
    } catch (e) {
      const handled = await tryPromptSocialLogin(e, {
        url: opts.url,
        label: opts.label,
        retried,
        onRetry: () => handleSubscribeSource(opts, true),
      });
      if (handled) {
        closeModal();
        return;
      }
      notify(`订阅「${opts.label}」失败：${String(e)}`, "error");
    } finally {
      subscribingKey.set(null);
    }
  }

  function handleOpenSubscribedChannel(opts: {
    kind: "media" | "rss" | "social" | "qiaomu";
    url: string;
    qiaomuSourceId?: string;
    title: string;
  }) {
    closeModal();
    if (opts.kind === "qiaomu" && opts.qiaomuSourceId) {
      void selectChannel({ mode: "qiaomu", sourceId: opts.qiaomuSourceId, label: opts.title });
      return;
    }
    const k = normDiscoverUrl(opts.url);
    if (opts.kind === "media") {
      const show = mediaShows().find(
        (s) => normDiscoverUrl(s.feedUrl) === k || (s.link ? normDiscoverUrl(s.link) === k : false)
      );
      if (show) void selectChannel({ mode: "media", showId: show.id, label: show.title });
      return;
    }
    const feed = personalFeeds().find((f) => normDiscoverUrl(f.url) === k);
    if (feed) {
      void selectChannel({
        mode: feed.feedKind === "social" ? "social" : "personal",
        feedId: feed.id,
        label: feed.title,
      });
    }
  }

  async function handleLinkSubscribe(
    normalizedUrl: string,
    kind: "media" | "rss" | "social",
    retried = false
  ) {
    if (linkSubscribing() && !retried) return;
    linkSubscribing.set(true);
    try {
      await subscribeSmart(normalizedUrl, kind, undefined, true);
      closeModal();
    } catch (e) {
      const handled = await tryPromptSocialLogin(e, {
        url: normalizedUrl,
        label: normalizedUrl,
        retried,
        onRetry: () => handleLinkSubscribe(normalizedUrl, kind, true),
      });
      if (handled) {
        closeModal();
        return;
      }
      notify(`订阅失败：${String(e)}`, "error");
    } finally {
      linkSubscribing.set(false);
    }
  }

  return (
    <If when={commandOpen()}>
      <Dialog
        open={true}
        closeOnBackdropPress={false}
        closeOnEscape={false}
        onOpenChange={(e) => {
          if (!e.open) closeModal();
        }}
        animation="none"
        backdropStyle={{ backgroundColor: "rgba(20, 19, 17, 0.36)" }}
        class="flex-1 items-center pt-12 px-4 relative"
      >
        <View
          testID="command-backdrop"
          onPress={() => {
            if (!linkSubscribing()) closeModal();
          }}
          focusable={false}
          class="absolute inset-0"
        />
        <View
          onPress={() => {}}
          focusable={false}
          class="rounded-2xl bg-card border border-border overflow-hidden flex-col shadow-2xl"
          style={
            isWideSearchMode()
              ? { width: 920, maxWidth: "94%", height: 680, maxHeight: "86%" }
              : { width: 620, maxWidth: "92%", height: 520, maxHeight: "82%" }
          }
        >
        <View
          class="flex-1 flex-col min-h-0"
          style={{ display: previewTarget() ? "none" : "flex" }}
        >
              {/* Top Search Input Row */}
              <View class="flex-row items-center gap-2.5 px-4 py-3 border-b border-border">
                <Ico
                  icon={isLinkMode() ? Link2 : Search}
                  size={16}
                  class={isLinkMode() ? SIP_ACCENT.icon : "text-muted-foreground"}
                />
                <Input
                  testID="command-input"
                  value={query()}
                  autoFocus
                  placeholder="搜内容、粘贴链接，或 > 搜命令"
                  onChange={(e) => query.set(e.value)}
                  onSubmit={handleSubmit}
                  class="flex-1 text-[14px] text-foreground"
                />
                <If when={searchPending() || searchingLocal() || searchingDiscover()}>
                  <SipSpinner size={13} color={SIP_ACCENT.mark} />
                </If>
                <If when={isWideSearchMode() && !isLinkMode()}>
                  <View
                    testID="command-submit-btn"
                    accessibilityLabel="执行搜索"
                    onPress={() => {
                      localCatalogQuery.set(query().trim());
                      void runUnifiedSearch(query());
                    }}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class="rounded-lg bg-primary px-3 py-1 hover:opacity-90 active:opacity-80"
                  >
                    <Text class="text-[12px] font-medium text-primary-foreground">搜索</Text>
                  </View>
                </If>
                <View
                  testID="command-clear-btn"
                  accessibilityLabel={query().trim() !== "" ? "清空搜索词" : "关闭命令面板"}
                  onPress={() => {
                    if (query().trim() !== "") {
                      query.set("");
                    } else {
                      closeModal();
                    }
                  }}
                  role="button"
                  style={{ cursor: "pointer" }}
                  class="p-1 rounded hover:bg-accent active:opacity-75"
                >
                  <Ico icon={X} size={14} class="text-muted-foreground" />
                </View>
              </View>

              {/* Body: Wide Discover-style Canvas OR Compact Command List */}
              <If
                when={isWideSearchMode()}
                else={
                  <Scroll class="flex-1" contentClass="p-2.5 gap-0.5">
                    <If when={isCommandOnlyMode()}>
                      <Text class="px-2.5 pt-1 pb-1 text-[11px] font-medium text-muted-foreground">
                        命令面板
                      </Text>
                    </If>
                    <If
                      when={visibleCommands().length > 0}
                      else={
                        <View class="py-10 items-center">
                          <Text class="text-[13px] text-muted-foreground">没有匹配的命令</Text>
                        </View>
                      }
                    >
                      <Each of={visibleCommands()} key={(c) => c.id}>
                        {(cmd, idx) => {
                          const isSel = () =>
                            idx() === selectedCmdIdx() && (isCommandOnlyMode() || cmdNavigated());
                          return (
                            <View
                              testID={cmd().id}
                              ref={(r) => cmdItemRefs.set(cmd().id, r)}
                              onPress={() => runCommand(cmd())}
                              role="button"
                              style={{ cursor: "pointer" }}
                              class={
                                isSel()
                                  ? "flex-row items-center justify-between gap-2.5 rounded-xl px-3 py-2 border border-sip-dot/40 bg-sip-dot/10"
                                  : "flex-row items-center justify-between gap-2.5 rounded-xl px-3 py-2 border border-transparent hover:bg-accent active:bg-muted"
                              }
                            >
                              <View class="flex-row items-center gap-2.5 flex-1 min-w-0 overflow-hidden">
                                <Ico
                                  icon={cmd().icon}
                                  size={14}
                                  class={isSel() ? "text-sip-accent" : "text-muted-foreground"}
                                />
                                <Text class="line-clamp-1 text-[13px] text-foreground flex-1">
                                  {cmd().label}
                                </Text>
                              </View>
                              <View class="flex-row items-center gap-2" style={{ flexShrink: 0 }}>
                                <Text class="text-[11px] text-muted-foreground">{cmd().group}</Text>
                                <If when={Boolean(cmd().shortcut)}>
                                  <View class="rounded border border-border bg-secondary px-1.5 py-0.5">
                                    <Text class="text-[10px] font-mono text-muted-foreground">
                                      {cmd().shortcut}
                                    </Text>
                                  </View>
                                </If>
                              </View>
                            </View>
                          );
                        }}
                      </Each>
                    </If>
                  </Scroll>
                }
              >
                <CommandSearchCanvas
                  query={() => query()}
                  isLinkMode={() => isLinkMode()}
                  searchingLocal={() => searchingLocal() || searchPending()}
                  searchingDiscover={() => searchingDiscover()}
                  searchingSocial={() => searchingSocial()}
                  searchingMedia={() => searchingMedia()}
                  searchingRss={() => searchingRss()}
                  loadingMoreScope={() => loadingMoreScope()}
                  deepFetchedKeys={() => deepFetchedKeys()}
                  knowledgeHits={() => knowledgeHits()}
                  knowledgeTotal={() => knowledgeTotal()}
                  mediaResults={() => mediaResults()}
                  mediaWarning={() => mediaWarning()}
                  socialResults={() => socialResults()}
                  rssResults={() => rssResults()}
                  qiaomuMatches={() => qiaomuMatches()}
                  bookMatches={() => bookMatches()}
                  subscribingKey={() => subscribingKey()}
                  linkSubscribing={() => linkSubscribing()}
                  wechatDajialaConfigured={() => wechatDajialaConfigured()}
                  wechatMpConfigured={() => wechatMpConfigured()}
                  selectedKey={() => {
                    const idx = wideNavIdx();
                    return idx >= 0 ? (wideNavItems()[idx]?.key ?? null) : null;
                  }}
                  onNavItemsChange={(items) => {
                    const prevIdx = wideNavIdx();
                    const prevKey = prevIdx >= 0 ? wideNavItems()[prevIdx]?.key : null;
                    wideNavItems.set(items);
                    if (prevIdx < 0) return;
                    if (prevKey) {
                      const kept = items.findIndex((it) => it.key === prevKey);
                      if (kept >= 0) {
                        if (kept !== prevIdx) wideNavIdx.set(kept);
                        return;
                      }
                    }
                    wideNavIdx.set(items.length > 0 ? 0 : -1);
                  }}
                  onOpenLocalHit={handleOpenLocalHit}
                  onPreviewTarget={(target) => previewTarget.set(target)}
                  onSubscribeSource={(opts) => void handleSubscribeSource(opts)}
                  onOpenSubscribedChannel={handleOpenSubscribedChannel}
                  onLoadMore={(scope, pf) => void handleLoadMore(scope, pf)}
                  onOpenBookDiscover={(bq) => {
                    closeModal();
                    openDiscoverBookFromCommand(bq);
                  }}
                  onOpenFullDiscover={(q) => {
                    closeModal();
                    openDiscoverPage(undefined, undefined, q);
                  }}
                  onLinkSingleRead={(raw) => {
                    closeModal();
                    void openSingleUrlInReader(raw);
                  }}
                  onLinkSubscribe={(url, kind) => void handleLinkSubscribe(url, kind)}
                />
              </If>

              {/* Footer Shortcut Legend */}
              <View class="flex-row items-center justify-between px-4 py-2 border-t border-border bg-muted">
                <View class="flex-row items-center gap-1.5">
                  <Ico icon={CommandIcon} size={11} class="text-muted-foreground" />
                  <Text class="text-[11px] text-muted-foreground">
                    {isWideSearchMode()
                      ? "↑↓ 选择 · ↵ 打开 · > 搜命令"
                      : "↑↓ 选择 · ↵ 执行 · 输入关键词即搜"}
                  </Text>
                </View>
                <Text class="text-[11px] text-muted-foreground">ESC 关闭</Text>
              </View>
        </View>
        <If when={previewTarget()}>
          {(t) => (
            <PreviewDrawer
              target={t}
              backLabel="返回搜索结果"
              embedded
              onBack={() => previewTarget.set(null)}
              onOpenContent={closeModal}
            />
          )}
        </If>
        </View>
      </Dialog>
    </If>
  );
}
