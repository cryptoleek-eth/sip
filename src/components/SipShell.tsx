/**
 * [INPUT]: SipDialog 提供跨弹窗的反馈层。FontPicker 提供全局本机字体选择器。自定义选文工具时屏蔽页面快捷键。 study 区分字幕搜索和弹窗。playback 在节目页接收快捷键。MediaLightbox 提供全局全屏图片灯箱。depends on nsh primitives (keymap), appStore, FeedGroupDialog, LocalFolderDialog, SelectionTools, WordCard, WalkView, walk, Sidebar, StreamList, ArticleReader, MediaWorkspace, DiscoverView, HighlightsView, VocabView, SettingsView, CommandModal, PosterModal, OnboardingOverlay
 * [OUTPUT]: Mod+F 在文章列表内搜索，在播放页查找字幕。窗口前后台切换同步触发阅读心跳刷盘（`handleAppLifecycleChange`）。裸单键快捷键严格按活跃视图作用域隔离（文章阅读 / 音视频 / 电子书 / 漫步 / 灯箱 / 动态卡片），知识本（含生词拼写）、书架、发现与设置页不响应文章/媒体单字母快捷键。L 仅在媒体页快进，灯箱激活时 ←/→/H/L/Home/End 切图、=/−/0 缩放、O 打开原图、Esc 优先退出灯箱。Toast 用底色区分错误。T 键在阅读与动态页循环切换双语模式。漫步页支持 ←/→、J/K 与空格切换并受弹层守卫拦截。启动直接进入工作区。使用指南仅手动打开。exports SipShell borderless Readwise-style desktop workspace with scoped global keyboard shortcuts and zero redundant top TitleBar
 * [POS]: Top-level UI shell orchestrating full-height 3-pane layout, Knowledge Studio views, global keymap, and modals
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Clipboard, cleanup, colorScheme, createMotion, effect, keymap, lifecycle, openUrl, signal, Text, View } from "nsh";
import { activeThemePalette } from "../utils/tokens";
import { classifyClipboardUrl, type ClassifiedClipboardUrl } from "../utils/format";
import { configuringTools } from "../store/selection";
import { finding,pane } from "../store/study";
import { playerAction, type PlayerAction } from "../store/playback";
import { triggerBookReaderNav } from "../store/bookStore";
import {
  activeArticle,
  activeChannel,
  aiArtifactModal,
  archiveAndAdvance,
  articleReadAloudTick,
  articleVersion,
  bootstrapApp,
  cardDeckNavTick,
  closeAiArtifactModal,
  closeImageLightbox,
  closeStreamSearch,
  commandOpen,
  dismissToast,
  escapeDismissTick,
  handleAppLifecycleChange,
  imageLightbox,
  inspectorTab,
  inspectorVisible,
  isEffectiveMediaView,
  initSavedAppearance,
  initSavedUiLanguage,
  lightboxActionTick,
  lightboxActive,
  lightboxNavTick,
  mediaFullscreen,
  navigateStream,
  notify,
  onboardingOpen,
  openSettingsPage,
  openSingleUrlInReader,
  pauseToastTimer,
  pendingDiscoverPreview,
  dismissPostUpdateNotice,
  postUpdateNotice,
  posterDraft,
  registerDialogEpochReader,
  resumeToastTimer,
  returnFromSettings,
  saveHighlight,
  searchOpen,
  selectChannel,
  setImageLightboxIndex,
  settingsOpen,
  settingsSection,
  sidebarCollapsed,
  sidebarVisible,
  sidebarWidth,
  sipSettings,
  socialLoginPrompt,
  streamWidth,
  subscribeSmart,
  toastMessage,
  toggleArticleBookmark,
  toggleArticleRead,
  updateSipTypography,
} from "../store/appStore";
import { bilingualToggleTick } from "../utils/bilingual";
import { showCiteStamps } from "../store/study";
import { walk } from "../store/walk";
import { isFromWalk, WalkView } from "./WalkView";
import { ArticleReader } from "./ArticleReader";
import { BookMetaScraperModal } from "./BookMetaScraperModal";
import { SystemFontModal } from "./FontPicker";
import { BookReaderWorkspace } from "./BookReaderWorkspace";
import { BookshelfView } from "./BookshelfView";
import { CalibreImportModal, KindleSendModal } from "./CalibreKindleModals";
import { WebDavBrowserModal } from "./WebDavBrowserModal";
import { CommandModal, dismissCommandStep } from "./CommandModal";
import { closeTopPopup, openPopupCount } from "./Popup";
import { dismissTopSipDialog, openSipDialogCount, sipDialogEpoch, activeDialogToastSlot, SipToastLayer } from "./SipDialog";
import { SipTooltip } from "./SipTooltip";
import { DiscoverView } from "./DiscoverView";
import { ForYouView } from "./ForYouView";
import { KnowledgeHub } from "./KnowledgeHub";
import { MediaLightbox } from "./MediaLightbox";
import { MediaWorkspace } from "./MediaWorkspace";
import { OnboardingOverlay } from "./OnboardingOverlay";
import { XBookmarkDeleteDialog } from "./XBookmarkDeleteDialog";
import { useWebDavSync } from "./WebDavSettings";
import { PosterModal, type PosterOptions } from "./PosterModal";
import { ActivityCenterDialog } from "./ActivityCenterDialog";
import { AiMemoryDialog } from "./AiMemoryDialog";
import { AiArtifactModal } from "./AiArtifactModal";
import { BriefingMiniPlayer } from "./BriefingMiniPlayer";
import { BriefingPictorialDialog } from "./BriefingPictorialDialog";
import { openActivityCenter } from "../store/activity";
import {
  DEFAULT_GLOBAL_CLIP_SHORTCUT,
  syncGlobalClipShortcut,
  unregisterGlobalClipShortcut,
} from "../utils/globalClipper";
import { useNativeAppMenu } from "../utils/appMenu";
import { sipApi } from "../api/client";
import { SettingsView } from "./SettingsView";
import { UpdateWhatsNewCard } from "./UpdateWhatsNewCard";
import { SubscriptionActionDialog } from "./FeedGroups";
import { FeedGroupDialog } from "./SettingsFeedsPanel";
import { groupDialogOpen } from "./FeedGroups";
import { LocalFolderDialog } from "./SettingsObsidianPanel";
import { PlatformIcon } from "./PlatformIcon";
import { SelectionTranslation, closeTranslation, translatingSelection } from "./SelectionTools";
import { SentenceAnalysisDialog, closeSentenceAnalysis, sentenceAnalysisVisible } from "./SentenceAnalysisDialog";
import { WordCard, closeWordCard, wordCardVisible } from "./WordCard";
import { Sidebar } from "./Sidebar";
import { SocialLoginDialog } from "./SocialLoginDialog";
import { BilibiliLoginDialog } from "./BilibiliLoginDialog";
import { TedLoginDialog } from "./TedLoginDialog";
import { YouTubeLoginDialog } from "./YouTubeLoginDialog";
import { SocialStreamView } from "./SocialStreamView";
import { Splitter } from "./Splitter";
import { StreamList } from "./StreamList";

let booted = false;

export function SipShell(props: PosterOptions = {}) {
  useWebDavSync();
  useNativeAppMenu();
  if (!booted) {
    booted = true;
    registerDialogEpochReader(() => sipDialogEpoch());
    activeDialogToastSlot.set(() => (
      <SipToastLayer
        testID="sip-toast-modal"
        toast={() => {
          const cur = toastMessage();
          return cur && cur.dialogEpoch >= sipDialogEpoch() ? cur : null;
        }}
        bottomOffset={20}
        onDismiss={dismissToast}
        onPause={pauseToastTimer}
        onResume={resumeToastTimer}
      />
    ));
    void initSavedAppearance();
    void initSavedUiLanguage();
    void bootstrapApp();
  }

  const magicClip = signal<ClassifiedClipboardUrl | null>(null);
  let lastMagicClipUrl = "";
  let magicClipTimer: ReturnType<typeof setTimeout> | null = null;
  let prevLifecycle = lifecycle();
  cleanup(() => {
    if (magicClipTimer) {
      clearTimeout(magicClipTimer);
      magicClipTimer = null;
    }
    unregisterGlobalClipShortcut();
  });

  effect(() => {
    const s = sipSettings();
    const enabled = s.globalClipEnabled !== false;
    const shortcut = s.globalClipShortcut || DEFAULT_GLOBAL_CLIP_SHORTCUT;
    void syncGlobalClipShortcut(enabled, shortcut, {
      notify,
      saveSnippet: async (text: string) => {
        await saveHighlight(
          {
            sourceKind: "web_clip",
            sourceId: `clip-${Date.now()}`,
            sourceTitle: "随手闪念",
            sourceAuthor: "全局剪藏",
            sourceUrl: "",
            quoteOrig: text,
            quoteZh: "",
            note: "",
            color: "amber",
          },
          "已收入随手闪念到金句本"
        );
      },
      subscribeMediaUrl: async (url: string) => {
        await subscribeSmart(url, "media");
      },
      onClippedFolderReady: async () => {
        await sipApi.listObsidianSources().catch(() => {});
      },
    });
  });

  function showMagicClip(hit: ClassifiedClipboardUrl) {
    if (magicClipTimer) clearTimeout(magicClipTimer);
    magicClip.set(hit);
    magicClipTimer = setTimeout(() => {
      magicClip.set(null);
    }, 9000);
  }

  function routeClipboardHit(hit: ClassifiedClipboardUrl, subscribe = false) {
    magicClip.set(null);
    if (hit.kind === "single_post" || hit.kind === "article") {
      void openSingleUrlInReader(hit.url);
      return;
    }
    if (hit.kind === "media") {
      if (subscribe) {
        void subscribeSmart(hit.url, "media");
      } else {
        pendingDiscoverPreview.set({ kind: "media", input: hit.url, title: hit.url });
        void selectChannel({ mode: "discover", label: "探索发现" });
      }
      return;
    }
    if (subscribe) {
      void subscribeSmart(hit.url, "social");
    } else {
      pendingDiscoverPreview.set({ kind: "social", input: hit.url, title: hit.url });
      void selectChannel({ mode: "discover", tab: "social", label: "探索发现" });
    }
  }

  effect(() => {
    const state = lifecycle();
    handleAppLifecycleChange(state);
    const becameActive = state === "active" && prevLifecycle !== "active";
    prevLifecycle = state;
    if (!becameActive) return;
    void Clipboard.readText()
      .then((text) => {
        const clean = text.trim();
        if (!clean || clean === lastMagicClipUrl) return;
        const hit = classifyClipboardUrl(clean);
        if (!hit) return;
        lastMagicClipUrl = clean;
        showMagicClip(hit);
      })
      .catch(() => {});
  });

  let prevChannelMode = activeChannel().mode;
  let prevArticleId = activeArticle()?.id ?? null;
  effect(() => {
    const mode = activeChannel().mode;
    const artId = activeArticle()?.id ?? null;
    if ((mode !== prevChannelMode || artId !== prevArticleId) && imageLightbox()) {
      closeImageLightbox();
    }
    prevChannelMode = mode;
    prevArticleId = artId;
  });

  const fromWalk = isFromWalk;
  const walking = () => activeChannel().mode === "walk";
  const readingBook = () => activeChannel().mode === "book-reader";
  const isSocialCards = () =>
    activeChannel().mode === "social" && sipSettings().socialViewMode === "cards";
  const isKnowledgeOrUtilityMode = () => {
    const m = activeChannel().mode;
    return (
      m === "vocab" ||
      m === "highlights" ||
      m === "stats" ||
      m === "discover" ||
      m === "recommend" ||
      m === "books" ||
      m === "settings"
    );
  };
  const isStudioMode = () =>
    isKnowledgeOrUtilityMode() || walking() || fromWalk() || readingBook() || isSocialCards();
  // True only when ArticleReader is mounted (standard article stream or single-article drill-down from Walk)
  const isArticleReadingView = () =>
    (!isStudioMode() && !isEffectiveMediaView()) ||
    (fromWalk() && activeChannel().mode !== "media");
  // True only when StreamList is mounted alongside ArticleReader
  const isStreamNavigableView = () => !isStudioMode() && !isEffectiveMediaView();
  const overlayBlocked = () =>
    Boolean(
      lightboxActive() ||
      openPopupCount() > 0 ||
      openSipDialogCount() > 0 ||
      configuringTools() ||
      translatingSelection() ||
      sentenceAnalysisVisible() ||
      wordCardVisible() ||
      commandOpen() ||
      posterDraft() ||
      aiArtifactModal() ||
      settingsOpen() ||
      searchOpen() ||
      groupDialogOpen() ||
      onboardingOpen() ||
      socialLoginPrompt()
    );
  function media(action:PlayerAction){
    if(!isEffectiveMediaView())return false;
    if(!overlayBlocked())playerAction(action);
    return true;
  }
  // Global Readwise-style keyboard shortcuts (safely ignored while editing inputs)
  keymap.bind("mod+f", () => {
    if (overlayBlocked()) return;
    if (isStreamNavigableView()) searchOpen.set(true);
    else if (!pane()) media("find");
  }, { when: "notEditing" });
  keymap.bind(
    "mod+v",
    () => {
      if (lightboxActive() || commandOpen() || settingsOpen() || onboardingOpen()) return;
      void Clipboard.readText()
        .then((text) => {
          const hit = classifyClipboardUrl(text);
          if (hit) {
            lastMagicClipUrl = hit.url;
            routeClipboardHit(hit, false);
          }
        })
        .catch(() => {});
    },
    { when: "notEditing" }
  );
  keymap.bind("mod+k", () => commandOpen.update((v) => !v), { when: "always" });
  keymap.bind("mod+shift+a", () => openActivityCenter(), { when: "always" });
  keymap.bind(
    "mod+,",
    () => {
      commandOpen.set(false);
      openSettingsPage(settingsSection());
    },
    { when: "always" }
  );
  keymap.bind(
    "escape",
    () => {
      if (lightboxActive()) {
        if (imageLightbox()) {
          closeImageLightbox();
          return;
        }
        escapeDismissTick.update((n) => n + 1);
        return;
      }
      if (openPopupCount() > 0) {
        closeTopPopup();
        escapeDismissTick.update((n) => n + 1);
        return;
      }
      if (configuringTools()) { configuringTools.set(false); return; }
      if (magicClip()) { magicClip.set(null); return; }
      if (postUpdateNotice()) { dismissPostUpdateNotice(); return; }
      if (commandOpen()) {
        dismissCommandStep();
        return;
      }
      if (socialLoginPrompt()) { socialLoginPrompt.set(null); return; }
      if (closeTranslation() || closeSentenceAnalysis() || closeWordCard()) return;
      if (onboardingOpen()) {
        onboardingOpen.set(false);
        return;
      }
      if (posterDraft()) {
        posterDraft.set(null);
        return;
      }
      if (aiArtifactModal()) {
        closeAiArtifactModal();
        return;
      }
      if (openSipDialogCount() > 0) {
        dismissTopSipDialog();
        return;
      }
      if (settingsOpen()) {
        settingsOpen.set(false);
        return;
      }
      if (searchOpen()) {
        closeStreamSearch();
        return;
      }
      if (pane()) { pane.set(null); return; }
      if (finding()) { finding.set(false); return; }
      if (activeChannel().mode === "settings") {
        void returnFromSettings();
        return;
      }
      if (fromWalk() && !mediaFullscreen()) {
        void selectChannel({ mode: "walk", label: "随机漫步" });
        return;
      }
      escapeDismissTick.update((n) => n + 1);
      if (mediaFullscreen()) playerAction("exit");
    },
    { when: "always" }
  );
  keymap.bind(
    {
      j: () => {
        if (walking()) {
          if (!overlayBlocked()) void walk.next();
          return;
        }
        if (overlayBlocked()) return;
        if (readingBook()) {
          triggerBookReaderNav("next");
          return;
        }
        if (media("back")) return;
        if (isStreamNavigableView()) navigateStream(1);
      },
      down: () => {
        if (overlayBlocked()) return;
        if (readingBook()) {
          triggerBookReaderNav("next");
          return;
        }
        if (media("next")) return;
        if (isStreamNavigableView()) navigateStream(1);
      },
      up: () => {
        if (overlayBlocked()) return;
        if (readingBook()) {
          triggerBookReaderNav("prev");
          return;
        }
        if (media("previous")) return;
        if (isStreamNavigableView()) navigateStream(-1);
      },
      pagedown: () => {
        if (overlayBlocked()) return;
        if (readingBook()) triggerBookReaderNav("next");
      },
      pageup: () => {
        if (overlayBlocked()) return;
        if (readingBook()) triggerBookReaderNav("prev");
      },
      "shift+space": () => {
        if (overlayBlocked()) return;
        if (readingBook()) triggerBookReaderNav("prev");
      },
      "shift+left": () => {
        if (!overlayBlocked()) media("shortBack");
      },
      "shift+right": () => {
        if (!overlayBlocked()) media("shortForward");
      },
      "=": () => {
        if (lightboxActive()) {
          lightboxActionTick.update((s) => ({ kind: "zoomIn", n: s.n + 1 }));
          return;
        }
        if (!overlayBlocked()) media("louder");
      },
      "-": () => {
        if (lightboxActive()) {
          lightboxActionTick.update((s) => ({ kind: "zoomOut", n: s.n + 1 }));
          return;
        }
        if (!overlayBlocked()) media("quieter");
      },
      "mod+=": () => {
        if (lightboxActive()) {
          lightboxActionTick.update((s) => ({ kind: "zoomIn", n: s.n + 1 }));
          return;
        }
        if (overlayBlocked()) return;
        if (readingBook()) {
          triggerBookReaderNav("zoomIn");
          return;
        }
        media("larger");
      },
      "mod+-": () => {
        if (lightboxActive()) {
          lightboxActionTick.update((s) => ({ kind: "zoomOut", n: s.n + 1 }));
          return;
        }
        if (overlayBlocked()) return;
        if (readingBook()) {
          triggerBookReaderNav("zoomOut");
          return;
        }
        media("smaller");
      },
      "shift+.": () => {
        if (!overlayBlocked()) media("faster");
      },
      "shift+,": () => {
        if (!overlayBlocked()) media("slower");
      },
      n: () => {
        if (!overlayBlocked() && isStreamNavigableView()) navigateStream(1);
      },
      p: () => {
        if (!overlayBlocked() && isStreamNavigableView()) navigateStream(-1);
      },
      left: () => {
        if (lightboxActive()) {
          lightboxNavTick.update((s) => ({ dir: -1, n: s.n + 1 }));
          return;
        }
        if (overlayBlocked()) return;
        if (readingBook()) {
          triggerBookReaderNav("left");
          return;
        }
        if (walking()) {
          walk.previous();
          return;
        }
        if (media("back")) return;
        if (isSocialCards()) {
          cardDeckNavTick.update((s) => ({ dir: -1, n: s.n + 1 }));
        }
      },
      right: () => {
        if (lightboxActive()) {
          lightboxNavTick.update((s) => ({ dir: 1, n: s.n + 1 }));
          return;
        }
        if (overlayBlocked()) return;
        if (readingBook()) {
          triggerBookReaderNav("right");
          return;
        }
        if (walking()) {
          void walk.next();
          return;
        }
        if (media("forward")) return;
        if (isSocialCards()) {
          cardDeckNavTick.update((s) => ({ dir: 1, n: s.n + 1 }));
        }
      },
    },
    { when: "notEditing", repeat: true, overFocused: "pointer" }
  );
  keymap.bind(
    {
      "[": () => {
        if (overlayBlocked() || activeChannel().mode === "vocab") return;
        if (!sidebarVisible()) {
          sidebarVisible.set(true);
          sidebarCollapsed.set(false);
        } else {
          sidebarCollapsed.update((v) => !v);
        }
      },
      "]": () => {
        if (overlayBlocked()) return;
        if (isArticleReadingView() || isEffectiveMediaView() || readingBook()) {
          inspectorVisible.update((v) => !v);
        }
      },
      "/": () => {
        if (overlayBlocked()) return;
        if (!isStudioMode()) {
          searchOpen.set(true);
        }
      },
      e: () => {
        if (!overlayBlocked() && isStreamNavigableView()) void archiveAndAdvance();
      },
      s: () => {
        if (overlayBlocked() || !isArticleReadingView()) return;
        const art = activeArticle();
        if (art) void toggleArticleBookmark(art);
      },
      b: () => {
        if (overlayBlocked() || !isArticleReadingView()) return;
        const art = activeArticle();
        if (art) void toggleArticleBookmark(art);
      },
      f: () => {
        if (!overlayBlocked()) media("full");
      },
      c: () => {
        if (!overlayBlocked()) media("captions");
      },
      l: () => {
        if (lightboxActive()) {
          lightboxNavTick.update((s) => ({ dir: 1, n: s.n + 1 }));
          return;
        }
        if (!overlayBlocked()) media("forward");
      },
      m: () => {
        if (overlayBlocked() || media("mute") || !isArticleReadingView()) return;
        const art = activeArticle();
        if (art) void toggleArticleRead(art);
      },
      o: () => {
        if (lightboxActive()) {
          lightboxActionTick.update((s) => ({ kind: "openExternal", n: s.n + 1 }));
          return;
        }
        if (overlayBlocked() || !isArticleReadingView()) return;
        const art = activeArticle();
        if (art?.link) void openUrl(art.link);
      },
      "0": () => {
        if (lightboxActive()) {
          lightboxActionTick.update((s) => ({ kind: "zoomReset", n: s.n + 1 }));
        }
      },
      "mod+0": () => {
        if (lightboxActive()) {
          lightboxActionTick.update((s) => ({ kind: "zoomReset", n: s.n + 1 }));
          return;
        }
        if (!overlayBlocked() && readingBook()) {
          triggerBookReaderNav("zoomReset");
        }
      },
      home: () => {
        if (lightboxActive()) {
          lightboxActionTick.update((s) => ({ kind: "first", n: s.n + 1 }));
        }
      },
      end: () => {
        if (lightboxActive()) {
          lightboxActionTick.update((s) => ({ kind: "last", n: s.n + 1 }));
        }
      },
      r: () => {
        if (overlayBlocked() || !isArticleReadingView()) return;
        if (activeArticle()) {
          articleReadAloudTick.update((n) => n + 1);
        }
      },
      t: () => {
        if (overlayBlocked() || walking()) return;
        if (isEffectiveMediaView()) {
          const next = !showCiteStamps();
          showCiteStamps.set(next);
          notify(next ? "已显示正文时间戳" : "已隐藏正文时间戳");
          return;
        }
        if (activeChannel().mode === "social" || (isArticleReadingView() && activeArticle())) {
          bilingualToggleTick.update((n) => n + 1);
        }
      },
      "1": () => {
        if (overlayBlocked() || !isArticleReadingView()) return;
        if (activeArticle()?.rewriteBody) articleVersion.set("rewrite");
      },
      "2": () => {
        if (overlayBlocked() || !isArticleReadingView()) return;
        if (activeArticle()?.translationMd) articleVersion.set("translation");
      },
      "3": () => {
        if (overlayBlocked() || !isArticleReadingView()) return;
        if (activeArticle()) articleVersion.set("original");
      },
      h: () => {
        if (lightboxActive()) {
          lightboxNavTick.update((s) => ({ dir: -1, n: s.n + 1 }));
          return;
        }
        if (overlayBlocked() || !isArticleReadingView()) return;
        inspectorTab.set("notes");
        inspectorVisible.set(true);
      },
      k: () => {
        if (walking()) {
          if (!overlayBlocked()) walk.previous();
          return;
        }
        if (overlayBlocked()) return;
        if (readingBook()) {
          triggerBookReaderNav("prev");
          return;
        }
        if (media("toggle")) return;
        if (isStreamNavigableView()) navigateStream(-1);
      },
      space: () => {
        if (overlayBlocked()) return;
        if (readingBook()) {
          triggerBookReaderNav("next");
          return;
        }
        if (walking()) {
          void walk.next();
          return;
        }
        if (isEffectiveMediaView()) {
          media("toggle");
        }
      },
    },
    { when: "notEditing", overFocused: "pointer" }
  );

  return (
    <View class="flex-1 bg-background flex-row overflow-hidden">
      {/* Left Warm Editorial Navigation Rail + Draggable Splitter (hidden in Cinema Fullscreen) */}
      <If when={sidebarVisible() && !mediaFullscreen()}>
        <Sidebar />
        <If when={!sidebarCollapsed()}>
          <Splitter
            testID="splitter-sidebar"
            value={sidebarWidth}
            min={184}
            max={320}
            defaultValue={226}
            edge="right"
            onChange={(w) => sidebarWidth.set(w)}
            onCommit={(w) => void updateSipTypography({ sidebarWidth: w })}
          />
        </If>
      </If>

      {/* Main Content Area: Either Full-Width Knowledge Studio OR StreamList + Draggable Splitter + Reader/Media */}
      <If
        when={isStudioMode()}
        else={
          <View class="flex-1 min-w-0 flex-row overflow-hidden">
            <If when={!mediaFullscreen()}>
              <StreamList />
              <Splitter
                testID="splitter-stream"
                value={streamWidth}
                min={250}
                max={460}
                defaultValue={320}
                edge="right"
                onChange={(w) => streamWidth.set(w)}
                onCommit={(w) => void updateSipTypography({ streamWidth: w })}
              />
            </If>
            <If when={isEffectiveMediaView()} else={<ArticleReader />}>
              <MediaWorkspace />
            </If>
          </View>
        }
      >
        <If when={activeChannel().mode === "discover"}>
          <DiscoverView />
        </If>
        <If when={walking()}><WalkView /></If>
        <If when={fromWalk()}>
          <If when={activeChannel().mode === "media"} else={<ArticleReader />}>
            <MediaWorkspace />
          </If>
        </If>
        <If when={activeChannel().mode === "recommend"}>
          <ForYouView />
        </If>
        <If when={activeChannel().mode === "social"}>
          <SocialStreamView />
        </If>
        <If when={activeChannel().mode === "settings"}>
          <SettingsView />
        </If>
        <If when={activeChannel().mode === "highlights" || activeChannel().mode === "vocab" || activeChannel().mode === "stats"}>
          <KnowledgeHub />
        </If>
        <If when={activeChannel().mode === "books"}>
          <BookshelfView />
        </If>
        <If when={activeChannel().mode === "book-reader"}>
          <BookReaderWorkspace />
        </If>
      </If>

      {/* Global Overlays & Modals */}
      <WordCard />
      <SelectionTranslation />
      <SentenceAnalysisDialog />
      <LocalFolderDialog />
      <FeedGroupDialog />
      <SubscriptionActionDialog />
      <CommandModal />
      <ActivityCenterDialog />
      <AiMemoryDialog />
      <PosterModal renderPoster={props.renderPoster} />
      <AiArtifactModal />
      <CalibreImportModal />
      <KindleSendModal />
      <WebDavBrowserModal />
      <BookMetaScraperModal />
      <SystemFontModal />
      <XBookmarkDeleteDialog />
      <OnboardingOverlay />
      <MediaLightbox
        open={() => Boolean(imageLightbox())}
        images={() => imageLightbox()?.images ?? []}
        captions={() => imageLightbox()?.captions ?? []}
        index={() => imageLightbox()?.index ?? 0}
        originUrl={() => imageLightbox()?.originUrl ?? null}
        onIndexChange={(next) => setImageLightboxIndex(next)}
        onClose={() => closeImageLightbox()}
      />
      <SocialLoginDialog
        platform={() => socialLoginPrompt()?.platform ?? null}
        reason={() => socialLoginPrompt()?.reason ?? null}
        onClose={() => socialLoginPrompt.set(null)}
        onSuccess={() => {
          const cb = socialLoginPrompt()?.onSuccess;
          socialLoginPrompt.set(null);
          if (cb) void cb();
        }}
      />
      <YouTubeLoginDialog />
      <BilibiliLoginDialog />
      <TedLoginDialog />

      {/* Magic Clipboard Smart Floating Capsule (appears silently when returning to Sip with a supported URL) */}
      <If when={magicClip()}>
        {(clip) => {
          const motion = createMotion({ enter: "fadeInUp", duration: 220 });
          const isPost = () => clip()?.kind === "single_post" || clip()?.kind === "article";
          return (
            <View
              testID="clipboard-magic-capsule"
              style={[
                motion.style,
                {
                  position: "absolute",
                  bottom: toastMessage() ? 66 : walking() ? 98 : 20,
                  right: 20,
                  maxWidth: 440,
                },
              ]}
              class="rounded-xl border border-border bg-card px-3.5 py-2.5 flex-row items-center gap-2.5 shadow-xl"
            >
              <If when={Boolean(clip()?.platform)}>
                <PlatformIcon platform={clip()?.platform ?? "rss"} size={15} variant="badge" />
              </If>
              <View class="flex-1 min-w-0">
                <Text class="text-[12px] font-medium text-foreground line-clamp-1">
                  {`检测到${clip()?.label ?? ""}`}
                </Text>
                <Text class="text-[11px] text-muted-foreground line-clamp-1">
                  {(clip()?.url ?? "").replace(/^https?:\/\//, "")}
                </Text>
              </View>
              <If
                when={isPost()}
                else={
                  <View class="flex-row items-center gap-1.5" style={{ flexShrink: 0 }}>
                    <View
                      onPress={() => clip() && routeClipboardHit(clip()!, false)}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class="rounded-lg border border-border bg-background hover:bg-accent px-2.5 py-1 active:opacity-75"
                    >
                      <Text class="text-[11.5px] font-medium text-foreground">预览</Text>
                    </View>
                    <View
                      onPress={() => clip() && routeClipboardHit(clip()!, true)}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class="rounded-lg bg-primary px-2.5 py-1 hover:opacity-90 active:opacity-75"
                    >
                      <Text class="text-[11.5px] font-medium text-primary-foreground">+ 订阅</Text>
                    </View>
                  </View>
                }
              >
                <View
                  onPress={() => routeClipboardHit(clip(), false)}
                  role="button"
                  style={{ cursor: "pointer", flexShrink: 0 }}
                  class="rounded-lg bg-primary px-2.5 py-1 hover:opacity-90 active:opacity-75"
                >
                  <Text class="text-[11.5px] font-medium text-primary-foreground">立即精读</Text>
                </View>
              </If>
              <View
                onPress={() => magicClip.set(null)}
                role="button"
                accessibilityLabel="关闭剪贴板提示"
                tooltip={<SipTooltip label="忽略" placement="top" />}
                style={{ cursor: "pointer", flexShrink: 0 }}
                class="p-1 rounded-md hover:bg-accent active:opacity-75"
              >
                <Text class="text-[12px] text-muted-foreground">✕</Text>
              </View>
            </View>
          );
        }}
      </If>

      {/* Persistent Daily Briefing Mini Player (continues playing across views) */}
      <BriefingMiniPlayer walking={walking} />
      <BriefingPictorialDialog />

      {/* Bottom-right non-modal post-update What's New card */}
      <UpdateWhatsNewCard walking={walking} />

      {/* Theme-Adaptive Floating Toast with Smooth Spring Entrance & Accessible Dark-Mode Contrast */}
      <SipToastLayer
        toast={() => {
          const cur = toastMessage();
          if (!cur) return null;
          if (openSipDialogCount() > 0 && cur.dialogEpoch >= sipDialogEpoch()) {
            return null;
          }
          return cur;
        }}
        bottomOffset={walking() ? 98 : 20}
        dimmed={() => {
          const cur = toastMessage();
          return Boolean(cur && openSipDialogCount() > 0 && cur.dialogEpoch < sipDialogEpoch());
        }}
        onDismiss={dismissToast}
        onPause={pauseToastTimer}
        onResume={resumeToastTimer}
      />
    </View>
  );
}
