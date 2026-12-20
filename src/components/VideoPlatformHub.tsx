/**
 * [INPUT]: depends on nsh primitives (effect, Image, signal, Text, View, ScrollView), nsh/base (Input), sipApi, appStore (notify, refreshMediaLibrary, openEpisode), YouTubeLoginDialog, BilibiliLoginDialog, SipButton, SipDialog, Icons, and formatDuration
 * [OUTPUT]: exports VideoPlatformHub providing YouTube & Bilibili login status, one-click subscription/following import modal, and dedicated channel/uploader + single-video search directly connected to MediaWorkspace
 * [POS]: Mounted at the top of DiscoverView's Media tab so YouTube and Bilibili have first-class login, import, and search parity with X and Jike
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { effect, Image, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { sipApi } from "../api/client";
import { mediaShows, notify } from "../store/appStore";
import { formatDuration } from "../utils/format";
import { bilibiliAuth, openBilibiliLogin, refreshBilibiliAuthStatus } from "./BilibiliLoginDialog";
import { Check, Clapperboard, Download, Ico, Plus, Search, Tv } from "./Icons";
import { PlatformIcon } from "./PlatformIcon";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";
import { openTedLogin, refreshTedAuthStatus, tedAuth } from "./TedLoginDialog";
import { windowsYouTube, openWindowsChannels, openYouTubeLogin, refreshYouTubeAuthStatus, youtubeSignedIn } from "./YouTubeLoginDialog";

type VideoPlatform = "youtube" | "bilibili" | "ted";
type SearchMode = "channel" | "video";

const TED_BROWSE_TOPICS = [
  { id: "newest", label: "最新" },
  { id: "ai", label: "AI" },
  { id: "technology", label: "科技" },
  { id: "design", label: "设计" },
  { id: "psychology", label: "心理" },
  { id: "science", label: "科学" },
  { id: "business", label: "商业" },
] as const;

interface PlatformSearchItem {
  kind: "channel" | "video";
  id?: string;
  videoId?: string;
  title: string;
  author: string;
  authorUrl?: string | null;
  intro?: string;
  cover?: string | null;
  feedUrl: string;
  duration?: number | null;
  viewsText?: string;
  publishedText?: string;
  views?: number | null;
  source: VideoPlatform;
  subscribed: boolean;
}

interface ImportAccountItem {
  id: string;
  title: string;
  author: string;
  authorUrl?: string | null;
  intro?: string;
  cover?: string | null;
  feedUrl: string;
  source: VideoPlatform;
  subscribed: boolean;
}

function formatViews(v?: number | null): string {
  if (!v || v <= 0) return "";
  if (v >= 10_000) return `${(v / 10_000).toFixed(1)}万播放`;
  return `${v} 播放`;
}

export function VideoPlatformHub(props: {
  onPreviewChannel: (url: string, title: string, source: VideoPlatform) => void;
  preferredPlatform?: () => VideoPlatform | null;
  importTrigger?: () => { platform: VideoPlatform; seq: number } | null;
}) {
  const platform = signal<VideoPlatform>(props.preferredPlatform?.() ?? "bilibili");
  const mode = signal<SearchMode>("channel");
  const tedTopic = signal<string>("newest");
  const query = signal("");
  const searching = signal(false);
  const searchError = signal<string | null>(null);
  const results = signal<PlatformSearchItem[]>([]);
  const busyUrl = signal<string | null>(null);
  const subscribedUrls = signal<Set<string>>(new Set());

  // Import modal state
  const importOpen = signal(false);
  const importLoading = signal(false);
  const importError = signal<string | null>(null);
  const importItems = signal<ImportAccountItem[]>([]);
  const importFilter = signal("");
  const importSelected = signal<Set<string>>(new Set());
  const importBusy = signal(false);
  const importProgress = signal("");
  const importPage = signal(1);
  const importHasMore = signal(false);
  const importTotal = signal(0);

  // Hydrate auth states on mount
  effect(() => {
    if (youtubeSignedIn() === null) void refreshYouTubeAuthStatus();
    if (bilibiliAuth() === null) void refreshBilibiliAuthStatus();
    if (tedAuth() === null) void refreshTedAuthStatus();
  });

  // React to external platform focus requests from DiscoverView (e.g. clicking TED in ConnectedPlatformsStrip)
  let lastImportSeq = 0;
  effect(() => {
    const pref = props.preferredPlatform?.();
    if (pref && pref !== platform()) {
      platform.set(pref);
      if (pref === "ted") {
        mode.set("video");
        if (!query().trim()) {
          void loadTedBrowse(tedTopic());
        }
      }
    }
  });
  effect(() => {
    const trig = props.importTrigger?.();
    if (trig && trig.seq !== lastImportSeq) {
      lastImportSeq = trig.seq;
      void openImportModal(trig.platform);
    }
  });

  const isSignedIn = () =>
    platform() === "youtube"
      ? Boolean(youtubeSignedIn())
      : platform() === "ted"
        ? Boolean(tedAuth()?.signedIn)
        : Boolean(bilibiliAuth()?.signedIn);

  async function loadTedBrowse(topicId: string) {
    tedTopic.set(topicId);
    searching.set(true);
    searchError.set(null);
    try {
      const res = await sipApi.tedBrowse(topicId, 12);
      results.set(res.results as PlatformSearchItem[]);
    } catch (e) {
      searchError.set(String(e));
      results.set([]);
    } finally {
      searching.set(false);
    }
  }

  async function runSearch() {
    const q = query().trim();
    if (!q) {
      if (platform() === "ted") {
        await loadTedBrowse(tedTopic());
        return;
      }
      results.set([]);
      searchError.set(null);
      return;
    }
    searching.set(true);
    searchError.set(null);
    try {
      if (platform() === "youtube") {
        const res = await sipApi.youtubeSearch(q, mode(), 16);
        results.set(res.results as PlatformSearchItem[]);
      } else if (platform() === "ted") {
        const res = await sipApi.tedSearch(q, 12);
        results.set(res.results as PlatformSearchItem[]);
      } else {
        const res = await sipApi.bilibiliSearch(q, mode(), 16);
        results.set(res.results as PlatformSearchItem[]);
      }
    } catch (e) {
      searchError.set(String(e));
      results.set([]);
    } finally {
      searching.set(false);
    }
  }

  async function handleSubscribeUrl(url: string, label: string) {
    if (busyUrl() === url) return;
    busyUrl.set(url);
    try {
      const res = await sipApi.subscribeMedia(url);
      if (res.shows) mediaShows.set(res.shows);
      subscribedUrls.update((prev) => {
        const next = new Set(prev);
        next.add(url);
        return next;
      });
      notify(`已订阅「${label}」`);
    } catch (e) {
      notify(`订阅失败：${String(e)}`, "error");
    } finally {
      busyUrl.set(null);
    }
  }

  async function handleSubscribeChannel(item: PlatformSearchItem) {
    await handleSubscribeUrl(item.feedUrl, item.title);
  }

  async function openImportModal(targetPlatform: VideoPlatform, channels?: ImportAccountItem[]) {
    if (windowsYouTube && targetPlatform === "youtube" && !channels) {
      openWindowsChannels(items => void openImportModal("youtube", items));
      return;
    }
    platform.set(targetPlatform);
    const authed =
      targetPlatform === "youtube"
        ? Boolean(youtubeSignedIn())
        : targetPlatform === "ted"
          ? Boolean(tedAuth()?.signedIn)
          : Boolean(bilibiliAuth()?.signedIn);
    if (!authed) {
      if (targetPlatform === "youtube") {
        openYouTubeLogin(() => void openImportModal("youtube"));
      } else if (targetPlatform === "ted") {
        openTedLogin(() => void openImportModal("ted"));
      } else {
        openBilibiliLogin(() => void openImportModal("bilibili"));
      }
      return;
    }
    importOpen.set(true);
    importFilter.set("");
    importError.set(null);
    importItems.set([]);
    importSelected.set(new Set());
    importPage.set(1);
    importHasMore.set(false);
    importTotal.set(0);
    if (channels) {
      importItems.set(channels);
      importTotal.set(channels.length);
      return;
    }
    await loadImportPage(targetPlatform, 1, false);
  }

  async function loadImportPage(targetPlatform: VideoPlatform, page: number, append: boolean) {
    importLoading.set(true);
    importError.set(null);
    try {
      if (targetPlatform === "youtube") {
        const res = await sipApi.youtubeSubscriptions();
        importItems.set(res.items as ImportAccountItem[]);
        importTotal.set(res.total);
        importHasMore.set(false);
      } else if (targetPlatform === "ted") {
        const res = await sipApi.tedMyList();
        importItems.set(res.items as ImportAccountItem[]);
        importTotal.set(res.total);
        importHasMore.set(false);
      } else {
        const res = await sipApi.bilibiliFollowings(page, 50);
        importItems.update((prev) =>
          append ? [...prev, ...(res.items as ImportAccountItem[])] : (res.items as ImportAccountItem[])
        );
        importPage.set(res.page);
        importHasMore.set(res.hasMore);
        importTotal.set(res.total);
      }
    } catch (e) {
      importError.set(String(e));
    } finally {
      importLoading.set(false);
    }
  }

  function toggleImportSelect(feedUrl: string) {
    importSelected.update((prev) => {
      const next = new Set(prev);
      if (next.has(feedUrl)) next.delete(feedUrl);
      else next.add(feedUrl);
      return next;
    });
  }

  const filteredImportItems = () => {
    const q = importFilter().trim().toLowerCase();
    if (!q) return importItems();
    return importItems().filter(
      (it) =>
        it.title.toLowerCase().includes(q) ||
        (it.intro ?? "").toLowerCase().includes(q) ||
        it.author.toLowerCase().includes(q)
    );
  };

  function selectAllUnsubscribed() {
    const next = new Set(importSelected());
    for (const it of filteredImportItems()) {
      if (!it.subscribed && !subscribedUrls().has(it.feedUrl)) {
        next.add(it.feedUrl);
      }
    }
    importSelected.set(next);
  }

  async function handleBatchImport() {
    const urls = Array.from(importSelected());
    if (urls.length === 0 || importBusy()) return;
    importBusy.set(true);
    let okCount = 0;
    let failCount = 0;
    for (let i = 0; i < urls.length; i++) {
      const url = urls[i];
      importProgress.set(`正在导入 ${i + 1}/${urls.length}…`);
      try {
        const res = await sipApi.subscribeMedia(url);
        if (res.shows) mediaShows.set(res.shows);
        okCount++;
        subscribedUrls.update((prev) => {
          const next = new Set(prev);
          next.add(url);
          return next;
        });
      } catch {
        failCount++;
      }
    }
    importProgress.set("");
    importBusy.set(false);
    importSelected.set(new Set());
    notify(
      failCount > 0
        ? `已导入 ${okCount} 个订阅，${failCount} 个未能拉取（可能无公开投稿）`
        : `已成功导入 ${okCount} 个订阅`
    );
    if (okCount > 0 && failCount === 0) {
      importOpen.set(false);
    }
  }

  return (
    <View testID="video-platform-hub" class="rounded-2xl border border-border bg-sidebar p-3 flex-col gap-2.5">
      {/* Compact Header Row: platform switch + login / import actions */}
      <View class="flex-row flex-wrap items-center justify-between gap-2">
        <View class="flex-row items-center rounded-xl bg-muted p-0.5">
          <View
            testID="video-hub-tab-bilibili"
            role="button"
            style={{ cursor: "pointer" }}
            onPress={() => {
              platform.set("bilibili");
              results.set([]);
              searchError.set(null);
            }}
            class={
              platform() === "bilibili"
                ? "flex-row items-center gap-1.5 rounded-lg bg-card border border-border/60 px-2.5 py-1"
                : "flex-row items-center gap-1.5 rounded-lg px-2.5 py-1 hover:bg-accent active:opacity-75"
            }
          >
            <Ico
              icon={Tv}
              size={12.5}
              class={platform() === "bilibili" ? "text-[#FB7299]" : "text-muted-foreground"}
            />
            <Text
              class={
                platform() === "bilibili"
                  ? "text-[12px] font-semibold text-foreground"
                  : "text-[12px] text-muted-foreground"
              }
            >
              B 站
            </Text>
            <If when={Boolean(bilibiliAuth()?.signedIn)}>
              <View class="w-1.5 h-1.5 rounded-full bg-emerald-500" />
            </If>
          </View>

          <View
            testID="video-hub-tab-youtube"
            role="button"
            style={{ cursor: "pointer" }}
            onPress={() => {
              platform.set("youtube");
              results.set([]);
              searchError.set(null);
            }}
            class={
              platform() === "youtube"
                ? "flex-row items-center gap-1.5 rounded-lg bg-card border border-border/60 px-2.5 py-1"
                : "flex-row items-center gap-1.5 rounded-lg px-2.5 py-1 hover:bg-accent active:opacity-75"
            }
          >
            <Ico
              icon={Clapperboard}
              size={12.5}
              class={platform() === "youtube" ? "text-[#DC2626] dark:text-[#F87171]" : "text-muted-foreground"}
            />
            <Text
              class={
                platform() === "youtube"
                  ? "text-[12px] font-semibold text-foreground"
                  : "text-[12px] text-muted-foreground"
              }
            >
              YouTube
            </Text>
            <If when={Boolean(youtubeSignedIn())}>
              <View class="w-1.5 h-1.5 rounded-full bg-emerald-500" />
            </If>
          </View>

          <View
            testID="video-hub-tab-ted"
            role="button"
            style={{ cursor: "pointer" }}
            onPress={() => {
              platform.set("ted");
              mode.set("video");
              results.set([]);
              searchError.set(null);
              if (!query().trim()) {
                void loadTedBrowse(tedTopic());
              }
            }}
            class={
              platform() === "ted"
                ? "flex-row items-center gap-1.5 rounded-lg bg-card border border-border/60 px-2.5 py-1"
                : "flex-row items-center gap-1.5 rounded-lg px-2.5 py-1 hover:bg-accent active:opacity-75"
            }
          >
            <PlatformIcon platform="ted" size={12.5} variant="badge" />
            <Text
              class={
                platform() === "ted"
                  ? "text-[12px] font-semibold text-foreground"
                  : "text-[12px] text-muted-foreground"
              }
            >
              TED
            </Text>
            <If when={Boolean(tedAuth()?.signedIn)}>
              <View class="w-1.5 h-1.5 rounded-full bg-emerald-500" />
            </If>
          </View>
        </View>

        <View class="flex-row items-center gap-2">
          <If
            when={isSignedIn()}
            else={
              <SipButton
                testID="video-hub-login-btn"
                size="xs"
                variant="secondary"
                icon={Plus}
                label={
                  platform() === "youtube"
                    ? "登录 YouTube"
                    : platform() === "ted"
                      ? "登录 TED"
                      : "登录 B 站"
                }
                onPress={() => {
                  if (platform() === "youtube") openYouTubeLogin();
                  else if (platform() === "ted") openTedLogin();
                  else openBilibiliLogin();
                }}
              />
            }
          >
            <View class="rounded-full bg-emerald-500/12 px-2.5 py-0.5">
              <Text class="text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                {platform() === "bilibili" && bilibiliAuth()?.uname
                  ? `已登录 · ${bilibiliAuth()?.uname}`
                  : "已登录"}
              </Text>
            </View>
          </If>

          <SipButton
            testID="video-hub-import-btn"
            size="xs"
            variant="secondary"
            icon={Download}
            label={
              platform() === "youtube"
                ? "导入我的订阅"
                : platform() === "ted"
                  ? "导入我的片单"
                  : "导入我的关注"
            }
            onPress={() => void openImportModal(platform())}
          />
        </View>
      </View>

      {/* TED Topic Chips */}
      <If when={platform() === "ted"}>
        <View class="flex-row flex-wrap items-center gap-1.5">
          <Each of={[...TED_BROWSE_TOPICS]}>
            {(tp) => {
              const active = () => tedTopic() === tp().id && !query().trim();
              return (
                <View
                  testID={`ted-topic-${tp().id}`}
                  role="button"
                  style={{ cursor: "pointer" }}
                  onPress={() => {
                    query.set("");
                    void loadTedBrowse(tp().id);
                  }}
                  class={
                    active()
                      ? "rounded-full bg-primary/12 border border-primary/40 px-2.5 py-0.5"
                      : "rounded-full bg-muted border border-transparent px-2.5 py-0.5 hover:bg-accent active:opacity-75"
                  }
                >
                  <Text
                    class={
                      active()
                        ? "text-[11.5px] font-medium text-primary"
                        : "text-[11.5px] text-muted-foreground"
                    }
                  >
                    {tp().label}
                  </Text>
                </View>
              );
            }}
          </Each>
        </View>
      </If>

      {/* Compact Search Bar + Mode Toggle */}
      <View class="flex-row items-center gap-2">
        <If when={platform() !== "ted"}>
          <View class="flex-row items-center rounded-xl bg-muted p-0.5" style={{ flexShrink: 0 }}>
          <View
            role="button"
            style={{ cursor: "pointer" }}
            onPress={() => {
              mode.set("channel");
              if (query().trim()) void runSearch();
            }}
            class={
              mode() === "channel"
                ? "rounded-lg bg-card border border-border/60 px-2.5 py-1"
                : "rounded-lg px-2.5 py-1 hover:bg-accent active:opacity-75"
            }
          >
            <Text
              class={
                mode() === "channel"
                  ? "text-[11.5px] font-medium text-foreground"
                  : "text-[11.5px] text-muted-foreground"
              }
            >
              {platform() === "youtube" ? "搜频道" : "搜 UP 主"}
            </Text>
          </View>
          <View
            role="button"
            style={{ cursor: "pointer" }}
            onPress={() => {
              mode.set("video");
              if (query().trim()) void runSearch();
            }}
            class={
              mode() === "video"
                ? "rounded-lg bg-card border border-border/60 px-2.5 py-1"
                : "rounded-lg px-2.5 py-1 hover:bg-accent active:opacity-75"
            }
          >
            <Text
              class={
                mode() === "video"
                  ? "text-[11.5px] font-medium text-foreground"
                  : "text-[11.5px] text-muted-foreground"
              }
            >
              搜视频
            </Text>
          </View>
        </View>
        </If>

        <View class="flex-1 flex-row items-center gap-2 rounded-xl border border-border bg-card px-3 py-1.5">
          <Ico icon={Search} size={13} class="text-muted-foreground" />
          <Input
            testID="video-hub-search-input"
            value={query()}
            placeholder={
              platform() === "youtube"
                ? mode() === "channel"
                  ? "搜 YouTube 频道（如 Lex Fridman）"
                  : "搜 YouTube 视频…"
                : platform() === "ted"
                  ? "搜 TED 演讲关键词…"
                  : mode() === "channel"
                    ? "搜 B 站 UP 主（如影视飓风）"
                    : "搜 B 站视频…"
            }
            onChange={(e) => query.set(e.value)}
            onSubmit={() => void runSearch()}
            class="flex-1 text-[12.5px] text-foreground"
          />
        </View>

        <SipButton
          testID="video-hub-search-btn"
          size="sm"
          variant="primary"
          label="搜索"
          loadingLabel="搜索中…"
          loading={searching}
          onPress={() => void runSearch()}
        />
      </View>

      <If when={searchError()}>
        {(err) => (
          <View class="rounded-xl bg-[#FEF2F2] dark:bg-[#2A1515] px-3 py-2 flex-row items-center justify-between gap-2">
            <Text class="flex-1 text-[12px] text-[#B91C1C] dark:text-[#FCA5A5]">{err()}</Text>
            <If when={!isSignedIn()}>
              <SipButton
                size="xs"
                variant="secondary"
                label={
                  platform() === "youtube"
                    ? "去登录 YouTube"
                    : platform() === "ted"
                      ? "去登录 TED"
                      : "去登录 B 站"
                }
                onPress={() => {
                  if (platform() === "youtube") openYouTubeLogin(() => void runSearch());
                  else if (platform() === "ted") openTedLogin(() => void runSearch());
                  else openBilibiliLogin(() => void runSearch());
                }}
              />
            </If>
          </View>
        )}
      </If>

      {/* Search results */}
      <If when={results().length > 0}>
        <View class="flex-col gap-2 pt-1">
          <Each of={results()}>
            {(item) => {
              const isSub = () => item().subscribed || subscribedUrls().has(item().feedUrl);
              const isBusy = () => busyUrl() === item().feedUrl;
              const durLabel = () =>
                item().duration && item().duration! > 0 ? formatDuration(item().duration!) : "";
              const subMeta = () => {
                if (item().kind === "video") {
                  const parts = [
                    item().author,
                    durLabel(),
                    item().viewsText || formatViews(item().views),
                    item().publishedText || "",
                  ].filter(Boolean);
                  return parts.join(" · ");
                }
                return item().author;
              };
              return (
                <View class="rounded-xl border border-border/80 bg-background/60 px-3 py-2.5 flex-row items-center gap-3 hover:bg-muted/40">
                  <View
                    role="button"
                    style={{ cursor: "pointer" }}
                    onPress={() =>
                      props.onPreviewChannel(item().feedUrl, item().title, item().source)
                    }
                    class="flex-1 min-w-0 flex-row items-center gap-3 active:opacity-80"
                  >
                    <If
                      when={Boolean(item().cover)}
                      else={
                        <View
                          class={
                            item().kind === "video"
                              ? "w-20 h-12 rounded-lg bg-muted items-center justify-center shrink-0"
                              : "w-10 h-10 rounded-full bg-muted items-center justify-center shrink-0"
                          }
                        >
                          <Ico icon={item().source === "bilibili" ? Tv : Clapperboard} size={15} class="text-muted-foreground" />
                        </View>
                      }
                    >
                      <Image
                        src={item().cover!}
                        class={
                          item().kind === "video"
                            ? "w-20 h-12 rounded-lg bg-muted shrink-0 object-cover"
                            : "w-10 h-10 rounded-full bg-muted shrink-0 object-cover"
                        }
                      />
                    </If>

                    <View class="flex-1 min-w-0 gap-0.5">
                      <Text class="text-[13px] font-medium text-foreground truncate">
                        {item().title}
                      </Text>
                      <Text class="text-[11.5px] text-muted-foreground truncate">
                        {subMeta()}
                      </Text>
                      <If when={Boolean(item().intro)}>
                        <Text class="text-[11.5px] text-muted-foreground/85 truncate">
                          {item().intro}
                        </Text>
                      </If>
                    </View>
                  </View>

                  <View class="flex-row items-center gap-1.5 shrink-0">
                    <If
                      when={item().kind === "video"}
                      else={
                        <>
                          <SipButton
                            size="xs"
                            variant="secondary"
                            label="预览"
                            onPress={() =>
                              props.onPreviewChannel(item().feedUrl, item().title, item().source)
                            }
                          />
                          <SipButton
                            size="xs"
                            variant={isSub() ? "secondary" : "primary"}
                            icon={isSub() ? Check : Plus}
                            label={isSub() ? "已订阅" : "订阅"}
                            loadingLabel="订阅中…"
                            loading={isBusy}
                            disabled={isSub}
                            onPress={() => void handleSubscribeChannel(item())}
                          />
                        </>
                      }
                    >
                      <SipButton
                        size="xs"
                        variant="secondary"
                        label="预览"
                        onPress={() =>
                          props.onPreviewChannel(item().feedUrl, item().title, item().source)
                        }
                      />
                      <If when={Boolean(item().authorUrl)}>
                        {() => {
                          const authorUrl = item().authorUrl!;
                          const authorSub = () =>
                            subscribedUrls().has(authorUrl) ||
                            mediaShows().some((s) => s.feedUrl === authorUrl);
                          return (
                            <SipButton
                              size="xs"
                              variant={authorSub() ? "secondary" : "primary"}
                              icon={authorSub() ? Check : Plus}
                              label={
                                authorSub()
                                  ? "已订阅"
                                  : item().source === "bilibili"
                                    ? "订阅 UP"
                                    : "订阅频道"
                              }
                              loadingLabel="订阅中…"
                              loading={() => busyUrl() === authorUrl}
                              disabled={authorSub}
                              onPress={() => void handleSubscribeUrl(authorUrl, item().author)}
                            />
                          );
                        }}
                      </If>
                    </If>
                  </View>
                </View>
              );
            }}
          </Each>
        </View>
      </If>

      {/* Import subscriptions / followings modal */}
      <If when={importOpen()}>
        {() => (
          <SipDialog
            open={true}
            testID="video-import-dialog"
            width={620}
            height={620}
            onClose={() => {
              if (!importBusy()) importOpen.set(false);
            }}
            title={
              platform() === "youtube"
                ? "导入我的 YouTube 订阅"
                : platform() === "ted"
                  ? "导入我的 TED 片单"
                  : "导入我的 B 站关注"
            }
            subtitle={
              importTotal() > 0
                ? platform() === "ted"
                  ? `共检测到 ${importTotal()} 条片单演讲，勾选后批量导入 Sip 视听库`
                  : `共检测到 ${importTotal()} 个账号，勾选后批量订阅到 Sip 视听库`
                : platform() === "ted"
                  ? "勾选你想导入 Sip 视听库精听的 TED 演讲（自带官方英中双语字幕）"
                  : "勾选你想在 Sip 里追更与字幕精读的创作者"
            }
            footerLeft={
              <View class="flex-row items-center gap-2">
                <SipButton
                  size="xs"
                  variant="secondary"
                  label="全选未订阅"
                  disabled={() => importLoading() || importBusy()}
                  onPress={selectAllUnsubscribed}
                />
                <If when={importHasMore()}>
                  <SipButton
                    size="xs"
                    variant="secondary"
                    label="加载更多"
                    loadingLabel="加载中…"
                    loading={importLoading}
                    onPress={() => void loadImportPage(platform(), importPage() + 1, true)}
                  />
                </If>
                <If when={importProgress() !== ""}>
                  <Text class="text-[11.5px] text-muted-foreground">{importProgress()}</Text>
                </If>
              </View>
            }
            footerRight={
              <View class="flex-row items-center gap-2">
                <SipButton
                  size="xs"
                  variant="ghost"
                  label="关闭"
                  disabled={importBusy}
                  onPress={() => importOpen.set(false)}
                />
                <SipButton
                  size="xs"
                  variant="primary"
                  label={`导入所选（${importSelected().size}）`}
                  loadingLabel="导入中…"
                  loading={importBusy}
                  disabled={() => importSelected().size === 0}
                  onPress={() => void handleBatchImport()}
                />
              </View>
            }
          >
            <View class="p-4 flex-1 flex-col gap-3 min-h-0">
              <View class="flex-row items-center gap-2 rounded-xl border border-border bg-background px-3 py-1.5">
                <Ico icon={Search} size={13} class="text-muted-foreground" />
                <Input
                  value={importFilter()}
                  placeholder="按名称或简介筛选…"
                  onChange={(e) => importFilter.set(e.value)}
                  class="flex-1 text-[12.5px] text-foreground"
                />
              </View>

              <If when={importError()}>
                {(err) => (
                  <View class="rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/30 px-3 py-2">
                    <Text class="text-[12px] text-red-700 dark:text-red-300">{err()}</Text>
                  </View>
                )}
              </If>

              <Scroll class="flex-1 min-h-0">
                <View class="flex-col gap-2 pr-1">
                  <If when={importLoading() && importItems().length === 0}>
                    <Text class="text-[12.5px] text-muted-foreground py-8 text-center">
                      正在拉取列表…
                    </Text>
                  </If>
                  <If when={!importLoading() && filteredImportItems().length === 0}>
                    <Text class="text-[12.5px] text-muted-foreground py-8 text-center">
                      没有匹配的频道
                    </Text>
                  </If>
                  <Each of={filteredImportItems()}>
                    {(item) => {
                      const already = () => item().subscribed || subscribedUrls().has(item().feedUrl);
                      const checked = () => importSelected().has(item().feedUrl);
                      return (
                        <View
                          role="button"
                          style={{ cursor: already() ? "default" : "pointer" }}
                          onPress={() => {
                            if (!already()) toggleImportSelect(item().feedUrl);
                          }}
                          class={
                            checked()
                              ? "rounded-xl border border-primary/50 bg-primary/8 px-3 py-2 flex-row items-center gap-3 active:opacity-75"
                              : "rounded-xl border border-border bg-card px-3 py-2 flex-row items-center gap-3 hover:bg-accent active:opacity-75"
                          }
                        >
                          <If
                            when={Boolean(item().cover)}
                            else={
                              <View class="w-9 h-9 rounded-full bg-muted items-center justify-center shrink-0">
                                <Ico icon={item().source === "bilibili" ? Tv : Clapperboard} size={14} class="text-muted-foreground" />
                              </View>
                            }
                          >
                            <Image
                              src={item().cover!}
                              class="w-9 h-9 rounded-full bg-muted shrink-0 object-cover"
                            />
                          </If>
                          <View class="flex-1 min-w-0 gap-0.5">
                            <Text class="text-[12.5px] font-medium text-foreground truncate">
                              {item().title}
                            </Text>
                            <If when={Boolean(item().intro)}>
                              <Text class="text-[11.5px] text-muted-foreground truncate">
                                {item().intro}
                              </Text>
                            </If>
                          </View>
                          <View class="shrink-0">
                            <If
                              when={already()}
                              else={
                                <View
                                  class={
                                    checked()
                                      ? "rounded-full bg-primary px-2.5 py-0.5"
                                      : "rounded-full border border-border px-2.5 py-0.5"
                                  }
                                >
                                  <Text
                                    class={
                                      checked()
                                        ? "text-[11px] font-medium text-primary-foreground"
                                        : "text-[11px] text-muted-foreground"
                                    }
                                  >
                                    {checked() ? "已勾选" : "选择"}
                                  </Text>
                                </View>
                              }
                            >
                              <Text class="text-[11px] text-emerald-600 dark:text-emerald-400">
                                已订阅
                              </Text>
                            </If>
                          </View>
                        </View>
                      );
                    }}
                  </Each>
                </View>
              </Scroll>
            </View>
          </SipDialog>
        )}
      </If>
    </View>
  );
}
