/**
 * [INPUT]: SipShell、分组排序、订阅手动排序与多本地文件夹接口的合成数据。
 * [OUTPUT]: 挂载隔离的侧栏排序与多目录测试窗口，供 SidebarOrder.test.tsx 驱动。
 * [POS]: 验证侧栏折叠、四维排序切换、拖拽/重排持久化与多个本地 Obsidian 文件夹添加。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { mount } from "nsh";
import { Window } from "nsh/desktop";
import { sipApi } from "../src/api/client";
import { SipShell } from "../src/components/SipShell";
import { activeChannel } from "../src/store/appStore";
import type {
  ObsidianSource,
  PersonalFeed,
  RssArticle,
  SipSettings,
  StatsOverviewPayload,
  UnifiedSettings,
} from "../src/types";

let folders = ["AI 与技术", "独立博客"];
let subscriptionOrder: Record<string, string[]> = {};
let sources: ObsidianSource[] = [];
let pickCounter = 0;

let sipState: SipSettings = {
  rssOrigin: "https://rss.qiaomu.ai",
  fontFamily: "LXGW WenKai",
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
  sidebarWidth: 240,
  streamWidth: 320,
  mediaPanelWidth: 420,
  inspectorWidth: 330,
  sidebarSortMode: "manual",
  sidebarExpandedFolders: [],
  sidebarPinnedKeys: ["rss:feed-u"],
};

const feeds: PersonalFeed[] = [
  {
    id: "feed-a",
    title: "阮一峰的网络日志",
    url: "https://www.ruanyifeng.com/blog/atom.xml",
    groupName: "AI 与技术",
    updatedAt: 100,
    unreadCount: 2,
    feedKind: "rss",
    latestPublishedTs: 100,
  },
  {
    id: "feed-b",
    title: "BestBlogs 精选",
    url: "https://www.bestblogs.dev/feed",
    groupName: "AI 与技术",
    updatedAt: 300,
    unreadCount: 8,
    feedKind: "rss",
    latestPublishedTs: 300,
  },
  {
    id: "feed-c",
    title: "张鑫旭博客",
    url: "https://www.zhangxinxu.com/wordpress/feed/",
    groupName: "独立博客",
    updatedAt: 200,
    unreadCount: 5,
    feedKind: "rss",
    latestPublishedTs: 200,
  },
  {
    id: "feed-u",
    title: "少数派",
    url: "https://sspai.com/feed",
    groupName: "",
    updatedAt: 50,
    unreadCount: 1,
    feedKind: "rss",
    latestPublishedTs: 50,
  },
];

activeChannel.set({ mode: "qiaomu", label: "今日精选" });

sipApi.bootstrap = async () => ({
  qiaomuSources: [],
  personalFeeds: feeds,
  folders,
  subscriptionOrder,
  shows: [],
  obsidianSources: sources,
  settings: {
    sip: sipState,
    providers: [],
    subcast: {},
  } as unknown as UnifiedSettings,
});

sipApi.saveSettings = async (patch) => {
  if (patch.sip) {
    sipState = { ...sipState, ...patch.sip };
  }
  return {
    sip: sipState,
    providers: [],
    subcast: {},
  } as unknown as UnifiedSettings;
};

sipApi.reorderFolders = async (ordered) => {
  folders = [...ordered];
  return { folders };
};

sipApi.saveSubscriptionOrder = async (payload) => {
  if ("orders" in payload) {
    subscriptionOrder = { ...payload.orders };
  } else {
    const next = { ...subscriptionOrder };
    if (payload.keys.length === 0) delete next[payload.bucket];
    else next[payload.bucket] = [...payload.keys];
    subscriptionOrder = next;
  }
  return { subscriptionOrder };
};

sipApi.detectAgents = async () => ({ agents: [] });
sipApi.tasks = async () => ({ tasks: [] });
sipApi.discoverObsidianVaults = async () => ({
  vaults: [
    {
      name: "知识库",
      path: "/demo/vault",
      suggestedFolders: [
        { name: "Clip", path: "/demo/vault/Clip", mdCount: 4, sample: "剪藏文章" },
        { name: "ReadingNotes", path: "/demo/vault/ReadingNotes", mdCount: 7, sample: "读书手记" },
      ],
    },
  ],
});
sipApi.pickLocalFolder = async () => {
  pickCounter += 1;
  return { path: `/demo/extra-${pickCounter}` };
};
sipApi.addObsidianSource = async (p) => {
  const source: ObsidianSource = {
    id: p.folderPath,
    folderPath: p.folderPath,
    name: p.name || p.folderPath.split("/").pop() || "本地目录",
    writebackMode: p.writebackMode ?? "readonly",
    recursive: true,
    vaultRoot: "/demo/vault",
    enabled: true,
    fileCount: 3,
    unreadCount: 2,
    lastScanAt: Date.now(),
    createdAt: Date.now(),
  };
  sources = [...sources, source];
  return { source, sources, scan: { indexed: 3, removed: 0, revision: sources.length } };
};
sipApi.scanObsidianSource = async () => ({
  sources,
  scan: { indexed: sources.length * 3, removed: 0, revision: sources.length },
});
sipApi.listArticles = async () => ({ articles: [] as RssArticle[] });
sipApi.listHighlights = async () => ({ highlights: [] });
sipApi.getVocabBook = async () => ({
  words: [],
  due: [],
  stats: { total: 0, dueCount: 0, masteredCount: 0, todayReviewed: 0 },
});
sipApi.getStatsOverview = async (range = "month"): Promise<StatsOverviewPayload> => ({
  range,
  hasAnyData: false,
  totals: {
    totalSeconds: 0,
    mediaSeconds: 0,
    bookSeconds: 0,
    articleSeconds: 0,
    socialSeconds: 0,
    vocabSeconds: 0,
    foreignSeconds: 0,
    translatedSeconds: 0,
    episodesHeard: 0,
    episodesFinished: 0,
    booksActive: 0,
    booksFinished: 0,
    wereadBooks: 0,
    articlesRead: 0,
    socialRead: 0,
    bookmarks: 0,
    highlights: 0,
    estimatedForeignWords: 0,
    outputPerHour: 0,
  },
  streak: { current: 0, best: 0, vocab: 0, activeDays: 0 },
  modalities: [],
  topSources: [],
  clock: {
    hours: new Array(24).fill(0),
    mediaHours: new Array(24).fill(0),
    readHours: new Array(24).fill(0),
    peakHour: 9,
    weekdayAvg: 0,
    weekendAvg: 0,
  },
  facts: [],
  topics: [],
  earsWeeks: [],
  vocab: { total: 0, mastered: 0, due: 0, streak: 0, weekReviews: 0, retention: null },
  heatmap: [],
  portrait: null,
});

mount(() => (
  <Window
    id="main"
    title="Sip"
    defaultSize={{ width: 1180, height: 820 }}
    titleBar={{ style: "hidden", height: 36 }}
  >
    <SipShell />
  </Window>
));
