/**
 * [INPUT]: depends on signal/computed/colorScheme/Storage from "nsh", sipApi from ../api/client, types from ../types, theme helpers from ../utils/tokens, font helpers from ../utils/fonts
 * [OUTPUT]: 列表标已读使用当前筛选后的文章 ID。visibleArticles 统一列表、快捷键和后台预取的排序。首次加载去除重复同步。deleteMediaShowById 返回移除结果供批量退订计数。新增全频道分级后台自动刷新（`startAutoFeedRefresh`/`runBackgroundFeedRefresh`：精选栏目/个人 RSS/本地文件夹每 15 分钟、社交动态/音视频每 30 分钟静默同步并在有真实新增时无感更新列表）与全通道精准新增计数提示；导出 `isProviderReadyInSettings` 并在 `syncChatModelFromSettings` 中自动越过未配置 Key 的旧服务商同步到就绪的默认引擎/本机 Agent；跨全类型频道切换与窗口前后台切换时完整刷盘文章阅读心跳（`flushActiveReadTracker`/`handleAppLifecycleChange`），阅读或切换已读态实时同步个人源/动态源/本地文件夹未读角标（`adjustSourceUnread`），文章与收藏列表支持 `offset` 分页加载与 `J` 键按可见筛选列表导航预取（`loadOlderArticles`/`moreArticles`/`pagingArticles`/`navigateStream`），单源刷新免 `/bootstrap` 直更订阅计数，并提供 `openHighlightFromCommand`/`pendingHighlightFocus` 直达深层金句定位与短摘要单次异步全文补抓。管理五套界面主题与浅色/深色/跟随系统偏好（`setAppTheme`/`setAppColorMode`/`toggleAppColorMode`/`initSavedAppearance`）、常用本机字体置顶列表（`pinnedSystemFonts`/`pinSystemFont`/`unpinSystemFont`）、单篇预览会话、按需水合文章原位回写（`applyHydratedArticle`）、社交动态源与批量订阅整理（`restorePersonalFeedsBatch`/`batchMuteSocialFeeds`/`batchMarkSourcesRead`）、侧栏分组排序与订阅拖拽顺序（`subscriptionOrder`/`reorderFeedFolders`/`saveSubscriptionOrderBucket`/`saveSubscriptionOrderMap`/`setSidebarSortMode`/`setSidebarExpandedFolders`/`moveSubscriptionToFolder`）、书房合并导航记忆（`lastSavedTab`/`lastKnowledgeTab`/`openSavedHub`/`openKnowledgeHub`）、跨模态阅读心跳、Cmd+K 直达发现预览/图书搜索/音视频单集（`openDiscoverPreviewFromCommand`/`openDiscoverBookFromCommand`/`openEpisodeFromCommand`）。保存摘录时按操作显示确认。翻译期间仅同步有变化的译文。恢复字幕只刷新发起恢复的单集。停止识别保留当前播放位置。全部音视频按页追加。节目转写传递所选引擎、模型和语言。分组按名称索引订阅。exports appStore reactive signals and high-level actions for Sip (细品) including 本地文件夹订阅与别名、Readwise navigation, Knowledge Highlights, Posters, and Vocab SRS
 * [POS]: 启动直接读信息流。仅在用户请求时打开使用指南。漫步不加载普通信息流。Central client state hub coordinating RSS, SubCast Media, Knowledge Studio, Keyboard Flow, and Settings
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { colorScheme, computed, effect, lifecycle, signal, Storage } from "nsh";
import { bumpSettingsWriteEpoch, getSettingsWriteEpoch, sipApi } from "../api/client";
import { formatAiMemoryPrefix } from "../utils/aiMemoryPrompt";
import type { AiArtifact } from "../utils/aiArtifacts";
import { auxiliaryModelHealth } from "../utils/auxiliaryModelHealth";
import {
  availableUpdate,
  setUpdaterNotifier,
  startUpdaterLifecycle,
} from "./updater";
import {
  buildCurrentVersionNotice,
  evaluatePostUpdateNotice,
  resolveCurrentRuntimeVersion,
  type PendingUpdateCache,
  type UpdateNoticePayload,
} from "../utils/whatsNew";
import { recognition } from "./transcription";
import type {
  ChannelSelection,
  ChatTurn,
  DiscoverPreviewTarget,
  EpisodeDetail,
  HighlightItem,
  LocalAgentInfo,
  MediaEpisode,
  MediaShow,
  ObsidianSource,
  PersonalFeed,
  PosterDraft,
  QiaomuSource,
  RssArticle,
  SettingsPrimarySectionId,
  SettingsSectionId,
  SidebarSortMode,
  SipColorMode,
  SipSettings,
  SipThemeId,
  SipUiLanguage,
  StreamModality,
  StreamSortMode,
  TaskStatus,
  UnifiedSettings,
  VocabBookResponse,
} from "../types";
import {
  applySipAppearance,
  currentColorMode,
  currentThemeId,
  DEFAULT_SIP_COLOR_MODE,
  DEFAULT_SIP_THEME_ID,
  normalizeSipColorMode,
  normalizeSipThemeId,
} from "../utils/tokens";
import {
  applySipUiLanguage,
  currentUiLanguage,
  DEFAULT_SIP_UI_LANGUAGE,
  normalizeSipUiLanguage,
  resolvedUiLocale,
  t,
} from "../utils/i18n";
import { isEpisodeWatched, isLikelyMediaUrl, isLikelySocialUrl, looksLikeLink } from "../utils/format";
import {
  isWebArticleEligibleForFulltext,
  needsFulltextEnrichment,
  shouldAcceptFulltextReplacement,
} from "../utils/articleFulltext";
import {
  cancelScheduledPrefetch,
  getPrefetchedArticle,
  patchPrefetchedArticleHtml,
  scheduleNextArticlesPrefetch,
  setPrefetchedArticle,
} from "../utils/articlePrefetch";
import {
  FOLLOW_ZH_FONT,
  hydrateBuiltInFonts,
  isBuiltInFont,
  loadSystemFonts,
  syncCustomFontsToNative,
} from "../utils/fonts";
import { inferSocialAuthPlatform, parseSocialMeta } from "../utils/socialMeta";
import { hydrateBooksFromBootstrap } from "./bookStore";
import {
  refreshXStatus,
  startXBookmarksWatcher,
  xBookmarkCount,
} from "./xBookmarks";

export const INSPECTOR_MIN_WIDTH = 310;
export const INSPECTOR_DEFAULT_WIDTH = 340;

const DEFAULT_SIP_SETTINGS: SipSettings = {
  rssOrigin: "https://rss.qiaomu.ai",
  fontFamily: "LXGW WenKai",
  englishFontFamily: "",
  englishFontSizeOffset: 0,
  fontSize: 17,
  lineHeight: 1.85,
  maxWidth: 740,
  showImages: true,
  showHighlights: true,
  showVocab: true,
  showSocial: true,
  showStats: true,
  showXBookmarks: true,
  listDensity: "comfortable",
  showThumbnails: true,
  showSummary: true,
  subtitleMode: "bilingual",
  subtitleOrder: "zh-first",
  mediaLayout: "side",
  subtitleFontSize: 15,
  videoSubtitleOverlay: true,
  sidebarWidth: 226,
  streamWidth: 320,
  mediaPanelWidth: 420,
  inspectorWidth: INSPECTOR_DEFAULT_WIDTH,
  onboardingCompleted: false,
  autoGenerateCards: false,
  autoGenerateDeep: false,
  autoGenerateGuide: false,
  autoTranslateSubtitles: true,
  autoTranslateTitles: true,
  autoFetchSubtitles: true,
  themeId: DEFAULT_SIP_THEME_ID,
  colorMode: DEFAULT_SIP_COLOR_MODE,
  hnOrigin: "https://hn.qiaomu.ai",
  hnSourceMode: "hybrid",
  sidebarSortMode: "manual",
  sidebarExpandedFolders: [],
  sidebarPinnedKeys: [],
};

// ── Navigation & Readwise Layout State ────────────────────────────────────────
export const sidebarVisible = signal(true);
export const sidebarCollapsed = signal(false);
export const inspectorVisible = signal(false);
export const inspectorTab = signal<"ai" | "cards" | "notes">("ai");
export const sidebarWidth = signal(226);
export const streamWidth = signal(320);
export const mediaPanelWidth = signal(420);
export const inspectorWidth = signal(INSPECTOR_DEFAULT_WIDTH);
export const activeChannel = signal<ChannelSelection>({
  mode: "qiaomu",
  label: "精选栏目",
});
export const lastSavedTab = signal<"bookmarks" | "x_bookmarks">("bookmarks");
export const lastKnowledgeTab = signal<"highlights" | "vocab" | "stats">("highlights");
export const settingsOpen = signal(false);
export const settingsSection = signal<SettingsPrimarySectionId>("ai");
export const settingsSubTab = signal<string>("engines");
export const onboardingOpen = signal(false);
export const commandOpen = signal(false);
export const searchOpen = signal(false);
export const posterDraft = signal<PosterDraft | null>(null);
export const xhsModalEpisodeId = signal<string | null>(null);
export const articleReadAloudTick = signal(0);
export const mediaFullscreen = signal(false);
export const cardDeckNavTick = signal<{ dir: -1 | 1; n: number }>({ dir: 1, n: 0 });
export const lightboxNavTick = signal<{ dir: -1 | 1; n: number }>({ dir: 1, n: 0 });
export type LightboxActionKind =
  | "zoomIn"
  | "zoomOut"
  | "zoomReset"
  | "first"
  | "last"
  | "openExternal";
export const lightboxActionTick = signal<{ kind: LightboxActionKind; n: number }>({
  kind: "zoomReset",
  n: 0,
});
export const escapeDismissTick = signal(0);
export const lightboxActive = signal(false);

export interface ImageLightboxState {
  images: string[];
  captions?: (string | null | undefined)[];
  index: number;
  originUrl?: string | null;
}

export const imageLightbox = signal<ImageLightboxState | null>(null);

export function openImageLightbox(
  images: string[],
  index = 0,
  opts?: { originUrl?: string | null; captions?: (string | null | undefined)[] }
) {
  const cleanImages: string[] = [];
  const cleanCaptions: (string | null | undefined)[] = [];
  let mappedIndex = -1;

  for (let i = 0; i < (images?.length ?? 0); i++) {
    const trimmed = (images[i] ?? "").trim();
    if (!trimmed) continue;
    if (i === index) {
      mappedIndex = cleanImages.length;
    }
    cleanImages.push(trimmed);
    cleanCaptions.push(opts?.captions?.[i] ?? null);
  }

  if (cleanImages.length === 0) return;
  const clamped = Math.max(
    0,
    Math.min(cleanImages.length - 1, mappedIndex >= 0 ? mappedIndex : index)
  );
  imageLightbox.set({
    images: cleanImages,
    captions: opts?.captions ? cleanCaptions : undefined,
    index: clamped,
    originUrl: opts?.originUrl ?? null,
  });
  lightboxActive.set(true);
}

export function setImageLightboxIndex(next: number) {
  const cur = imageLightbox();
  if (!cur || cur.images.length === 0) return;
  const clamped = Math.max(0, Math.min(cur.images.length - 1, next));
  if (clamped === cur.index) return;
  imageLightbox.set({ ...cur, index: clamped });
}

export function closeImageLightbox() {
  if (imageLightbox() !== null) {
    imageLightbox.set(null);
  }
  lightboxActive.set(false);
}

export interface AiArtifactModalState {
  artifact: AiArtifact;
  onSeekSeconds?: (seconds: number) => void;
}

export const aiArtifactModal = signal<AiArtifactModalState | null>(null);

export function openAiArtifactModal(
  artifact: AiArtifact,
  onSeekSeconds?: (seconds: number) => void
) {
  aiArtifactModal.set({ artifact, onSeekSeconds });
}

export function closeAiArtifactModal() {
  if (aiArtifactModal() !== null) {
    aiArtifactModal.set(null);
  }
}

export interface PendingSocialLoginRequest {
  platform: "x" | "weibo" | "jike" | "zhihu" | "xiaohongshu" | "wechat" | "reddit";
  reason?: string;
  onSuccess?: () => void | Promise<void>;
}
export const socialLoginPrompt = signal<PendingSocialLoginRequest | null>(null);
export { availableUpdate };
export const postUpdateNotice = signal<UpdateNoticePayload | null>(null);

const WHATS_NEW_SEEN_KEY = "sip.whatsNew.lastSeenKey.v1";
const WHATS_NEW_PENDING_KEY = "sip.whatsNew.pendingUpdate.v1";

export async function cachePendingUpdateNotice(
  cache: Omit<PendingUpdateCache, "savedAt">,
) {
  try {
    const payload: PendingUpdateCache = {
      ...cache,
      savedAt: Date.now(),
    };
    await Storage.setItem(WHATS_NEW_PENDING_KEY, JSON.stringify(payload));
  } catch {
    // Best-effort cache before restart
  }
}

export function dismissPostUpdateNotice() {
  const cur = postUpdateNotice();
  postUpdateNotice.set(null);
  if (cur?.releaseKey) {
    void Storage.setItem(WHATS_NEW_SEEN_KEY, cur.releaseKey).catch(() => {});
  }
}

export function openCurrentVersionWhatsNew() {
  postUpdateNotice.set(buildCurrentVersionNotice());
}

export async function checkPostUpdateNoticeOnStartup() {
  try {
    const current = resolveCurrentRuntimeVersion();
    const [lastSeenKey, rawPending] = await Promise.all([
      Storage.getItem(WHATS_NEW_SEEN_KEY).catch(() => null),
      Storage.getItem(WHATS_NEW_PENDING_KEY).catch(() => null),
    ]);
    let pending: PendingUpdateCache | null = null;
    if (rawPending) {
      try {
        pending = JSON.parse(rawPending) as PendingUpdateCache;
      } catch {
        pending = null;
      }
    }
    const decision = evaluatePostUpdateNotice({
      current,
      lastSeenKey: lastSeenKey || null,
      pending,
    });
    if (decision.clearPending) {
      void Storage.removeItem(WHATS_NEW_PENDING_KEY).catch(() => {});
    }
    if (decision.action === "init-silent") {
      void Storage.setItem(WHATS_NEW_SEEN_KEY, decision.nextSeenKey).catch(() => {});
      return;
    }
    if (decision.action === "none") {
      return;
    }
    // Persist immediately so each updated version notifies strictly once.
    void Storage.setItem(WHATS_NEW_SEEN_KEY, decision.nextSeenKey).catch(() => {});
    if (onboardingOpen()) {
      return;
    }
    if (decision.action === "show-card" && decision.payload) {
      postUpdateNotice.set(decision.payload);
      return;
    }
    if (decision.action === "show-toast") {
      notify(`Sip 已更新至 v${current.version}`);
    }
  } catch {
    // Non-critical startup check
  }
}

export async function checkQuietUpdateOnStartup() {
  setUpdaterNotifier(notify);
  await startUpdaterLifecycle();
}

// ── Local Agents & Active Chat Model Selection ────────────────────────────────
export const localAgents = signal<LocalAgentInfo[]>([]);
export const agentsScanning = signal(false);
export const activeChatProviderId = signal<string>("");
export const activeChatModel = signal<string>("");

// ── Collections & Catalogs ────────────────────────────────────────────────────
export const qiaomuSources = signal<QiaomuSource[]>([]);
export const subscribedQiaomuSources = computed(() =>
  qiaomuSources().filter((s) => s.subscribed !== false)
);
export const unsubscribedQiaomuSources = computed(() =>
  qiaomuSources().filter((s) => s.subscribed === false)
);
export const personalFeeds = signal<PersonalFeed[]>([]);
export const rssPersonalFeeds = computed(() =>
  personalFeeds().filter((f) => f.feedKind !== "social")
);
export const socialFeeds = computed(() =>
  personalFeeds().filter((f) => f.feedKind === "social")
);
export const feedFolders = signal<string[]>([]);
export const subscriptionOrder = signal<Record<string, string[]>>({});
export const mediaShowGroups = signal<Record<string, string>>({});
export const mediaShows = signal<MediaShow[]>([]);
export const mediaCollections = signal<{ linkCount: number; localCount: number }>({
  linkCount: 0,
  localCount: 0,
});
export const subscribedShows = computed(() => mediaShows().filter(show => show.id !== "single"));
export const obsidianSources = signal<ObsidianSource[]>([]);
export const groupIndex = computed(() => {
  const groups = new Map<
    string,
    {
      feeds: PersonalFeed[];
      socials: PersonalFeed[];
      qiaomu: QiaomuSource[];
      shows: MediaShow[];
      obsidian: ObsidianSource[];
    }
  >();
  const bucket = (key: string) => {
    if (!groups.has(key)) {
      groups.set(key, { feeds: [], socials: [], qiaomu: [], shows: [], obsidian: [] });
    }
    return groups.get(key)!;
  };
  const showGroups = mediaShowGroups();
  for (const feed of rssPersonalFeeds()) bucket(feed.groupName?.trim() || "").feeds.push(feed);
  for (const feed of socialFeeds()) bucket(feed.groupName?.trim() || "").socials.push(feed);
  for (const src of subscribedQiaomuSources()) bucket(src.groupName?.trim() || "").qiaomu.push(src);
  for (const show of subscribedShows()) bucket(showGroups[show.id]?.trim() || "").shows.push(show);
  for (const obs of obsidianSources()) bucket(obs.groupName?.trim() || "").obsidian.push(obs);
  return groups;
});
export const allLabels = signal<string[]>([]);
export const vaultRevision = signal<number>(1);
export const unifiedSettings = signal<UnifiedSettings | null>(null);
export const sipSettings = computed<SipSettings>(() => {
  const saved = unifiedSettings()?.sip;
  return saved ? { ...DEFAULT_SIP_SETTINGS, ...saved } : DEFAULT_SIP_SETTINGS;
});

export interface CompanionTypographyPrefs {
  articleParaSpacing: number;
  articleLetterSpacing: number;
  articlePaper: "default" | "paper" | "mist";
  readFont: string;
  readFontSize: number;
  readLineHeight: number;
  readParaSpacing: number;
  readLetterSpacing: number;
  readPaper: "default" | "paper";
  chatFont: string;
  chatFontSize: number;
  chatLineHeight: number;
  chatParaSpacing: number;
  chatLetterSpacing: number;
  subtitleFont: string;
  subtitleLineHeight: number;
  subtitleZhColor: string;
  subtitleOrigColor: string;
  subtitleLook: "box" | "outline";
  cardExportDir: string;
}

/** Independent persisted typography & export preferences for Article, Deep Read/Guide, AI Chat, and Subtitles. */
export const companionPrefs = computed<CompanionTypographyPrefs>(() => {
  const sub = (unifiedSettings()?.subcast ?? {}) as Record<string, unknown>;
  const fallbackFont = sipSettings().fontFamily || "LXGW WenKai";
  return {
    articleParaSpacing: typeof sub.sipArticlePara === "number" ? sub.sipArticlePara : 1.0,
    articleLetterSpacing: typeof sub.sipArticleTrack === "number" ? sub.sipArticleTrack : 0,
    articlePaper:
      sub.sipArticlePaper === "paper" || sub.sipArticlePaper === "mist"
        ? sub.sipArticlePaper
        : "default",
    readFont: typeof sub.sipReadFont === "string" && sub.sipReadFont ? sub.sipReadFont : fallbackFont,
    readFontSize: typeof sub.sipReadFontSize === "number" ? sub.sipReadFontSize : 16,
    readLineHeight: typeof sub.sipReadLineHeight === "number" ? sub.sipReadLineHeight : 1.88,
    readParaSpacing: typeof sub.sipReadPara === "number" ? sub.sipReadPara : 1.1,
    readLetterSpacing: typeof sub.sipReadTrack === "number" ? sub.sipReadTrack : 0,
    readPaper: sub.sipReadPaper === "paper" ? "paper" : "default",
    chatFont: typeof sub.sipChatFont === "string" && sub.sipChatFont ? sub.sipChatFont : "PingFang SC",
    chatFontSize: typeof sub.sipChatFontSize === "number" ? sub.sipChatFontSize : 14,
    chatLineHeight: typeof sub.sipChatLineHeight === "number" ? sub.sipChatLineHeight : 1.68,
    chatParaSpacing: typeof sub.sipChatPara === "number" ? sub.sipChatPara : 0.8,
    chatLetterSpacing: typeof sub.sipChatTrack === "number" ? sub.sipChatTrack : 0,
    subtitleFont:
      typeof sub.sipSubtitleFont === "string" && sub.sipSubtitleFont
        ? sub.sipSubtitleFont
        : fallbackFont,
    subtitleLineHeight: typeof sub.sipSubtitleLineHeight === "number" ? sub.sipSubtitleLineHeight : 1.6,
    subtitleZhColor: typeof sub.sipSubtitleZhColor === "string" ? sub.sipSubtitleZhColor : "",
    subtitleOrigColor: typeof sub.sipSubtitleOrigColor === "string" ? sub.sipSubtitleOrigColor : "",
    subtitleLook: sub.sipSubtitleLook === "outline" ? "outline" : "box",
    cardExportDir: typeof sub.sipCardExportDir === "string" ? sub.sipCardExportDir : "",
  };
});

export async function updateCompanionPrefs(patch: Partial<CompanionTypographyPrefs>) {
  const u = unifiedSettings();
  const prevSub = (u?.subcast ?? {}) as Record<string, unknown>;
  const nextSub: Record<string, unknown> = { ...prevSub };
  if (patch.articleParaSpacing !== undefined) nextSub.sipArticlePara = patch.articleParaSpacing;
  if (patch.articleLetterSpacing !== undefined) nextSub.sipArticleTrack = patch.articleLetterSpacing;
  if (patch.articlePaper !== undefined) nextSub.sipArticlePaper = patch.articlePaper;
  if (patch.readFont !== undefined) nextSub.sipReadFont = patch.readFont;
  if (patch.readFontSize !== undefined) nextSub.sipReadFontSize = patch.readFontSize;
  if (patch.readLineHeight !== undefined) nextSub.sipReadLineHeight = patch.readLineHeight;
  if (patch.readParaSpacing !== undefined) nextSub.sipReadPara = patch.readParaSpacing;
  if (patch.readLetterSpacing !== undefined) nextSub.sipReadTrack = patch.readLetterSpacing;
  if (patch.readPaper !== undefined) nextSub.sipReadPaper = patch.readPaper;
  if (patch.chatFont !== undefined) nextSub.sipChatFont = patch.chatFont;
  if (patch.chatFontSize !== undefined) nextSub.sipChatFontSize = patch.chatFontSize;
  if (patch.chatLineHeight !== undefined) nextSub.sipChatLineHeight = patch.chatLineHeight;
  if (patch.chatParaSpacing !== undefined) nextSub.sipChatPara = patch.chatParaSpacing;
  if (patch.chatLetterSpacing !== undefined) nextSub.sipChatTrack = patch.chatLetterSpacing;
  if (patch.subtitleFont !== undefined) nextSub.sipSubtitleFont = patch.subtitleFont;
  if (patch.subtitleLineHeight !== undefined) nextSub.sipSubtitleLineHeight = patch.subtitleLineHeight;
  if (patch.subtitleZhColor !== undefined) nextSub.sipSubtitleZhColor = patch.subtitleZhColor;
  if (patch.subtitleOrigColor !== undefined) nextSub.sipSubtitleOrigColor = patch.subtitleOrigColor;
  if (patch.subtitleLook !== undefined) nextSub.sipSubtitleLook = patch.subtitleLook;
  if (patch.cardExportDir !== undefined) nextSub.sipCardExportDir = patch.cardExportDir;

  if (u) {
    bumpSettingsWriteEpoch();
    unifiedSettings.set({ ...u, subcast: nextSub });
  }
  const writeEpoch = getSettingsWriteEpoch();
  try {
    const saved = await sipApi.saveSettings({ subcast: nextSub });
    if (getSettingsWriteEpoch() <= writeEpoch + 1) {
      unifiedSettings.set(saved);
    }
  } catch (e) {
    notify(`保存排版偏好失败：${String(e)}`, "error");
  }
}

export const pinnedSystemFonts = computed<string[]>(() => {
  const raw = (unifiedSettings()?.subcast as Record<string, unknown> | undefined)?.sipPinnedFonts;
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const f = item.trim();
    if (!f || f === FOLLOW_ZH_FONT || isBuiltInFont(f) || seen.has(f)) continue;
    seen.add(f);
    out.push(f);
  }
  return out;
});

async function savePinnedSystemFonts(nextList: string[]) {
  const u = unifiedSettings();
  if (!u) return;
  const prevSub = (u.subcast ?? {}) as Record<string, unknown>;
  const nextSub: Record<string, unknown> = { ...prevSub, sipPinnedFonts: nextList };
  bumpSettingsWriteEpoch();
  unifiedSettings.set({ ...u, subcast: nextSub });
  const writeEpoch = getSettingsWriteEpoch();
  try {
    const saved = await sipApi.saveSettings({ subcast: nextSub });
    if (getSettingsWriteEpoch() <= writeEpoch + 1) {
      unifiedSettings.set(saved);
    }
  } catch (e) {
    notify(`保存常用字体失败：${String(e)}`, "error");
  }
}

