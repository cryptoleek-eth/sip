/**
 * [INPUT]: depends on Clipboard from "nsh", sipApi, appStore, bookStore, openSubscriptionManager from FeedGroups, Icons, PLATFORM_ORDER/platformBadgeMeta from socialMeta, SIP_THEMES from tokens
 * [OUTPUT]: exports CommandAction interface and buildCommandCatalog() reactive command list builder (含订阅整理台快捷指令) for Spotlight Cmd+K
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
import { SIP_THEMES } from "../utils/tokens";
import { openSubscriptionManager } from "./FeedGroups";
import { openActivityCenter } from "../store/activity";
import { openAiMemoryModal } from "../store/aiMemory";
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
  shortcut?: string;
  icon: string;
  run: () => void;
}

export function buildCommandCatalog(): CommandAction[] {
  const base: CommandAction[] = [
    {
      id: "nav-inbox",
      label: "前往精选栏目（收件箱）",
      group: "导航",
      icon: Inbox,
      run: () => void selectChannel({ mode: "qiaomu", label: "精选栏目" }),
    },
    {
      id: "nav-recommend",
      label: "前往今日细品（每日 3+10 简报 · 更多推荐）",
      group: "导航",
      icon: Sun,
      run: () => void selectChannel({ mode: "recommend", label: "今日细品" }),
    },
    {
      id: "nav-walk",
      label: "前往随机漫步",
      group: "导航",
      icon: Shuffle,
      run: () => void selectChannel({ mode: "walk", label: "随机漫步" }),
    },
    {
      id: "nav-media",
      label: "前往全部音视频",
      group: "导航",
      icon: Tv,
      run: () => void selectChannel({ mode: "media", label: "全部音视频" }),
    },
    ...(sipSettings().showStats !== false
      ? [
          {
            id: "nav-stats",
            label: "打开学习统计（跨模态学习分析）",
            group: "导航",
            icon: BarChart3,
            run: () => void selectChannel({ mode: "stats", label: "学习统计" }),
          },
        ]
      : []),
    ...(sipSettings().showSocial !== false
      ? [
          {
            id: "nav-social",
            label: "前往全部动态（X / 微博 / RSSHub）",
            group: "导航",
            icon: MessageCircle,
            run: () => void selectChannel({ mode: "social", label: "全部动态" }),
          },
          {
            id: "nav-hn",
            label: "前往 Hacker News 速读 (HN)",
            group: "导航",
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
            label: "搜索并订阅 X / 微博博主",
            group: "快捷操作",
            icon: MessageCircle,
            run: () => openDiscoverPage("social"),
          },
        ]
      : []),
    {
      id: "nav-bookshelf",
      label: "打开电子书架（EPUB / PDF / MOBI / 文本）",
      group: "导航",
      icon: BookOpen,
      run: () => openBookshelf("all"),
    },
    {
      id: "act-activity-center",
      label: "打开后台任务与待处理中心（转写 / 翻译 / 同步）",
      group: "快捷操作",
      shortcut: "⌘⇧A",
      icon: Inbox,
      run: () => openActivityCenter(),
    },
    {
      id: "act-ai-memory",
      label: "编辑 AI 阅读记忆（MEMORY.md · 关注领域与伴读风格）",
      group: "快捷操作",
      icon: Highlighter,
      run: () => openAiMemoryModal(),
    },
    {
      id: "act-manage-subscriptions",
      label: "批量管理与清理订阅（筛选 / 静默 / 移组 / 退订）",
      group: "快捷操作",
      icon: SlidersHorizontal,
      run: () => openSubscriptionManager({ tab: "subscriptions", kind: "all" }),
    },
    {
      id: "act-webdav-sync",
      label: "书籍云同步（iCloud / 坚果云 / WebDAV / Alist）",
      group: "快捷操作",
      icon: Cloud,
      run: () => {
        if (webDavStatus()?.configured) void syncWebDavNow(true);
        else openSettingsPage("books");
      },
    },
    {
      id: "act-webdav-browse",
      label: "浏览云端目录挑书（WebDAV / iCloud / Alist）",
      group: "快捷操作",
      icon: Cloud,
      run: () => {
        if (webDavStatus()?.configured) webDavBrowserOpen.set(true);
        else openSettingsPage("books");
      },
    },
    {
      id: "act-webdav-config",
      label: "设置书籍云同步（iCloud / 坚果云 / WebDAV）",
      group: "快捷操作",
      icon: Cloud,
      run: () => {
        openBookshelf("all");
        webDavModalOpen.set(true);
      },
    },
    {
      id: "act-kindle-sync",
      label: "Kindle / KOReader 无线传书与双向进度批注同步",
      group: "快捷操作",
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
      label: "从本机 Calibre 书库按需导入图书",
      group: "快捷操作",
      icon: BookMarked,
      run: () => calibreModalOpen.set(true),
    },
    {
      id: "act-discover-books",
      label: "发现图书 · Hacker Books / Gutenberg / 乔木书库",
      group: "快捷操作",
      icon: Compass,
      run: () => openDiscoverPage("books"),
    },
    ...(sipSettings().showHighlights
      ? [
          {
            id: "nav-highlights",
            label: "打开金句笔记库与海报工坊",
            group: "笔记库",
            icon: Highlighter,
            run: () => void selectChannel({ mode: "highlights", label: "金句与海报" }),
          },
        ]
      : []),
    ...(sipSettings().showVocab
      ? [
          {
            id: "nav-vocab",
            label: "打开生词本与间隔复习闪卡",
            group: "笔记库",
            icon: GraduationCap,
            run: () => void selectChannel({ mode: "vocab", label: "生词与闪卡" }),
          },
        ]
      : []),
    ...(sipSettings().showXBookmarks !== false
      ? [
          {
            id: "nav-x-bookmarks",
            label: "打开 X 书签",
            group: "笔记库",
            icon: MessageCircle,
            run: () => void selectChannel({ mode: "x_bookmarks", label: "X 书签" }),
          },
        ]
      : []),
    {
      id: "nav-bookmarks",
      label: "前往收藏夹",
      group: "导航",
      shortcut: "S",
      icon: Bookmark,
      run: () => void selectChannel({ mode: "bookmarks", label: "收藏夹" }),
    },
    {
      id: "act-discover",
      label: "打开探索发现 · 搜索并预览 YouTube / 播客 / 乔木精选 / RSS",
      group: "快捷操作",
      icon: Compass,
      run: () => openDiscoverPage(),
    },
    {
      id: "act-focus",
      label: "切换左侧栏（专注阅读模式）",
      group: "视图",
      shortcut: "[",
      icon: PanelLeftClose,
      run: () => sidebarVisible.update((v) => !v),
    },
    {
      id: "act-inspector",
      label: "切换右侧 AI 助手与笔记栏",
      group: "视图",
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
      label: "外观跟随系统（自动浅色/深色）",
      group: "外观",
      icon: Monitor,
      run: () => void setAppColorMode("system"),
    },
    ...SIP_THEMES.map((t) => ({
      id: `act-theme-${t.id}`,
      label: `切换主题：${t.name}${t.isDefault ? "（默认）" : ""} · ${t.description}`,
      group: "外观",
      icon: Palette,
      run: () => void setAppTheme(t.id),
    })),
    {
      id: "act-refresh",
      label: "刷新当前频道内容",
      group: "快捷操作",
      icon: RefreshCw,
      run: () => void loadCurrentStream(true),
    },
    {
      id: "act-readall",
      label: "当前频道全部标为已读",
      group: "快捷操作",
      icon: Inbox,
      run: () => void markCurrentAllRead(),
    },
    {
      id: "act-export-hl",
      label: "复制全部金句笔记为 Markdown",
      group: "笔记库",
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

  const socialPlatSet = new Set(socialFeeds().map((f) => (f.platform || "rsshub").toLowerCase()));
  const socialPlatCmds: CommandAction[] = PLATFORM_ORDER.filter((pid) =>
    socialPlatSet.has(pid)
  ).map((pid) => {
    const meta = platformBadgeMeta(pid);
    return {
      id: `social-plat-${pid}`,
      label: `只看「${meta.label}」动态流`,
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
