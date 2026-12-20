/**
 * [INPUT]: depends on Clipboard from "nsh", sipApi, appStore, bookStore, openSubscriptionManager from FeedGroups, Icons, PLATFORM_ORDER/platformBadgeMeta from socialMeta, SIP_THEMES from tokens
 * [OUTPUT]: exports CommandAction interface (含精简展示标签与隐藏 keywords 检索词) and buildCommandCatalog() reactive command list builder (含订阅整理台快捷指令) for Spotlight Cmd+K
 * [POS]: Static + subscribed-channel command registry extracted from CommandModal to keep modal UI concise and modular
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Clipboard } from "nsh";
import { sipApi } from "../api/client";
import {
  inspectorVisible,
  loadCurrentStream,
  markCurrentAllRead,
  mediaShows,
  notify,
  openDiscoverPage,
  openSettingsPage,
  personalFeeds,
  selectChannel,
  setAppColorMode,
  setAppTheme,
  setAppUiLanguage,
  sidebarVisible,
  sipSettings,
  socialFeeds,
  subscribedQiaomuSources,
  toggleAppColorMode,
} from "../store/appStore";
import {
  books,
  calibreModalOpen,
  importBooksViaPicker,
  kindleModalBookId,
  openBookReader,
  openBookshelf,
  reloadBooks,
  syncWebDavNow,
  webDavBrowserOpen,
  webDavModalOpen,
  webDavStatus,
} from "../store/bookStore";
import { PLATFORM_ORDER, platformBadgeMeta } from "../utils/socialMeta";
import {
  getUiLanguageAutonym,
  resolvedUiLocale,
  SIP_UI_LANGUAGE_OPTIONS,
  t,
} from "../utils/i18n";
import { SIP_THEMES } from "../utils/tokens";
import { openSubscriptionManager } from "./FeedGroups";
import { openActivityCenter } from "../store/activity";
import { openAiMemoryModal } from "../store/aiMemory";
import { checkForUpdatesNow, restartToApplyUpdate, updaterState } from "../store/updater";
import {
  ArrowLeftRight,
  BarChart3,
  BookMarked,
  BookOpen,
  Bookmark,
  Cloud,
  Compass,
  Copy,
  FolderSync,
  Globe,
  GraduationCap,
  Headphones,
  Highlighter,
  Inbox,
  MessageCircle,
  Monitor,
  Palette,
  PanelLeftClose,
  PanelRightOpen,
  RefreshCw,
  Rss,
  Settings,
  Shuffle,
  SlidersHorizontal,
  Sun,
  Tv,
} from "./Icons";

export interface CommandAction {
  id: string;
  label: string;
  group: string;
  keywords?: string;
  shortcut?: string;
  icon: string;
  run: () => void;
}

export function buildCommandCatalog(): CommandAction[] {
  const base: CommandAction[] = [
    {
      id: "nav-inbox",
      label: t("command.navInbox"),
      group: t("command.groupNav"),
      keywords: "inbox 收件箱 乔木精选",
      icon: Inbox,
      run: () => void selectChannel({ mode: "qiaomu", label: t("nav.featured") }),
    },
    {
      id: "nav-recommend",
      label: t("command.navForYou"),
      group: t("command.groupNav"),
      keywords: "briefing 每日简报 3+10 推荐",
      icon: Sun,
      run: () => void selectChannel({ mode: "recommend", label: t("nav.forYou") }),
    },
    {
      id: "nav-walk",
      label: t("command.navWalk"),
      group: t("command.groupNav"),
      keywords: "walk 漫步 书摘",
      icon: Shuffle,
      run: () => void selectChannel({ mode: "walk", label: t("nav.walk") }),
    },
    {
      id: "nav-media",
      label: t("command.navMedia"),
      group: t("command.groupNav"),
      keywords: "media podcast video 播客 视频",
      icon: Tv,
      run: () => void selectChannel({ mode: "media", label: t("nav.allMedia") }),
    },
    ...(sipSettings().showStats !== false
      ? [
          {
            id: "nav-stats",
            label: t("command.navStats"),
            group: t("command.groupNav"),
            keywords: "stats analytics 学习分析 画像",
            icon: BarChart3,
            run: () => void selectChannel({ mode: "stats", label: t("nav.stats") }),
          },
        ]
      : []),
    {
      id: "lang-system",
      label: t("command.switchLanguageTo", { label: t("appearance.languageFollowSystem") }),
      group: t("command.groupLanguage"),
      icon: Monitor,
      run: () => {
        void setAppUiLanguage("system").then(() => {
          notify(
            t("appearance.languageSwitched", {
              label: `${t("appearance.languageFollowSystem")} (${getUiLanguageAutonym(resolvedUiLocale())})`,
            })
          );
        });
      },
    },
    ...SIP_UI_LANGUAGE_OPTIONS.map((opt) => ({
      id: `lang-${opt.id}`,
      label: t("command.switchLanguageTo", { label: opt.autonym }),
      group: t("command.groupLanguage"),
      icon: Globe,
      run: () => {
        void setAppUiLanguage(opt.id).then(() => {
          notify(t("appearance.languageSwitched", { label: opt.autonym }));
        });
      },
    })),
    ...(sipSettings().showSocial !== false
      ? [
          {
            id: "nav-social",
            label: "全部动态",
            group: "导航",
            keywords: "social x twitter 微博 即刻 知乎",
            icon: MessageCircle,
            run: () => void selectChannel({ mode: "social", label: "全部动态" }),
          },
          {
            id: "nav-hn",
            label: "Hacker News",
            group: "导航",
            keywords: "hn hacker news 速读",
            icon: Compass,
            run: () =>
              void selectChannel({
                mode: "social",
                platform: "hn",
                label: "Hacker News 速读",
              }),
          },
          {
            id: "nav-social-discover",
            label: "发现社交博主",
            group: "快捷操作",
            keywords: "social x 微博 博主 订阅",
            icon: MessageCircle,
            run: () => openDiscoverPage("social"),
          },
        ]
      : []),
    {
      id: "nav-bookshelf",
      label: "电子书架",
      group: "导航",
      keywords: "bookshelf epub pdf mobi azw3 文本 电子书",
      icon: BookOpen,
      run: () => openBookshelf("all"),
    },
    {
      id: "act-activity-center",
      label: "后台任务中心",
      group: "快捷操作",
      keywords: "activity 待处理 转写 翻译 同步 产出",
      shortcut: "⌘⇧A",
      icon: Inbox,
      run: () => openActivityCenter(),
    },
    {
      id: "act-ai-memory",
      label: "编辑 AI 阅读记忆",
      group: "快捷操作",
      keywords: "memory.md 记忆 关注领域 伴读风格",
      icon: Highlighter,
      run: () => openAiMemoryModal(),
    },
    {
      id: "act-manage-subscriptions",
      label: "管理与清理订阅",
      group: "快捷操作",
      keywords: "subscriptions 批量 筛选 静默 移组 退订",
      icon: SlidersHorizontal,
      run: () => openSubscriptionManager({ tab: "subscriptions", kind: "all" }),
    },
    {
      id: "act-webdav-sync",
      label: "同步云端书籍",
      group: "快捷操作",
      keywords: "webdav icloud 坚果云 alist 云同步",
      icon: Cloud,
      run: () => {
        if (webDavStatus()?.configured) void syncWebDavNow(true);
        else openSettingsPage("books");
      },
    },
    {
      id: "act-webdav-browse",
      label: "浏览云端书库",
      group: "快捷操作",
      keywords: "webdav icloud alist 云端目录 挑书",
      icon: Cloud,
      run: () => {
        if (webDavStatus()?.configured) webDavBrowserOpen.set(true);
        else openSettingsPage("books");
      },
    },
    {
      id: "act-webdav-config",
      label: "配置书籍云同步",
      group: "快捷操作",
      keywords: "webdav icloud 坚果云 设置 云同步",
      icon: Cloud,
      run: () => {
        openBookshelf("all");
        webDavModalOpen.set(true);
      },
    },
    {
      id: "act-kindle-sync",
      label: "Kindle 无线传书与同步",
      group: "快捷操作",
      keywords: "kindle koreader 传书 进度 批注",
      icon: ArrowLeftRight,
      run: () => kindleModalBookId.set(books()[0]?.id ?? "__sync__"),
    },
    {
      id: "act-watch-scan",
      label: "扫描文件夹导入新书",
      group: "快捷操作",
      icon: FolderSync,
      run: () => {
        void sipApi
          .scanWatchFolder()
          .then(async (res) => {
            if (!res.configured) notify("请先在「书籍与同步」添加文件夹");
            else {
              await reloadBooks();
              notify(`已导入 ${res.imported} 本，补全 ${res.scraped} 本书的信息`);
            }
          })
          .catch((e) => notify(String(e), "error"));
      },
    },
    {
      id: "act-import-books",
      label: "导入本地书籍",
      group: "快捷操作",
      icon: BookOpen,
      run: () => void importBooksViaPicker(),
    },
    {
      id: "act-calibre",
      label: "从 Calibre 导入图书",
      group: "快捷操作",
      keywords: "calibre 书库 导入",
      icon: BookMarked,
      run: () => calibreModalOpen.set(true),
    },
    ...((updaterState().phase === "ready" || updaterState().phase === "scheduled") &&
    updaterState().update
      ? [
          {
            id: "act-restart-update",
            label: `重启更新至 v${updaterState().update!.version}`,
            group: "快捷操作",
            icon: RefreshCw,
            run: () => void restartToApplyUpdate(),
          },
        ]
      : []),
    {
      id: "act-check-updates",
      label: "检查应用更新",
      group: "快捷操作",
      icon: RefreshCw,
      run: () => {
        openSettingsPage("about");
        void checkForUpdatesNow({ quiet: false });
      },
    },
    {
      id: "act-discover-books",
      label: "发现图书",
      group: "快捷操作",
      keywords: "books hacker books gutenberg 乔木书库",
      icon: Compass,
      run: () => openDiscoverPage("books"),
    },
    ...(sipSettings().showHighlights
      ? [
          {
            id: "nav-highlights",
            label: "笔记与海报",
            group: "笔记库",
            keywords: "highlights 金句 划线 笔记 海报工坊",
            icon: Highlighter,
            run: () => void selectChannel({ mode: "highlights", label: "金句与海报" }),
          },
        ]
      : []),
    ...(sipSettings().showVocab
      ? [
          {
            id: "nav-vocab",
            label: "生词与闪卡",
            group: "笔记库",
            keywords: "vocab 生词本 间隔复习 闪卡",
            icon: GraduationCap,
            run: () => void selectChannel({ mode: "vocab", label: "生词与闪卡" }),
          },
        ]
      : []),
    ...(sipSettings().showXBookmarks !== false
      ? [
          {
            id: "nav-x-bookmarks",
            label: "X 书签",
            group: "笔记库",
            keywords: "x twitter bookmarks 书签",
            icon: MessageCircle,
            run: () => void selectChannel({ mode: "x_bookmarks", label: "X 书签" }),
          },
        ]
      : []),
    {
      id: "nav-bookmarks",
      label: "收藏夹",
      group: "导航",
      keywords: "bookmarks saved 收藏",
      shortcut: "S",
      icon: Bookmark,
      run: () => void selectChannel({ mode: "bookmarks", label: "收藏夹" }),
    },
    {
      id: "act-discover",
      label: "探索发现",
      group: "快捷操作",
      keywords: "discover youtube 播客 乔木精选 rss 搜索",
      icon: Compass,
      run: () => openDiscoverPage(),
    },
    {
      id: "act-focus",
      label: "切换左侧栏",
      group: "视图",
      keywords: "sidebar focus 专注阅读",
      shortcut: "[",
      icon: PanelLeftClose,
      run: () => sidebarVisible.update((v) => !v),
    },
    {
      id: "act-inspector",
      label: "切换右侧伴读栏",
      group: "视图",
      keywords: "inspector ai 助手 笔记栏",
      shortcut: "]",
      icon: PanelRightOpen,
      run: () => inspectorVisible.update((v) => !v),
    },
    {
      id: "act-toggle-color-mode",
      label: "切换浅色 / 深色模式",
      group: "外观",
      icon: Sun,
      run: () => void toggleAppColorMode(),
    },
    {
      id: "act-follow-system-mode",
      label: "外观跟随系统",
      group: "外观",
      keywords: "system theme 自动 浅色 深色",
      icon: Monitor,
      run: () => void setAppColorMode("system"),
    },
    ...SIP_THEMES.map((t) => ({
      id: `act-theme-${t.id}`,
      label: `主题：${t.name}${t.isDefault ? "（默认）" : ""}`,
      group: "外观",
      keywords: `theme 切换主题 ${t.name} ${t.description}`,
      icon: Palette,
      run: () => void setAppTheme(t.id),
    })),
    {
      id: "act-refresh",
      label: "刷新当前频道",
      group: "快捷操作",
      icon: RefreshCw,
      run: () => void loadCurrentStream(true),
    },
    {
      id: "act-readall",
      label: "全部标为已读",
      group: "快捷操作",
      icon: Inbox,
      run: () => void markCurrentAllRead(),
    },
    {
      id: "act-export-hl",
      label: "复制全部笔记 (Markdown)",
      group: "笔记库",
      keywords: "export markdown 金句 导出",
      icon: Copy,
      run: () => {
        void sipApi.exportHighlightsMarkdown().then(({ markdown }) => {
          void Clipboard.write({ text: markdown });
          notify("已复制全部金句笔记 Markdown");
        });
      },
    },
    {
      id: "act-settings",
      label: "打开设置",
      group: "系统",
      shortcut: "⌘,",
      icon: Settings,
      run: () => openSettingsPage("ai"),
    },
  ];

  const showCmds: CommandAction[] = mediaShows()
    .filter((s) => s.id !== "single")
    .slice(0, 20)
    .map((s) => ({
      id: `show-${s.id}`,
      label: s.title,
      group: "视频与播客节目",
      icon: s.kind === "youtube" ? Tv : Headphones,
      run: () => void selectChannel({ mode: "media", showId: s.id, label: s.title }),
    }));

  const feedCmds: CommandAction[] = personalFeeds()
    .filter((f) => f.feedKind !== "social")
    .map((f) => ({
      id: `feed-${f.id}`,
      label: f.title,
      group: "我的 RSS",
      icon: Rss,
      run: () => void selectChannel({ mode: "personal", feedId: f.id, label: f.title }),
    }));

  const socialPlatSet = new Set(socialFeeds().map((f) => (f.platform || "web").toLowerCase()));
  const socialPlatCmds: CommandAction[] = PLATFORM_ORDER.filter((pid) =>
    socialPlatSet.has(pid)
  ).map((pid) => {
    const meta = platformBadgeMeta(pid);
    return {
      id: `social-plat-${pid}`,
      label: `只看 ${meta.label} 动态`,
      group: "动态 · 按平台筛选",
      icon: MessageCircle,
      run: () => void selectChannel({ mode: "social", platform: pid, label: meta.label }),
    };
  });

  const socialFeedCmds: CommandAction[] = socialFeeds().map((f) => {
    const meta = platformBadgeMeta(f.platform);
    return {
      id: `social-feed-${f.id}`,
      label: `${f.title}${f.handle ? ` (${f.handle})` : ""}`,
      group: `动态 · ${meta.label}`,
      icon: MessageCircle,
      run: () => void selectChannel({ mode: "social", feedId: f.id, label: f.title }),
    };
  });

  const qiaomuCmds: CommandAction[] = subscribedQiaomuSources()
    .slice(0, 25)
    .map((s) => ({
      id: `qm-${s.id}`,
      label: s.name,
      group: `乔木精选 · ${s.divider}`,
      icon: Rss,
      run: () => void selectChannel({ mode: "qiaomu", sourceId: s.id, label: s.name }),
    }));

  const bookCmds: CommandAction[] = books().map((b) => ({
    id: `book-${b.id}`,
    label: `《${b.title}》${b.author ? ` · ${b.author}` : ""}`,
    group: `电子书架 · ${b.format.toUpperCase()}`,
    icon: BookOpen,
    run: () => void openBookReader(b.id),
  }));

  return [...base, ...socialPlatCmds, ...socialFeedCmds, ...bookCmds, ...showCmds, ...feedCmds, ...qiaomuCmds];
}