export async function pinSystemFont(family: string) {
  const f = family.trim();
  if (!f || f === FOLLOW_ZH_FONT || isBuiltInFont(f)) return;
  const cur = pinnedSystemFonts().filter((x) => x !== f);
  await savePinnedSystemFonts([f, ...cur].slice(0, 6));
}

export async function unpinSystemFont(family: string) {
  const f = family.trim();
  if (!f) return;
  const next = pinnedSystemFonts().filter((x) => x !== f);
  await savePinnedSystemFonts(next);
}

export async function resetTypographyScope(scope: "article" | "read" | "chat" | "subtitle") {
  if (scope === "article") {
    await updateSipTypography({
      fontFamily: "LXGW WenKai",
      englishFontFamily: "",
      englishFontSizeOffset: 0,
      fontSize: 17,
      lineHeight: 1.82,
      maxWidth: 740,
    });
    await updateCompanionPrefs({
      articleParaSpacing: 1.0,
      articleLetterSpacing: 0,
      articlePaper: "default",
    });
  } else if (scope === "read") {
    await updateCompanionPrefs({
      readFont: "LXGW WenKai",
      readFontSize: 16,
      readLineHeight: 1.88,
      readParaSpacing: 1.1,
      readLetterSpacing: 0,
      readPaper: "default",
    });
  } else if (scope === "chat") {
    await updateCompanionPrefs({
      chatFont: "PingFang SC",
      chatFontSize: 14,
      chatLineHeight: 1.68,
      chatParaSpacing: 0.8,
      chatLetterSpacing: 0,
    });
  } else {
    await updateSipTypography({
      subtitleFontSize: 15,
      subtitleMode: "bilingual",
      subtitleOrder: "zh-first",
    });
    await updateCompanionPrefs({
      subtitleFont: "LXGW WenKai",
      subtitleLineHeight: 1.6,
      subtitleZhColor: "",
      subtitleOrigColor: "",
      subtitleLook: "box",
    });
  }
  notify("已恢复默认排版");
}

/** Returns true when at least one general-purpose AI provider (cloud key, explicitly selected local server, or ready local CLI Agent) is available. */
export const hasAiReady = computed<boolean>(() => {
  const u = unifiedSettings();
  const sub = (u?.subcast ?? {}) as Record<string, unknown>;
  const selectedIds = new Set(
    [sub.defaultProvider, sub.chatProvider, sub.articleProvider, sub.guideProvider]
      .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
      .map((v) => v.trim())
  );
  const hasProviderReady = Boolean(
    u?.providers?.some((p) => {
      if (p.id === "bilibili") return false;
      if (p.hasKey) return true;
      return !p.needsKey && selectedIds.has(p.id) && Boolean(p.model?.trim()) && Boolean(p.baseUrl?.trim());
    })
  );
  const agents = localAgents();
  const hasReadyAgent = agents.some((a) => a.login === "ready");
  const curId = activeChatProviderId();
  const pickedAgent =
    curId.startsWith("cli-") &&
    (agents.length === 0 || agents.some((a) => a.id === curId && a.login !== "needsLogin"));
  return hasProviderReady || hasReadyAgent || pickedAgent;
});

// ── Stream List State ─────────────────────────────────────────────────────────
export const articles = signal<RssArticle[]>([]);
export const moreArticles = signal(false);
export const pagingArticles = signal(false);
let articlePageGen = 0;

export const streamSortMode = computed<StreamSortMode>(() =>
  sipSettings().streamSortMode === "recommended" ? "recommended" : "latest"
);
let streamRankSessionId = "";
let streamRankSeed = 0;
const impressionPending = new Map<string, { id: string; sourceId: string }>();
const impressionSentInBatch = new Set<string>();
let impressionTimer: ReturnType<typeof setTimeout> | null = null;

export function supportsRecommendedSort(ch: ChannelSelection): boolean {
  switch (ch.mode) {
    case "all":
      return streamModality() !== "media";
    case "qiaomu":
    case "obsidian":
    case "bookmarks":
    case "x_bookmarks":
      return true;
    case "personal":
      return !(ch.groupName && streamModality() === "media");
    case "social":
      return !(ch.platform === "hn" && !ch.feedId);
    default:
      return false;
  }
}

export function queueArticleImpressions(list: Array<{ id: string; sourceId: string }>) {
  if (streamSortMode() !== "recommended" || list.length === 0) return;
  let added = 0;
  for (const item of list) {
    if (!item.id || impressionSentInBatch.has(item.id)) continue;
    impressionSentInBatch.add(item.id);
    impressionPending.set(item.id, item);
    added += 1;
  }
  if (added === 0) return;
  if (impressionTimer) clearTimeout(impressionTimer);
  impressionTimer = setTimeout(() => {
    impressionTimer = null;
    const batch = Array.from(impressionPending.values());
    impressionPending.clear();
    if (batch.length === 0) return;
    void sipApi.recordImpressions(batch).catch(() => {});
  }, 1200);
}

export async function setStreamSortMode(mode: StreamSortMode) {
  if (streamSortMode() === mode) return;
  streamRankSessionId = "";
  if (mode === "recommended") {
    streamRankSeed += 1;
    impressionSentInBatch.clear();
  }
  await updateSipTypography({ streamSortMode: mode });
  await loadCurrentStream(false);
}

export async function rerankRecommendedStream() {
  if (streamSortMode() !== "recommended") {
    await setStreamSortMode("recommended");
    return;
  }
  // Flush any pending impressions first so seen items sink immediately on refresh
  if (impressionTimer) {
    clearTimeout(impressionTimer);
    impressionTimer = null;
  }
  const pending = Array.from(impressionPending.values());
  impressionPending.clear();
  if (pending.length > 0) {
    try {
      await sipApi.recordImpressions(pending);
    } catch {
      // non-fatal
    }
  }
  impressionSentInBatch.clear();
  streamRankSessionId = "";
  streamRankSeed += 1;
  await loadCurrentStream(false);
  notify("已刷新推荐排序");
}

export async function feedbackStreamArticle(
  article: RssArticle,
  action: "more_like" | "not_interested"
) {
  const metaText = `${article.title} ${(article.summary ?? "").slice(0, 120)}`;
  if (action === "not_interested") {
    const prevList = articles();
    const idx = prevList.findIndex((a) => a.id === article.id);
    const nextList = prevList.filter((a) => a.id !== article.id);
    articles.set(nextList);
    if (selectedArticleId() === article.id) {
      const nextTarget = nextList[idx] ?? nextList[idx - 1];
      if (nextTarget) {
        void openArticle(nextTarget.id);
      } else {
        selectedArticleId.set(null);
        activeArticle.set(null);
      }
    }
    notify("已隐藏，后续将减少类似内容");
  } else {
    notify("已记住偏好，后续将多推荐此类内容");
  }
  try {
    await sipApi.recordBehaviorEvent({
      itemId: article.id,
      itemKind: "article",
      sourceId: article.sourceId,
      eventType: action,
      value: 1,
      metaText,
    });
  } catch {
    // non-fatal
  }
}

export async function muteSourceForRecommendation(article: RssArticle) {
  const sid = article.sourceId;
  const prevList = articles();
  const nextList = sid ? prevList.filter((a) => a.sourceId !== sid) : prevList.filter((a) => a.id !== article.id);
  articles.set(nextList);
  if (selectedArticleId() && !nextList.some((a) => a.id === selectedArticleId())) {
    if (nextList[0]) {
      void openArticle(nextList[0].id);
    } else {
      selectedArticleId.set(null);
      activeArticle.set(null);
    }
  }
  notify(`已暂时降权「${article.sourceName}」`);
  try {
    await sipApi.recordBehaviorEvent({
      itemId: article.id,
      itemKind: "article",
      sourceId: sid,
      eventType: "not_interested",
      value: 2,
      metaText: `${article.sourceName} ${article.title}`,
    });
  } catch {
    // non-fatal
  }
}

export const episodes = signal<MediaEpisode[]>([]);
export const moreEpisodes=signal(false);
export const pagingEpisodes=signal(false);
let mediaPage=0;

export function isUnifiedStreamChannel(ch: ChannelSelection): boolean {
  return ch.mode === "all" || (ch.mode === "personal" && Boolean(ch.groupName));
}

function buildArticleListParams(
  ch: ChannelSelection,
  offset = 0
): Parameters<typeof sipApi.listArticles>[0] | null {
  const useRecommended =
    supportsRecommendedSort(ch) &&
    streamSortMode() === "recommended" &&
    !searchQuery().trim();
  const sortExtra = useRecommended
    ? {
        sort: "recommended" as const,
        sessionId: offset > 0 && streamRankSessionId ? streamRankSessionId : undefined,
        refreshSeed: streamRankSeed || undefined,
      }
    : { sort: "latest" as const };

  switch (ch.mode) {
    case "all": {
      const mod = streamModality();
      if (mod === "media") return null;
      return {
        origin: mod === "article" ? "article" : mod === "social" ? "social" : "all",
        onlyUnread: streamFilter() === "unread",
        onlyBookmarked: streamFilter() === "bookmarked",
        query: searchQuery(),
        limit: 120,
        offset,
        ...sortExtra,
      };
    }
    case "qiaomu":
      return {
        origin: "qiaomu",
        sourceId: ch.sourceId,
        divider: ch.divider,
        onlyUnread: streamFilter() === "unread",
        onlyBookmarked: streamFilter() === "bookmarked",
        query: searchQuery(),
        limit: 120,
        offset,
        ...sortExtra,
      };
    case "personal": {
      const mod = ch.groupName ? streamModality() : "all";
      if (ch.groupName && mod === "media") return null;
      return {
        origin: ch.groupName
          ? mod === "article"
            ? "article"
            : mod === "social"
              ? "social"
              : undefined
          : "personal",
        sourceId: ch.feedId,
        groupName: ch.groupName,
        onlyUnread: streamFilter() === "unread",
        onlyBookmarked: streamFilter() === "bookmarked",
        query: searchQuery(),
        limit: 120,
        offset,
        ...sortExtra,
      };
    }
    case "social":
      if (ch.platform === "hn" && !ch.feedId) return null;
      return {
        origin: "social",
        sourceId: ch.feedId,
        onlyUnread: streamFilter() === "unread",
        onlyBookmarked: streamFilter() === "bookmarked",
        query: searchQuery(),
        limit: 120,
        offset,
        ...sortExtra,
      };
    case "obsidian":
      return {
        origin: "obsidian",
        sourceId: ch.sourceId,
        onlyUnread: streamFilter() === "unread",
        onlyBookmarked: streamFilter() === "bookmarked",
        query: streamFilter() === "highlighted" ? `has:highlights ${searchQuery()}` : searchQuery(),
        limit: 120,
        offset,
        ...sortExtra,
      };
    case "x_bookmarks": {
      const folderFilter = ch.folder ? `label:"${ch.folder}"` : "";
      const combinedQuery = [folderFilter, searchQuery().trim()].filter(Boolean).join(" ");
      return {
        origin: "x_bookmark",
        onlyUnread: streamFilter() === "unread",
        onlyBookmarked: streamFilter() === "bookmarked",
        query: combinedQuery,
        limit: 120,
        offset,
        ...sortExtra,
      };
    }
    case "bookmarks":
      return {
        onlyBookmarked: true,
        query: searchQuery(),
        limit: 120,
        offset,
        ...sortExtra,
      };
    default:
      return null;
  }
}

async function fetchArticleListPage(ch: ChannelSelection, offset: number) {
  const params = buildArticleListParams(ch, offset);
  if (!params) return null;
  const page = await sipApi.listArticles(params);
  if (offset === 0) {
    streamRankSessionId = page.sessionId ?? "";
  } else if (page.sessionId) {
    streamRankSessionId = page.sessionId;
  }
  return page;
}

export async function loadOlderArticles() {
  const ch = activeChannel();
  if (previewSession() || !moreArticles() || pagingArticles()) return;
  const generation = articlePageGen;
  pagingArticles.set(true);
  try {
    const page = await fetchArticleListPage(ch, articles().length);
    if (!page) return;
    if (generation !== articlePageGen || activeChannel() !== ch) return;
    const seen = new Set(articles().map((a) => a.id));
    const fresh = page.articles.filter((a) => !seen.has(a.id));
    moreArticles.set(Boolean(page.hasMore) && fresh.length > 0);
    if (fresh.length > 0) {
      articles.update((prev) => [...prev, ...fresh]);
      ensureBilingualTitles(
        fresh.filter((a) => !a.titleZh).map((a) => ({ id: a.id, text: a.title }))
      );
    }
  } catch (e) {
    notify("加载更多文章失败：" + String(e), "error");
  } finally {
    if (generation === articlePageGen) pagingArticles.set(false);
  }
}

export async function loadOlderEpisodes(){
  const ch=activeChannel();
  if(!isEffectiveMediaView() || !moreEpisodes() || pagingEpisodes())return;
  const generation=mediaPage;
  pagingEpisodes.set(true);
  try{
    const showId = ch.mode === "media" ? ch.showId : undefined;
    const collection = ch.mode === "media" ? ch.collection : undefined;
    const page=await sipApi.listEpisodes(showId,80,episodes().length,collection);
    if(generation!==mediaPage || activeChannel()!==ch)return;
    const allowedShowIds =
      ch.mode === "personal" && ch.groupName
        ? new Set((groupIndex().get(ch.groupName)?.shows ?? []).map((s) => s.id))
        : null;
    const seen=new Set(episodes().map(e=>e.id));
    const fresh=page.episodes.filter(
      (e) => !seen.has(e.id) && (!allowedShowIds || allowedShowIds.has(e.showId))
    );
    moreEpisodes.set(page.hasMore && page.episodes.length>0);
    episodes.update(prev=>[...prev,...fresh]);
    ensureBilingualTitles(fresh.map(e=>({id:e.id,text:e.title})));
  }catch(e){notify("加载节目失败："+String(e),"error");}
  finally{if(generation===mediaPage)pagingEpisodes.set(false);}
}
export const translatedTitles = signal<Record<string, string>>({});
export const streamLoading = signal(false);
export const streamError = signal<string | null>(null);
export const streamFilter = signal<"all" | "unread" | "bookmarked" | "transcribed" | "highlighted">("all");
export const streamModality = signal<StreamModality>("all");
export const isEffectiveMediaView = computed(
  () =>
    activeChannel().mode === "media" ||
    (isUnifiedStreamChannel(activeChannel()) && streamModality() === "media")
);
export const socialPlatformFilter = signal<string>("all");
export const hnSort = signal<"default" | "points" | "comments">("default");
export const searchQuery = signal("");

let streamSearchTimerClearer: (() => void) | null = null;
export function registerStreamSearchTimerClearer(fn: (() => void) | null) {
  streamSearchTimerClearer = fn;
}

export function clearStreamSearch() {
  streamSearchTimerClearer?.();
  const hadQuery = Boolean(searchQuery().trim());
  searchQuery.set("");
  if (hadQuery && !isEffectiveMediaView()) void loadCurrentStream(false, selectedArticleId() ?? undefined);
}

export function closeStreamSearch() {
  searchOpen.set(false);
  clearStreamSearch();
}

export async function setStreamModality(next: StreamModality) {
  if (streamModality() === next) return;
  streamModality.set(next);
  socialPlatformFilter.set("all");
  if (next === "media" && streamFilter() === "bookmarked") {
    streamFilter.set("all");
  } else if (next !== "media" && streamFilter() === "transcribed") {
    streamFilter.set("all");
  }
  await loadCurrentStream(false);
}

// ── Active Reader / Media Detail State ────────────────────────────────────────
export const selectedArticleId = signal<string | null>(null);
export const activeArticle = signal<RssArticle | null>(null);
export const articleLoading = signal(false);
export const articleError = signal<string | null>(null);
export const articleVersion = signal<"rewrite" | "translation" | "original">("rewrite");
export const articleChat = signal<ChatTurn[]>([]);
export const articleChatBusyId = signal<string | null>(null);
export const articleChatBusy = computed(() => Boolean(articleChatBusyId()));

export const selectedEpisodeId = signal<string | null>(null);
export const activeEpisodeDetail = signal<EpisodeDetail | null>(null);
export const episodeLoading = signal(false);
export const mediaBusyLabel = signal<string | null>(null);
export interface MediaAiJob {
  episodeId: string;
  kind: "deep" | "guide";
  startedAt: number;
  modelLabel: string;
  reqId: string;
  queueStatus?: string;
}

export const mediaAiJobs = signal<Record<string, MediaAiJob>>({});
export const mediaAiJob = computed<MediaAiJob | null>(() => {
  const list = Object.values(mediaAiJobs());
  return list.length > 0 ? list[0] : null;
});

export function getMediaAiJob(kind: "deep" | "guide", episodeId: string): MediaAiJob | null {
  return mediaAiJobs()[`${kind}:${episodeId}`] ?? null;
}

// Live streaming text buffers for real-time word-by-word rendering
export const articleChatStream = signal<{ articleId: string; text: string } | null>(null);
export const episodeChatStream = signal<{ episodeId: string; text: string } | null>(null);
export interface EpisodeChatPrepState {
  episodeId: string;
  engineLabel: string;
  message: string;
  progress: number;
}
export const episodeChatPrep = signal<EpisodeChatPrepState | null>(null);
export const episodeDeepStream = signal<{ episodeId: string; text: string } | null>(null);
export const episodeGuideStream = signal<{ episodeId: string; text: string } | null>(null);

export function startAiStreamPoll(
  key: string,
  onText: (text: string) => void,
  onStatus?: (status: string) => void,
  intervalMs = 100
): () => void {
  let stopped = false;
  let inflight = false;
  let offset = 0;
  let acc = "";
  let lastStatus = "";
  const timer = setInterval(() => {
    if (stopped || inflight) return;
    inflight = true;
    void sipApi
      .readAiStream(key, offset)
      .then((res) => {
        if (stopped) return;
        const nextStatus = res.status ?? "";
        if (onStatus && nextStatus !== lastStatus) {
          lastStatus = nextStatus;
          onStatus(nextStatus);
        }
        if (typeof res.delta === "string") {
          if (res.reset) {
            acc = res.delta;
            offset = res.offset ?? acc.length;
            if (acc) onText(acc);
          } else if (res.delta.length > 0) {
            acc += res.delta;
            offset = res.offset ?? offset + res.delta.length;
            onText(acc);
          } else if (typeof res.offset === "number") {
            offset = res.offset;
          }
        } else if (res.text && res.text.length !== acc.length) {
          acc = res.text;
          onText(acc);
        }
      })
      .catch(() => {})
      .finally(() => {
        inflight = false;
      });
  }, intervalMs);
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

export function resolveScenarioModelLabel(scenario: "chat" | "article" | "guide" | "translate"): string {
  const u = unifiedSettings();
  const sub = (u?.subcast ?? {}) as Record<string, unknown>;
  const pKey = `${scenario}Provider`;
  const mKey = `${scenario}Model`;
  const taskP = typeof sub[pKey] === "string" ? (sub[pKey] as string).trim() : "";
  const taskM = typeof sub[mKey] === "string" ? (sub[mKey] as string).trim() : "";
  const explicitDef = typeof sub.defaultProvider === "string" ? sub.defaultProvider.trim() : "";
  const defP =
    explicitDef ||
    (typeof sub.chatProvider === "string" ? sub.chatProvider.trim() : "") ||
    "deepseek";
  const defM = explicitDef
    ? (typeof sub.defaultModel === "string" ? sub.defaultModel.trim() : "")
    : (typeof sub.defaultModel === "string" && sub.defaultModel.trim()) ||
      (typeof sub.chatModel === "string" ? sub.chatModel.trim() : "");

  const pid = taskP || defP;
  const mdlOverride = taskM || (!taskP ? defM : "");
  const savedProvs = (sub.providers as Record<string, Record<string, unknown>> | undefined) ?? {};
  const savedModel = typeof savedProvs[pid]?.model === "string" ? (savedProvs[pid].model as string).trim() : "";

  if (pid.startsWith("cli-")) {
    const ag = localAgents().find((a) => a.id === pid);
    const name = ag?.name || pid.replace(/^cli-/, "");
    const effM = mdlOverride || savedModel;
    return effM ? `${name} · ${effM}` : name;
  }
  const prov = u?.providers?.find((p) => p.id === pid);
  const effM = mdlOverride || savedModel || prov?.model || "";
  if (prov) return effM ? `${prov.name} · ${effM}` : prov.name;
  return effM || pid || "AI 模型";
}

// ── Knowledge Studio: Highlights & Vocab SRS ──────────────────────────────────
export const highlights = signal<HighlightItem[]>([]);
export const highlightsLoading = signal(false);
export const vocabBook = signal<VocabBookResponse | null>(null);
export const vocabLoading = signal(false);

// ── Background Tasks & Toast ──────────────────────────────────────────────────
export const activeTasks = signal<TaskStatus[]>([]);
export const toastMessage = signal<{
  text: string;
  tone: "info" | "error";
  action?: { label: string; onPress: () => void };
  dialogEpoch: number;
} | null>(null);

let toastTimer: ReturnType<typeof setTimeout> | null = null;
let toastHoverPaused = false;
let taskPollTimer: ReturnType<typeof setInterval> | null = null;

function scheduleToastDismiss(ms: number) {
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    if (!toastHoverPaused) {
      toastMessage.set(null);
    }
  }, ms);
}

export function dismissToast() {
  toastHoverPaused = false;
  if (toastTimer) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
  toastMessage.set(null);
}

export function pauseToastTimer() {
  toastHoverPaused = true;
  if (toastTimer) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
}

export function resumeToastTimer() {
  toastHoverPaused = false;
  const cur = toastMessage();
  if (cur) {
    scheduleToastDismiss(cur.action ? 3200 : 1800);
  }
}

export function notify(
  text: string,
  tone: "info" | "error" = "info",
  action?: { label: string; onPress: () => void }
) {
  toastHoverPaused = false;
  toastMessage.set({ text, tone, action, dialogEpoch: currentDialogEpochGetter() });
  scheduleToastDismiss(action ? 6000 : 3600);
}

let currentDialogEpochGetter: () => number = () => 0;
export function registerDialogEpochReader(reader: () => number) {
  currentDialogEpochGetter = reader;
}

export function notifyFileSaved(text: string, fileOrDirPath?: string | null) {
  const clean = (fileOrDirPath ?? "").trim();
  if (!clean) {
    notify(text);
    return;
  }
  notify(text, "info", {
    label: "在访达中显示",
    onPress: () => {
      dismissToast();
      void sipApi.openSystemPath(clean).catch((e) => {
        notify(`无法打开访达：${String(e)}`, "error");
      });
    },
  });
}

function isMissingAiKeyError(err: unknown): boolean {
  const msg = String(err).toLowerCase();
  return (
    msg.includes("请先在设置") ||
    msg.includes("连接 ai") ||
    msg.includes("api key") ||
    msg.includes("api_key") ||
    msg.includes("未配置") ||
    msg.includes("密钥")
  );
}

export function startTaskPolling() {
  if (taskPollTimer) return;
  let revTick = 0;
  let idleTick = 0;
  let revInFlight = false;

  const pollObsidianRevisionNow = () => {
    if (revInFlight) return;
    revInFlight = true;
    void sipApi
      .getObsidianRevision()
      .then(async ({ revision, pendingClip }) => {
        if (revision > vaultRevision() || pendingClip) {
          if (revision > vaultRevision()) {
            vaultRevision.set(revision);
          }
          const { sources } = await sipApi.listObsidianSources();
          obsidianSources.set(sources);
          if (pendingClip) {
            triggerClipArrival(
              pendingClip.sourceId,
              pendingClip.sourceName,
              pendingClip.title,
              pendingClip.articleId ?? null
            );
            if (pendingClip.openInSip) {
              await selectChannel({
                mode: "obsidian",
                sourceId: pendingClip.sourceId,
                label: pendingClip.sourceName,
              });
              if (pendingClip.articleId) {
                void openArticle(pendingClip.articleId);
              }
              notify(`已从乔木剪藏打开「${pendingClip.title}」`);
            } else {
              const ch = activeChannel();
              if (ch.mode === "obsidian" && ch.sourceId === pendingClip.sourceId) {
                void loadCurrentStream(false);
              }
              const hlHint =
                pendingClip.highlightsImported && pendingClip.highlightsImported > 0
                  ? `（含 ${pendingClip.highlightsImported} 条划线）`
                  : "";
              notify(`已收到乔木剪藏「${pendingClip.title}」${hlHint}`, "info", {
                label: "立即阅读",
                onPress: () => {
                  clipArrival.set(null);
                  void (async () => {
                    await selectChannel({
                      mode: "obsidian",
                      sourceId: pendingClip.sourceId,
                      label: pendingClip.sourceName,
                    });
                    if (pendingClip.articleId) {
                      void openArticle(pendingClip.articleId);
                    }
                  })();
                },
              });
            }
          } else {
            const ch = activeChannel();
            if (ch.mode === "obsidian") {
              void loadCurrentStream(false);
            }
          }
          void loadHighlights();
        }
      })
      .catch(() => {})
      .finally(() => {
        revInFlight = false;
      });
  };

  effect(() => {
    if (lifecycle() === "active") {
      pollObsidianRevisionNow();
    }
  });

  taskPollTimer = setInterval(async () => {
    try {
      const appActive = lifecycle() === "active";
      const hasRunningTasks = activeTasks().some((t) => !t.done);
      if (!appActive && !hasRunningTasks) {
        idleTick++;
        if (idleTick % 8 !== 0) return;
      } else {
        idleTick = 0;
      }
      revTick++;
      if (appActive && revTick % 2 === 0) {
        pollObsidianRevisionNow();
      }
      const { tasks } = await sipApi.tasks();
      const prev = activeTasks();
      activeTasks.set(tasks);
      const openEp = selectedEpisodeId();
      // 播放中只传输新译文。过期响应不覆盖新切换的字幕。
      if (openEp) {
        const task=tasks.find(t=>t.id==="translate:"+openEp && !t.done);
        const before=activeEpisodeDetail();
        if(task && before?.study && task.updatedAt!==prev.find(t=>t.id===task.id)?.updatedAt){
          void sipApi.study<{zh:EpisodeDetail["zh"];engine:string;revision:string}>(openEp,"translations").then(res=>{
            if(selectedEpisodeId()===openEp && before===activeEpisodeDetail() && res.revision===before.study?.revision && res.zh){
              activeEpisodeDetail.set({...before,zh:res.zh,zhEngine:res.engine});
            }
          }).catch(()=>{});
        }
      }
      for (const t of tasks) {
        const wasDone = prev.find((p) => p.id === t.id)?.done;
        if (t.done && !wasDone) {
          if (t.error) {
            if(t.kind==="transcribe" || t.kind==="model") void reloadSettings();
            notify(t.message || t.error, "error");
          } else {
            notify(t.message || "后台任务已完成");
            if (t.stage==="stopped") continue;
            if (openEp && (t.id === `transcribe:${openEp}` || t.id === `translate:${openEp}`)) {
              void openEpisode(openEp);
            }
            if (t.kind === "model") {
              void reloadSettings();
            }
            if (t.kind === "transcribe" && activeChannel().mode === "media") {
              void loadCurrentStream(false);
            }
          }
        }
      }
    } catch {
      // Ignore transient poll errors
    }
  }, 1500);
}

export async function reloadSettings() {
  const readEpoch = getSettingsWriteEpoch();
  try {
    const s = await sipApi.getSettings();
    if (readEpoch !== getSettingsWriteEpoch()) return;
    if (appearanceTouchedByUser || uiLanguageTouchedByUser) {
      unifiedSettings.set({
        ...s,
        sip: {
          ...s.sip,
          ...(appearanceTouchedByUser
            ? { themeId: currentThemeId(), colorMode: currentColorMode() }
            : {}),
          ...(uiLanguageTouchedByUser ? { uiLanguage: currentUiLanguage() } : {}),
        },
      });
      if (!appearanceTouchedByUser) {
        applySipAppearance(s.sip?.themeId, s.sip?.colorMode);
      }
      if (!uiLanguageTouchedByUser) {
        applySipUiLanguage(s.sip?.uiLanguage);
      }
    } else {
      unifiedSettings.set(s);
      applySipAppearance(s.sip?.themeId, s.sip?.colorMode);
      applySipUiLanguage(s.sip?.uiLanguage);
    }
    syncChatModelFromSettings(s);
  } catch (e) {
    notify(`读取设置失败：${String(e)}`, "error");
  }
}

export function isProviderReadyInSettings(s: UnifiedSettings | null, pid: string): boolean {
  if (!pid) return false;
  if (pid === "bilibili") return false;
  if (pid.startsWith("cli-")) {
    const agents = localAgents();
    if (agents.length === 0) return true;
    return agents.some((a) => a.id === pid && a.login !== "needsLogin");
  }
  const p = s?.providers?.find((x) => x.id === pid);
  if (!p) return false;
  if (p.hasKey) return true;
  return !p.needsKey && Boolean(p.model?.trim()) && Boolean(p.baseUrl?.trim());
}

function pickPreferredReadyAgent(agents: LocalAgentInfo[]): LocalAgentInfo | null {
  const ready = agents.filter((a) => a.login === "ready");
  if (ready.length === 0) return null;
  for (const preferred of ["cli-claude", "cli-codex", "cli-gemini"]) {
    const hit = ready.find((a) => a.id === preferred);
    if (hit) return hit;
  }
  return ready[0];
}

function syncChatModelFromSettings(s: UnifiedSettings) {
  const sub = s.subcast as Record<string, unknown>;
  const rawChatP = typeof sub.chatProvider === "string" ? sub.chatProvider.trim() : "";
  const rawDefP =
    typeof sub.defaultProvider === "string" && sub.defaultProvider.trim()
      ? sub.defaultProvider.trim()
      : "deepseek";
  const useChatP =
    Boolean(rawChatP) && (isProviderReadyInSettings(s, rawChatP) || !isProviderReadyInSettings(s, rawDefP));
  const pid = useChatP ? rawChatP : rawDefP;
  const rawChatM = typeof sub.chatModel === "string" ? sub.chatModel.trim() : "";
  const rawDefM = typeof sub.defaultModel === "string" ? sub.defaultModel.trim() : "";
  const mdl = useChatP ? rawChatM : rawDefM;
  const cur = activeChatProviderId();
  if (!cur || (!isProviderReadyInSettings(s, cur) && isProviderReadyInSettings(s, pid))) {
    activeChatProviderId.set(pid);
    activeChatModel.set(mdl);
  }
}

export async function scanLocalAgents(quiet = true) {
  if (agentsScanning()) return;
  agentsScanning.set(true);
  try {
    const { agents } = await sipApi.detectAgents();
    localAgents.set(agents);
    // Zero-config auto-activation: if user has no ready cloud/local provider yet, silently wire up a ready local CLI Agent
    const readyAgent = pickPreferredReadyAgent(agents);
    const u = unifiedSettings();
    if (readyAgent && u) {
      const sub = u.subcast as Record<string, unknown>;
      const rawDefP =
        typeof sub.defaultProvider === "string" && sub.defaultProvider.trim()
          ? sub.defaultProvider.trim()
          : "deepseek";
      const rawChatP = typeof sub.chatProvider === "string" ? sub.chatProvider.trim() : "";
      const hasAnyCloudOrSelected =
        isProviderReadyInSettings(u, rawDefP) ||
        (Boolean(rawChatP) && isProviderReadyInSettings(u, rawChatP)) ||
        Boolean(u.providers?.some((p) => p.id !== "bilibili" && p.hasKey));
      if (!hasAnyCloudOrSelected) {
        activeChatProviderId.set(readyAgent.id);
        activeChatModel.set("");
        try {
          const saved = await sipApi.saveSettings({
            subcast: {
              ...u.subcast,
              defaultProvider: readyAgent.id,
              defaultModel: "",
            },
          });
          unifiedSettings.set(saved);
        } catch {
          // Keep in-session agent selection even if persistence fails
        }
      }
    }
    if (!quiet) {
      notify(
        agents.length > 0
          ? `已检测到 ${agents.length} 个本机 AI Agent（${agents.map((a) => a.name).join("、")}）`
          : "未检测到本机 CLI Agent（可安装 Claude Code / Codex / Gemini CLI）"
      );
    }
  } catch (e) {
    if (!quiet) notify(`扫描本地 Agent 失败：${String(e)}`, "error");
  } finally {
    agentsScanning.set(false);
  }
}

export async function switchChatModel(providerId: string, model = "") {
  activeChatProviderId.set(providerId);
  activeChatModel.set(model);
  const u = unifiedSettings();
  if (!u) return;
  try {
    const saved = await sipApi.saveSettings({
      subcast: {
        ...u.subcast,
        chatProvider: providerId,
        chatModel: model,
      },
    });
    unifiedSettings.set(saved);
  } catch {
    // Keep in-session selection even if persistence fails
  }
}

const DEFAULT_SETTINGS_SUBTAB: Partial<Record<SettingsPrimarySectionId, string>> = {
  social: "x",
  books: "library",
  ai: "engines",
  voice: "asr",
};

export function resolveSettingsRoute(
  target: SettingsSectionId,
  explicitSubTab?: string
): { section: SettingsPrimarySectionId; subTab: string } {
  let section: SettingsPrimarySectionId;
  let inferredSub = "";
  switch (target) {
    case "weread":
      section = "books";
      inferredSub = "weread";
      break;
    case "x_bookmarks":
      section = "social";
      inferredSub = "x";
      break;
    case "asr":
      section = "voice";
      inferredSub = "asr";
      break;
    case "tts":
      section = "voice";
      inferredSub = "tts";
      break;
    case "mcp":
      section = "integrations";
      inferredSub = "";
      break;
    default:
      section = target;
      inferredSub = DEFAULT_SETTINGS_SUBTAB[target] ?? "";
      break;
  }
  return {
    section,
    subTab: explicitSubTab ?? inferredSub,
  };
}

export function navigateSettings(section: SettingsSectionId, subTab?: string) {
  const resolved = resolveSettingsRoute(section, subTab);
  settingsSection.set(resolved.section);
  settingsSubTab.set(resolved.subTab);
}

export interface SettingsReturnTarget {
  channel: ChannelSelection;
  preview: PreviewSessionState | null;
  articleId: string | null;
  article: RssArticle | null;
  streamFilter: ReturnType<typeof streamFilter>;
  streamModality: ReturnType<typeof streamModality>;
}

export const settingsReturnTarget = signal<SettingsReturnTarget | null>(null);

export function openSettingsPage(section: SettingsSectionId = "ai", subTab?: string) {
  const cur = activeChannel();
  if (cur.mode !== "settings") {
    settingsReturnTarget.set({
      channel: cur,
      preview: previewSession(),
      articleId: selectedArticleId(),
      article: activeArticle(),
      streamFilter: streamFilter(),
      streamModality: streamModality(),
    });
  }
  const resolved = resolveSettingsRoute(section, subTab);
  settingsSection.set(resolved.section);
  settingsSubTab.set(resolved.subTab);
  settingsOpen.set(false);
  void selectChannel({ mode: "settings", section: resolved.section, subTab: resolved.subTab, label: "设置" });
}

export async function returnFromSettings() {
  const snap = settingsReturnTarget();
  settingsReturnTarget.set(null);
  if (!snap || snap.channel.mode === "settings") {
    await selectChannel({ mode: "qiaomu", label: "精选栏目" });
    return;
  }
  activeChannel.set(snap.channel);
  streamFilter.set(snap.streamFilter);
  streamModality.set(snap.streamModality);
  previewSession.set(snap.preview);
  selectedArticleId.set(snap.articleId);
  activeArticle.set(snap.article);
}

export interface PreviewSessionState {
  kind: "media" | "rss" | "social";
  title: string;
  url: string;
  target?: DiscoverPreviewTarget;
  articles?: RssArticle[];
}

export interface DiscoverReturnState {
  tab: "overview" | "media" | "social" | "qiaomu" | "wechat" | "blogs" | "books" | "manage";
  socialPlatform?: string;
  readwiseMode?: "threads" | "tweets";
  readwiseLimit?: number;
  socialBrowseQuery?: string;
}

export const previewSession = signal<PreviewSessionState | null>(null);

function normUrlKey(u?: string | null): string {
  return (u ?? "").trim().replace(/\/+$/, "").toLowerCase();
}

function normTitleKey(t?: string | null): string {
  return (t ?? "").trim().replace(/\s+/g, "").toLowerCase();
}

/** Resolves the already-subscribed channel if the current previewSession matches a subscribed feed/source. */
export function findSubscribedChannelForPreview(): ChannelSelection | null {
  const sess = previewSession();
  if (!sess) return null;
  const target = sess.target;
  if (target?.kind === "qiaomu") {
    const q = qiaomuSources().find((s) => s.id === target.sourceId && s.subscribed);
    if (q) return { mode: "qiaomu", sourceId: q.id, label: q.name };
  }
  const urlKey = normUrlKey(sess.url);
  const titleKey = normTitleKey(sess.title);
  const isWechatLike =
    urlKey.includes("wechat2rss.bestblogs.dev") ||
    urlKey.includes("rss.t5t6.com/weread") ||
    urlKey.startsWith("wechat-mp://") ||
    urlKey.includes("mp.weixin.qq.com");

  const pf = personalFeeds().find((f) => {
    const fUrl = normUrlKey(f.url);
    if (urlKey && fUrl === urlKey) return true;
    if (isWechatLike && titleKey && normTitleKey(f.title) === titleKey) return true;
    return false;
  });
  if (pf) {
    return {
      mode: pf.feedKind === "social" ? "social" : "personal",
      feedId: pf.id,
      label: pf.title,
    };
  }
  if (titleKey) {
    const qByName = qiaomuSources().find(
      (s) => s.subscribed && normTitleKey(s.name) === titleKey,
    );
    if (qByName) {
      return { mode: "qiaomu", sourceId: qByName.id, label: qByName.name };
    }
  }
  return null;
}
export const pendingDiscoverPreview = signal<DiscoverPreviewTarget | null>(null);
export const pendingDiscoverReturn = signal<DiscoverReturnState | null>(null);
export const pendingDiscoverQiaomuDivider = signal<string | null>(null);
export const pendingDiscoverQuery = signal<string | null>(null);
export const pendingDiscoverBookQuery = signal<string | null>(null);
export const pendingHighlightFocus = signal<{ id: string; query: string } | null>(null);
export const pendingChatFocus = signal<string | null>(null);

export function requestChatFocus(targetKey: string) {
  const clean = targetKey.trim();
  if (clean) pendingChatFocus.set(clean);
}

export function openDiscoverPage(tab?: string, qiaomuDivider?: string, initialQuery?: string) {
  previewSession.set(null);
  if (qiaomuDivider) {
    pendingDiscoverQiaomuDivider.set(qiaomuDivider);
  }
  if (initialQuery !== undefined) {
    pendingDiscoverQuery.set(initialQuery.trim());
  }
  void selectChannel({ mode: "discover", tab, label: "探索发现" });
}

export function openDiscoverPreviewFromCommand(target: DiscoverPreviewTarget) {
  previewSession.set(null);
  pendingDiscoverPreview.set(target);
  void selectChannel({ mode: "discover", label: "探索发现" });
}

export function openDiscoverBookFromCommand(bookQuery: string) {
  previewSession.set(null);
  pendingDiscoverBookQuery.set(bookQuery.trim());
  void selectChannel({ mode: "discover", tab: "books", label: "探索发现" });
}

export async function openHighlightFromCommand(highlightId: string, rawQuery = "") {
  pendingHighlightFocus.set({ id: highlightId, query: rawQuery.trim() });
  await selectChannel({ mode: "highlights", label: t("nav.highlightsFull") });
}

export async function openArticleNotesFromKnowledge(articleId: string, sourceKind?: string) {
  await openArticleFromCommand(articleId, sourceKind);
  inspectorVisible.set(true);
  inspectorTab.set("notes");
}

export async function openEpisodeFromCommand(episodeId: string) {
  selectedEpisodeId.set(episodeId);
  if (activeChannel().mode !== "media") {
    await selectChannel({ mode: "media", label: "全部音视频" });
  }
  await openEpisode(episodeId);
}

export async function searchLibraryFromCommand(rawQuery: string) {
  const q = rawQuery.trim();
  const cur = activeChannel();
  const streamModes = new Set(["qiaomu", "personal", "social", "obsidian", "x_bookmarks", "bookmarks", "media"]);
  if (!streamModes.has(cur.mode)) {
    activeChannel.set({ mode: "qiaomu", label: "精选栏目" });
  }
  searchQuery.set(q);
  await loadCurrentStream(false);
}

export async function openArticleFromCommand(articleId: string, sourceKind?: string) {
  previewSession.set(null);
  const cur = activeChannel();
  const streamModes = new Set(["all", "qiaomu", "personal", "social", "obsidian", "x_bookmarks", "bookmarks"]);
  const targetChannel: ChannelSelection =
    sourceKind === "obsidian"
      ? { mode: "obsidian", label: "本地文件夹" }
      : sourceKind === "social"
        ? { mode: "social", label: "全部动态" }
        : sourceKind === "personal"
          ? { mode: "personal", label: "全部个人订阅" }
          : sourceKind === "x_bookmark"
            ? { mode: "x_bookmarks", label: "X 书签" }
            : { mode: "qiaomu", label: "精选栏目" };
  if (sourceKind === "social" && sipSettings().socialViewMode === "cards") {
    void updateSipTypography({ socialViewMode: "split" });
  }
  const switched = !streamModes.has(cur.mode) || (sourceKind && cur.mode !== targetChannel.mode);
  if (switched) {
    activeChannel.set(targetChannel);
    articles.set([]);
    moreArticles.set(false);
    pagingArticles.set(false);
  }
  await openArticle(articleId);
  if (switched) {
    void loadCurrentStream(false, articleId);
  }
}

export function returnFromPreview() {
  const sess = previewSession();
  previewSession.set(null);
  if (sess?.target) {
    pendingDiscoverPreview.set(sess.target);
  }
  void selectChannel({ mode: "discover", label: "探索发现" });
}

/** Opens a previewed media episode directly in MediaWorkspace without requiring a subscription first. */
export async function openPreviewEpisode(
  ep: MediaEpisode,
  showTitle?: string,
  allEpisodes?: MediaEpisode[],
  target?: DiscoverPreviewTarget
) {
  const list = allEpisodes && allEpisodes.length > 0 ? allEpisodes : [ep];
  const label = showTitle || ep.showTitle || "试听单集";
  previewSession.set({
    kind: "media",
    title: label,
    url: target?.kind === "media" ? target.input : ep.link || "",
    target,
  });
  moreEpisodes.set(false);
  pagingEpisodes.set(false);
  activeChannel.set({ mode: "media", label });
  episodes.set(list);
  ensureBilingualTitles(list.map((e) => ({ id: e.id, text: e.title })));
  selectedEpisodeId.set(ep.id);
  void openEpisode(ep.id);
}

/** Opens a previewed RSS / WeChat / Social article directly in ArticleReader without subscribing first. */
export async function openPreviewArticle(
  art: RssArticle,
  allArticles: RssArticle[],
  feedTitle: string,
  feedUrl: string,
  target?: DiscoverPreviewTarget
) {
  const list = allArticles.length > 0 ? allArticles : [art];
  previewSession.set({
    kind: target?.kind === "social" ? "social" : "rss",
    title: feedTitle,
    url: feedUrl,
    target,
    articles: list,
  });
  streamError.set(null);
  streamLoading.set(false);
  moreArticles.set(false);
  pagingArticles.set(false);
  activeChannel.set({ mode: "personal", label: feedTitle });
  articles.set(list);
  ensureBilingualTitles(
    list.filter((a) => !a.titleZh).map((a) => ({ id: a.id, text: a.title }))
  );
  await openArticle(art.id);
}

export async function loadHighlights(kind?: string, query?: string) {
  highlightsLoading.set(true);
  try {
    const res = await sipApi.listHighlights(kind, query);
    highlights.set(res.highlights);
  } catch (e) {
    notify(`加载摘录失败：${String(e)}`, "error");
  } finally {
    highlightsLoading.set(false);
  }
}

export async function loadVocabBook() {
  vocabLoading.set(true);
  try {
    const res = await sipApi.getVocabBook();
    vocabBook.set(res);
  } catch (e) {
    notify(`加载生词本失败：${String(e)}`, "error");
  } finally {
    vocabLoading.set(false);
  }
}

export async function reloadAfterCloudSync(app?: {
  subscriptionsChangedLocal?: boolean;
  mediaShowsChangedLocal?: boolean;
  readingStateChangedLocal?: boolean;
  highlightsChangedLocal?: boolean;
  vocabChangedLocal?: boolean;
  memoryChangedLocal?: boolean;
  settingsChangedLocal?: boolean;
}) {
  if (!app) return;
  try {
    if (app.subscriptionsChangedLocal || app.mediaShowsChangedLocal) {
      const data = await sipApi.bootstrap();
      qiaomuSources.set(data.qiaomuSources);
      personalFeeds.set(data.personalFeeds);
      feedFolders.set(data.folders ?? []);
      subscriptionOrder.set(data.subscriptionOrder ?? {});
      mediaShowGroups.set(data.showGroups ?? {});
      mediaShows.set(data.shows);
      if (data.mediaCollections) mediaCollections.set(data.mediaCollections);
    }
    if (app.readingStateChangedLocal) {
      void loadCurrentStream(false);
    }
    if (app.highlightsChangedLocal) {
      void loadHighlights();
    }
    if (app.vocabChangedLocal) {
      void loadVocabBook();
    }
    if (app.memoryChangedLocal || app.settingsChangedLocal) {
      void reloadSettings();
    }
  } catch {
    // Non-fatal background refresh
  }
}

let dailyBriefingPrewarmed = false;

export async function bootstrapApp() {
  streamLoading.set(true);
  streamError.set(null);
  startTaskPolling();
  if (!dailyBriefingPrewarmed) {
    dailyBriefingPrewarmed = true;
    // Silently prewarm today's bilingual AI briefing 4s after launch (single-flight deduplicated in Rust),
    // then silently prewarm L1 editorial images for instant video briefing setup.
    setTimeout(() => {
      void sipApi
        .getDailyBriefing({ force: false, useAi: true })
        .then((res) => {
          if (res?.date) {
            void import("./briefingVideo")
              .then((mod) => mod.loadBriefingVideoContext(res))
              .catch(() => {});
          }
        })
        .catch(() => {});
    }, 4000);
  }
  const bootSettingsEpoch = getSettingsWriteEpoch();
  try {
    const data = await sipApi.bootstrap();
    qiaomuSources.set(data.qiaomuSources);
    personalFeeds.set(data.personalFeeds);
    feedFolders.set(data.folders ?? []);
    subscriptionOrder.set(data.subscriptionOrder ?? {});
    mediaShowGroups.set(data.showGroups ?? {});
    mediaShows.set(data.shows);
    obsidianSources.set(data.obsidianSources ?? []);
    allLabels.set(data.allLabels ?? []);
    if (typeof data.vaultRevision === "number") {
      vaultRevision.set(data.vaultRevision);
    }
    if (typeof data.xBookmarkCount === "number") {
      xBookmarkCount.set(data.xBookmarkCount);
    }
    startXBookmarksWatcher(() => {
      if (activeChannel().mode === "x_bookmarks") {
        void loadCurrentStream(false);
      }
    });
    if (bootSettingsEpoch === getSettingsWriteEpoch()) {
      unifiedSettings.set(data.settings);
    }
    if (!uiLanguageTouchedByUser) {
      const normalizedLang = applySipUiLanguage(data.settings?.sip?.uiLanguage);
      void Storage.setItem("sip_ui_language", normalizedLang).catch(() => {});
    } else {
      const wantLang = currentUiLanguage();
      if (data.settings?.sip?.uiLanguage !== wantLang) {
        void updateSipTypography({ uiLanguage: wantLang });
      }
    }
    if (!appearanceTouchedByUser) {
      applySipAppearance(data.settings?.sip?.themeId, data.settings?.sip?.colorMode);
      void Storage.setItem(
        "sip_appearance",
        JSON.stringify({
          themeId: normalizeSipThemeId(data.settings?.sip?.themeId),
          colorMode: normalizeSipColorMode(data.settings?.sip?.colorMode),
        })
      ).catch(() => {});
    } else {
      const wantTheme = currentThemeId();
      const wantMode = currentColorMode();
      if (
        data.settings?.sip?.themeId !== wantTheme ||
        data.settings?.sip?.colorMode !== wantMode
      ) {
        void updateSipTypography({ themeId: wantTheme, colorMode: wantMode });
      }
    }
    hydrateBooksFromBootstrap(data);
    syncChatModelFromSettings(data.settings);
    if (data.settings?.sip) {
      sidebarWidth.set(data.settings.sip.sidebarWidth || 226);
      streamWidth.set(data.settings.sip.streamWidth || 320);
      mediaPanelWidth.set(data.settings.sip.mediaPanelWidth || 420);
      inspectorWidth.set(Math.max(INSPECTOR_MIN_WIDTH, data.settings.sip.inspectorWidth || INSPECTOR_DEFAULT_WIDTH));
    }

    // 首次打开空列表时，loadCurrentStream 自行同步。其余启动任务不等网络。
    const initialStream = loadCurrentStream(false);
    const initialSeq = streamReqSeq;

    // Wave 1 (+250ms): active fonts, knowledge counts, and background feed sync
    setTimeout(() => {
      const activeFonts = [
        data.settings?.sip?.fontFamily,
        data.bookAppearance?.fontFamily,
      ].filter((f): f is string => Boolean(f));
      void hydrateBuiltInFonts(activeFonts);
      void syncCustomFontsToNative(
        data.bookAppearance?.customFonts ?? [],
        data.bookServer?.baseUrl
      );
      void loadHighlights();
      void loadVocabBook();
      void initialStream.then((result) => {
        if (initialSeq === streamReqSeq && result !== "synced" && !streamError()) {
          void syncQiaomuCurrent(false, initialSeq);
        }
      });
    }, 250);

    // Wave 2 (+1200ms): slow system font scan, CLI agents, post-update What's New, silent OTA check, and fresh-user starter media
    setTimeout(() => {
      void loadSystemFonts(false);
      void scanLocalAgents(true);
      void checkPostUpdateNoticeOnStartup();
      void checkQuietUpdateOnStartup();
      void import("./firstTouch")
        .then((m) => {
          void m.hydrateShowcaseState();
          void m.seedStarterMediaIfFresh();
        })
        .catch(() => {});
    }, 1200);

    // Wave 3 (+4500ms): start periodic background auto-refresh across channels
    setTimeout(() => {
      startAutoFeedRefresh();
      const hasPersonalRss = personalFeeds().some((f) => f.feedKind !== "social");
      if (hasPersonalRss) {
        void runBackgroundFeedRefresh({ includeSlowChannels: false, skipQiaomu: true });
      }
    }, 4500);
    await initialStream;
  } catch (e) {
    streamError.set(`初始化失败：${String(e)}`);
    streamLoading.set(false);
  }
}

export async function openReadingGuide() {
  onboardingOpen.set(true);
  void scanLocalAgents(true);
  const readEpoch = getSettingsWriteEpoch();
  try {
    const fresh = await sipApi.getSettings();
    if (readEpoch === getSettingsWriteEpoch()) {
      unifiedSettings.set(fresh);
    }
  } catch {
    // Keep existing cached settings
  }
}

export async function downloadGuideModel() {
  onboardingOpen.set(false);
  try {
    await sipApi.downloadAsrModel("qwen3-asr");
    notify("正在下载离线转写模型，可在左下角查看进度");
  } catch (e) {
    notify(`下载失败：${String(e)}`, "error");
  }
}

export async function openSavedHub() {
  const s = sipSettings();
  if (lastSavedTab() === "x_bookmarks" && s.showXBookmarks !== false) {
    await selectChannel({ mode: "x_bookmarks", label: "X 书签" });
  } else {
    await selectChannel({ mode: "bookmarks", label: "收藏" });
  }
}

export async function openKnowledgeHub(preferred?: "highlights" | "vocab" | "stats") {
  const s = sipSettings();
  const isEnabled = (tab: "highlights" | "vocab" | "stats") => {
    if (tab === "highlights") return s.showHighlights !== false;
    if (tab === "vocab") return s.showVocab !== false;
    return s.showStats !== false;
  };
  const order: ("highlights" | "vocab" | "stats")[] = ["highlights", "vocab", "stats"];
  const candidate = preferred && isEnabled(preferred)
    ? preferred
    : isEnabled(lastKnowledgeTab())
      ? lastKnowledgeTab()
      : order.find(isEnabled);
  if (!candidate) return;
  if (candidate === "highlights") {
    await selectChannel({ mode: "highlights", label: "金句与海报" });
  } else if (candidate === "vocab") {
    await selectChannel({ mode: "vocab", label: "生词与闪卡" });
  } else {
    await selectChannel({ mode: "stats", label: "学习统计" });
  }
}

export async function selectChannel(next: ChannelSelection) {
  const current = activeChannel();
  flushActiveReadTracker();
  pausedReadTracker = null;
  previewSession.set(null);
  streamReqSeq++;
  articleReqSeq++;
  cancelScheduledPrefetch();
  searchOpen.set(false);
  streamSearchTimerClearer?.();
  if (next.mode !== "discover" || !pendingDiscoverPreview()) {
    pendingDiscoverReturn.set(null);
  }
  if (
    next.mode !== "settings" &&
    (next.mode !== current.mode ||
      ("feedId" in next ? next.feedId : undefined) !== ("feedId" in current ? current.feedId : undefined) ||
      ("sourceId" in next ? next.sourceId : undefined) !== ("sourceId" in current ? current.sourceId : undefined) ||
      ("divider" in next ? next.divider : undefined) !== ("divider" in current ? current.divider : undefined) ||
      ("groupName" in next ? next.groupName : undefined) !== ("groupName" in current ? current.groupName : undefined) ||
      ("platform" in next ? next.platform : undefined) !== ("platform" in current ? current.platform : undefined))
  ) {
    selectedArticleId.set(null);
    activeArticle.set(null);
    articleLoading.set(false);
    articleError.set(null);
    articles.set([]);
    moreArticles.set(false);
    pagingArticles.set(false);
  }
  activeChannel.set(next);
  titleQueue.clear();
  if (next.mode === "bookmarks" || next.mode === "x_bookmarks") {
    lastSavedTab.set(next.mode);
  } else if (next.mode === "highlights" || next.mode === "vocab" || next.mode === "stats") {
    lastKnowledgeTab.set(next.mode);
  }
  streamFilter.set("all");
  streamModality.set("all");
  socialPlatformFilter.set("all");
  hnSort.set("default");
  searchQuery.set("");
  streamError.set(null);
  if (next.mode === "highlights") {
    streamLoading.set(false);
    await loadHighlights();
    return;
  }
  if (next.mode === "vocab") {
    streamLoading.set(false);
    await loadVocabBook();
    return;
  }
  if (
    next.mode === "discover" ||
    next.mode === "recommend" ||
    next.mode === "walk" ||
    next.mode === "stats" ||
    next.mode === "books" ||
    next.mode === "book-reader"
  ) {
    streamLoading.set(false);
    return;
  }
  if (next.mode === "settings") {
    streamLoading.set(false);
    if (next.section) {
      navigateSettings(next.section, next.subTab);
    }
    void reloadSettings();
    if (localAgents().length === 0) void scanLocalAgents(true);
    return;
  }
  await loadCurrentStream(false);
}

const pendingTitleIds = new Set<string>();
const titleQueue = new Map<string, string>();
let titleFlushTimer: ReturnType<typeof setTimeout> | null = null;

function flushTitleQueue() {
  titleFlushTimer = null;
  if (titleQueue.size === 0) return;
  if (auxiliaryModelHealth.isCoolingDown("titleTranslate")) return;

  const batch: { id: string; text: string }[] = [];
  for (const [id, text] of titleQueue) {
    titleQueue.delete(id);
    if (translatedTitles()[id] || pendingTitleIds.has(id)) continue;
    pendingTitleIds.add(id);
    batch.push({ id, text });
    if (batch.length >= 24) break;
  }

  if (titleQueue.size > 0) {
    titleFlushTimer = setTimeout(flushTitleQueue, 80);
  }
  if (batch.length === 0) return;

  void sipApi
    .translateTitles(batch)
    .then((res) => {
      auxiliaryModelHealth.reportSuccess("titleTranslate");
      if (res.titles && Object.keys(res.titles).length > 0) {
        translatedTitles.update((prev) => ({ ...prev, ...res.titles }));
      }
    })
    .catch((err) => {
      auxiliaryModelHealth.reportFailure("titleTranslate", err);
    })
    .finally(() => {
      for (const b of batch) pendingTitleIds.delete(b.id);
    });
}

/**
 * Quietly translates ALL English episode/article titles to Chinese in auto-draining batches
 * (SQLite-cached on the Rust side — SubCast-style bilingual list with zero API key needed).
 */
export function ensureBilingualTitles(items: { id: string; text: string }[]) {
  if (sipSettings().autoTranslateTitles === false) return;
  const existing = translatedTitles();
  let added = 0;
  for (const it of items) {
    const clean = (it.text ?? "").trim();
    if (!it.id || !clean || existing[it.id] || pendingTitleIds.has(it.id) || titleQueue.has(it.id)) {
      continue;
    }
    const latin = (clean.match(/[A-Za-z]/g) ?? []).length;
    const cjk = (clean.match(/[\u4e00-\u9fff]/g) ?? []).length;
    if (latin >= 4 && cjk * 3 < latin) {
      titleQueue.set(it.id, clean);
      added++;
    }
  }
  if (added > 0 && !titleFlushTimer) {
    titleFlushTimer = setTimeout(flushTitleQueue, 40);
  }
}

/**
 * 强制重新翻译指定条目（跳过前后端缓存），用于用户修正误译或切换模型后单条重译。
 */
export async function retranslateTitles(items: { id: string; text: string }[]) {
  const valid = items
    .map((it) => ({ id: it.id, text: (it.text ?? "").trim() }))
    .filter((it) => Boolean(it.id && it.text));
  if (valid.length === 0) return;
  notify(valid.length === 1 ? "正在重新翻译标题…" : `正在重新翻译 ${valid.length} 条标题…`);
  for (const it of valid) pendingTitleIds.add(it.id);
  try {
    const res = await sipApi.translateTitles(valid, true);
    auxiliaryModelHealth.reportSuccess("titleTranslate");
    if (res.titles && Object.keys(res.titles).length > 0) {
      translatedTitles.update((prev) => ({ ...prev, ...res.titles }));
      notify("已更新标题翻译");
    } else {
      notify("未获取到新的标题译文，请检查翻译模型配置", "error");
    }
  } catch (err) {
    auxiliaryModelHealth.reportFailure("titleTranslate", err);
    notify(`重新翻译失败：${String(err)}`, "error");
  } finally {
    for (const it of valid) pendingTitleIds.delete(it.id);
  }
}

/**
 * 切换标题翻译模型或免费翻译引擎后，清空前端标题译文缓存并立即按新配置重译当前可见列表。
 */
export function invalidateTranslatedTitles() {
  if (titleFlushTimer) {
    clearTimeout(titleFlushTimer);
    titleFlushTimer = null;
  }
  titleQueue.clear();
  pendingTitleIds.clear();
  translatedTitles.set({});
  if (sipSettings().autoTranslateTitles === false) return;
  const eps = episodes();
  if (eps.length > 0) {
    ensureBilingualTitles(eps.map((ep) => ({ id: ep.id, text: ep.title })));
  }
  const arts = articles();
  if (arts.length > 0) {
    ensureBilingualTitles(
      arts.filter((a) => !a.titleZh).map((a) => ({ id: a.id, text: a.title }))
    );
  }
}

let streamReqSeq = 0;

export async function loadCurrentStream(remoteRefresh: boolean, preserveArticleId?: string) {
  const ch = activeChannel();
  if (ch.mode === "discover" || ch.mode === "walk") {
    return;
  }
  if (ch.mode === "highlights") {
    await loadHighlights();
    return;
  }
  if (ch.mode === "vocab") {
    await loadVocabBook();
    return;
  }
  if (ch.mode === "settings") {
    return;
  }
  const reqSeq = ++streamReqSeq;
  const query = searchQuery().trim();
  const keepReader = Boolean(preserveArticleId || query);
  const isStale = () => reqSeq !== streamReqSeq || activeChannel() !== ch ||
    (!isEffectiveMediaView() && searchQuery().trim() !== query);
  streamLoading.set(true);
  streamError.set(null);
  try {
    if (
      ch.mode === "media" ||
      (isUnifiedStreamChannel(ch) && streamModality() === "media")
    ) {
      const targetShowId = ch.mode === "media" ? ch.showId : undefined;
      const targetCollection = ch.mode === "media" ? ch.collection : undefined;
      if (remoteRefresh) {
        await sipApi.refreshMedia(targetShowId);
        const s = await sipApi.listShows();
        mediaShows.set(s.shows);
        if (s.collections) mediaCollections.set(s.collections);
      }
      if (isStale()) return;
      const generation=++mediaPage;
      moreEpisodes.set(false);
      pagingEpisodes.set(false);
      const res = await sipApi.listEpisodes(targetShowId, 80, 0, targetCollection);
      if(generation!==mediaPage || isStale())return;
      const allowedShowIds =
        ch.mode === "personal" && ch.groupName
          ? new Set((groupIndex().get(ch.groupName)?.shows ?? []).map((s) => s.id))
          : null;
      const scopedEpisodes = allowedShowIds
        ? res.episodes.filter((e) => allowedShowIds.has(e.showId))
        : res.episodes;
      moreEpisodes.set(res.hasMore);
      episodes.set(scopedEpisodes);
      ensureBilingualTitles(scopedEpisodes.map((e) => ({ id: e.id, text: e.title })));
      if (
        (!selectedEpisodeId() ||
          (targetShowId && activeEpisodeDetail()?.episode.showId !== targetShowId) ||
          (allowedShowIds && !scopedEpisodes.some((e) => e.id === selectedEpisodeId()))) &&
        scopedEpisodes.length > 0
      ) {
        void openEpisode(scopedEpisodes[0].id);
      } else if (
        remoteRefresh &&
        selectedEpisodeId() &&
        !scopedEpisodes.some((e) => e.id === selectedEpisodeId())
      ) {
        void openEpisode(selectedEpisodeId()!);
      }
    } else if (ch.mode === "all") {
      let totalAdded = 0;
      if (remoteRefresh) {
        const [qRes, pRes, sRes] = await Promise.allSettled([
          sipApi.syncQiaomu({ limit: 100 }).then((res) => {
            if (res.sources.length > 0) qiaomuSources.set(res.sources);
            return typeof res.sync.added === "number" ? res.sync.added : 0;
          }),
          sipApi.refreshPersonal().then((refRes) => {
            if (refRes?.personalFeeds) personalFeeds.set(refRes.personalFeeds);
            return typeof refRes?.added === "number" ? refRes.added : 0;
          }),
          sipApi.refreshSocial().then((refRes) => {
            if (refRes?.personalFeeds) personalFeeds.set(refRes.personalFeeds);
            return typeof refRes?.added === "number" ? refRes.added : 0;
          }),
        ]);
        for (const r of [qRes, pRes, sRes]) {
          if (r.status === "fulfilled") totalAdded += r.value;
        }
      }
      if (isStale()) return;
      const artGen = ++articlePageGen;
      moreArticles.set(false);
      pagingArticles.set(false);
      const res = (await fetchArticleListPage(ch, 0))!;
      if (artGen !== articlePageGen || isStale()) return;
      moreArticles.set(Boolean(res.hasMore));
      articles.set(res.articles);
      ensureBilingualTitles(
        res.articles
          .filter((a) => !a.titleZh)
          .map((a) => ({ id: a.id, text: a.title }))
      );
      if (
        res.articles.length === 0 &&
        !keepReader
      ) {
        selectedArticleId.set(null);
        activeArticle.set(null);
      } else if (
        res.articles.length > 0 &&
        !keepReader &&
        (!selectedArticleId() || !res.articles.some((a) => a.id === selectedArticleId()))
      ) {
        void openArticle(res.articles[0].id);
      }
      if (remoteRefresh) {
        notify(totalAdded > 0 ? `已更新，新增 ${totalAdded} 篇新内容` : "已是最新，暂无新内容");
      }
    } else if (ch.mode === "qiaomu") {
      if (remoteRefresh) {
        await syncQiaomuCurrent(true, reqSeq);
        return;
      }
      const artGen = ++articlePageGen;
      moreArticles.set(false);
      pagingArticles.set(false);
      const res = (await fetchArticleListPage(ch, 0))!;
      if (artGen !== articlePageGen || isStale()) return;
      moreArticles.set(Boolean(res.hasMore));
      articles.set(res.articles);
      ensureBilingualTitles(
        res.articles
          .filter((a) => !a.titleZh)
          .map((a) => ({ id: a.id, text: a.title }))
      );
      if (res.articles.length === 0 && !searchQuery().trim() && streamFilter() === "all") {
        await syncQiaomuCurrent("initial", reqSeq);
        return "synced" as const;
      }
      if (res.articles.length === 0 && !keepReader) {
        selectedArticleId.set(null);
        activeArticle.set(null);
      } else if (
        res.articles.length > 0 &&
        !keepReader &&
        (!selectedArticleId() || !res.articles.some((a) => a.id === selectedArticleId()))
      ) {
        void openArticle(res.articles[0].id);
      }
    } else if (ch.mode === "personal") {
      if (previewSession() && !remoteRefresh) {
        streamLoading.set(false);
        return;
      }
      let personalAdded = 0;
      if (remoteRefresh) {
        const refRes = await sipApi.refreshPersonal(ch.feedId);
        personalAdded = typeof refRes?.added === "number" ? refRes.added : 0;
        if (refRes?.personalFeeds) {
          personalFeeds.set(refRes.personalFeeds);
        } else {
          const boot = await sipApi.bootstrap();
          personalFeeds.set(boot.personalFeeds);
        }
      }
      if (isStale()) return;
      const artGen = ++articlePageGen;
      moreArticles.set(false);
      pagingArticles.set(false);
      const res = (await fetchArticleListPage(ch, 0))!;
      if (artGen !== articlePageGen || isStale()) return;
      moreArticles.set(Boolean(res.hasMore));
      articles.set(res.articles);
      ensureBilingualTitles(
        res.articles
          .filter((a) => !a.titleZh)
          .map((a) => ({ id: a.id, text: a.title }))
      );
      if (res.articles.length === 0 && !keepReader) {
        selectedArticleId.set(null);
        activeArticle.set(null);
      } else if (
        res.articles.length > 0 &&
        !keepReader &&
        (!selectedArticleId() || !res.articles.some((a) => a.id === selectedArticleId()))
      ) {
        void openArticle(res.articles[0].id);
      }
      if (remoteRefresh) {
        notify(
          personalAdded > 0 ? `已更新，新增 ${personalAdded} 篇新内容` : "已是最新，暂无新内容"
        );
      }
    } else if (ch.mode === "social") {
      const targetChannelPlatform = ch.platform;
      const targetFeedId = ch.feedId;
      if (targetChannelPlatform === "hn" && !targetFeedId) {
        articlePageGen++;
        moreArticles.set(false);
        pagingArticles.set(false);
        const res = await sipApi.fetchHnStories({ topic: "frontpage" });
        if (isStale()) return;
        const q = searchQuery().trim().toLowerCase();
        const f = streamFilter();
        const filtered = res.articles.filter((a) => {
          if (f === "unread" && a.isRead) return false;
          if (f === "bookmarked" && !a.isBookmarked) return false;
          if (q) {
            const hay = `${a.titleZh ?? ""} ${a.title} ${a.summary} ${a.link}`.toLowerCase();
            if (!hay.includes(q)) return false;
          }
          return true;
        });
        articles.set(filtered);
        ensureBilingualTitles(
          filtered
            .filter((a) => !a.titleZh)
            .map((a) => ({ id: a.id, text: a.title }))
        );
        if (
          !keepReader && sipSettings().socialViewMode !== "cards" &&
          filtered.length > 0 &&
          (!selectedArticleId() || !filtered.some((a) => a.id === selectedArticleId()))
        ) {
          void openArticle(filtered[0].id);
        }
        return;
      }
      let socialAdded = 0;
      if (remoteRefresh) {
        const refRes = await sipApi.refreshSocial(targetFeedId);
        socialAdded = typeof refRes?.added === "number" ? refRes.added : 0;
        if (refRes?.personalFeeds) {
          personalFeeds.set(refRes.personalFeeds);
        } else {
          const boot = await sipApi.bootstrap();
          personalFeeds.set(boot.personalFeeds);
        }
      }
      if (isStale()) return;
      const artGen = ++articlePageGen;
      moreArticles.set(false);
      pagingArticles.set(false);
      const res = (await fetchArticleListPage(ch, 0))!;
      if (artGen !== articlePageGen || isStale()) return;
      moreArticles.set(Boolean(res.hasMore));
      articles.set(res.articles);
      ensureBilingualTitles(
        res.articles
          .filter((a) => !a.titleZh)
          .map((a) => ({ id: a.id, text: a.title }))
      );
      const firstMatch =
        targetChannelPlatform && !targetFeedId
          ? res.articles.find(
              (a) => parseSocialMeta(a.socialMetaJson)?.platform === targetChannelPlatform
            ) ?? res.articles[0]
          : res.articles[0];
      if (
        !keepReader && sipSettings().socialViewMode !== "cards" &&
        firstMatch &&
        (!selectedArticleId() || !res.articles.some((a) => a.id === selectedArticleId()))
      ) {
        void openArticle(firstMatch.id);
      }
      if (remoteRefresh) {
        notify(
          socialAdded > 0 ? `已更新，新增 ${socialAdded} 条新动态` : "已是最新，暂无新动态"
        );
      }
    } else if (ch.mode === "obsidian") {
      if (remoteRefresh) {
        const resScan = await sipApi.scanObsidianSource(ch.sourceId);
        obsidianSources.set(resScan.sources);
      }
      if (isStale()) return;
      const artGen = ++articlePageGen;
      moreArticles.set(false);
      pagingArticles.set(false);
      const res = (await fetchArticleListPage(ch, 0))!;
      if (artGen !== articlePageGen || isStale()) return;
      moreArticles.set(Boolean(res.hasMore));
      articles.set(res.articles);
      if (res.articles.length === 0 && !keepReader) {
        selectedArticleId.set(null);
        activeArticle.set(null);
      } else if (!selectedArticleId() && res.articles.length > 0 && !keepReader) {
        void openArticle(res.articles[0].id);
      }
    } else if (ch.mode === "x_bookmarks") {
      if (remoteRefresh) {
        const st = await refreshXStatus(false);
        if (st?.apiConnected) {
          const r = await sipApi.syncXViaApi(2);
          notify(`X API 同步完成：新增 ${r.imported} 条，更新 ${r.updated} 条`);
        } else if (st?.nativeXConnected) {
          const r = await sipApi.syncXViaNative(2);
          notify(`X 书签同步完成：新增 ${r.imported} 条，更新 ${r.updated} 条`);
        } else {
          notify("已刷新本地 X 书签（可在设置中一键登录 X 账号或通过乔木剪藏同步）");
        }
        await refreshXStatus(false);
      } else {
        void refreshXStatus(false);
      }
      if (isStale()) return;
      const artGen = ++articlePageGen;
      moreArticles.set(false);
      pagingArticles.set(false);
      const res = (await fetchArticleListPage(ch, 0))!;
      if (artGen !== articlePageGen || isStale()) return;
      moreArticles.set(Boolean(res.hasMore));
      articles.set(res.articles);
      ensureBilingualTitles(
        res.articles
          .filter((a) => !a.titleZh)
          .map((a) => ({ id: a.id, text: a.title }))
      );
      if (res.articles.length === 0 && !keepReader) {
        selectedArticleId.set(null);
        activeArticle.set(null);
      } else if (!keepReader && res.articles.length > 0 && (!selectedArticleId() || !res.articles.some((a) => a.id === selectedArticleId()))) {
        void openArticle(res.articles[0].id);
      }
    } else if (ch.mode === "bookmarks") {
      const artGen = ++articlePageGen;
      moreArticles.set(false);
      pagingArticles.set(false);
      const res = (await fetchArticleListPage(ch, 0))!;
      if (artGen !== articlePageGen || isStale()) return;
      moreArticles.set(Boolean(res.hasMore));
      articles.set(res.articles);
      ensureBilingualTitles(
        res.articles
          .filter((a) => !a.titleZh)
          .map((a) => ({ id: a.id, text: a.title }))
      );
      if (res.articles.length === 0 && !keepReader) {
        selectedArticleId.set(null);
        activeArticle.set(null);
      } else if (!keepReader && res.articles.length > 0 && (!selectedArticleId() || !res.articles.some((a) => a.id === selectedArticleId()))) {
        void openArticle(res.articles[0].id);
      }
    }
  } catch (e) {
    if (!isStale()) {
      const msg = String(e);
      streamError.set(msg);
      notify(msg, "error");
    }
  } finally {
    if (!isStale()) streamLoading.set(false);
  }
}

export async function syncQiaomuCurrent(showFeedback: boolean | "initial", expectedSeq?: number) {
  const ch = activeChannel();
  if (ch.mode !== "qiaomu") return;
  const reqSeq = expectedSeq ?? streamReqSeq;
  const isStale = () => reqSeq !== streamReqSeq || activeChannel() !== ch;
  if (showFeedback) streamLoading.set(true);
  try {
    const res = await sipApi.syncQiaomu({
      sourceId: ch.sourceId,
      divider: ch.divider,
      syncSources: qiaomuSources().length === 0 || (showFeedback && !ch.divider && !ch.sourceId),
      limit: ch.sourceId ? 50 : 100,
    });
    if (res.sources.length > 0) {
      qiaomuSources.set(res.sources);
    }
    if (isStale()) return;
    const artGen = ++articlePageGen;
    moreArticles.set(false);
    pagingArticles.set(false);
    const list = (await fetchArticleListPage(ch, 0))!;
    if (artGen !== articlePageGen || isStale()) return;
    moreArticles.set(Boolean(list.hasMore));
    articles.set(list.articles);
    ensureBilingualTitles(
      list.articles
        .filter((a) => !a.titleZh)
        .map((a) => ({ id: a.id, text: a.title }))
    );
    if (!selectedArticleId() && !searchQuery().trim() && list.articles.length > 0) {
      void openArticle(list.articles[0].id);
    }
    const added = typeof res.sync.added === "number" ? res.sync.added : res.sync.count;
    if (showFeedback === true) {
      notify(added > 0 ? `已更新，新增 ${added} 篇新内容` : "已是最新，暂无新内容");
    }
  } catch (e) {
    if (showFeedback && !isStale()) {
      streamError.set(String(e));
      notify(`同步失败：${String(e)}`, "error");
    }
  } finally {
    if (showFeedback && !isStale()) streamLoading.set(false);
  }
}

// ── Tiered Background Auto-Refresh Across Channels ───────────────────────────
const AUTO_REFRESH_INTERVAL_MS = 15 * 60 * 1000;
let autoRefreshTimer: ReturnType<typeof setInterval> | null = null;
let autoRefreshInFlight = false;
let autoRefreshTickCount = 0;

async function refreshVisibleArticleStreamSilently(expectedChannel: ChannelSelection) {
  if (activeChannel() !== expectedChannel || searchQuery().trim()) return;
  const artGen = ++articlePageGen;
  const list = await fetchArticleListPage(expectedChannel, 0);
  if (!list || artGen !== articlePageGen || activeChannel() !== expectedChannel) return;
  moreArticles.set(Boolean(list.hasMore));
  articles.set(list.articles);
  ensureBilingualTitles(
    list.articles
      .filter((a) => !a.titleZh)
      .map((a) => ({ id: a.id, text: a.title }))
  );
}

export async function runBackgroundFeedRefresh(opts?: {
  includeSlowChannels?: boolean;
  skipQiaomu?: boolean;
}) {
  if (autoRefreshInFlight || streamLoading()) return;
  autoRefreshInFlight = true;
  const includeSlow = opts?.includeSlowChannels ?? true;
  const skipQiaomu = opts?.skipQiaomu ?? false;
  let qiaomuAdded = 0;
  let personalAdded = 0;
  let socialAdded = 0;
  let mediaUpdated = false;
  try {
    const fastTasks: Promise<void>[] = [];
    if (!skipQiaomu) {
      fastTasks.push(
        sipApi
          .syncQiaomu({ limit: 100 })
          .then((res) => {
            if (res.sources.length > 0) qiaomuSources.set(res.sources);
            qiaomuAdded = typeof res.sync.added === "number" ? res.sync.added : 0;
          })
          .catch(() => {})
      );
    }
    if (personalFeeds().some((f) => f.feedKind !== "social")) {
      fastTasks.push(
        sipApi
          .refreshPersonal()
          .then((res) => {
            if (res?.personalFeeds) personalFeeds.set(res.personalFeeds);
            personalAdded = typeof res?.added === "number" ? res.added : 0;
          })
          .catch(() => {})
      );
    }
    if (obsidianSources().length > 0) {
      fastTasks.push(
        sipApi
          .scanObsidianSource()
          .then((res) => {
            obsidianSources.set(res.sources);
          })
          .catch(() => {})
      );
    }
    if (includeSlow) {
      if (personalFeeds().some((f) => f.feedKind === "social")) {
        fastTasks.push(
          sipApi
            .refreshSocial()
            .then((res) => {
              if (res?.personalFeeds) personalFeeds.set(res.personalFeeds);
              socialAdded = typeof res?.added === "number" ? res.added : 0;
            })
            .catch(() => {})
        );
      }
      if (mediaShows().length > 0) {
        const prevCount = mediaShows().reduce((acc, s) => acc + (s.unplayed || 0), 0);
        fastTasks.push(
          sipApi
            .refreshMedia()
            .then((res) =>
              sipApi.listShows().then((s) => ({
                shows: s.shows,
                added: typeof res?.added === "number" ? res.added : 0,
              }))
            )
            .then(({ shows, added }) => {
              mediaShows.set(shows);
              const nextCount = shows.reduce((acc, sh) => acc + (sh.unplayed || 0), 0);
              if (added > 0 || nextCount > prevCount) mediaUpdated = true;
            })
            .catch(() => {})
        );
      }
    }
    await Promise.allSettled(fastTasks);

    const ch = activeChannel();
    if (ch.mode === "qiaomu" && qiaomuAdded > 0) {
      await refreshVisibleArticleStreamSilently(ch);
      notify(`精选栏目已自动更新，新增 ${qiaomuAdded} 篇新内容`);
    } else if (ch.mode === "personal" && personalAdded > 0) {
      await refreshVisibleArticleStreamSilently(ch);
      notify(`个人订阅已自动更新，新增 ${personalAdded} 篇新内容`);
    } else if (ch.mode === "social" && socialAdded > 0) {
      await refreshVisibleArticleStreamSilently(ch);
      notify(`社交动态已自动更新，新增 ${socialAdded} 条新动态`);
    } else if (ch.mode === "all") {
      const total = qiaomuAdded + personalAdded + socialAdded;
      if (total > 0) {
        await refreshVisibleArticleStreamSilently(ch);
        notify(`已自动更新，新增 ${total} 篇新内容`);
      }
    } else if (ch.mode === "media" && mediaUpdated && !searchQuery().trim()) {
      const targetShowId = ch.showId;
      const targetCollection = ch.collection;
      const res = await sipApi.listEpisodes(targetShowId, 80, 0, targetCollection);
      if (activeChannel() === ch) {
        moreEpisodes.set(res.hasMore);
        episodes.set(res.episodes);
        ensureBilingualTitles(res.episodes.map((e) => ({ id: e.id, text: e.title })));
        notify("音视频订阅已自动更新");
      }
    }
  } finally {
    autoRefreshInFlight = false;
  }
}

export function startAutoFeedRefresh() {
  if (autoRefreshTimer) return;
  autoRefreshTimer = setInterval(() => {
    autoRefreshTickCount += 1;
    // Fast channels (精选栏目 / 个人 RSS / 本地文件夹) every 15 min;
    // Slow / rate-limited channels (社交动态 / 音视频) every 30 min.
    void runBackgroundFeedRefresh({
      includeSlowChannels: autoRefreshTickCount % 2 === 0,
    });
  }, AUTO_REFRESH_INTERVAL_MS);
}

// ── Keyboard Navigation (j / k / e / s / l) ───────────────────────────────────
function getNavigableEpisodes() {
  const q = searchQuery().trim().toLowerCase();
  const f = streamFilter();
  return episodes().filter((ep) => {
    if (f === "transcribed" && !ep.hasTranscript) return false;
    if (f === "unread" && isEpisodeWatched(ep)) return false;
    if (q) {
      const hay = `${ep.title} ${translatedTitles()[ep.id] ?? ""} ${ep.showTitle ?? ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export const visibleArticles = computed(() => {
  const list = articles();
  const ch = activeChannel();
  const isSoc = ch.mode === "social" || (isUnifiedStreamChannel(ch) && streamModality() === "social");
  if (!isSoc) return list;
  const channelPlat = ch.mode === "social" && !ch.feedId ? ch.platform : undefined;
  const pf = channelPlat || socialPlatformFilter();
  const originalOnly = Boolean(sipSettings().socialOriginalOnly);
  let out =
    (!pf || pf === "all") && !originalOnly
      ? list
      : list.filter((a) => {
          const m = parseSocialMeta(a.socialMetaJson);
          if (pf && pf !== "all" && m?.platform !== pf) return false;
          if (originalOnly && m?.isRepost) return false;
          return true;
        });
  const sortBy = hnSort();
  const isHn = pf === "hn" || (ch.mode === "social" && Boolean(ch.feedId) && socialFeeds().find((p) => p.id === ch.feedId)?.platform === "hn");
  if (isHn && sortBy !== "default") {
    out = [...out].sort((a, b) => {
      const ma = parseSocialMeta(a.socialMetaJson);
      const mb = parseSocialMeta(b.socialMetaJson);
      if (sortBy === "points") return (mb?.likes ?? 0) - (ma?.likes ?? 0);
      return (mb?.replies ?? 0) - (ma?.replies ?? 0);
    });
  }
  return out;
});

export function hasNextStreamArticle(): boolean {
  const ch = activeChannel();
  if (ch.mode === "walk" || ("fromWalk" in ch && ch.fromWalk) || ch.mode === "media") return false;
  const list = visibleArticles();
  const idx = list.findIndex((a) => a.id === selectedArticleId());
  return idx >= 0 && idx < list.length - 1;
}

export function navigateStream(delta: 1 | -1) {
  const ch = activeChannel();
  if (ch.mode === "walk" || ("fromWalk" in ch && ch.fromWalk) || ch.mode === "highlights" || ch.mode === "vocab") return;
  if (ch.mode === "media") {
    const list = getNavigableEpisodes();
    if (list.length === 0) return;
    const idx = list.findIndex((e) => e.id === selectedEpisodeId());
    const nextIdx =
      idx === -1 ? 0 : Math.max(0, Math.min(list.length - 1, idx + delta));
    if (nextIdx !== idx) void openEpisode(list[nextIdx].id);
  } else {
    const list = visibleArticles();
    if (list.length === 0) return;
    const idx = list.findIndex((a) => a.id === selectedArticleId());
    const nextIdx =
      idx === -1 ? 0 : Math.max(0, Math.min(list.length - 1, idx + delta));
    if (delta > 0 && nextIdx >= list.length - 3 && moreArticles() && !pagingArticles()) {
      void loadOlderArticles();
    }
    if (nextIdx !== idx) void openArticle(list[nextIdx].id);
  }
}

export async function archiveAndAdvance() {
  const art = activeArticle();
  if (!art) return;
  const ch = activeChannel();
  const canAdvance = hasNextStreamArticle();
  if (!art.isRead) {
    await toggleArticleRead(art);
  }
  if (ch.mode === "walk" || ("fromWalk" in ch && ch.fromWalk)) {
    notify("已归档");
    return;
  }
  if (canAdvance) {
    notify("已归档，切换下一篇");
    navigateStream(1);
  } else {
    notify("已归档（已是最后一篇）");
  }
}

const articleChatMemory = new Map<string, ChatTurn[]>();
const MAX_ARTICLE_CHAT_CACHE = 64;

function rememberArticleChat(id: string, turns: ChatTurn[]) {
  if (articleChatMemory.has(id)) articleChatMemory.delete(id);
  articleChatMemory.set(id, turns);
  if (articleChatMemory.size > MAX_ARTICLE_CHAT_CACHE) {
    const oldest = articleChatMemory.keys().next().value;
    if (oldest) articleChatMemory.delete(oldest);
  }
}

// Track dwell time & quick-skip signals purely locally for "为你推荐" & "学习统计"
interface ReadTrackerSnapshot {
  itemId: string;
  sourceId: string;
  sourceTitle: string;
  title: string;
  modality: "article" | "social";
  startedAt: number;
}

const ARTICLE_STREAM_MODES = new Set([
  "qiaomu",
  "personal",
  "social",
  "obsidian",
  "x_bookmarks",
  "bookmarks",
]);

let activeReadTracker: ReadTrackerSnapshot | null = null;
let pausedReadTracker: Omit<ReadTrackerSnapshot, "startedAt"> | null = null;
const attemptedFulltextIds = new Set<string>();
const inFlightFulltextIds = new Set<string>();
export const fulltextLoadingArticleId = signal<string | null>(null);
export const fulltextErrorById = signal<Record<string, string>>({});

export async function hydrateArticleFulltext(
  article: RssArticle,
  opts?: { force?: boolean; silent?: boolean }
): Promise<boolean> {
  if (!isWebArticleEligibleForFulltext(article)) return false;
  const force = Boolean(opts?.force);
  const silent = Boolean(opts?.silent);
  const id = article.id;
  if (inFlightFulltextIds.has(id)) return false;

  attemptedFulltextIds.add(id);
  inFlightFulltextIds.add(id);
  fulltextLoadingArticleId.set(id);
  fulltextErrorById.update((prev) => {
    if (!prev[id]) return prev;
    const next = { ...prev };
    delete next[id];
    return next;
  });

  try {
    const res = await sipApi.fetchArticleFulltext(article.link, id);
    const fetchedHtml = res?.contentHtml?.trim() || "";
    const latestCurrent =
      activeArticle()?.id === id ? activeArticle()!.contentHtml : article.contentHtml;
    if (shouldAcceptFulltextReplacement(latestCurrent, fetchedHtml, force)) {
      patchArticleContentHtml(id, fetchedHtml);
      if (!silent) {
        notify("已提取原文全文");
      }
      return true;
    }
    const msg = "未能从原网页提取到更完整的正文，可直接打开原文查看。";
    fulltextErrorById.update((prev) => ({ ...prev, [id]: msg }));
    if (!silent) {
      notify(msg, "info");
    }
    return false;
  } catch (e) {
    const raw = String(e).replace(/^Error:\s*/i, "").trim();
    const msg = raw ? `全文提取受限：${raw}` : "原文全文提取受限，可直接打开原文查看。";
    fulltextErrorById.update((prev) => ({ ...prev, [id]: msg }));
    if (!silent) {
      notify(msg, "error");
    }
    return false;
  } finally {
    inFlightFulltextIds.delete(id);
    if (fulltextLoadingArticleId() === id) {
      fulltextLoadingArticleId.set(null);
    }
  }
}

export function flushActiveReadTracker() {
  if (!activeReadTracker) return;
  const elapsedSec = Math.round((Date.now() - activeReadTracker.startedAt) / 1000);
  const prev = activeReadTracker;
  activeReadTracker = null;
  if (elapsedSec >= 8) {
    void sipApi
      .recordLearningHeartbeat({
        modality: prev.modality,
        itemId: prev.itemId,
        sourceId: prev.sourceId,
        sourceTitle: prev.sourceTitle,
        itemTitle: prev.title,
        seconds: Math.min(120, elapsedSec),
      })
      .catch(() => {});
  }
  if (elapsedSec >= 15) {
    void sipApi
      .recordBehaviorEvent({
        itemId: prev.itemId,
        itemKind: "article",
        sourceId: prev.sourceId,
        eventType: elapsedSec >= 90 ? "complete" : "dwell",
        value: Math.min(1200, elapsedSec),
        metaText: prev.title,
      })
      .catch(() => {});
  } else if (elapsedSec >= 1 && elapsedSec < 8) {
    void sipApi
      .recordBehaviorEvent({
        itemId: prev.itemId,
        itemKind: "article",
        sourceId: prev.sourceId,
        eventType: "skip",
        value: elapsedSec,
        metaText: prev.title,
      })
      .catch(() => {});
  }
}

export function handleAppLifecycleChange(state: string) {
  if (state !== "active") {
    if (activeReadTracker) {
      pausedReadTracker = {
        itemId: activeReadTracker.itemId,
        sourceId: activeReadTracker.sourceId,
        sourceTitle: activeReadTracker.sourceTitle,
        title: activeReadTracker.title,
        modality: activeReadTracker.modality,
      };
      flushActiveReadTracker();
    }
    return;
  }
  if (
    !activeReadTracker &&
    pausedReadTracker &&
    ARTICLE_STREAM_MODES.has(activeChannel().mode) &&
    selectedArticleId() === pausedReadTracker.itemId
  ) {
    activeReadTracker = {
      ...pausedReadTracker,
      startedAt: Date.now(),
    };
    pausedReadTracker = null;
  }
}

function updateFolderUnread(sourceId: string, change: number | "clear") {
  obsidianSources.update(sources => sources.map(s => s.id !== sourceId ? s : {
    ...s, unreadCount: change === "clear" ? 0 : Math.max(0, s.unreadCount + change),
  }));
}

function adjustSourceUnread(origin: string, sourceId: string, delta: number) {
  if (!sourceId || delta === 0) return;
  if (origin === "obsidian") {
    updateFolderUnread(sourceId, delta);
  } else if (origin === "personal" || origin === "social") {
    personalFeeds.update((feeds) =>
      feeds.map((f) =>
        f.id !== sourceId
          ? f
          : { ...f, unreadCount: Math.max(0, (f.unreadCount ?? 0) + delta) }
      )
    );
  } else if (origin === "qiaomu") {
    qiaomuSources.update((sources) =>
      sources.map((s) =>
        s.id !== sourceId
          ? s
          : { ...s, unreadCount: Math.max(0, (s.unreadCount ?? 0) + delta) }
      )
    );
  }
}

export function syncEpisodeProgressResult(
  episodeId: string,
  seconds: number,
  res?: {
    episodeId?: string;
    showId?: string;
    progress?: number;
    duration?: number | null;
    watchedOverride?: string | null;
    unplayed?: number;
  }
) {
  const canonicalId = res?.episodeId || episodeId;
  const nextProgress = typeof res?.progress === "number" ? res.progress : seconds;
  const hasWatchedOverride = res !== undefined && "watchedOverride" in res;
  const hasDuration = typeof res?.duration === "number" && res.duration > 0;

  episodes.update((list) =>
    list.map((ep) =>
      ep.id === episodeId || ep.id === canonicalId
        ? {
            ...ep,
            progress: nextProgress,
            ...(hasDuration ? { duration: res!.duration } : {}),
            ...(hasWatchedOverride ? { watchedOverride: res!.watchedOverride ?? null } : {}),
          }
        : ep
    )
  );

  const cur = activeEpisodeDetail();
  if (cur && (cur.episode.id === episodeId || cur.episode.id === canonicalId)) {
    activeEpisodeDetail.set({
      ...cur,
      episode: {
        ...cur.episode,
        progress: nextProgress,
        ...(hasDuration ? { duration: res!.duration } : {}),
        ...(hasWatchedOverride ? { watchedOverride: res!.watchedOverride ?? null } : {}),
      },
    });
  }

  if (res?.showId && typeof res.unplayed === "number") {
    const sid = res.showId;
    const nextUnplayed = Math.max(0, res.unplayed);
    mediaShows.update((list) =>
      list.map((s) => (s.id === sid ? { ...s, unplayed: nextUnplayed } : s))
    );
  }
}

export async function markShowAllWatched(showId: string, label: string, isVideo = false) {
  try {
    const res = await sipApi.markShowWatched(showId);
    if (Array.isArray(res.shows)) {
      mediaShows.set(res.shows);
    } else {
      mediaShows.update((list) =>
        list.map((s) => (s.id === showId ? { ...s, unplayed: 0 } : s))
      );
    }
    episodes.update((list) =>
      list.map((ep) => (ep.showId === showId ? { ...ep, watchedOverride: "done" } : ep))
    );
    const cur = activeEpisodeDetail();
    if (cur && cur.episode.showId === showId) {
      activeEpisodeDetail.set({
        ...cur,
        episode: { ...cur.episode, watchedOverride: "done" },
      });
    }
    const verb = isVideo ? "已看" : "已听";
    notify(res.count > 0 ? `已将「${label}」${res.count} 集标为${verb}` : `「${label}」暂无未${isVideo ? "看" : "听"}单集`);
  } catch (e) {
    notify(`标为已听失败：${String(e)}`, "error");
  }
}

let articleReqSeq = 0;

export async function openArticle(id: string) {
  const reqSeq = ++articleReqSeq;
  cancelScheduledPrefetch();
  pausedReadTracker = null;
  if (activeReadTracker && activeReadTracker.itemId !== id) {
    flushActiveReadTracker();
  }
  selectedArticleId.set(id);
  articleError.set(null);
  articleChat.set(articleChatMemory.get(id) ?? []);
  // Check in-memory preview articles first so unsubscribed RSS/WeChat/Social preview items open smoothly
  const previewHit = previewSession()?.articles?.find((a) => a.id === id);
  if (previewHit) {
    activeReadTracker = {
      itemId: previewHit.id,
      sourceId: previewHit.sourceId,
      sourceTitle: previewHit.sourceName,
      title: previewHit.titleZh || previewHit.title,
      modality: previewHit.origin === "social" ? "social" : "article",
      startedAt: Date.now(),
    };
    activeArticle.set({ ...previewHit, isRead: true });
    articleVersion.set("original");
    articleLoading.set(false);
    // Lazily enrich short, image-only, or truncated RSS/briefing excerpts from the original URL
    if (needsFulltextEnrichment(previewHit)) {
      void hydrateArticleFulltext(previewHit, { silent: true });
    }
    return;
  }

  // 缓存提供正文，列表提供用户最近修改的标记。
  const prefetched = getPrefetchedArticle(id);
  const listed = articles().find((a) => a.id === id);
  const stub = prefetched?.article ?? listed;
  const wasUnread = listed?.isRead === false;
  const initiallyBookmarked = listed?.isBookmarked ?? stub?.isBookmarked;
  if (stub) {
    activeReadTracker = {
      itemId: stub.id,
      sourceId: stub.sourceId,
      sourceTitle: stub.sourceName,
      title: stub.rewriteTitle || stub.titleZh || stub.title,
      modality: stub.origin === "social" ? "social" : "article",
      startedAt: Date.now(),
    };
    activeArticle.set({ ...stub, isRead: true, isBookmarked: initiallyBookmarked ?? false });
    if (prefetched) {
      rememberArticleChat(id, prefetched.chat);
      articleChat.set(prefetched.chat);
    }
    if (stub.rewriteBody) {
      articleVersion.set("rewrite");
    } else if (stub.translationMd) {
      articleVersion.set("translation");
    } else {
      articleVersion.set("original");
    }
  } else {
    activeArticle.set(null);
  }
  articleLoading.set(!prefetched);
  if (wasUnread) {
    articles.update((list) => list.map((a) => (a.id === id ? { ...a, isRead: true } : a)));
  }
  try {
    const { article: fetched, chat } = await sipApi.getArticle(id);
    if (wasUnread && stub) adjustSourceUnread(stub.origin, stub.sourceId, -1);
    if (reqSeq !== articleReqSeq || selectedArticleId() !== id) return;
    // 补全正文时保留等待期间手动修改的阅读、收藏标记。
    const current = activeArticle();
    const article = current?.id === id ? {
      ...fetched,
      isRead: current.isRead,
      isBookmarked: current.isBookmarked !== initiallyBookmarked ? current.isBookmarked : fetched.isBookmarked,
    } : fetched;
    setPrefetchedArticle(article, Array.isArray(chat) ? chat : []);
    if (!activeReadTracker || activeReadTracker.itemId !== article.id) {
      activeReadTracker = {
        itemId: article.id,
        sourceId: article.sourceId,
        sourceTitle: article.sourceName,
        title: article.rewriteTitle || article.titleZh || article.title,
        modality: article.origin === "social" ? "social" : "article",
        startedAt: Date.now(),
      };
    }
    activeArticle.set(article);
    // Auto-hydrate any web/RSS/briefing article (personal, newsletter_pool, qiaomu) whose
    // visible body text is empty, image-only, or truncated—measured by visible text, not raw HTML.
    if (
      !article.rewriteBody &&
      !article.translationMd &&
      needsFulltextEnrichment(article) &&
      !attemptedFulltextIds.has(article.id)
    ) {
      void hydrateArticleFulltext(article, { silent: true });
    }
    const persistedChat = Array.isArray(chat) ? chat : [];
    rememberArticleChat(id, persistedChat);
    articleChat.set(persistedChat);
    if (article.rewriteBody) {
      articleVersion.set("rewrite");
    } else if (article.translationMd) {
      articleVersion.set("translation");
    } else {
      articleVersion.set("original");
    }
    articles.update((list) =>
      list.map((a) =>
        a.id === id
          ? {
              ...a,
              isRead: article.isRead,
              isBookmarked: article.isBookmarked,
              title: article.title,
              titleZh: article.titleZh,
              summary: article.summary,
              image: article.image,
              contentHtml: article.contentHtml,
              readingMinutes: article.readingMinutes,
              socialMetaJson: article.socialMetaJson,
              hasRewrite: article.hasRewrite,
              hasTranslation: article.hasTranslation,
            }
          : a
      )
    );
    scheduleNextArticlesPrefetch({
      currentId: id,
      list: visibleArticles(),
      settings: sipSettings(),
      attemptedFulltextIds,
      onFulltextPatched: (targetId, html) => patchArticleContentHtml(targetId, html),
    });
  } catch (e) {
    if (wasUnread) {
      articles.update((list) => list.map((a) => (a.id === id ? { ...a, isRead: false } : a)));
      const current = activeArticle();
      if (reqSeq === articleReqSeq && current?.id === id) {
        activeArticle.set({ ...current, isRead: false });
      }
    }
    if (reqSeq === articleReqSeq) {
      const msg = String(e);
      if (!activeArticle()) articleError.set(msg);
      notify(`加载正文失败：${msg}`, "error");
    }
  } finally {
    if (reqSeq === articleReqSeq && selectedArticleId() === id) articleLoading.set(false);
  }
}

export function applyHydratedArticle(article: RssArticle) {
  if (!article?.id) return;
  articles.update((list) =>
    list.map((a) => (a.id === article.id ? { ...a, ...article } : a))
  );
  activeArticle.update((cur) =>
    cur && cur.id === article.id ? { ...cur, ...article } : cur
  );
}

export function patchArticleContentHtml(id: string, contentHtml: string) {
  if (!id || !contentHtml) return;
  patchPrefetchedArticleHtml(id, contentHtml);
  articles.update((list) =>
    list.map((a) => (a.id === id ? { ...a, contentHtml } : a))
  );
  activeArticle.update((cur) =>
    cur && cur.id === id ? { ...cur, contentHtml } : cur
  );
  previewSession.update((s) =>
    s?.articles
      ? {
          ...s,
          articles: s.articles.map((a) => (a.id === id ? { ...a, contentHtml } : a)),
        }
      : s
  );
}

export async function toggleArticleRead(article: RssArticle) {
  const next = !article.isRead;
  try {
    await sipApi.setArticleRead(article.id, next);
    adjustSourceUnread(article.origin, article.sourceId, next ? -1 : 1);
    articles.update((list) => list.map((a) => (a.id === article.id ? { ...a, isRead: next } : a)));
    const cur = activeArticle();
    if (cur && cur.id === article.id) {
      activeArticle.set({ ...cur, isRead: next });
    }
  } catch (e) {
    notify(`更新状态失败：${String(e)}`, "error");
  }
}

export async function toggleArticleBookmark(article: RssArticle) {
  const next = !article.isBookmarked;
  try {
    await sipApi.setArticleBookmark(article.id, next);
    articles.update((list) =>
      list.map((a) => (a.id === article.id ? { ...a, isBookmarked: next } : a))
    );
    const cur = activeArticle();
    if (cur && cur.id === article.id) {
      activeArticle.set({ ...cur, isBookmarked: next });
    }
    notify(next ? "已加入收藏夹" : "已取消收藏");
    if (next) {
      void sipApi
        .recordBehaviorEvent({
          itemId: article.id,
          itemKind: "article",
          sourceId: article.sourceId,
          eventType: "bookmark",
          value: 1,
          metaText: `${article.title} ${article.summary.slice(0, 120)}`,
        })
        .catch(() => {});
    }
  } catch (e) {
    notify(`收藏操作失败：${String(e)}`, "error");
  }
}

export const listedUnreadIds = computed(() => visibleArticles().filter((a) => !a.isRead).map((a) => a.id));

export async function markCurrentAllRead(scope: "channel" | "listed" = "channel") {
  const ch = activeChannel();
  if (isEffectiveMediaView()) return;
  try {
    const filtered = searchQuery().trim() || streamFilter() !== "all" || streamModality() !== "all" ||
      (ch.mode === "social" && (socialPlatformFilter() !== "all" || sipSettings().socialOriginalOnly));
    if (scope === "listed" || filtered) {
      const ids = listedUnreadIds();
      if (!ids.length) return;
      const res = await sipApi.batchMarkArticlesRead(ids);
      const selected = new Set(ids);
      articles.update((list) => list.map((a) => selected.has(a.id) ? { ...a, isRead: true } : a));
      const current = activeArticle();
      if (current && selected.has(current.id)) activeArticle.set({ ...current, isRead: true });
      personalFeeds.set(res.personalFeeds);
      if (res.obsidianSources) obsidianSources.set(res.obsidianSources);
      if (res.qiaomuSources) qiaomuSources.set(res.qiaomuSources);
      notify(res.count ? `已将 ${res.count} 篇文章标为已读` : "当前列表没有未读文章");
      return;
    }
    if (ch.mode === "personal" && ch.groupName) {
      const m = groupIndex().get(ch.groupName);
      const ids = [
        ...(m?.qiaomu.map((s) => s.id) ?? []),
        ...(m?.feeds.map((f) => f.id) ?? []),
        ...(m?.obsidian.map((o) => o.id) ?? []),
        ...(m?.socials.map((s) => s.id) ?? []),
      ];
      if (ids.length === 0) return;
      await batchMarkSourcesRead(ids);
      return;
    }
    if (ch.mode === "qiaomu" && ch.divider && !ch.sourceId) {
      const ids = qiaomuSources()
        .filter((s) => s.subscribed && s.divider === ch.divider)
        .map((s) => s.id);
      if (ids.length === 0) return;
      await batchMarkSourcesRead(ids);
      return;
    }
    if (ch.mode === "social" && ch.platform && !ch.feedId) {
      const ids = socialFeeds()
        .filter((f) => f.platform?.toLowerCase() === ch.platform?.toLowerCase())
        .map((f) => f.id);
      if (ids.length === 0) return;
      await batchMarkSourcesRead(ids);
      return;
    }
    if (ch.mode === "obsidian" && !ch.sourceId) {
      const ids = obsidianSources().map((o) => o.id);
      if (ids.length === 0) return;
      await batchMarkSourcesRead(ids);
      return;
    }
    if (ch.mode === "all") {
      const { count } = await sipApi.markAllRead({});
      personalFeeds.update((list) => list.map((f) => ({ ...f, unreadCount: 0 })));
      qiaomuSources.update((list) => list.map((s) => ({ ...s, unreadCount: 0 })));
      obsidianSources.update((list) => list.map((o) => ({ ...o, unreadCount: 0 })));
      if (activeChannel() !== ch) return;
      const current = activeArticle();
      if (current && articles().some((a) => a.id === current.id)) activeArticle.set({ ...current, isRead: true });
      articles.update((list) => list.map((a) => ({ ...a, isRead: true })));
      notify(`已将 ${count} 篇文章标记为已读`);
      return;
    }
    if (ch.mode === "x_bookmarks") {
      const { count } = await sipApi.markAllRead({ origin: "x_bookmark" });
      if (activeChannel() !== ch) return;
      const current = activeArticle();
      if (current && articles().some((a) => a.id === current.id)) activeArticle.set({ ...current, isRead: true });
      articles.update((list) => list.map((a) => ({ ...a, isRead: true })));
      notify(`已将 ${count} 条书签标记为已读`);
      return;
    }
    if (ch.mode !== "qiaomu" && ch.mode !== "personal" && ch.mode !== "obsidian" && ch.mode !== "social") return;
    const { count } = await sipApi.markAllRead({
      origin: ch.mode,
      sourceId: ch.mode === "personal" || ch.mode === "social" ? ch.feedId : ch.sourceId,
    });
    if (ch.mode === "obsidian" && ch.sourceId) updateFolderUnread(ch.sourceId, "clear");
    if (ch.mode === "personal" || ch.mode === "social") {
      if (ch.feedId) {
        personalFeeds.update((list) =>
          list.map((f) => (f.id === ch.feedId ? { ...f, unreadCount: 0 } : f))
        );
      } else {
        const wantSocial = ch.mode === "social";
        personalFeeds.update((list) =>
          list.map((f) => ((f.feedKind === "social") === wantSocial ? { ...f, unreadCount: 0 } : f))
        );
      }
    } else if (ch.mode === "qiaomu") {
      if (ch.sourceId) {
        qiaomuSources.update((list) =>
          list.map((s) => (s.id === ch.sourceId ? { ...s, unreadCount: 0 } : s))
        );
      } else {
        qiaomuSources.update((list) => list.map((s) => ({ ...s, unreadCount: 0 })));
      }
    }
    if (activeChannel() !== ch) return;
    const current = activeArticle();
    if (current && articles().some(a => a.id === current.id)) activeArticle.set({...current, isRead:true});
    articles.update((list) => list.map((a) => ({ ...a, isRead: true })));
    notify(`已将 ${count} 篇文章标记为已读`);
  } catch (e) {
    notify(`操作失败：${String(e)}`, "error");
  }
}

export async function askActiveArticle(question: string) {
  const art = activeArticle();
  const q = question.trim();
  if (!art || !q) return;
  const prevHistory = articleChat();
  const optimistic = [...prevHistory, { role: "user" as const, content: q }];
  articleChat.set(optimistic);
  articleChatMemory.set(art.id, optimistic);
  articleChatBusyId.set(art.id);
  const streamKey = `art-chat:${art.id}:${Date.now()}`;
  articleChatStream.set({ articleId: art.id, text: "" });
  const stopPoll = startAiStreamPoll(streamKey, (text) => {
    articleChatStream.set({ articleId: art.id, text });
  });
  try {
    const articleSnap =
      previewSession() || art.sourceId.startsWith("preview") || art.id.startsWith("clip:")
        ? art
        : undefined;
    const memoryPrefix =
      prevHistory.length === 0 ? formatAiMemoryPrefix(sipSettings().aiMemoryMarkdown) : "";
    const promptToSend = memoryPrefix ? `${memoryPrefix}${q}` : q;
    const res = await sipApi.askArticle(
      art.id,
      promptToSend,
      prevHistory.map((m) => ({ role: m.role, content: m.content })),
      activeChatProviderId() || undefined,
      activeChatModel() || undefined,
      streamKey,
      articleSnap
    );
    const rawChat: ChatTurn[] =
      Array.isArray(res.chat) && res.chat.length > 0
        ? res.chat
        : [...optimistic, { role: "assistant", content: res.answer, model: res.model }];
    const nextChat: ChatTurn[] = memoryPrefix
      ? rawChat.map((turn, i) =>
          i === prevHistory.length && turn.role === "user" && turn.content.startsWith(memoryPrefix)
            ? { ...turn, content: q }
            : turn
        )
      : rawChat;
    articleChatMemory.set(art.id, nextChat);
    if (activeArticle()?.id === art.id) {
      articleChat.set(nextChat);
    }
  } catch (e) {
    notify(String(e), "error");
    const errChat: ChatTurn[] = [
      ...optimistic,
      { role: "assistant", content: `抱歉，请求失败：${String(e)}` },
    ];
    articleChatMemory.set(art.id, errChat);
    if (activeArticle()?.id === art.id) {
      articleChat.set(errChat);
    }
  } finally {
    stopPoll();
    articleChatStream.set(null);
    if (articleChatBusyId() === art.id) articleChatBusyId.set(null);
  }
}

export async function clearActiveArticleChat() {
  const art = activeArticle();
  articleChat.set([]);
  if (!art) return;
  articleChatMemory.delete(art.id);
  try {
    await sipApi.clearArticleChat(art.id);
  } catch (e) {
    notify(`清空对话失败：${String(e)}`, "error");
  }
}

// ── Highlights & Quote Poster Actions ─────────────────────────────────────────
export async function saveHighlight(payload: Parameters<typeof sipApi.addHighlight>[0],message="已保存划线") {
  try {
    const { highlight } = await sipApi.addHighlight(payload);
    highlights.update((list) => [highlight, ...list]);
    articles.update((list) =>
      list.map((a) =>
        a.id === payload.sourceId ? { ...a, highlightCount: (a.highlightCount ?? 0) + 1 } : a
      )
    );
    notify(message);
    return highlight;
  } catch (e) {
    notify(`摘录失败：${String(e)}`, "error");
    return null;
  }
}

export async function addLocalFolder(folderPath: string, name: string) {
  const res = await sipApi.addObsidianSource({ folderPath, name, recursive: true, writebackMode: "readonly" });
  obsidianSources.set(res.sources);
  vaultRevision.set(res.scan.revision);
  void loadHighlights();
  await selectChannel({ mode: "obsidian", sourceId: res.source.id, label: res.source.name });
  notify(`已添加「${res.source.name}」，共 ${res.scan.indexed} 篇`);
}

const clippingUrls = new Set<string>();

export interface ClipArrivalHighlight {
  sourceId: string;
  sourceName: string;
  title: string;
  articleId?: string | null;
  pulse: boolean;
}

export const clipArrival = signal<ClipArrivalHighlight | null>(null);
let clipArrivalTimer: ReturnType<typeof setTimeout> | null = null;
let clipArrivalPulseInterval: ReturnType<typeof setInterval> | null = null;

function triggerClipArrival(sourceId: string, sourceName: string, title: string, articleId?: string | null) {
  if (clipArrivalTimer) clearTimeout(clipArrivalTimer);
  if (clipArrivalPulseInterval) clearInterval(clipArrivalPulseInterval);

  if (!sidebarVisible()) {
    sidebarVisible.set(true);
  }
  clipArrival.set({ sourceId, sourceName, title, articleId, pulse: true });

  let ticks = 0;
  clipArrivalPulseInterval = setInterval(() => {
    ticks += 1;
    const cur = clipArrival();
    if (!cur || cur.sourceId !== sourceId) {
      if (clipArrivalPulseInterval) clearInterval(clipArrivalPulseInterval);
      clipArrivalPulseInterval = null;
      return;
    }
    clipArrival.set({ ...cur, pulse: ticks % 2 === 0 });
  }, 520);

  clipArrivalTimer = setTimeout(() => {
    if (clipArrivalPulseInterval) clearInterval(clipArrivalPulseInterval);
    clipArrivalPulseInterval = null;
    clipArrivalTimer = null;
    clipArrival.set(null);
  }, 4800);
}

export async function clipExternalLinkToFolder(url: string) {
  const trimmed = (url || "").trim();
  if (!trimmed.startsWith("http://") && !trimmed.startsWith("https://")) {
    notify("请右键点击 http/https 外部链接进行抓取", "error");
    return null;
  }
  if (clippingUrls.has(trimmed)) {
    notify("该链接正在抓取中，请稍候…");
    return null;
  }
  clippingUrls.add(trimmed);
  notify("正在抓取链接…");
  try {
    const res = await sipApi.clipUrlToFolder(trimmed);
    obsidianSources.set(res.sources);
    const ch = activeChannel();
    if (ch.mode === "obsidian" && ch.sourceId === res.source.id) {
      void loadCurrentStream(false);
    }
    triggerClipArrival(res.source.id, res.source.name, res.title, res.article?.id ?? null);
    const imgHint = res.imageCount > 0 ? `（含 ${res.imageCount} 张图）` : "";
    notify(`已存入左侧「${res.source.name}」${imgHint}`, "info", {
      label: "立即查看",
      onPress: () => {
        clipArrival.set(null);
        void (async () => {
          await selectChannel({
            mode: "obsidian",
            sourceId: res.source.id,
            label: res.source.name,
          });
          if (res.article?.id) {
            void openArticle(res.article.id);
          }
        })();
      },
    });
    return res;
  } catch (e) {
    notify(`抓取失败：${String(e).replace(/^Error:\s*/i, "")}`, "error");
    return null;
  } finally {
    clippingUrls.delete(trimmed);
  }
}

export async function editLocalFolder(prefs: Pick<ObsidianSource, "id" | "name" | "writebackMode"> & { folderPath?: string }) {
  const { sources } = await sipApi.updateLocalFolder(prefs);
  obsidianSources.set(sources);
  const ch = activeChannel();
  if (ch.mode === "obsidian" && ch.sourceId === prefs.id) {
    activeChannel.set({ ...ch, label: prefs.name });
    if (prefs.folderPath) void loadCurrentStream(false);
  }
  articles.update(list => list.map(a => a.sourceId === prefs.id ? { ...a, sourceName: prefs.name } : a));
  const current = activeArticle();
  if (current?.sourceId === prefs.id) activeArticle.set({ ...current, sourceName: prefs.name });
}

export async function rescanObsidianSource(sourceId?: string) {
  try {
    const res = await sipApi.scanObsidianSource(sourceId);
    obsidianSources.set(res.sources);
    vaultRevision.set(res.scan.revision);
    void loadHighlights();
    if (activeChannel().mode === "obsidian") {
      void loadCurrentStream(false);
    }
    notify(`已更新（共 ${res.scan.indexed} 篇）`);
    return res.scan.indexed;
  } catch (e) {
    notify(`扫描失败：${String(e)}`, "error");
    return 0;
  }
}

export async function unmountObsidianSource(id: string) {
  try {
    const res = await sipApi.deleteObsidianSource(id);
    obsidianSources.set(res.sources);
    const ch = activeChannel();
    if (ch.mode === "obsidian" && ch.sourceId === id) {
      await selectChannel({ mode: "qiaomu", label: "精选栏目" });
    }
    notify("已取消订阅，原文件保留在本机");
    return true;
  } catch (e) {
    notify(`取消订阅失败：${String(e)}`, "error");
    return false;
  }
}

export async function saveArticleMeta(
  id: string,
  patch: { labels?: string[]; docNote?: string; triageStatus?: string }
) {
  try {
    const res = await sipApi.updateArticleMeta({ id, ...patch });
    if (res.allLabels) allLabels.set(res.allLabels);
    if (res.article) {
      const updated = res.article;
      const cur = activeArticle();
      if (cur && cur.id === id) {
        activeArticle.set({ ...cur, ...updated });
      }
      articles.update((list) =>
        list.map((a) =>
          a.id === id
            ? {
                ...a,
                labels: updated.labels,
                docNote: updated.docNote,
                triageStatus: updated.triageStatus,
                isRead: updated.isRead,
              }
            : a
        )
      );
      if (patch.docNote !== undefined || patch.labels !== undefined) {
        const docId = `docnote:${id}`;
        const trimmedNote = (updated.docNote ?? "").trim();
        if (trimmedNote) {
          const projected: HighlightItem = {
            id: docId,
            sourceKind: updated.origin === "obsidian" ? "obsidian" : "article",
            sourceId: id,
            sourceTitle: updated.titleZh || updated.title || "已保存文章",
            sourceAuthor: updated.sourceName || "",
            sourceUrl: updated.link || "",
            quoteOrig: "",
            quoteZh: "",
            note: trimmedNote,
            timeLabel: "",
            createdAt: Date.now(),
            color: "amber",
            tags: updated.labels ?? [],
            anchorJson: '{"kind":"doc_note"}',
            positionOrder: 0,
          };
          highlights.update((list) => {
            const exists = list.some((h) => h.id === docId);
            if (!exists) return [projected, ...list];
            return list.map((h) => (h.id === docId ? projected : h));
          });
        } else if (patch.docNote !== undefined) {
          highlights.update((list) => list.filter((h) => h.id !== docId));
        }
      }
    }
    return res.article;
  } catch (e) {
    notify(`更新笔记元数据失败：${String(e)}`, "error");
    return null;
  }
}

export async function updateHighlightNoteById(id: string, note: string): Promise<boolean> {
  const trimmed = note.trim();
  try {
    await sipApi.updateHighlightNote(id, trimmed);
    highlights.update((list) =>
      list.map((h) => (h.id === id ? { ...h, note: trimmed } : h))
    );
    if (id.startsWith("docnote:")) {
      const articleId = id.slice("docnote:".length);
      const nextNote = trimmed || null;
      const cur = activeArticle();
      if (cur && cur.id === articleId) {
        activeArticle.set({ ...cur, docNote: nextNote });
      }
      articles.update((list) =>
        list.map((a) => (a.id === articleId ? { ...a, docNote: nextNote } : a))
      );
    }
    notify("已更新笔记");
    return true;
  } catch (e) {
    notify(`更新笔记失败：${String(e)}`, "error");
    return false;
  }
}

export async function deleteHighlightById(id: string) {
  try {
    await sipApi.deleteHighlight(id);
    highlights.update((list) => list.filter((h) => h.id !== id));
    if (id.startsWith("docnote:")) {
      const articleId = id.slice("docnote:".length);
      const cur = activeArticle();
      if (cur && cur.id === articleId) {
        activeArticle.set({ ...cur, docNote: null });
      }
      articles.update((list) =>
        list.map((a) => (a.id === articleId ? { ...a, docNote: null } : a))
      );
    }
    notify("已删除笔记");
  } catch (e) {
    notify(`删除失败：${String(e)}`, "error");
  }
}

export function openPosterForQuote(draft: PosterDraft) {
  posterDraft.set(draft);
}

// ── Media / SubCast Actions ───────────────────────────────────────────────────
let episodeReqSeq = 0;

export async function openEpisode(id: string): Promise<string | null> {
  const reqSeq = ++episodeReqSeq;
  selectedEpisodeId.set(id);
  episodeLoading.set(true);
  const stub = episodes().find((e) => e.id === id);
  if (stub && activeEpisodeDetail()?.episode.id !== id) {
    const show = mediaShows().find((s) => s.id === stub.showId) ?? null;
    activeEpisodeDetail.set({
      episode: stub,
      show,
      transcript: null,
      zh: null,
      zhEngine: null,
      guide: null,
      deepArticle: null,
      chat: [],
      isFavorite: false,
    });
  }
  let resolvedId = id;
  try {
    const detail = await sipApi.getEpisodeDetail(id);
    if (reqSeq !== episodeReqSeq || selectedEpisodeId() !== id) return null;
    resolvedId = detail.episode.id;
    if (resolvedId !== id) {
      selectedEpisodeId.set(resolvedId);
      episodes.update((list) => {
        if (list.some((e) => e.id === resolvedId)) {
          return list
            .filter((e) => e.id !== id)
            .map((e) => (e.id === resolvedId ? detail.episode : e));
        }
        return list.map((e) => (e.id === id ? detail.episode : e));
      });
    }
    activeEpisodeDetail.set(detail);
    return resolvedId;
  } catch (e) {
    if (reqSeq === episodeReqSeq) {
      notify(`加载单集失败：${String(e)}`, "error");
    }
    return null;
  } finally {
    if (reqSeq === episodeReqSeq && (selectedEpisodeId() === id || selectedEpisodeId() === resolvedId)) {
      episodeLoading.set(false);
    }
  }
}

export async function subscribeSmart(
  input: string,
  preferredKind?: "rss" | "media" | "social",
  group?: string,
  navigateAfter = true
) {
  const trimmed = input.trim();
  if (!trimmed) return;
  if (!looksLikeLink(trimmed)) {
    throw new Error(`「${trimmed}」是搜索词而非链接，请直接在发现页搜索并预览节目`);
  }
  const asSocial =
    preferredKind === "social" || (!preferredKind && isLikelySocialUrl(trimmed));
  if (asSocial) {
    const res = await sipApi.subscribeSocial(trimmed, undefined, group);
    personalFeeds.set(res.personalFeeds);
    const isActualSocial = res.feed.feedKind === "social";
    if (navigateAfter) {
      await selectChannel({
        mode: isActualSocial ? "social" : "personal",
        feedId: res.feed.id,
        label: res.feed.title,
      });
    }
    notify(
      isActualSocial
        ? `已订阅动态：${res.feed.title}（拉取 ${res.count} 条）`
        : `已订阅：${res.feed.title}（拉取 ${res.count} 篇）`,
    );
    return;
  }
  const asMedia = preferredKind === "media" || (!preferredKind && isLikelyMediaUrl(trimmed));
  if (asMedia) {
    const res = await sipApi.subscribeMedia(trimmed);
    mediaShows.set(res.shows);
    if (res.collections) mediaCollections.set(res.collections);
    const show = res.added.show;
    const ep = res.added.episode;
    if (show) {
      if (navigateAfter) {
        await selectChannel({ mode: "media", showId: show.id, label: show.title });
      }
      notify(`已订阅视频/播客：${show.title}`);
    } else if (ep) {
      await selectChannel({ mode: "media", collection: "link", label: "链接导入" });
      await openEpisode(ep.id);
      notify(`已导入单集：${ep.title}`);
    }
  } else {
    try {
      const res = await sipApi.subscribeRss(trimmed, undefined, group);
      personalFeeds.set(res.personalFeeds);
      const isActualSocial = res.feed.feedKind === "social";
      if (navigateAfter) {
        await selectChannel({
          mode: isActualSocial ? "social" : "personal",
          feedId: res.feed.id,
          label: res.feed.title,
        });
      }
      notify(`已订阅：${res.feed.title}（拉取 ${res.count} 篇）`);
    } catch (e) {
      const prompted = await tryPromptSocialLogin(e, {
        url: trimmed,
        onRetry: async () => {
          await subscribeSmart(trimmed, preferredKind, group, navigateAfter);
        },
      });
      if (!prompted) throw e;
    }
  }
}

export async function deletePersonalFeedById(id: string) {
  try {
    const wasSocial = personalFeeds().find((f) => f.id === id)?.feedKind === "social";
    const res = await sipApi.deletePersonalFeed(id);
    personalFeeds.set(res.personalFeeds);
    const ch = activeChannel();
    if (ch.mode === "personal" && ch.feedId === id) {
      await selectChannel({ mode: "personal", label: "全部个人订阅" });
    } else if (ch.mode === "social" && ch.feedId === id) {
      await selectChannel({ mode: "social", label: "全部动态" });
    }
    notify(wasSocial ? "已取消动态订阅（收藏动态已保留）" : "已取消 RSS 订阅（收藏文章已保留）");
  } catch (e) {
    notify(`删除失败：${String(e)}`, "error");
  }
}

export async function updatePersonalFeedMeta(id: string, title: string, group: string) {
  try {
    const prev = personalFeeds().find((f) => f.id === id);
    const res = await sipApi.updatePersonalFeed(id, title, group);
    personalFeeds.set(res.personalFeeds);
    feedFolders.set(res.folders);
    const cleanTitle = title.trim();
    const cleanGroup = group.trim();
    if (cleanTitle && prev && cleanTitle !== prev.title) {
      articles.update((list) =>
        list.map((a) => (a.sourceId === id ? { ...a, sourceName: cleanTitle } : a))
      );
      const curArt = activeArticle();
      if (curArt?.sourceId === id) {
        activeArticle.set({ ...curArt, sourceName: cleanTitle });
      }
      const ch = activeChannel();
      if ((ch.mode === "personal" || ch.mode === "social") && ch.feedId === id) {
        activeChannel.set({ ...ch, label: cleanTitle });
      }
      notify(`已重命名为「${cleanTitle}」`);
    } else if (cleanGroup && cleanGroup !== (prev?.groupName || "").trim()) {
      notify(`已移至分组「${cleanGroup}」`);
    } else if (!cleanGroup && (prev?.groupName || "").trim()) {
      notify("已移出分组");
    } else {
      notify("已更新订阅设置");
    }
    return true;
  } catch (e) {
    notify(`更新失败：${String(e)}`, "error");
    return false;
  }
}

export async function updateQiaomuSourceMeta(
  id: string,
  opts: { name?: string; group?: string; subscribed?: boolean },
  silent = false
) {
  try {
    const prev = qiaomuSources().find((s) => s.id === id);
    const prevName = prev?.name || id;
    const res = await sipApi.updateQiaomuSource({ id, ...opts });
    qiaomuSources.set(res.qiaomuSources);
    feedFolders.set(res.folders);
    const updated = res.qiaomuSources.find((s) => s.id === id);
    const nextName = updated?.name || prevName;
    if (opts.name !== undefined) {
      articles.update((list) =>
        list.map((a) => (a.sourceId === id ? { ...a, sourceName: nextName } : a))
      );
      const curArt = activeArticle();
      if (curArt?.sourceId === id) {
        activeArticle.set({ ...curArt, sourceName: nextName });
      }
      const ch = activeChannel();
      if (ch.mode === "qiaomu" && ch.sourceId === id) {
        activeChannel.set({ ...ch, label: nextName });
      }
      if (!silent) {
        notify(`已重命名为「${nextName}」`);
      }
    } else if (opts.subscribed === false) {
      const ch = activeChannel();
      if (ch.mode === "qiaomu" && ch.sourceId === id) {
        await selectChannel({ mode: "qiaomu", label: "精选栏目" });
      } else if (ch.mode === "qiaomu" || (ch.mode === "personal" && ch.groupName)) {
        void loadCurrentStream(false);
      }
      if (!silent) {
        notify(`已取消订阅「${prevName}」`, "info", {
          label: "撤销",
          onPress: () => void updateQiaomuSourceMeta(id, { subscribed: true }),
        });
      }
    } else if (opts.subscribed === true) {
      if (activeChannel().mode === "qiaomu") {
        void loadCurrentStream(false);
      }
      if (!silent) {
        notify(`已订阅「${nextName}」`);
      }
    } else if (opts.group !== undefined) {
      const ch = activeChannel();
      if (ch.mode === "personal" && ch.groupName) {
        void loadCurrentStream(false);
      }
      if (!silent) {
        const cleanGroup = opts.group.trim();
        notify(cleanGroup ? `已移至分组「${cleanGroup}」` : "已移出分组");
      }
    }
    return true;
  } catch (e) {
    notify(`更新失败：${String(e)}`, "error");
    return false;
  }
}

export async function batchUpdateQiaomuSources(
  ids: string[],
  opts: { group?: string; subscribed?: boolean; silent?: boolean }
) {
  if (ids.length === 0) return false;
  try {
    const res = await sipApi.batchUpdateQiaomuSources({
      ids,
      group: opts.group,
      subscribed: opts.subscribed,
    });
    qiaomuSources.set(res.qiaomuSources);
    feedFolders.set(res.folders);
    const ch = activeChannel();
    if (ch.mode === "qiaomu" || (ch.mode === "personal" && ch.groupName)) {
      void loadCurrentStream(false);
    }
    if (!opts.silent) {
      if (opts.subscribed === false) {
        notify(`已取消订阅 ${ids.length} 个精选源`);
      } else if (opts.subscribed === true) {
        notify(`已订阅 ${ids.length} 个精选源`);
      } else if (opts.group !== undefined) {
        const g = opts.group.trim();
        notify(g ? `已将 ${ids.length} 个精选源移至「${g}」` : `已将 ${ids.length} 个精选源移出分组`);
      }
    }
    return true;
  } catch (e) {
    if (!opts.silent) notify(`批量操作失败：${e instanceof Error ? e.message : String(e)}`, "error");
    return false;
  }
}

export async function batchUpdatePersonalFeeds(
  ids: string[],
  opts: { group?: string; delete?: boolean; silent?: boolean }
) {
  if (ids.length === 0) return false;
  try {
    const res = await sipApi.batchUpdatePersonalFeeds({
      ids,
      group: opts.group,
      delete: opts.delete,
    });
    personalFeeds.set(res.personalFeeds);
    feedFolders.set(res.folders);
    const ch = activeChannel();
    if ((ch.mode === "personal" || ch.mode === "social") && ch.feedId && ids.includes(ch.feedId) && opts.delete) {
      await selectChannel({
        mode: ch.mode,
        label: ch.mode === "social" ? "全部动态" : "全部个人订阅",
      });
    } else if ((ch.mode === "personal" && ch.groupName) ||
      (opts.delete && (ch.mode === "all" || ch.mode === "personal" || ch.mode === "social"))) {
      void loadCurrentStream(false);
    }
    if (!opts.silent) {
      if (opts.delete) {
        notify(`已取消 ${ids.length} 个订阅`);
      } else if (opts.group !== undefined) {
        const g = opts.group.trim();
        notify(g ? `已将 ${ids.length} 个订阅移至「${g}」` : `已将 ${ids.length} 个订阅移出分组`);
      }
    }
    return true;
  } catch (e) {
    if (!opts.silent) notify(`批量操作失败：${e instanceof Error ? e.message : String(e)}`, "error");
    return false;
  }
}

export async function restorePersonalFeedsBatch(feeds: PersonalFeed[], silent = false) {
  if (feeds.length === 0) return false;
  try {
    const res = await sipApi.restorePersonalFeeds(feeds);
    personalFeeds.set(res.personalFeeds);
    feedFolders.set(res.folders);
    const ch = activeChannel();
    if (ch.mode === "all" || ch.mode === "personal" || ch.mode === "social") {
      void loadCurrentStream(false);
    }
    if (!silent) {
      notify(`已恢复 ${res.restored} 个订阅`);
    }
    return true;
  } catch (e) {
    if (!silent) notify(`恢复订阅失败：${e instanceof Error ? e.message : String(e)}`, "error");
    return false;
  }
}

export async function batchMuteSocialFeeds(ids: string[], muted: boolean) {
  if (ids.length === 0) return false;
  const cur = sipSettings().mutedSocialFeedIds ?? [];
  const targetSet = new Set(ids);
  const next = muted
    ? Array.from(new Set([...cur, ...ids]))
    : cur.filter((id) => !targetSet.has(id));
  await updateSipTypography({ mutedSocialFeedIds: next });
  notify(
    muted
      ? `已将 ${ids.length} 个动态源设为静默（不计未读）`
      : `已恢复 ${ids.length} 个动态源的未读计数`
  );
  return true;
}

export async function batchMarkSourcesRead(sourceIds: string[]) {
  if (sourceIds.length === 0) return false;
  try {
    const res = await sipApi.batchMarkSourcesRead(sourceIds);
    const idSet = new Set(sourceIds);
    articles.update((list) =>
      list.map((a) => (idSet.has(a.sourceId) ? { ...a, isRead: true } : a))
    );
    const cur = activeArticle();
    if (cur && idSet.has(cur.sourceId)) {
      activeArticle.set({ ...cur, isRead: true });
    }
    if (res.personalFeeds) {
      personalFeeds.set(res.personalFeeds);
    } else {
      personalFeeds.update((list) =>
        list.map((f) => (idSet.has(f.id) ? { ...f, unreadCount: 0 } : f))
      );
    }
    if (res.obsidianSources) {
      obsidianSources.set(res.obsidianSources);
    }
    if (res.qiaomuSources) {
      qiaomuSources.set(res.qiaomuSources);
    } else {
      qiaomuSources.update((list) =>
        list.map((s) => (idSet.has(s.id) ? { ...s, unreadCount: 0 } : s))
      );
    }
    notify(
      res.count > 0
        ? `已将 ${sourceIds.length} 个订阅源的 ${res.count} 篇内容标为已读`
        : "所选订阅源暂无未读"
    );
    return true;
  } catch (e) {
    notify(`批量标为已读失败：${String(e)}`, "error");
    return false;
  }
}

export async function updateMediaShowMeta(
  id: string,
  opts: { title?: string; group?: string }
) {
  try {
    const res = await sipApi.updateMediaShowMeta({ id, ...opts });
    mediaShows.set(res.shows);
    mediaShowGroups.set(res.showGroups);
    feedFolders.set(res.folders);
    const updated = res.shows.find((s) => s.id === id);
    if (opts.title !== undefined && updated) {
      const ch = activeChannel();
      if (ch.mode === "media" && ch.showId === id) {
        activeChannel.set({ ...ch, label: updated.title });
      }
      if (activeEpisodeDetail()?.show?.id === id) {
        const d = activeEpisodeDetail()!;
        activeEpisodeDetail.set({
          ...d,
          show: d.show ? { ...d.show, title: updated.title } : d.show,
        });
      }
      notify(`已重命名为「${updated.title}」`);
    } else if (opts.group !== undefined) {
      const g = opts.group.trim();
      notify(g ? `已移至分组「${g}」` : "已移出分组");
    }
    return true;
  } catch (e) {
    notify(`更新失败：${String(e)}`, "error");
    return false;
  }
}

export async function moveObsidianSourceToFolder(id: string, group: string) {
  try {
    const res = await sipApi.setObsidianSourceGroup(id, group);
    obsidianSources.set(res.sources);
    feedFolders.set(res.folders);
    const ch = activeChannel();
    if (ch.mode === "personal" && ch.groupName) {
      void loadCurrentStream(false);
    }
    const clean = group.trim();
    notify(clean ? `已移至分组「${clean}」` : "已移出分组");
    return true;
  } catch (e) {
    notify(`移动失败：${String(e)}`, "error");
    return false;
  }
}

export async function markSourceAllRead(
  origin: "qiaomu" | "personal" | "social" | "obsidian",
  sourceId: string,
  label: string
) {
  try {
    const { count } = await sipApi.markAllRead({ origin, sourceId });
    articles.update((list) =>
      list.map((a) => (a.sourceId === sourceId ? { ...a, isRead: true } : a))
    );
    const cur = activeArticle();
    if (cur && cur.sourceId === sourceId) {
      activeArticle.set({ ...cur, isRead: true });
    }
    if (origin === "personal" || origin === "social") {
      personalFeeds.update((list) =>
        list.map((f) => (f.id === sourceId ? { ...f, unreadCount: 0 } : f))
      );
    } else if (origin === "obsidian") {
      updateFolderUnread(sourceId, "clear");
    } else if (origin === "qiaomu") {
      qiaomuSources.update((list) =>
        list.map((s) => (s.id === sourceId ? { ...s, unreadCount: 0 } : s))
      );
    }
    notify(count > 0 ? `已将「${label}」${count} 篇标为已读` : `「${label}」暂无未读`);
  } catch (e) {
    notify(`标为已读失败：${String(e)}`, "error");
  }
}

export async function refreshSingleSource(
  kind: "qiaomu" | "rss" | "social" | "show" | "obsidian",
  id: string,
  label: string
) {
  try {
    if (kind === "qiaomu") {
      const res = await sipApi.syncQiaomu({ sourceId: id, limit: 50 });
      if (res.sources.length > 0) qiaomuSources.set(res.sources);
      if (activeChannel().mode === "qiaomu") void loadCurrentStream(false);
      const added = typeof res.sync.added === "number" ? res.sync.added : res.sync.count;
      notify(added > 0 ? `「${label}」新增 ${added} 篇新内容` : `「${label}」已是最新，暂无新内容`);
    } else if (kind === "rss") {
      const res = await sipApi.refreshPersonal(id);
      if (res?.personalFeeds) {
        personalFeeds.set(res.personalFeeds);
      } else {
        const boot = await sipApi.bootstrap();
        personalFeeds.set(boot.personalFeeds);
      }
      if (activeChannel().mode === "personal") void loadCurrentStream(false);
      const added = typeof res.added === "number" ? res.added : (res.count ?? 0);
      notify(added > 0 ? `「${label}」新增 ${added} 篇新内容` : `「${label}」已是最新，暂无新内容`);
    } else if (kind === "social") {
      const res = await sipApi.refreshSocial(id);
      if (res?.personalFeeds) {
        personalFeeds.set(res.personalFeeds);
      } else {
        const boot = await sipApi.bootstrap();
        personalFeeds.set(boot.personalFeeds);
      }
      if (activeChannel().mode === "social" || activeChannel().mode === "personal") {
        void loadCurrentStream(false);
      }
      const added = typeof res.added === "number" ? res.added : (res.count ?? 0);
      notify(added > 0 ? `「${label}」新增 ${added} 条新动态` : `「${label}」已是最新，暂无新动态`);
    } else if (kind === "show") {
      await sipApi.refreshMedia(id);
      const s = await sipApi.listShows();
      mediaShows.set(s.shows);
      if (s.collections) mediaCollections.set(s.collections);
      if (activeChannel().mode === "media") void loadCurrentStream(false);
      notify(`已刷新「${label}」`);
    } else if (kind === "obsidian") {
      await rescanObsidianSource(id);
    }
  } catch (e) {
    notify(`刷新「${label}」失败：${String(e)}`, "error");
  }
}

export async function createFeedFolder(name: string) {
  const clean = name.trim();
  if (!clean) return false;
  try {
    const res = await sipApi.createFolder(clean);
    feedFolders.set(res.folders);
    notify(`已创建「${clean}」`);
    return true;
  } catch (e) {
    notify(`创建分组失败：${String(e)}`, "error");
    return false;
  }
}

export async function renameFeedFolder(oldName: string, newName: string) {
  const next = newName.trim();
  if (!next || next === oldName) return false;
  try {
    const res = await sipApi.renameFolder(oldName, next);
    feedFolders.set(res.folders);
    personalFeeds.set(res.personalFeeds);
    mediaShowGroups.set(res.showGroups);
    if (res.qiaomuSources) qiaomuSources.set(res.qiaomuSources);
    if (res.obsidianSources) obsidianSources.set(res.obsidianSources);
    if (res.subscriptionOrder) subscriptionOrder.set(res.subscriptionOrder);
    const expanded = sipSettings().sidebarExpandedFolders ?? [];
    if (expanded.includes(oldName)) {
      const updated = expanded.map((f) => (f === oldName ? next : f));
      void updateSipTypography({ sidebarExpandedFolders: Array.from(new Set(updated)) });
    }
    const ch = activeChannel();
    if (ch.mode === "personal" && ch.groupName === oldName) {
      activeChannel.set({ ...ch, groupName: next, label: next });
    }
    notify(`已改名为「${next}」`);
    return true;
  } catch (e) {
    notify(`重命名失败：${String(e)}`, "error");
    return false;
  }
}

export async function deleteFeedFolder(name: string, deleteFeeds = false) {
  try {
    const res = await sipApi.deleteFolder(name, deleteFeeds);
    feedFolders.set(res.folders);
    personalFeeds.set(res.personalFeeds);
    mediaShowGroups.set(res.showGroups);
    if (res.qiaomuSources) qiaomuSources.set(res.qiaomuSources);
    if (res.obsidianSources) obsidianSources.set(res.obsidianSources);
    if (res.subscriptionOrder) subscriptionOrder.set(res.subscriptionOrder);
    const expanded = sipSettings().sidebarExpandedFolders ?? [];
    if (expanded.includes(name)) {
      void updateSipTypography({ sidebarExpandedFolders: expanded.filter((f) => f !== name) });
    }
    const ch = activeChannel();
    if (ch.mode === "personal" && ch.groupName === name) {
      await selectChannel({ mode: "personal", label: "全部个人订阅" });
    }
    notify(deleteFeeds ? "已删除分组并取消 RSS 订阅" : "已删除分组，订阅已保留");
    return true;
  } catch (e) {
    notify(`删除分组失败：${String(e)}`, "error");
    return false;
  }
}

export async function moveMediaShowToFolder(showId: string, group: string) {
  try {
    const res = await sipApi.setMediaShowGroup(showId, group);
    mediaShowGroups.set(res.showGroups);
    feedFolders.set(res.folders);
    notify(group.trim() ? `已移至分组「${group.trim()}」` : "已移出分组");
    return true;
  } catch (e) {
    notify(`移动失败：${String(e)}`, "error");
    return false;
  }
}

export async function reorderFeedFolders(ordered: string[]) {
  const prev = feedFolders();
  feedFolders.set(ordered);
  try {
    const res = await sipApi.reorderFolders(ordered);
    feedFolders.set(res.folders);
    return true;
  } catch (e) {
    feedFolders.set(prev);
    notify(`排序失败：${String(e)}`, "error");
    return false;
  }
}

export async function saveSubscriptionOrderBucket(bucket: string, keys: string[]) {
  const prev = subscriptionOrder();
  const next = { ...prev };
  if (keys.length === 0) delete next[bucket];
  else next[bucket] = keys;
  subscriptionOrder.set(next);
  try {
    const res = await sipApi.saveSubscriptionOrder({ bucket, keys });
    subscriptionOrder.set(res.subscriptionOrder);
    return true;
  } catch (e) {
    subscriptionOrder.set(prev);
    notify(`保存排序失败：${String(e)}`, "error");
    return false;
  }
}

export async function saveSubscriptionOrderMap(orders: Record<string, string[]>) {
  const prev = subscriptionOrder();
  subscriptionOrder.set(orders);
  try {
    const res = await sipApi.saveSubscriptionOrder({ orders });
    subscriptionOrder.set(res.subscriptionOrder);
    return true;
  } catch (e) {
    subscriptionOrder.set(prev);
    notify(`保存排序失败：${String(e)}`, "error");
    return false;
  }
}

export async function setSidebarSortMode(mode: SidebarSortMode) {
  await updateSipTypography({ sidebarSortMode: mode });
}

export async function setSidebarExpandedFolders(folders: string[]) {
  await updateSipTypography({ sidebarExpandedFolders: Array.from(new Set(folders)) });
}

export async function setSidebarPinnedKeys(keys: string[]) {
  await updateSipTypography({ sidebarPinnedKeys: Array.from(new Set(keys)) });
}

export async function toggleSidebarPin(key: string, label?: string) {
  const cur = sipSettings().sidebarPinnedKeys ?? [];
  const exists = cur.includes(key);
  const next = exists ? cur.filter((k) => k !== key) : [key, ...cur];
  await updateSipTypography({ sidebarPinnedKeys: next });
  if (label) {
    notify(exists ? `已取消置顶「${label}」` : `已星标置顶「${label}」`);
  }
}

export async function moveSubscriptionToFolder(
  target: {
    kind: "qiaomu" | "rss" | "social" | "show" | "obsidian";
    id: string;
    title: string;
  },
  folder: string,
  silent = false
): Promise<boolean> {
  if (target.kind === "qiaomu") {
    return updateQiaomuSourceMeta(target.id, { group: folder }, silent);
  }
  if (target.kind === "rss" || target.kind === "social") {
    return updatePersonalFeedMeta(target.id, target.title, folder);
  }
  if (target.kind === "show") {
    return updateMediaShowMeta(target.id, { group: folder });
  }
  return moveObsidianSourceToFolder(target.id, folder);
}

export async function deleteMediaShowById(showId: string) {
  try {
    const res = await sipApi.deleteShow(showId);
    mediaShows.set(res.shows);
    const ch = activeChannel();
    if (ch.mode === "media" && ch.showId === showId) {
      await selectChannel({ mode: "media", label: "全部音视频" });
    }
    notify("已移除节目订阅");
    return true;
  } catch (e) {
    notify(`移除失败：${String(e)}`, "error");
    return false;
  }
}

export async function refreshMediaCollectionsCount() {
  try {
    const s = await sipApi.listShows();
    mediaShows.set(s.shows);
    if (s.collections) mediaCollections.set(s.collections);
  } catch {
    // non-fatal
  }
}

export async function importLocalMediaViaPicker(mode: "managed" | "reference" = "managed") {
  try {
    const picked = await sipApi.pickLocalMediaFiles(true);
    if (!picked.paths.length) return 0;
    const res = await sipApi.importLocalMedia(picked.paths, mode);
    if (res.collections) mediaCollections.set(res.collections);
    const freshCount = res.imported.filter((i) => !i.duplicate).length;
    const dupCount = res.imported.filter((i) => i.duplicate).length;
    if (res.imported.length > 0) {
      await selectChannel({ mode: "media", collection: "local", label: "本地文件" });
      if (res.imported.length === 1) {
        void openEpisode(res.imported[0].episode.id);
      }
      const parts: string[] = [];
      if (freshCount > 0) parts.push(`已导入 ${freshCount} 个本地音视频`);
      if (dupCount > 0) parts.push(`${dupCount} 个已在库中`);
      if (res.skipped.length > 0) parts.push(`跳过 ${res.skipped.length} 个不支持的文件`);
      notify(parts.join("，") || "导入完成");
    } else if (res.skipped.length > 0) {
      notify(res.skipped[0].reason || "未找到支持的音视频文件", "error");
    }
    return freshCount;
  } catch (e) {
    notify(`导入本地音视频失败：${String(e)}`, "error");
    return 0;
  }
}

export async function deleteMediaEpisodeById(episodeId: string, deleteManagedFile = false) {
  try {
    const res = await sipApi.deleteMediaEpisode(episodeId, deleteManagedFile);
    if (res.collections) mediaCollections.set(res.collections);
    if (!res.deleted) {
      notify("仅支持删除独立导入的单集或本地文件", "error");
      return false;
    }
    episodes.update((list) => list.filter((e) => e.id !== episodeId));
    if (selectedEpisodeId() === episodeId) {
      selectedEpisodeId.set(null);
      activeEpisodeDetail.set(null);
    }
    notify(res.removedFile ? "已移除条目并删除托管文件" : "已从音视频库移除");
    return true;
  } catch (e) {
    notify(`移除失败：${String(e)}`, "error");
    return false;
  }
}

export async function renameMediaEpisodeById(episodeId: string, title: string) {
  try {
    const res = await sipApi.renameMediaEpisode(episodeId, title);
    if (res.updated && res.episode) {
      const nextTitle = res.episode.title;
      episodes.update((list) =>
        list.map((e) => (e.id === episodeId ? { ...e, title: nextTitle } : e))
      );
      if (activeEpisodeDetail()?.episode.id === episodeId) {
        activeEpisodeDetail.update((d) =>
          d ? { ...d, episode: { ...d.episode, title: nextTitle } } : d
        );
      }
      notify("已更新标题");
      return true;
    }
    return false;
  } catch (e) {
    notify(`重命名失败：${String(e)}`, "error");
    return false;
  }
}

export async function relocateLocalMediaViaPicker(episodeId: string) {
  try {
    const picked = await sipApi.pickLocalMediaFiles(false);
    if (!picked.paths.length) return false;
    await sipApi.relocateLocalMedia(episodeId, picked.paths[0]);
    if (selectedEpisodeId() === episodeId) {
      void openEpisode(episodeId);
    }
    notify("已重新定位本地文件");
    return true;
  } catch (e) {
    notify(`重新定位失败：${String(e)}`, "error");
    return false;
  }
}

export async function revealLocalMediaById(episodeId: string) {
  try {
    await sipApi.revealLocalMedia(episodeId);
  } catch (e) {
    notify(`无法定位文件：${String(e)}`, "error");
  }
}

export const transcriptFetchErrors = signal<Record<string, string>>({});

export async function fetchOfficialTranscript(episodeId: string) {
  mediaBusyLabel.set("正在拉取官方 / 共享字幕…");
  try {
    const res = await sipApi.fetchTranscript(episodeId);
    const nextErrs = { ...transcriptFetchErrors() };
    delete nextErrs[episodeId];
    transcriptFetchErrors.set(nextErrs);
    if (res.transcript) {
      await openEpisode(episodeId);
      notify(res.source === "official" ? "已获取官方字幕" : "已加载社区共享字幕");
    } else {
      notify("暂无现成字幕，可点击「AI 转写」使用本机或云端引擎识别");
    }
  } catch (e) {
    const msg = String(e).replace(/^Error:\s*/, "");
    transcriptFetchErrors.set({ ...transcriptFetchErrors(), [episodeId]: msg });
    notify(`获取字幕失败：${msg}`, "error");
  } finally {
    mediaBusyLabel.set(null);
  }
}

export async function restoreTranscript(id: string, token: string) {
  try {
    const detail = await sipApi.restoreTranscript(id, token);
    if (selectedEpisodeId() !== id) return false;
    activeEpisodeDetail.set(detail);
    notify("已恢复上一版字幕，可再次切换");
    return true;
  } catch (e) {
    notify("恢复失败：" + String(e), "error");
    return false;
  }
}

export async function startEpisodeTranscribe(
  episodeId: string,
  options: { engine: string; model: string; language: string },
  skipShared = false
) {
  try {
    await sipApi.startTranscribe({ id: episodeId, ...options, skipShared });
    const { tasks } = await sipApi.tasks();
    const key = "transcribe:"+episodeId;
    activeTasks.update(list=>[...list.filter(t=>t.id!==key),...tasks.filter(t=>t.id===key && !t.done)]);
    notify(skipShared && activeEpisodeDetail()?.transcript?"正在重新识别，旧字幕仍可阅读":"已开始识别字幕");
  } catch (e) {
    notify(`启动转写失败：${String(e)}`, "error");
  }
}

export async function translateActiveEpisode(
  episodeId: string,
  mode: "auto" | "google" | "llm" = "auto",
  force = false,
  quality?: "fast" | "best",
  quiet = false
) {
  try {
    const res = await sipApi.translateEpisode(episodeId, mode, force, quality);
    auxiliaryModelHealth.reportSuccess("subtitleTranslate");
    if (!quiet && !res.alreadyRunning) {
      const label =
        mode === "google"
          ? "免费极速翻译"
          : mode === "llm" && quality === "best"
            ? "AI 精翻润色"
            : mode === "llm"
              ? "AI 语境精翻"
              : "智能双语翻译";
      notify(`已启动${label}，字幕将逐批实时呈现`);
    }
    const { tasks } = await sipApi.tasks();
    activeTasks.set(tasks);
  } catch (e) {
    auxiliaryModelHealth.reportFailure("subtitleTranslate", e);
    if (!quiet) notify(`启动翻译失败：${String(e)}`, "error");
  }
}

export async function retranslateEpisodeLine(episodeId: string, index: number) {
  try {
    const res = await sipApi.retranslateLine(episodeId, index);
    const cur = activeEpisodeDetail();
    if (cur && cur.episode.id === episodeId) {
      activeEpisodeDetail.set({ ...cur, zh: res.zh });
    }
    notify("已重新翻译该句字幕");
  } catch (e) {
    notify(`重译失败：${String(e)}`, "error");
  }
}

export async function cancelTranslateEpisode(episodeId: string) {
  const taskId = `translate:${episodeId}`;
  try {
    await sipApi.cancelAiJob({ taskId });
    const { tasks } = await sipApi.tasks();
    activeTasks.set(tasks);
    notify("已取消字幕翻译");
  } catch (e) {
    notify(`取消失败：${String(e)}`, "error");
  }
}

type TranscriptWaitDecision =
  | { status: "ready" }
  | { status: "fallback_notes" }
  | { status: "cancelled" }
  | { status: "failed"; error: string };

interface ActiveTranscriptWait {
  episodeId: string;
  startedByWait: boolean;
  resolve: (decision: TranscriptWaitDecision) => void;
  timer: ReturnType<typeof setInterval>;
}

const activeTranscriptWaits = new Map<string, ActiveTranscriptWait>();

function settleTranscriptWait(key: string, decision: TranscriptWaitDecision) {
  const w = activeTranscriptWaits.get(key);
  if (!w) return;
  activeTranscriptWaits.delete(key);
  clearInterval(w.timer);
  w.resolve(decision);
}

export async function cancelEpisodeChatPrep(episodeId: string, stopTranscribe = true) {
  const key = `chat:${episodeId}`;
  const w = activeTranscriptWaits.get(key);
  const shouldStop = stopTranscribe && Boolean(w?.startedByWait);
  settleTranscriptWait(key, { status: "cancelled" });
  episodeChatPrep.set(null);
  if (shouldStop) {
    try {
      const { tasks } = await sipApi.controlTranscription(episodeId, "stop");
      activeTasks.set(tasks);
    } catch {
      // Ignore if transcription already ended
    }
  }
}

export function fallbackEpisodeChatToNotes(episodeId: string) {
  const key = `chat:${episodeId}`;
  settleTranscriptWait(key, { status: "fallback_notes" });
  episodeChatPrep.set(null);
}

/**
 * Ensures an episode has a transcript before running AI Q&A / Guide / Deep Read.
 * Reuses any in-flight `transcribe:{episodeId}` task or starts one using the user's
 * configured default ASR engine (which checks official & SubCast shared captions first).
 */
export async function ensureEpisodeTranscript(
  episodeId: string,
  opts: {
    purpose: "chat" | "guide" | "deep";
    onProgress?: (task: TaskStatus | null, label: string) => void;
  }
): Promise<TranscriptWaitDecision> {
  const cur = activeEpisodeDetail();
  if (cur && cur.episode.id === episodeId && (cur.transcript?.segments?.length ?? 0) > 0) {
    return { status: "ready" };
  }
  try {
    const det = await sipApi.getEpisodeDetail(episodeId);
    if ((det.transcript?.segments?.length ?? 0) > 0) {
      if (selectedEpisodeId() === episodeId) activeEpisodeDetail.set(det);
      return { status: "ready" };
    }
  } catch {
    // Fall through to transcription attempt
  }

  const rec = recognition(unifiedSettings());
  const taskId = `transcribe:${episodeId}`;
  const alreadyRunning = activeTasks().some((t) => t.id === taskId && !t.done);
  let startedByWait = false;

  if (!alreadyRunning) {
    if (rec.unavailable) {
      return {
        status: "failed",
        error: `当前云端语音识别（${rec.label}）尚未配置 API Key，请在「设置 → 语音识别」配置或切换本机模型`,
      };
    }
    try {
      await sipApi.startTranscribe({
        id: episodeId,
        engine: rec.engine,
        model: rec.model,
        language: rec.language,
        skipShared: false,
      });
      startedByWait = true;
      const { tasks } = await sipApi.tasks();
      activeTasks.update((list) => [
        ...list.filter((t) => t.id !== taskId),
        ...tasks.filter((t) => t.id === taskId && !t.done),
      ]);
    } catch (e) {
      return { status: "failed", error: String(e) };
    }
  }

  const waitKey = `${opts.purpose}:${episodeId}`;
  // Cancel any stale waiter for the same purpose + episode
  settleTranscriptWait(waitKey, { status: "cancelled" });

  return new Promise<TranscriptWaitDecision>((resolve) => {
    const startedAt = Date.now();
    let checkingDetail = false;
    const poll = () => {
      const task = activeTasks().find((t) => t.id === taskId) ?? null;
      opts.onProgress?.(task, rec.label);
      if (task && task.done) {
        if (task.stage === "stopped") {
          settleTranscriptWait(waitKey, { status: "cancelled" });
          return;
        }
        if (task.error) {
          settleTranscriptWait(waitKey, { status: "failed", error: task.error });
          return;
        }
        if (!checkingDetail) {
          checkingDetail = true;
          void sipApi
            .getEpisodeDetail(episodeId)
            .then((det) => {
              if (selectedEpisodeId() === episodeId) activeEpisodeDetail.set(det);
              if ((det.transcript?.segments?.length ?? 0) > 0) {
                settleTranscriptWait(waitKey, { status: "ready" });
              } else {
                settleTranscriptWait(waitKey, {
                  status: "failed",
                  error: "转写已完成但未生成有效字幕",
                });
              }
            })
            .catch((e) => {
              settleTranscriptWait(waitKey, { status: "failed", error: String(e) });
            });
        }
        return;
      }
      if (!task && Date.now() - startedAt > 4000 && !checkingDetail) {
        checkingDetail = true;
        void sipApi
          .getEpisodeDetail(episodeId)
          .then((det) => {
            if (selectedEpisodeId() === episodeId) activeEpisodeDetail.set(det);
            if ((det.transcript?.segments?.length ?? 0) > 0) {
              settleTranscriptWait(waitKey, { status: "ready" });
            } else {
              settleTranscriptWait(waitKey, {
                status: "failed",
                error: "字幕转写任务已中断，请重试",
              });
            }
          })
          .catch(() => {
            settleTranscriptWait(waitKey, {
              status: "failed",
              error: "字幕转写任务已中断，请重试",
            });
          });
      }
    };
    const timer = setInterval(poll, 600);
    activeTranscriptWaits.set(waitKey, { episodeId, startedByWait, resolve, timer });
    poll();
  });
}

export async function cancelMediaAiJob(kind: "deep" | "guide", episodeId: string) {
  const waitKey = `${kind}:${episodeId}`;
  if (activeTranscriptWaits.has(waitKey)) {
    const w = activeTranscriptWaits.get(waitKey);
    const shouldStop = Boolean(w?.startedByWait);
    settleTranscriptWait(waitKey, { status: "cancelled" });
    if (shouldStop) {
      try {
        const { tasks } = await sipApi.controlTranscription(episodeId, "stop");
        activeTasks.set(tasks);
      } catch {
        // Ignore if already ended
      }
    }
    return;
  }
  const job = getMediaAiJob(kind, episodeId);
  if (!job) return;
  try {
    await sipApi.cancelAiJob({ requestId: job.reqId });
    notify("已发送取消指令");
  } catch (e) {
    notify(`取消失败：${String(e)}`, "error");
  }
}

export async function generateActiveDeepArticle(episodeId: string, regenerate = false) {
  const key = `deep:${episodeId}`;
  if (mediaAiJobs()[key]) return;
  const streamKey = `ep-deep:${episodeId}:${Date.now()}`;
  mediaAiJobs.update((prev) => ({
    ...prev,
    [key]: {
      episodeId,
      kind: "deep",
      startedAt: Date.now(),
      modelLabel: resolveScenarioModelLabel("article"),
      reqId: streamKey,
    },
  }));
  const setQueueStatus = (status: string | undefined) => {
    mediaAiJobs.update((prev) => {
      const cur = prev[key];
      return cur ? { ...prev, [key]: { ...cur, queueStatus: status } } : prev;
    });
  };
  let stopPoll: (() => void) | null = null;
  try {
    const prep = await ensureEpisodeTranscript(episodeId, {
      purpose: "deep",
      onProgress: (task, label) => {
        const pct = task && task.progress > 0 ? ` ${Math.round(task.progress * 100)}%` : "";
        const detail = task?.message ? ` · ${task.message}` : "";
        setQueueStatus(`步骤 1/2 · 正在获取逐字稿（${label}${pct}）${detail}`);
      },
    });
    if (prep.status === "cancelled") {
      notify("已取消精读生成");
      return;
    }
    if (prep.status === "failed") {
      notify(`获取字幕失败：${prep.error}`, "error", {
        label: "语音识别设置",
        onPress: () => {
          toastMessage.set(null);
          openSettingsPage("voice", "asr");
        },
      });
      return;
    }
    setQueueStatus("步骤 2/2 · 已获取逐字稿，正在生成深度精读…");
    episodeDeepStream.set({ episodeId, text: "" });
    stopPoll = startAiStreamPoll(
      streamKey,
      (text) => {
        episodeDeepStream.set({ episodeId, text });
      },
      (status) => {
        setQueueStatus(status || undefined);
      }
    );
    await sipApi.generateDeepArticle(
      episodeId,
      regenerate,
      undefined,
      undefined,
      streamKey
    );
    await openEpisode(episodeId);
    notify("精读长文已生成");
  } catch (e) {
    const msg = String(e);
    if (msg.includes("已取消") || msg.includes("已重置")) {
      notify("已取消精读生成");
    } else if (isMissingAiKeyError(e)) {
      notify("尚未连接 AI 模型或本机 Agent，配置后即可生成精读", "info", {
        label: "去配置",
        onPress: () => {
          toastMessage.set(null);
          openSettingsPage("ai");
        },
      });
    } else {
      notify(`生成精读失败：${msg}`, "error");
    }
  } finally {
    stopPoll?.();
    episodeDeepStream.set(null);
    mediaAiJobs.update((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }
}

export async function generateActiveGuide(episodeId: string, regenerate = false) {
  const key = `guide:${episodeId}`;
  if (mediaAiJobs()[key]) return;
  const streamKey = `ep-guide:${episodeId}:${Date.now()}`;
  mediaAiJobs.update((prev) => ({
    ...prev,
    [key]: {
      episodeId,
      kind: "guide",
      startedAt: Date.now(),
      modelLabel: resolveScenarioModelLabel("guide"),
      reqId: streamKey,
    },
  }));
  const setQueueStatus = (status: string | undefined) => {
    mediaAiJobs.update((prev) => {
      const cur = prev[key];
      return cur ? { ...prev, [key]: { ...cur, queueStatus: status } } : prev;
    });
  };
  let stopPoll: (() => void) | null = null;
  try {
    const prep = await ensureEpisodeTranscript(episodeId, {
      purpose: "guide",
      onProgress: (task, label) => {
        const pct = task && task.progress > 0 ? ` ${Math.round(task.progress * 100)}%` : "";
        const detail = task?.message ? ` · ${task.message}` : "";
        setQueueStatus(`步骤 1/2 · 正在获取逐字稿（${label}${pct}）${detail}`);
      },
    });
    if (prep.status === "cancelled") {
      notify("已取消导读生成");
      return;
    }
    if (prep.status === "failed") {
      notify(`获取字幕失败：${prep.error}`, "error", {
        label: "语音识别设置",
        onPress: () => {
          toastMessage.set(null);
          openSettingsPage("voice", "asr");
        },
      });
      return;
    }
    setQueueStatus("步骤 2/2 · 已获取逐字稿，正在生成 AI 导读…");
    episodeGuideStream.set({ episodeId, text: "" });
    stopPoll = startAiStreamPoll(
      streamKey,
      (text) => {
        episodeGuideStream.set({ episodeId, text });
      },
      (status) => {
        setQueueStatus(status || undefined);
      }
    );
    await sipApi.generateGuide(
      episodeId,
      regenerate,
      undefined,
      undefined,
      streamKey
    );
    await openEpisode(episodeId);
    notify("AI 导读已生成");
  } catch (e) {
    const msg = String(e);
    if (msg.includes("已取消") || msg.includes("已重置")) {
      notify("已取消导读生成");
    } else if (isMissingAiKeyError(e)) {
      notify("尚未连接 AI 模型或本机 Agent，配置后即可使用", "info", {
        label: "去配置",
        onPress: () => {
          toastMessage.set(null);
          openSettingsPage("ai");
        },
      });
    } else {
      notify(`生成导读失败：${msg}`, "error");
    }
  } finally {
    stopPoll?.();
    episodeGuideStream.set(null);
    mediaAiJobs.update((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }
}

export async function askActiveEpisode(
  episodeId: string,
  question: string,
  reset = false,
  options?: { allowNotesFallback?: boolean }
) {
  const q = question.trim();
  if (!q) return;
  const curBefore = activeEpisodeDetail();
  const prevChat = curBefore && curBefore.episode.id === episodeId ? curBefore.chat : null;
  if (curBefore && curBefore.episode.id === episodeId) {
    const baseChat = reset ? [] : curBefore.chat;
    activeEpisodeDetail.set({
      ...curBefore,
      chat: [...baseChat, { role: "user", content: q }],
    });
  }

  let useNotesFallback = Boolean(options?.allowNotesFallback);
  if (!useNotesFallback) {
    const hasSubNow =
      curBefore &&
      curBefore.episode.id === episodeId &&
      (curBefore.transcript?.segments?.length ?? 0) > 0;
    if (!hasSubNow) {
      const rec = recognition(unifiedSettings());
      episodeChatPrep.set({
        episodeId,
        engineLabel: rec.label,
        message: "正在查找官方/共享字幕或准备转写…",
        progress: 0,
      });
      const prep = await ensureEpisodeTranscript(episodeId, {
        purpose: "chat",
        onProgress: (task, label) => {
          episodeChatPrep.set({
            episodeId,
            engineLabel: label,
            message: task?.message || "正在转写音频生成逐字稿…",
            progress: task?.progress ?? 0,
          });
        },
      });
      episodeChatPrep.set(null);
      if (prep.status === "cancelled") {
        const curNow = activeEpisodeDetail();
        if (curNow && curNow.episode.id === episodeId && prevChat) {
          activeEpisodeDetail.set({ ...curNow, chat: prevChat });
        }
        notify("已取消本次问答");
        return;
      }
      if (prep.status === "failed") {
        const curNow = activeEpisodeDetail();
        if (curNow && curNow.episode.id === episodeId && prevChat) {
          activeEpisodeDetail.set({ ...curNow, chat: prevChat });
        }
        notify(`获取字幕失败：${prep.error}`, "error", {
          label: "语音识别设置",
          onPress: () => {
            toastMessage.set(null);
            openSettingsPage("voice", "asr");
          },
        });
        return;
      }
      if (prep.status === "fallback_notes") {
        useNotesFallback = true;
      }
    }
  }

  mediaBusyLabel.set(
    useNotesFallback ? "AI 正在基于本集简介思考…" : "AI 正在结合完整逐字稿思考…"
  );
  const streamKey = `ep-chat:${episodeId}:${Date.now()}`;
  episodeChatStream.set({ episodeId, text: "" });
  const stopPoll = startAiStreamPoll(streamKey, (text) => {
    episodeChatStream.set({ episodeId, text });
  });
  try {
    const res = await sipApi.askEpisode(
      episodeId,
      q,
      reset,
      activeChatProviderId() || undefined,
      activeChatModel() || undefined,
      streamKey,
      useNotesFallback
    );
    const cur = activeEpisodeDetail();
    if (cur && cur.episode.id === episodeId) {
      activeEpisodeDetail.set({ ...cur, chat: res.chat });
    }
  } catch (e) {
    if (isMissingAiKeyError(e)) {
      notify("尚未连接 AI 模型或本机 Agent，配置后即可问答", "info", {
        label: "去配置",
        onPress: () => {
          toastMessage.set(null);
          openSettingsPage("ai");
        },
      });
    } else {
      notify(`AI 问答失败：${String(e)}`, "error");
    }
  } finally {
    stopPoll();
    episodeChatStream.set(null);
    mediaBusyLabel.set(null);
  }
}

export const activeThemeId = currentThemeId;
export const activeColorMode = currentColorMode;
export const activeUiLanguage = currentUiLanguage;
let appearanceTouchedByUser = false;
let uiLanguageTouchedByUser = false;

export async function initSavedUiLanguage() {
  try {
    const raw = await Storage.getItem("sip_ui_language");
    if (uiLanguageTouchedByUser) return;
    applySipUiLanguage(raw ?? DEFAULT_SIP_UI_LANGUAGE);
  } catch {
    if (!uiLanguageTouchedByUser) {
      applySipUiLanguage(DEFAULT_SIP_UI_LANGUAGE);
    }
  }
}

export async function setAppUiLanguage(lang: SipUiLanguage) {
  uiLanguageTouchedByUser = true;
  const nextLang = normalizeSipUiLanguage(lang);
  applySipUiLanguage(nextLang);
  void Storage.setItem("sip_ui_language", nextLang).catch(() => {});
  if (unifiedSettings()) {
    await updateSipTypography({ uiLanguage: nextLang });
  }
}

export async function initSavedAppearance() {
  try {
    const raw = await Storage.getItem("sip_appearance");
    if (appearanceTouchedByUser) return;
    if (!raw) {
      applySipAppearance(DEFAULT_SIP_THEME_ID, DEFAULT_SIP_COLOR_MODE);
      return;
    }
    const parsed = JSON.parse(raw) as { themeId?: string; colorMode?: string };
    applySipAppearance(parsed.themeId, parsed.colorMode);
  } catch {
    if (!appearanceTouchedByUser) {
      applySipAppearance(DEFAULT_SIP_THEME_ID, DEFAULT_SIP_COLOR_MODE);
    }
  }
}

export async function setAppTheme(themeId: SipThemeId) {
  appearanceTouchedByUser = true;
  const nextTheme = normalizeSipThemeId(themeId);
  const mode = currentColorMode();
  applySipAppearance(nextTheme, mode);
  void Storage.setItem("sip_appearance", JSON.stringify({ themeId: nextTheme, colorMode: mode })).catch(() => {});
  if (unifiedSettings()) {
    await updateSipTypography({ themeId: nextTheme, colorMode: mode });
  }
}

export async function setAppColorMode(mode: SipColorMode) {
  appearanceTouchedByUser = true;
  const nextMode = normalizeSipColorMode(mode);
  const themeId = currentThemeId();
  applySipAppearance(themeId, nextMode);
  void Storage.setItem("sip_appearance", JSON.stringify({ themeId, colorMode: nextMode })).catch(() => {});
  if (unifiedSettings()) {
    await updateSipTypography({ themeId, colorMode: nextMode });
  }
}

export async function toggleAppColorMode() {
  const next: SipColorMode = colorScheme() === "dark" ? "light" : "dark";
  await setAppColorMode(next);
}

export async function updateSipTypography(patch: Partial<SipSettings>) {
  const u = unifiedSettings();
  const next = { ...sipSettings(), ...patch };
  if (u) {
    bumpSettingsWriteEpoch();
    unifiedSettings.set({ ...u, sip: next });
  }
  const writeEpoch = getSettingsWriteEpoch();
  try {
    const saved = await sipApi.saveSettings({ sip: next });
    if (getSettingsWriteEpoch() <= writeEpoch + 1) {
      unifiedSettings.set(saved);
    }
  } catch (e) {
    notify(`保存阅读偏好失败：${String(e)}`, "error");
  }
}

export async function tryPromptSocialLogin(
  err: unknown,
  opts: {
    url?: string | null;
    label?: string;
    retried?: boolean;
    onRetry?: () => void | Promise<void>;
  } = {},
): Promise<boolean> {
  if (opts.retried) return false;
  const platform = inferSocialAuthPlatform(err, opts.url);
  if (!platform) return false;

  const cfg = await sipApi.getSocialConfig().catch(() => null);
  const isLoggedIn =
    platform === "x"
      ? Boolean(cfg?.xCookieConfigured)
      : platform === "weibo"
        ? Boolean(cfg?.weiboCookieConfigured)
        : platform === "zhihu"
          ? Boolean(cfg?.zhihuCookieConfigured)
          : platform === "xiaohongshu"
            ? Boolean(cfg?.xhsCookieConfigured)
            : platform === "wechat"
              ? Boolean(cfg?.wechatMpConfigured)
              : platform === "reddit"
                ? Boolean(cfg?.redditCookieConfigured)
                : Boolean(cfg?.jikeCookieConfigured);

  const msg = String(err ?? "");
  const explicitAuthHint =
    msg.includes("登录态失效") ||
    msg.includes("过期") ||
    msg.includes("重新登录") ||
    msg.includes("未登录") ||
    msg.includes("401") ||
    msg.includes("登录小红书") ||
    msg.includes("登录 Reddit");

  if (isLoggedIn && !explicitAuthHint) return false;

  const platName =
    platform === "x"
      ? "X"
      : platform === "jike"
        ? "即刻"
        : platform === "zhihu"
          ? "知乎"
          : platform === "xiaohongshu"
            ? "小红书"
            : platform === "wechat"
              ? "微信公众平台"
              : platform === "reddit"
                ? "Reddit"
                : "微博";
  const reason = opts.label
    ? `读取「${opts.label}」需要先登录${platName}，登录成功后将自动继续`
    : `请先登录${platName}，登录成功后将自动继续`;

  socialLoginPrompt.set({
    platform,
    reason,
    onSuccess: opts.onRetry,
  });
  return true;
}

export async function toggleMuteSocialFeed(feedId: string) {
  const cur = sipSettings().mutedSocialFeedIds ?? [];
  const exists = cur.includes(feedId);
  const next = exists ? cur.filter((id) => id !== feedId) : [...cur, feedId];
  await updateSipTypography({ mutedSocialFeedIds: next });
  notify(exists ? "已恢复该动态源未读计数" : "已将该动态源设为静默（不计未读）");
}

export async function openSingleUrlInReader(url: string, retried = false) {
  const clean = url.trim();
  if (!clean) return;
  notify("正在提取正文以供精读…");
  try {
    const res = await sipApi.clipSocialUrl(clean);
    const feedTitle = res.authorName || res.article.sourceName || res.article.title;
    const feedUrl = res.authorFeedUrl || clean;
    const feedUrlLow = feedUrl.toLowerCase();
    const isRssLike =
      res.platform === "wechat" ||
      res.platform === "web" ||
      res.article.origin !== "social" ||
      feedUrlLow.startsWith("wechat-mp://") ||
      feedUrlLow.includes("mp.weixin.qq.com");
    await openPreviewArticle(
      res.article,
      [res.article],
      feedTitle,
      feedUrl,
      isRssLike
        ? {
            kind: "rss",
            url: feedUrl,
            title: feedTitle,
          }
        : {
            kind: "social",
            input: feedUrl,
            title: feedTitle,
          },
    );
  } catch (e) {
    if (
      await tryPromptSocialLogin(e, {
        url: clean,
        label: clean,
        retried,
        onRetry: () => openSingleUrlInReader(clean, true),
      })
    ) {
      return;
    }
    notify(`提取单篇失败：${String(e)}`, "error");
  }
}
