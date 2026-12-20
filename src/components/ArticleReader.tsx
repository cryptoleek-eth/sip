/**
 * [INPUT]: videoSource 提供原文。useChatVideoGen 隔离单次联网与视频编辑。Popup 在根层显示菜单。SelectionBar 传递原始文章、上下文和选区起点。WordCard 提供选词与语境收藏。WalkView 提供漫步返回按钮。SipTooltip 提供自定义图标悬停提示。SIP_ACCENT 提供品牌橙。bilingual 分批翻译长文。articlePrefetch 按文章缓存成功译文，articleImages 提供文档内联图片归一化与全屏灯箱入口，AdaptiveMediaGrid 提供自适应自然比例画廊，SocialVideoPlayer 提供行内视频播放，HnReaderPane 提供 Hacker News 原文×速读×评论双核阅读。depends on nsh primitives (AudioPlayer, Clipboard, openUrl, Overlay), TextView/Input from "nsh/base", appStore, fonts, socialMeta (incl. formatDisplaySocialHandle), textHighlights, Icons, MediaCardDeckPanel, SipPixelFriend, ReadingType
 * [OUTPUT]: 按文章 ID 区分问答忙碌状态。防止重复保存和导出。用收藏夹保存文章，非中文文章、动态与引用分批显示译文。重试只补缺段（失败或空返回时就近展示行内重试/AI 设置/仅看原文恢复条，零静默吞错），支持微博截断长文与引用按需展开（`/social/weibo-hydrate`）、行内视频播放、外链抓全文与 Hacker News 双核精读，正文/外链/问答图片点击直达全局 MediaLightbox。 exports ArticleReader with Readwise-style header, custom toolbar tooltips, persistent in-article TextView highlights, anchored selection pill, and 3-tab Inspector (AI 对话 | 卡片 | 摘录笔记)
 * [POS]: 信息流或正文加载时先显示骨架。加载结束仍未选文时显示阅读提示。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Popup, popupAnchor } from "./Popup";
import {
  AudioPlayer,
  type Bounds,
  cleanup,
  Clipboard,
  computed,
  effect,
  Image,
  List,
  type ListRef,
  openUrl,
  Overlay,
  Scroll,
  type ScrollRef,
  signal,
  Text,
  untracked,
  View,
  type ViewRef,
} from "nsh";
import { colorScheme } from "nsh";
import { Menu } from "nsh/desktop";
import { SelectionBar,selectionAction } from "./SelectionTools";
import { isVerticalWheelIntent } from "../utils/scrollFollowIntent";
import { FirstTouchQuickBar } from "./FirstTouchShowcase";
import { TtsTransportBar } from "./TtsTransportBar";
import { t } from "../utils/i18n";
import { resolveActiveTtsProfile } from "../utils/ttsCatalog";
import { sipTts } from "../utils/ttsController";
import {
  extractArticleSpeechSentences,
  getSavedTtsIndex,
  speechFingerprint,
  splitSpeechSentences,
  chunkingForEngine,
} from "../utils/ttsText";
import {articlePassage,prefs,tools,names,type Tool} from "../store/selection";
import { sentenceFor } from "./WordCard";
import { activeThemePalette, SIP_ACCENT } from "../utils/tokens";
import { Input, TextView } from "nsh/base";
import { buildArticlePdfHtml } from "../utils/exportPdfHtml";
import { sipApi } from "../api/client";
import type { AmbientConnection } from "../types";
import { xDeleteDialogTarget } from "../store/xBookmarks";
import { openBookReader } from "../store/bookStore";
import {
  activeArticle,
  allLabels,
  applyHydratedArticle,
  clipExternalLinkToFolder,
  archiveAndAdvance,
  articleChat,
  articleChatBusyId,
  articleChatStream,
  articleError,
  articleLoading,
  streamLoading,
  articleReadAloudTick,
  articleVersion,
  askActiveArticle,
  clearActiveArticleChat,
  companionPrefs,
  deleteHighlightById,
  escapeDismissTick,
  fulltextErrorById,
  fulltextLoadingArticleId,
  hasAiReady,
  hasNextStreamArticle,
  highlights,
  hydrateArticleFulltext,
  INSPECTOR_DEFAULT_WIDTH,
  INSPECTOR_MIN_WIDTH,
  inspectorTab,
  inspectorVisible,
  inspectorWidth,
  notify,
  notifyFileSaved,
  openArticle,
  openImageLightbox,
  openPosterForQuote,
  openSettingsPage,
  findSubscribedChannelForPreview,
  previewSession,
  activeChannel,
  selectChannel,
  selectedArticleId,
  resetTypographyScope,
  returnFromPreview,
  saveArticleMeta,
  saveHighlight,
  updateHighlightNoteById,
  sidebarVisible,
  sipSettings,
  openArticleFromCommand,
  openEpisodeFromCommand,
  openHighlightFromCommand,
  pendingChatFocus,
  requestChatFocus,
  subscribeSmart,
  tryPromptSocialLogin,
  toggleArticleBookmark,
  toggleArticleRead,
  translatedTitles,
  unifiedSettings,
  updateCompanionPrefs,
  updateSipTypography,
  vocabBook,
} from "../store/appStore";
import {
  resolveEnglishFontFamily,
  resolveEnglishFontSize,
  resolveFontFamily,
} from "../utils/fonts";
import {
  isWebArticleEligibleForFulltext,
  needsFulltextEnrichment,
  visibleArticleTextLength,
} from "../utils/articleFulltext";
import {
  getPrefetchedArticle,
  getPrefetchedBilingual,
  mergePrefetchedBilingual,
} from "../utils/articlePrefetch";
import { formatDuration, formatRelativeTime } from "../utils/format";
import {
  type BilingualMode,
  bilingualToggleTick,
  extractTranslatableBlocks,
  translateArticleBatches,
  isNonChineseText,
  isPredominantlyForeignArticle,
} from "../utils/bilingual";
import {
  extractHtmlImageUrls,
  formatDisplaySocialHandle,
  parseSocialMeta,
  platformBadgeMeta,
  prepareSocialArticleView,
  resolveSocialMediaUrl,
  stripHtmlImages,
} from "../utils/socialMeta";
import {
  openDocumentImageLightbox,
  openMarkdownImageLightbox,
  prepareDocumentImages,
} from "../utils/articleImages";
import { BilingualArticleBody } from "./BilingualArticleBody";
import { HnReaderPane } from "./HnReaderPane";
import { ReadingType } from "./ReadingType";
import { FontChipStrip } from "./FontPicker";
import { SocialAvatar } from "./SocialAvatar";
import { SIP_BACKDROP, SIP_LAYOUT } from "../utils/tokens";
import {
  applyDifficultWordsToDocument,
  knownWordsTick,
} from "../utils/difficultWords";
import {
  applyHighlightsWithReport,
  extractDocumentPlainText,
  HIGHLIGHT_PALETTE,
  parseHighlightColor,
  stripHighlightColorTag,
} from "../utils/textHighlights";
import { createHighlightAnchor } from "../utils/highlightAnchor";
import {
  filterExistingTags,
  hasExactTagMatch,
  isDocNoteHighlight,
  suggestArticleTags,
} from "../utils/tagSuggestions";
import { ARTICLE_PROMPTS, AiChatEmptyIntro, AiStreamCaret } from "./AiChatEmptyIntro";
import {
  AmbientRecallEndSection,
  AmbientRecallPill,
  AmbientRecallSection,
} from "./AmbientRecallCards";
import { AiArtifactMessage } from "./AiArtifactCard";
import {
  AiAnswerActionBar,
  AiFollowUpChips,
  AiQuestionNavRail,
  AiSourceStack,
  AiThinkingPill,
  AiUnifiedComposer,
  buildDiagramPromptFromAnswer,
  createChatAutoScroll,
  extractAnswerSources,
  detectImageIntent,
  parseImageCommand,
  type AiComposerMode,
  type ImageAspectRatio,
} from "./AiChatPrimitives";
import { AiUserMessageBubble } from "./AiUserMessageBubble";
import { expandSlashQuickPrompt } from "../utils/quickPrompts";
import { useChatImageGen } from "../utils/useChatImageGen";
import { articleVideoSource } from "../utils/videoSource";
import { useChatVideoGen } from "../utils/useChatVideoGen";
import type { AiImageArtifactData } from "../utils/imageArtifacts";
import { type VideoAction, detectVideoIntent, extractPublicTopicHint, shouldSuggestVideoForAnswer, type VideoAspectRatio } from "../utils/videoArtifacts";
import { ImageGenErrorCard, ImageGenProgressBar } from "./AiImageArtifactCard";
import { VideoGenErrorCard, VideoGenProgressBar } from "./VideoGenPopover";
import { VideoGenSetupDialog } from "./VideoGenSetupDialog";
import { auxiliaryModelHealth } from "../utils/auxiliaryModelHealth";
import {
  Archive,
  Bookmark,
  BookMarked,
  Check,
  CheckCircle2,
  ChevronUp,
  Circle,
  Copy,
  Download,
  Ellipsis,
  ExternalLink,
  Feather,
  FileText,
  FolderSync,
  Headphones,
  Highlighter,
  Ico,
  ImageIcon,
  Languages,
  Layers,
  Link2,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Pause,
  PenLine,
  Play,
  Plus,
  RefreshCw,
  Send,
  Square,
  Subtitles,
  Tag,
  Trash2,
  BookOpen,
  Volume2,
  X,
} from "./Icons";
import { MediaCardDeckPanel } from "./MediaCardDeckPanel";
import { SocialVideoPlayer } from "./SocialVideoPlayer";
import { AdaptiveMediaGrid } from "./AdaptiveMediaGrid";
import { SipPixelFriend } from "./SipPixelFriend";
import { SipArticleSkeleton, SipLiveEq, SipSpinner } from "./SipArt";
import { SipButton } from "./SipButton";
import { SipTooltip } from "./SipTooltip";
import { Splitter } from "./Splitter";
import { isFromWalk, WalkReturn } from "./WalkView";

const articleContextMenu = () => [
  { id: "openLink", label: "打开链接" },
  { id: "copyLink", label: "复制链接" },
  { id: "clipLink", label: "抓取" },
  ...tools.filter(id=>id!=="read"&&prefs[id].enabled()).map(id=>({id,label:t(`selection.${id}`)})),
];

export function ArticleReader(props: { hideSidebarToggle?: boolean } = {}) {
  const typoOpenAnchor = popupAnchor();
  const typoOpen = signal(false);
  const moreOpenAnchor = popupAnchor();
  const moreOpen = signal(false);
  const inspectorAaOpenAnchor = popupAnchor();
  const inspectorAaOpen = signal(false);
  const noteComposerOpen = signal(false);
  const exportingPdf = signal(false);
  const exportingEpub = signal(false);
  const sendingEpubKindle = signal(false);
  const savingManualHighlight = signal(false);
  let articleScrollRef: ScrollRef | null = null;
  const isThisArticleChatBusy = () => {
    const id = activeArticle()?.id;
    return Boolean(id && articleChatBusyId() === id);
  };
  const aiQuestion = signal("");
  const quoteInput = signal("");
  const noteInput = signal("");
  // Qiaomu-Reader / Apple Books anchored text-selection floating pill state
  const selectedText = signal("");
  let wordStart: number | undefined;
  const selectionAnchor = signal<Bounds | null>(null);
  const selectionNoteOpen = signal(false);
  const savingSelection = signal(false);
  const docNoteDraft = signal("");
  const docNoteEditing = signal(false);
  const docNoteSavedAt = signal<number>(0);
  const docNoteAutoState = signal<"idle" | "saving" | "saved">("idle");
  const savingDocNote = signal(false);
  const tagPickerOpen = signal(false);
  const tagPickerAnchor = popupAnchor();
  const tagQuery = signal("");
  const editingHighlightId = signal<string | null>(null);
  const editingHighlightDraft = signal("");
  const savingHighlightNoteId = signal<string | null>(null);
  let docNoteAutoTimer: ReturnType<typeof setTimeout> | null = null;
  let docNoteDirtyArticleId: string | null = null;
  let docNoteDirtyText = "";

  function clearDocNoteTimer() {
    if (docNoteAutoTimer) {
      clearTimeout(docNoteAutoTimer);
      docNoteAutoTimer = null;
    }
  }

  function scheduleDocNoteAutoSave(articleId: string, nextValue: string) {
    clearDocNoteTimer();
    docNoteDirtyArticleId = articleId;
    docNoteDirtyText = nextValue;
    docNoteAutoState.set("saving");
    docNoteAutoTimer = setTimeout(() => {
      docNoteAutoTimer = null;
      const targetId = docNoteDirtyArticleId;
      const payload = docNoteDirtyText.trim();
      if (!targetId) return;
      void saveArticleMeta(targetId, { docNote: payload }).then((res) => {
        if (res && docNoteDirtyArticleId === targetId && docNoteDirtyText.trim() === payload) {
          docNoteDirtyArticleId = null;
          docNoteAutoState.set("saved");
          if (payload) docNoteSavedAt.set(Date.now());
        } else if (activeArticle()?.id === targetId) {
          docNoteAutoState.set("idle");
        }
      });
    }, 800);
  }

  async function toggleArticleTag(articleId: string, currentLabels: string[], rawTag: string) {
    const clean = rawTag.trim().replace(/^#/, "");
    if (!clean) return;
    const exists = currentLabels.some((t) => t.toLowerCase() === clean.toLowerCase());
    const next = exists
      ? currentLabels.filter((t) => t.toLowerCase() !== clean.toLowerCase())
      : Array.from(new Set([...currentLabels, clean]));
    await saveArticleMeta(articleId, { labels: next });
  }

  cleanup(() => {
    clearDocNoteTimer();
    if (docNoteDirtyArticleId) {
      const targetId = docNoteDirtyArticleId;
      const payload = docNoteDirtyText.trim();
      docNoteDirtyArticleId = null;
      void saveArticleMeta(targetId, { docNote: payload });
    }
  });
  const mediaBridgeBusy = signal(false);
  const previewSubBusy = signal(false);
  const bilingualMode = signal<BilingualMode>("bilingual");
  const bilingualMap = signal<Record<string, string>>({});
  const bilingualBusy = signal(false);
  const bilingualError = signal<string | null>(null);
  const quotedZhMap = signal<Record<string, string>>({});
  const expandedLinkUrl = signal<string | null>(null);
  const expandedLinkHtml = signal<string>("");
  const fetchingLinkUrl = signal<string | null>(null);
  const hydratingWeibo = signal(false);
  const weiboHydrateError = signal<string | null>(null);
  let bilingualJob: { id: string; html: string; quote: string; pending: Set<string> } | null = null;
  cleanup(() => { bilingualJob = null; });

  async function handleHydrateWeibo(retried = false) {
    const art = activeArticle();
    if (!art || hydratingWeibo()) return;
    const targetId = art.id;
    hydratingWeibo.set(true);
    weiboHydrateError.set(null);
    try {
      const res = await sipApi.hydrateWeiboArticle(targetId);
      applyHydratedArticle(res.article);
      if (activeArticle()?.id === targetId) {
        notify(res.expanded ? "已展开完整微博正文" : "当前已是完整内容");
      }
    } catch (e) {
      if (activeArticle()?.id !== targetId) return;
      const msg = String(e).replace(/^Error:\s*/i, "");
      weiboHydrateError.set(msg);
      if (
        await tryPromptSocialLogin(e, {
          url: art.link || "https://weibo.com/",
          label: art.sourceName || "微博长文",
          retried,
          onRetry: () => handleHydrateWeibo(true),
        })
      ) {
        return;
      }
      notify(`展开微博长文失败：${msg}`, "error");
    } finally {
      hydratingWeibo.set(false);
    }
  }

  async function openInMediaBridge(url: string) {
    if (!url || mediaBridgeBusy()) return;
    mediaBridgeBusy.set(true);
    try {
      await subscribeSmart(url, "media");
    } catch (e) {
      notify(`无法在音视频页打开：${String(e)}`, "error");
    } finally {
      mediaBridgeBusy.set(false);
    }
  }

  async function subscribeFromPreview(retried = false) {
    const sess = previewSession();
    if (!sess || !sess.url || previewSubBusy()) return;
    previewSubBusy.set(true);
    try {
      await subscribeSmart(sess.url, sess.kind === "social" ? "social" : "rss", undefined, true);
    } catch (e) {
      if (
        await tryPromptSocialLogin(e, {
          url: sess.url,
          label: sess.title || sess.url,
          retried,
          onRetry: () => subscribeFromPreview(true),
        })
      ) {
        return;
      }
      notify(`订阅失败：${String(e)}`, "error");
    } finally {
      previewSubBusy.set(false);
    }
  }
  const archivingOffline = signal(false);
  const enrichingXLink = signal(false);
  const offlineArchiveUrl = signal<string | null>(null);
  const ambientConnections = signal<AmbientConnection[]>([]);
  const ambientRefining = signal(false);
  const ambientEngine = signal<"cache" | "ai" | "local">("local");
  const ambientAiReady = signal(false);
  const expandedQuoteId = signal<string | null>(null);
  let pillHovered = false;
  let dismissTimer: ReturnType<typeof setTimeout> | null = null;

  const audioWantPlaying = signal(false);
  const audioBuffering = signal(false);
  const audioTime = signal(0);
  const audioDur = signal(0);
  const readProgress = signal(0);
  const ARTICLE_TTS_OWNER = "article-reader";
  const ttsOpen = signal(false);
  const originalDuringSpeech = signal(false);
  const showSentences = computed(() =>
    ttsOpen() && sipTts.isOwner(ARTICLE_TTS_OWNER) && !originalDuringSpeech()
  );
  let sentenceList: ListRef | undefined;
  function locateSentence() {
    if (!sipTts.isOwner(ARTICLE_TTS_OWNER)) return;
    originalDuringSpeech.set(false);
    const index = sipTts.index();
    if (index >= 0 && index < sipTts.items().length) {
      sentenceList?.scrollToIndex({ index, viewPosition: 0.35, animated: false });
    }
  }

  // React to the actual queue index, including paused seeks and saved positions.
  effect(() => {
    if (!showSentences() || !sipTts.follow()) return;
    const index = sipTts.index();
    const timer = setTimeout(() => {
      if (showSentences() && sipTts.follow() && index === sipTts.index()) locateSentence();
    }, 0);
    cleanup(() => clearTimeout(timer));
  });
  const ttsLoading = computed(() => ttsOpen() && sipTts.isOwner(ARTICLE_TTS_OWNER) && sipTts.state() === "loading");
  const ttsPlaying = computed(() => ttsOpen() && sipTts.isOwner(ARTICLE_TTS_OWNER) && sipTts.state() === "playing");
  let player: AudioPlayer | null = null;
  let loadedAudioUrl = "";
  let audioAnchorSec = 0;
  let audioReqId = 0;
  let readerMounted = true;
  let lastReadAloudTick = articleReadAloudTick();

  cleanup(() => {
    readerMounted = false;
    cancelDismissTimer();
    stopTts();
    if (player) {
      try {
        player.pause();
        player.dispose();
      } catch {
        // ignore
      }
      player = null;
    }
  });
  let lastBilingualTick = bilingualToggleTick();
  let lastEscTick = escapeDismissTick();

  effect(() => {
    const t = escapeDismissTick();
    if (t !== lastEscTick) {
      lastEscTick = t;
      typoOpen.set(false);
      moreOpen.set(false);
      inspectorAaOpen.set(false);
      if (selectedText()) dismissSelection();
    }
  });

  const audioLoadingState = computed(() => audioWantPlaying() && audioBuffering());
  const audioActuallyPlaying = computed(() => audioWantPlaying() && !audioBuffering());

  effect(() => {
    const tick = articleReadAloudTick();
    if (tick !== lastReadAloudTick) {
      lastReadAloudTick = tick;
      void toggleReadAloud();
    }
  });

  effect(() => {
    const tick = bilingualToggleTick();
    if (tick !== lastBilingualTick) {
      lastBilingualTick = tick;
      if (!isForeignBody()) return;
      bilingualMode.update((m) => (m === "bilingual" ? "zh" : m === "zh" ? "orig" : "bilingual"));
    }
  });

  function stopTts() {
    sipTts.stop(ARTICLE_TTS_OWNER);
    ttsOpen.set(false);
  }

  let lastResetArticleId: string | null = null;
  effect(() => {
    const art = activeArticle();
    const nextId = art?.id ?? null;
    if (nextId === lastResetArticleId) return;
    clearDocNoteTimer();
    if (docNoteDirtyArticleId && docNoteDirtyArticleId !== nextId) {
      const flushId = docNoteDirtyArticleId;
      const flushText = docNoteDirtyText.trim();
      docNoteDirtyArticleId = null;
      void saveArticleMeta(flushId, { docNote: flushText });
    }
    lastResetArticleId = nextId;
    articleScrollRef?.scrollTo({ y: 0, animated: false });
    readProgress.set(0);
    selectedText.set("");
    selectionAnchor.set(null);
    selectionNoteOpen.set(false);
    savingSelection.set(false);
    docNoteDraft.set(art?.docNote ?? "");
    docNoteEditing.set(false);
    docNoteSavedAt.set(0);
    docNoteAutoState.set("idle");
    tagPickerOpen.set(false);
    tagQuery.set("");
    editingHighlightId.set(null);
    editingHighlightDraft.set("");
    savingHighlightNoteId.set(null);
    offlineArchiveUrl.set(null);
    ambientConnections.set([]);
    ambientRefining.set(false);
    ambientEngine.set("local");
    expandedQuoteId.set(null);
    bilingualJob = null;
    bilingualMap.set(art?.id ? (getPrefetchedBilingual(art.id) ?? {}) : {});
    bilingualBusy.set(false);
    bilingualError.set(null);
    quotedZhMap.set({});
    expandedLinkUrl.set(null);
    expandedLinkHtml.set("");
    fetchingLinkUrl.set(null);
    hydratingWeibo.set(false);
    weiboHydrateError.set(null);
    const s = untracked(() => sipSettings());
    const defMode = s.bilingualDefaultMode ?? (s.autoBilingual === false ? "orig" : "bilingual");
    bilingualMode.set(defMode);
    if (art?.id) {
      const targetId = art.id;
      void sipApi
        .getArticleArchiveStatus(targetId)
        .then((st) => {
          if (activeArticle()?.id === targetId && st.archived && st.archiveUrl) {
            offlineArchiveUrl.set(st.archiveUrl);
          }
        })
        .catch(() => {});
    }
    stopTts();
    const url = art?.audioUrl ?? "";
    if (url !== loadedAudioUrl) {
      if (player) {
        player.pause();
        player.dispose();
        player = null;
      }
      loadedAudioUrl = url;
      audioReqId++;
      audioWantPlaying.set(false);
      audioBuffering.set(false);
      audioTime.set(0);
      audioDur.set(0);
    }
  });

  // Re-query Ambient Recall both when opening an article and once its full text hydrates
  // (rewriteBody / translationMd / contentHtml). Instant path reads SQLite cache or fast local
  // multi-source recall; if uncached and AI is ready, schedules a 1.5s dwell-gated async refine.
  let ambientReqId = 0;
  let lastAmbientKey = "";
  let ambientDwellTimer: ReturnType<typeof setTimeout> | null = null;
  function clearAmbientDwellTimer() {
    if (ambientDwellTimer) {
      clearTimeout(ambientDwellTimer);
      ambientDwellTimer = null;
    }
  }
  cleanup(() => {
    clearAmbientDwellTimer();
  });

  function runAmbientRefine(id: string, reqId: number, force: boolean) {
    if (!id || activeArticle()?.id !== id) return;
    ambientRefining.set(true);
    void sipApi
      .refineAmbientConnections({ articleId: id, limit: 4, force })
      .then((res) => {
        if (reqId === ambientReqId && activeArticle()?.id === id) {
          ambientConnections.set(res.connections ?? []);
          if (res.engine) ambientEngine.set(res.engine);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (reqId === ambientReqId && activeArticle()?.id === id) {
          ambientRefining.set(false);
        }
      });
  }

  function refreshAmbientConnections() {
    const id = activeArticle()?.id ?? "";
    if (!id || ambientRefining()) return;
    clearAmbientDwellTimer();
    const reqId = ++ambientReqId;
    runAmbientRefine(id, reqId, true);
  }

  function dismissAmbientItem(conn: AmbientConnection) {
    const id = activeArticle()?.id ?? "";
    const tk = conn.targetKey ?? "";
    if (!id || !tk) return;
    ambientConnections.update((list) => list.filter((item) => item.targetKey !== tk));
    void sipApi.dismissAmbientConnection({ articleId: id, targetKey: tk }).catch(() => {});
  }

  effect(() => {
    const art = activeArticle();
    const id = art?.id ?? "";
    if (!id) {
      lastAmbientKey = "";
      ambientReqId++;
      clearAmbientDwellTimer();
      ambientConnections.set([]);
      ambientRefining.set(false);
      ambientEngine.set("local");
      return;
    }
    const hydrated = Boolean(
      art?.rewriteBody?.trim() ||
        art?.translationMd?.trim() ||
        (art?.contentHtml && art.contentHtml.length > 120),
    );
    const key = `${id}|${hydrated ? 1 : 0}`;
    if (key === lastAmbientKey) return;
    lastAmbientKey = key;
    clearAmbientDwellTimer();
    ambientRefining.set(false);
    const reqId = ++ambientReqId;
    void sipApi
      .getAmbientConnections({ articleId: id, limit: 4 })
      .then((res) => {
        if (reqId !== ambientReqId || activeArticle()?.id !== id) return;
        ambientConnections.set(res.connections ?? []);
        ambientEngine.set(res.engine ?? "local");
        const aiReady = Boolean(res.aiReady);
        ambientAiReady.set(aiReady);
        if (!res.cached && aiReady) {
          ambientDwellTimer = setTimeout(() => {
            ambientDwellTimer = null;
            if (reqId === ambientReqId && activeArticle()?.id === id) {
              runAmbientRefine(id, reqId, false);
            }
          }, 1500);
        }
      })
      .catch(() => {});
  });

  function startArticleReadAloud(opts: { selectionText?: string; fromStart?: boolean } = {}) {
    const art = activeArticle();
    if (!art) return;
    const prof = resolveActiveTtsProfile();
    let sentences: string[];
    let selectionOnly = false;
    let progressKey: string | undefined;
    let fingerprint: string | undefined;
    let startIdx = 0;

    if (opts.selectionText && opts.selectionText.trim()) {
      const { maxLength, clauses } = chunkingForEngine(prof.engine);
      sentences = splitSpeechSentences(opts.selectionText.trim(), { maxLength, clauses });
      selectionOnly = true;
    } else {
      const isRewrite = articleVersion() === "rewrite" && Boolean(art.rewriteBody);
      const isTranslation = articleVersion() === "translation" && Boolean(art.translationMd);
      const isHtml = !isRewrite && !isTranslation && !isSocialArticle() && Boolean(art.contentHtml);
      const raw = isRewrite
        ? art.rewriteBody!
        : isTranslation
          ? art.translationMd!
          : isSocialArticle()
            ? socialPrepared()?.plainBody || art.summary
            : art.contentHtml || art.summary;
      const title = isSocialArticle()
        ? socialPrepared()?.hasDistinctHeadline
          ? displayTitle()
          : ""
        : displayTitle();
      sentences = extractArticleSpeechSentences(raw || "", {
        isHtml,
        title,
        engine: prof.engine,
      });
      progressKey = `article:${art.id}:${articleVersion()}`;
      fingerprint = speechFingerprint(sentences.join("\n"));
      if (!opts.fromStart) {
        startIdx = getSavedTtsIndex(progressKey, fingerprint, sentences.length);
      }
    }

    if (!sentences.length) {
      notify("当前文章没有可朗读的文字内容");
      return;
    }

    selectedText.set("");
    originalDuringSpeech.set(false);
    ttsOpen.set(true);
    sipTts.start({
      ownerId: ARTICLE_TTS_OWNER,
      items: sentences.map((text) => ({ text })),
      index: startIdx,
      profile: prof,
      progressKey,
      fingerprint,
      selectionOnly,
    });
  }

  function toggleReadAloud() {
    if (ttsOpen() && sipTts.isOwner(ARTICLE_TTS_OWNER)) {
      stopTts();
      return;
    }
    const sel = selectedText().trim();
    if (sel) {
      dismissSelection();
      startArticleReadAloud({ selectionText: sel });
      return;
    }
    startArticleReadAloud();
  }

  function toggleInlineAudio(url: string) {
    if (!player) {
      player = new AudioPlayer(url);
      const owner = player;
      player.on("load", (l) => {
        if (owner !== player) return;
        if (Number.isFinite(l.duration) && l.duration > 0) audioDur.set(l.duration);
      });
      player.on("buffer", (b) => {
        if (owner !== player) return;
        if (!audioWantPlaying()) {
          audioBuffering.set(false);
          if (owner.state === "playing") owner.pause();
          return;
        }
        audioBuffering.set(b.buffering);
      });
      player.on("progress", (p) => {
        if (owner !== player) return;
        if (!audioWantPlaying()) {
          audioBuffering.set(false);
          if (owner.state === "playing") owner.pause();
          return;
        }
        const prev = audioTime();
        audioTime.set(p.currentTime);
        if (Number.isFinite(p.duration) && p.duration > 0) audioDur.set(p.duration);
        if (
          Math.abs(p.currentTime - audioAnchorSec) >= 0.04 ||
          p.currentTime > prev + 0.01 ||
          player?.state === "playing"
        ) {
          audioBuffering.set(false);
        }
      });
      player.on("end", () => {
        if (owner !== player) return;
        audioWantPlaying.set(false);
        audioBuffering.set(false);
      });
      player.on("error", (err) => {
        if (owner !== player) return;
        audioWantPlaying.set(false);
        audioBuffering.set(false);
        notify(`音频播放失败：${err.message ?? err.code}`, "error");
      });
    }
    if (audioWantPlaying()) {
      audioReqId++;
      player.pause();
      audioWantPlaying.set(false);
      audioBuffering.set(false);
    } else {
      const req = ++audioReqId;
      const target = player;
      audioAnchorSec = audioTime();
      audioWantPlaying.set(true);
      audioBuffering.set(true);
      void target
        .play()
        .then(() => {
          if (req !== audioReqId || !audioWantPlaying()) {
            if (target === player) target.pause();
            return;
          }
          if (target.state === "playing" && audioTime() > audioAnchorSec + 0.02) {
            audioBuffering.set(false);
          }
        })
        .catch(() => {
          if (req === audioReqId) {
            audioWantPlaying.set(false);
            audioBuffering.set(false);
          }
        });
    }
  }

  const displayTitle = computed(() => {
    const art = activeArticle();
    if (!art) return "";
    if (articleVersion() === "rewrite" && art.rewriteTitle) return art.rewriteTitle;
    return art.titleZh || translatedTitles()[art.id] || art.title;
  });

  // Progressive disclosure: only show version switcher when >= 2 real versions exist
  const hasMultipleVersions = computed(() => {
    const art = activeArticle();
    if (!art) return false;
    return Boolean(art.rewriteBody) || Boolean(art.translationMd);
  });

  const activeFontFamily = computed(() => resolveFontFamily(sipSettings().fontFamily));
  const activeEnglishFontFamily = computed(() =>
    resolveEnglishFontFamily(sipSettings().englishFontFamily, sipSettings().fontFamily)
  );

  const articleHighlights = computed(() => {
    const art = activeArticle();
    if (!art) return [];
    return highlights().filter((h) => h.sourceId === art.id && !isDocNoteHighlight(h));
  });

  const articleNoteCount = computed(
    () => articleHighlights().length + (activeArticle()?.docNote?.trim() ? 1 : 0)
  );

  const socialMeta = computed(() => parseSocialMeta(activeArticle()?.socialMetaJson));
  const isSocialArticle = computed(
    () => activeArticle()?.origin === "social" || Boolean(socialMeta())
  );
  const isHnArticle = computed(() => socialMeta()?.platform === "hn");
  const socialPrepared = computed(() => {
    const art = activeArticle();
    if (!art || !isSocialArticle()) return null;
    const resolvedTitle = art.titleZh || translatedTitles()[art.id] || art.title;
    return prepareSocialArticleView(art, socialMeta(), resolvedTitle);
  });

  const xBookmarkFallbackImages = computed(() => {
    const art = activeArticle();
    if (!art || art.origin !== "x_bookmark" || Boolean(socialMeta())) return [];
    const urls = extractHtmlImageUrls(art.contentHtml)
      .map((u) => resolveSocialMediaUrl(u, "image"))
      .filter(Boolean);
    if (urls.length > 0) return urls;
    if (art.image && !art.image.includes("profile_images/")) {
      const resolved = resolveSocialMediaUrl(art.image, "image");
      return resolved ? [resolved] : [];
    }
    return [];
  });

  const rawOriginalHtml = computed(() => {
    const art = activeArticle();
    if (!art) return "";
    if (isHnArticle()) {
      return art.contentHtml || "";
    }
    if (isSocialArticle() && socialPrepared()) {
      return socialPrepared()!.bodyForTextView;
    }
    const raw =
      art.contentHtml ||
      `<p>${art.summary || "暂无正文内容，可在右上角「⋯」打开原文。"}</p>`;
    return art.origin === "x_bookmark" ? stripHtmlImages(raw) : raw;
  });

  const isForeignBody = computed(() => {
    const art = activeArticle();
    if (!art) return false;
    if (articleVersion() !== "original") return false;
    if (art.translationMd) return false;
    const raw = rawOriginalHtml();
    const qText = socialMeta()?.quoted?.text ?? "";
    const hasForeignQuote = qText.length >= 8 && isNonChineseText(qText);
    if (!isPredominantlyForeignArticle(raw, art.title)) {
      return hasForeignQuote;
    }
    const { translatableTexts } = extractTranslatableBlocks(raw);
    return translatableTexts.length > 0 || hasForeignQuote;
  });

  function runBilingualTranslation(action: "auto" | "refresh" | "retry") {
    const art = activeArticle();
    if (!art || !isForeignBody()) return;
    const rawHtml = rawOriginalHtml();
    const qText = socialMeta()?.quoted?.text?.trim() ?? "";
    const previous = bilingualJob;
    const sameBody = previous?.id === art.id && previous.html === rawHtml && previous.quote === qText;
    // 切换双语和译文视图时，沿用同一任务。重试只发未完成的段落。
    if (action === "auto" && sameBody) return;
    const force = action !== "auto";
    // 切文时界面信号仍可指向上篇，按文章 ID 读取已完成的译文。
    const existing = force ? {} : (getPrefetchedBilingual(art.id) ?? {});
    const needQuote = qText.length >= 4 && isNonChineseText(qText);
    const pending = action === "retry" && sameBody
      ? new Set(previous.pending)
      : new Set(extractTranslatableBlocks(rawHtml).translatableTexts.filter((t) => !existing[t]));
    if (needQuote && action !== "retry") {
      if (existing[qText]) quotedZhMap.update((prev) => ({ ...prev, [qText]: existing[qText] }));
      else pending.add(qText);
    }
    const job = { id: art.id, html: rawHtml, quote: qText, pending };
    bilingualJob = job;
    const targetId = art.id;
    const missing = [...pending];
    if (!missing.length) {
      bilingualBusy.set(false);
      bilingualError.set(null);
      return;
    }
    bilingualBusy.set(true);
    bilingualError.set(null);
    const isCurrent = () => bilingualJob === job && activeArticle()?.id === targetId
      && bilingualMode() !== "orig" && isForeignBody();
    const options = { force, title: displayTitle(), author: socialMeta()?.author || art.sourceName };
    void translateArticleBatches(
      missing,
      (batch) => sipApi.translateBilingualParagraphs(batch, options),
      isCurrent,
      (nextMap) => {
        for (const text of Object.keys(nextMap)) pending.delete(text);
        mergePrefetchedBilingual(targetId, nextMap);
        bilingualMap.update((prev) => ({ ...prev, ...nextMap }));
        if (needQuote && nextMap[qText]) {
          quotedZhMap.update((prev) => ({ ...prev, [qText]: nextMap[qText] }));
        }
      },
    )
      .then((translatedCount) => {
        if (!isCurrent()) return;
        if (translatedCount === 0) {
          const msg = "未能获取双语译文，请检查网络代理或 AI 模型配置";
          auxiliaryModelHealth.reportFailure("bilingualArticle", msg);
          bilingualError.set(msg);
          if (force) {
            notify(msg, "error", {
              label: "AI 设置",
              onPress: () => openSettingsPage("ai"),
            });
          }
        } else if (translatedCount < missing.length) {
          bilingualError.set(`有 ${missing.length - translatedCount} 段未获得译文，请重试`);
        } else {
          auxiliaryModelHealth.reportSuccess("bilingualArticle");
          bilingualError.set(null);
          if (force) {
            notify("已更新全文双语对照");
          }
        }
      })
      .catch((err) => {
        if (!isCurrent()) return;
        const msg = String(err).replace(/^Error:\s*/i, "") || "双语翻译请求失败";
        auxiliaryModelHealth.reportFailure("bilingualArticle", msg);
        bilingualError.set(msg);
        if (force) {
          notify(`重新翻译失败：${msg}`, "error", {
            label: "AI 设置",
            onPress: () => openSettingsPage("ai"),
          });
        }
      })
      .finally(() => {
        if (bilingualJob === job) bilingualBusy.set(false);
      });
  }

  let lastScrollVersion = articleVersion();
  effect(() => {
    const v = articleVersion();
    if (v !== lastScrollVersion) {
      lastScrollVersion = v;
      articleScrollRef?.scrollTo({ y: 0, animated: false });
    }
  });

  effect(() => {
    const art = activeArticle();
    if (!art) return;
    const mode = bilingualMode();
    void rawOriginalHtml();
    if (mode === "orig" || !isForeignBody()) {
      bilingualJob = null;
      bilingualBusy.set(false);
      return;
    }
    untracked(() => runBilingualTranslation("auto"));
  });

  // Prepared TextViewDocument with normalized image URLs & extracted gallery
  const preparedArticleDoc = computed(() => {
    const art = activeArticle();
    if (!art) return null;
    const ver = articleVersion();
    let baseDoc;
    if (ver === "rewrite" && art.rewriteBody) {
      baseDoc = TextView.parse(art.rewriteBody);
    } else if (ver === "translation" && art.translationMd) {
      const raw = art.translationMd;
      baseDoc = /<[a-z][\s\S]*>/i.test(raw) ? TextView.parseHtml(raw) : TextView.parse(raw);
    } else if (isHnArticle()) {
      const raw = rawOriginalHtml();
      baseDoc = /<[a-z][\s\S]*>/i.test(raw) ? TextView.parseHtml(raw) : TextView.parse(raw);
    } else if (isSocialArticle() && socialPrepared()) {
      const raw = socialPrepared()!.bodyForTextView;
      baseDoc = /<[a-z][\s\S]*>/i.test(raw) ? TextView.parseHtml(raw) : TextView.parse(raw);
    } else {
      const raw = rawOriginalHtml();
      baseDoc =
        art.origin !== "obsidian" && /<[a-z][\s\S]*>/i.test(raw)
          ? TextView.parseHtml(raw)
          : TextView.parse(raw);
    }
    return prepareDocumentImages(baseDoc, { baseUrl: art.link });
  });

  // Offline difficult-word & vocab-book recall scanner (zero-latency local SQLite dict)
  const scannedWords = signal<import("../types").ScannedWordItem[]>([]);
  let scanWordsTicket = 0;

  effect(() => {
    const art = activeArticle();
    const level = sipSettings().englishLevel ?? "off";
    const _tick = knownWordsTick();
    const _vocab = vocabBook()?.words?.length ?? 0;
    const html = rawOriginalHtml();
    if (!art || level === "off" || !html || !isPredominantlyForeignArticle(html, art.title)) {
      scannedWords.set([]);
      return;
    }
    const plain = html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!plain) {
      scannedWords.set([]);
      return;
    }
    const ticket = ++scanWordsTicket;
    void sipApi
      .scanDifficultWords(plain.slice(0, 60_000), level)
      .then((res) => {
        if (ticket === scanWordsTicket) {
          scannedWords.set(res.words ?? []);
        }
      })
      .catch(() => {
        if (ticket === scanWordsTicket) scannedWords.set([]);
      });
  });

  // Reactive TextViewDocument with 4-level anchored colored highlights + orphaned tracking + offline difficult words
  const highlightRenderState = computed(() => {
    const prepared = preparedArticleDoc();
    if (!prepared) return null;
    const scheme = colorScheme();
    return applyHighlightsWithReport(prepared.doc, articleHighlights(), scheme);
  });

  const orphanedHighlightIds = computed(
    () => highlightRenderState()?.orphanedIds ?? new Set<string>()
  );

  const highlightedDoc = computed(() => {
    const state = highlightRenderState();
    if (!state) return null;
    const dw = scannedWords();
    return dw.length > 0 ? applyDifficultWordsToDocument(state.doc, dw, colorScheme()) : state.doc;
  });

  function copyCurrentMarkdown() {
    const art = activeArticle();
    if (!art) return;
    const body =
      articleVersion() === "rewrite" && art.rewriteBody
        ? art.rewriteBody
        : articleVersion() === "translation" && art.translationMd
          ? art.translationMd
          : art.contentHtml || art.summary;
    const text = `# ${displayTitle()}\n\n来源：${art.sourceName}\n原文：${art.link}\n\n${body}`;
    void Clipboard.write({ text });
    notify("已复制文章 Markdown 到剪贴板");
  }

  const aiChatMode = signal<AiComposerMode>("ask");
  const jumpedArticleTurnIdx = signal<number | null>(null);
  const articleTurnRefs = new Map<number, ViewRef>();
  const articleChatScroll = createChatAutoScroll();
  let articleJumpTimer: ReturnType<typeof setTimeout> | null = null;
  cleanup(() => {
    if (articleJumpTimer) clearTimeout(articleJumpTimer);
    articleChatScroll.dispose();
  });

  effect(() => {
    const visible = inspectorVisible() && inspectorTab() === "ai";
    const aid = activeArticle()?.id ?? "";
    if (!visible || !aid) return;
    articleChatScroll.scrollToBottom(false, true);
  });

  let prevArticleTurnCount = 0;
  effect(() => {
    const visible = inspectorVisible() && inspectorTab() === "ai";
    const count = articleChat().length;
    const busy = isThisArticleChatBusy();
    if (!visible) {
      prevArticleTurnCount = count;
      return;
    }
    if (busy || count > prevArticleTurnCount) {
      articleChatScroll.scrollToBottom(true, true);
    }
    prevArticleTurnCount = count;
  });

  effect(() => {
    const stream = articleChatStream();
    if (
      inspectorVisible() &&
      inspectorTab() === "ai" &&
      stream &&
      stream.articleId === activeArticle()?.id &&
      stream.text.length > 0
    ) {
      articleChatScroll.followIfPinned(false);
    }
  });
  const aiDrawingTurnIdx = signal<number | null>(null);
  const articleImageGen = useChatImageGen(() => `article:${activeArticle()?.id ?? ""}`);
  const articleVideoGen = useChatVideoGen(() => `article:${activeArticle()?.id ?? ""}`);

  effect(() => {
    const aid = activeArticle()?.id;
    const focus = pendingChatFocus();
    if (!aid || !focus) return;
    if (focus === `article:${aid}`) {
      inspectorVisible.set(true);
      inspectorTab.set("ai");
      pendingChatFocus.set(null);
    }
  });

  function appendPersistedArticleTurn(
    originArticleId: string,
    turn: { role: "user" | "assistant"; content: string; model?: string; createdAt?: number }
  ) {
    const createdAt = turn.createdAt ?? Date.now();
    const fullTurn = { ...turn, createdAt };
    if (activeArticle()?.id === originArticleId) {
      articleChat.update((list) => [...list, fullTurn]);
    }
    if (originArticleId) {
      void sipApi
        .appendChatTurns({
          targetKey: `article:${originArticleId}`,
          turns: [fullTurn],
        })
        .catch(() => {});
    }
  }

  async function runArticleVideoGen(
    promptText: string,
    displayUserLabel?: string,
    action?: VideoAction
  ) {
    const cleanPrompt = promptText.trim() || `请将《${displayTitle()}》做成一条通俗有洞见的知识讲解短视频`;
    if (articleVideoGen.busy()) return;
    const art = activeArticle();
    if (!art) return;
    const originArticleId = art.id;
    const targetKey = `article:${originArticleId}`;
    appendPersistedArticleTurn(originArticleId, {
      role: "user",
      content: displayUserLabel || `/视频 ${cleanPrompt}`,
    });
    const images: Array<{ url: string; caption?: string }> = [];
    if (art.image) images.push({ url: art.image, caption: displayTitle() });
    const socialBody = isSocialArticle() ? socialPrepared()?.plainBody : undefined;
    await articleVideoGen.start({
      targetKey,
      prompt: cleanPrompt,
      title: displayTitle(),
      source: async () => {
        // 复用阅读页已经发出的全文请求，避免把刚打开时的占位摘要当作正文。
        const until = Date.now() + 5000;
        while (fulltextLoadingArticleId() === originArticleId && Date.now() < until) {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        const current = activeArticle();
        const latest = current?.id === originArticleId ? current : getPrefetchedArticle(originArticleId)?.article;
        return articleVideoSource(latest ?? art, socialBody);
      },
      contentKind: "article",
      images,
      action,
      onOpen: () => {
        if (originArticleId) requestChatFocus(`article:${originArticleId}`);
        inspectorVisible.set(true);
        inspectorTab.set("ai");
        if (originArticleId && activeArticle()?.id !== originArticleId) {
          void openArticleFromCommand(originArticleId);
        }
      },
      onSuccess: (markdown, modelLabel) => {
        appendPersistedArticleTurn(originArticleId, {
          role: "assistant",
          content: markdown,
          model: modelLabel,
        });
      },
      onError: (errMd) => {
        appendPersistedArticleTurn(originArticleId, {
          role: "assistant",
          content: errMd,
          model: "VideoGen",
        });
      },
    });
  }

  async function runArticleImageGen(
    promptText: string,
    displayUserLabel?: string,
    turnIdx?: number,
    overrideRatio?: ImageAspectRatio,
    rawPrompt?: string
  ) {
    if (!promptText.trim() || articleImageGen.busy()) return;
    if (overrideRatio) articleImageGen.setRatio(overrideRatio);
    const art = activeArticle();
    const originArticleId = art?.id ?? "";
    const targetKey = `article:${originArticleId}`;
    if (turnIdx !== undefined) aiDrawingTurnIdx.set(turnIdx);
    appendPersistedArticleTurn(originArticleId, {
      role: "user",
      content: displayUserLabel || `/画图 ${promptText}`,
    });
    try {
      await articleImageGen.start({
        targetKey,
        prompt: promptText,
        rawPrompt: rawPrompt || promptText,
        title: displayTitle() || art?.title || "",
        body: art?.contentHtml || art?.summary || "",
        kindLabel: "文章",
        aspectRatio: overrideRatio,
        onOpen: () => {
          if (originArticleId) requestChatFocus(`article:${originArticleId}`);
          inspectorVisible.set(true);
          inspectorTab.set("ai");
          if (originArticleId && activeArticle()?.id !== originArticleId) {
            void openArticleFromCommand(originArticleId);
          }
        },
        onSuccess: (markdown, modelLabel) => {
          appendPersistedArticleTurn(originArticleId, {
            role: "assistant",
            content: markdown,
            model: modelLabel,
          });
        },
        onError: (errMd) => {
          appendPersistedArticleTurn(originArticleId, {
            role: "assistant",
            content: errMd,
            model: "ImageGen",
          });
        },
      });
    } finally {
      aiDrawingTurnIdx.set(null);
    }
  }

  function handleRedrawArticleImage(image: AiImageArtifactData, nextRatio: ImageAspectRatio) {
    const basePrompt = image.rawPrompt || image.prompt || `《${displayTitle()}》核心视觉图解`;
    void runArticleImageGen(basePrompt, `按 ${nextRatio} 重画图解`, undefined, nextRatio, basePrompt);
  }

  function handleArticleImageToVideo(image: AiImageArtifactData) {
    const vidRatio: VideoAspectRatio = image.aspectRatio === "4:3" ? "16:9" : image.aspectRatio;
    articleVideoGen.updateOptions({ aspectRatio: vidRatio });
    void runArticleVideoGen(
      image.rawPrompt || image.prompt || `请基于《${displayTitle()}》生成一条知识讲解短视频`,
      `按 ${vidRatio} 将图解延伸为讲解视频`
    );
  }

  async function submitAiQuestion(preset?: string) {
    const rawQ = (preset ?? aiQuestion()).trim();
    if (!rawQ || isThisArticleChatBusy()) return;
    if (!preset) aiQuestion.set("");
    const q = expandSlashQuickPrompt(rawQ, "article") ?? rawQ;
    const vidIntent = detectVideoIntent(q);
    if (aiChatMode() === "video" || vidIntent.mode === "direct") {
      const promptText = vidIntent.mode === "direct" ? vidIntent.prompt : q;
      await runArticleVideoGen(promptText, q);
      return;
    }
    const intent = detectImageIntent(q);
    if (aiChatMode() === "draw" || intent.mode === "direct") {
      const promptText = intent.mode === "direct" ? intent.prompt : (parseImageCommand(q) || q);
      await runArticleImageGen(promptText, q, undefined, undefined, q);
      return;
    }
    await askActiveArticle(q);
    if (intent.mode === "with_answer") {
      const msgs = articleChat();
      const last = [...msgs].reverse().find((m) => m.role === "assistant" && m.content.trim());
      if (last) {
        await runArticleImageGen(
          buildDiagramPromptFromAnswer(last.content, displayTitle()),
          "自动配图",
          undefined,
          undefined,
          q
        );
      }
    }
  }

  async function handleSaveArticleHighlight() {
    if (savingManualHighlight()) return;
    const art = activeArticle();
    const q = quoteInput().trim();
    if (!art || !q) {
      notify("请先粘贴或输入要摘录的金句段落");
      return;
    }
    savingManualHighlight.set(true);
    try {
      const prepared = preparedArticleDoc();
      const plainText = prepared
        ? extractDocumentPlainText(prepared.doc)
        : (art.contentHtml || art.summary || "").replace(/<[^>]+>/g, " ");
      const anchored = createHighlightAnchor(plainText, q, undefined, {
        version: articleVersion(),
        title: displayTitle(),
      });
      const pos = anchored.start >= 0 ? anchored.start : Math.max(0, plainText.indexOf(q));
      const created = await saveHighlight({
        sourceKind: art.origin === "obsidian" ? "obsidian" : "article",
        sourceId: art.id,
        sourceTitle: displayTitle(),
        sourceAuthor: art.sourceName,
        sourceUrl: art.link,
        quoteOrig: q,
        note: noteInput().trim(),
        color: "amber",
        anchorJson: anchored.anchorJson,
        positionOrder: pos,
      });
      if (created) {
        quoteInput.set("");
        noteInput.set("");
        noteComposerOpen.set(false);
      }
    } finally {
      savingManualHighlight.set(false);
    }
  }

  function VersionChip(props: { id: "rewrite" | "translation" | "original"; label: string }) {
    const active = () => articleVersion() === props.id;
    return (
      <View
        onPress={() => articleVersion.set(props.id)}
        role="button"
        style={{ cursor: "pointer", height: 24 }}
        class={
          active()
            ? "justify-center rounded-md bg-background px-2.5 shadow-xs"
            : "justify-center rounded-md px-2.5 hover:bg-background/50 active:opacity-75"
        }
      >
        <Text
          class={
            active()
              ? "text-[12px] font-medium text-foreground"
              : "text-[12px] font-medium text-muted-foreground"
          }
        >
          {props.label}
        </Text>
      </View>
    );
  }

  function InspectorTabBtn(props: {
    id: "ai" | "cards" | "notes";
    label: string;
    icon: string;
    badge?: () => number;
  }) {
    const active = () => inspectorTab() === props.id;
    return (
      <View
        onPress={() => inspectorTab.set(props.id)}
        role="button"
        style={{ cursor: "pointer", flexShrink: 0 }}
        class={
          active()
            ? "flex-row items-center gap-1 rounded-md bg-card border border-border px-2 py-1"
            : "flex-row items-center gap-1 rounded-md border border-transparent px-2 py-1 hover:bg-[#ECEAE5]/70 dark:hover:bg-[#1E1D1B]"
        }
      >
        <Ico
          icon={props.icon}
          size={12}
          class={
            active()
              ? SIP_ACCENT.text
              : "text-muted-foreground"
          }
        />
        <Text
          class={
            active()
              ? "text-[11.5px] font-medium text-foreground"
              : "text-[11.5px] font-medium text-muted-foreground"
          }
        >
          {props.label}
        </Text>
        <If when={(props.badge?.() ?? 0) > 0}>
          <Text class="text-[10.5px] tabular-nums text-muted-foreground/85">
            {props.badge?.()}
          </Text>
        </If>
      </View>
    );
  }

  function cancelDismissTimer() {
    if (dismissTimer) {
      clearTimeout(dismissTimer);
      dismissTimer = null;
    }
  }

  function dismissSelection() {
    cancelDismissTimer();
    pillHovered = false;
    selectedText.set("");
    selectionAnchor.set(null);
    selectionNoteOpen.set(false);
    savingSelection.set(false);
  }

  function passage(){
    const doc=highlightedDoc(),value=selectedText();
    const plain=doc?TextView.plainText(doc):"";
    const sentence=doc?sentenceFor(plain,value,wordStart):value;
    const prepared=preparedArticleDoc();
    const normPlain=prepared?extractDocumentPlainText(prepared.doc):plain;
    return articlePassage(activeArticle()!,displayTitle(),value,sentence,wordStart,articleVersion(),normPlain);
  }

  function askSelectedText() {
    cancelDismissTimer();
    const quote = selectedText().trim();
    if (!quote) return;
    dismissSelection();
    inspectorVisible.set(true);
    inspectorTab.set("ai");
    void submitAiQuestion(`请帮我深入解读并延伸这段原文：\n「${quote.slice(0, 600)}」`);
  }

  function openAmbientSource(conn: AmbientConnection) {
    const mk = (conn.memoryKind || "").toLowerCase();
    const kind = (conn.sourceKind || "").toLowerCase();
    if (mk === "book" && !conn.highlightId && conn.sourceId) {
      void openBookReader(conn.sourceId);
      return;
    }
    if (
      mk === "episode" ||
      mk === "extension_episode" ||
      kind === "media" ||
      kind === "episode" ||
      kind === "podcast" ||
      kind === "video"
    ) {
      if (conn.sourceId) {
        void openEpisodeFromCommand(conn.sourceId);
        return;
      }
    }
    if (
      mk === "clip" ||
      mk === "bookmark" ||
      mk === "read_article" ||
      mk === "extension_article" ||
      kind === "article" ||
      kind === "rss" ||
      kind === "social" ||
      kind === "obsidian"
    ) {
      if (!conn.highlightId && conn.sourceId) {
        void openArticleFromCommand(conn.sourceId, kind);
        return;
      }
      if (conn.highlightId) {
        void openHighlightFromCommand(conn.highlightId, conn.sourceTitle || "");
        return;
      }
      if (conn.sourceId) {
        void openArticleFromCommand(conn.sourceId, kind);
        return;
      }
    }
    if (conn.highlightId) {
      void openHighlightFromCommand(conn.highlightId, conn.sourceTitle || "");
    }
  }

  function compareAmbientWithAi(conn: AmbientConnection) {
    const quote = (conn.quoteOrig || conn.quoteZh || "").trim().slice(0, 420);
    const notePart = conn.note?.trim() ? `\n我当时的想法：「${conn.note.trim().slice(0, 200)}」` : "";
    const reasonPart = conn.connectionReason?.trim()
      ? `\n初步关联线索：「${conn.connectionReason.trim()}」`
      : "";
    const timePart = conn.timeLabel?.trim() ? `（${conn.timeLabel.trim()}）` : "";
    const kindLabel =
      conn.memoryKind === "clip"
        ? "剪藏文章"
        : conn.memoryKind === "bookmark"
          ? "收藏文章"
          : conn.memoryKind === "read_article"
            ? "之前读过的文章"
            : conn.memoryKind === "episode"
              ? "听过/转写过的播客"
              : conn.memoryKind === "book"
                ? "读过的电子书"
                : conn.memoryKind === "extension_article" || conn.memoryKind === "extension_episode"
                  ? "库内相关延伸"
                  : "留下的历史摘录";
    inspectorVisible.set(true);
    inspectorTab.set("ai");
    void submitAiQuestion(
      `结合我${kindLabel}《${conn.sourceTitle || "历史记录"}》${timePart}的内容：\n「${quote}」${notePart}${reasonPart}\n\n请对比它与当前这篇文章的观点：有哪些呼应、补充或分歧？给我 2-3 条有启发性的洞察。`
    );
  }

  function handleSelectionChange(e: { text: string; start?: number | null; dragging: boolean; pageBounds?: Bounds | null }) {
    if (e.dragging) return;
    const clean = e.text.trim();
    if (clean) {
      cancelDismissTimer();
      wordStart = e.start == null ? undefined : e.start + e.text.indexOf(clean);
      selectedText.set(clean);
      selectionAnchor.set(e.pageBounds ?? null);
    } else if (!pillHovered && !selectionNoteOpen() && !savingSelection()) {
      // Delay clearing so clicking a button inside <Overlay> never races with TextView losing focus on mouseDown
      cancelDismissTimer();
      dismissTimer = setTimeout(() => {
        if (!pillHovered && !selectionNoteOpen() && !savingSelection()) {
          dismissSelection();
        }
      }, 260);
    }
  }

  function handleTextContextMenu(e: { id: string; url?: string | null }) {
    if (e.id === "clipLink") {
      const candidate = (e.url || "").trim() || selectedText().trim();
      if (candidate.startsWith("http://") || candidate.startsWith("https://")) {
        void clipExternalLinkToFolder(candidate);
      } else {
        notify("请右键点击文章中的外部链接进行抓取", "error");
      }
      return;
    }
    if(!activeArticle()||!selectedText()||!tools.includes(e.id as Tool))return;
    if(e.id==="note"){selectionNoteOpen.set(true);return;}
    selectionAction(e.id as Tool,{passage,close:dismissSelection,ask:askSelectedText});
  }

  const useEnglishEditorial = () => articleVersion() === "original" && isForeignBody();

  const editorialTextStyles = () => {
    const isEn = useEnglishEditorial();
    const fs = isEn
      ? resolveEnglishFontSize(sipSettings().fontSize, sipSettings().englishFontSizeOffset)
      : sipSettings().fontSize;
    const lh = Math.round(fs * sipSettings().lineHeight);
    const ff = isEn ? activeEnglishFontFamily() : activeFontFamily();
    const cp = companionPrefs();
    return {
      root: {
        fontSize: fs,
        lineHeight: lh,
        fontFamily: ff,
        letterSpacing: cp.articleLetterSpacing,
      },
      paragraph: {
        marginBottom: Math.round(fs * cp.articleParaSpacing),
      },
      heading: {
        fontFamily: ff,
        color: activeThemePalette(colorScheme()).ink,
        marginTop: Math.round(fs * 1.45),
        marginBottom: Math.round(fs * 0.55),
      },
      heading1: {
        fontSize: Math.round(fs * 1.38),
        lineHeight: Math.round(fs * 1.85),
      },
      heading2: {
        fontSize: Math.round(fs * 1.22),
        lineHeight: Math.round(fs * 1.65),
      },
      heading3: {
        fontSize: Math.round(fs * 1.1),
        lineHeight: Math.round(fs * 1.5),
      },
      blockquote: (() => {
        const pal = activeThemePalette(colorScheme());
        return {
          borderWidth: 0,
          backgroundColor: pal.list,
          color: pal.muted,
          paddingLeft: 16,
          paddingRight: 16,
          paddingTop: 12,
          paddingBottom: 12,
          borderRadius: 12,
          marginTop: 12,
          marginBottom: 16,
        };
      })(),
      link: {
        color: SIP_ACCENT.link(colorScheme()),
      },
      highlight: {
        backgroundColor: colorScheme() === "dark" ? "#4A3B12" : "#FEF08A",
        color: activeThemePalette(colorScheme()).ink,
        borderRadius: 3,
      },
      code: {
        backgroundColor: activeThemePalette(colorScheme()).card,
        paddingHorizontal: 5,
        paddingVertical: 1,
        borderRadius: 4,
      },
      codeBlock: {
        backgroundColor: activeThemePalette(colorScheme()).list,
        borderWidth: 1,
        borderColor: activeThemePalette(colorScheme()).border,
        borderRadius: 10,
        padding: 14,
        marginTop: 12,
        marginBottom: 16,
      },
      image: {
        maxWidth: "100%" as const,
        objectFit: "contain" as const,
        borderRadius: 10,
        marginTop: 14,
        marginBottom: 14,
        cursor: "zoom-in" as const,
      },
      rule: {
        borderTopColor: activeThemePalette(colorScheme()).border,
        marginTop: 22,
        marginBottom: 22,
      },
    };
  };

  return (
    <View class="flex-1 min-w-0 bg-background flex-row overflow-hidden relative">
      {/* LEFT COLUMN: Article Header (strictly scoped to Article!) + Progress Hairline + Reading Canvas */}
      <View class="flex-1 min-w-0 flex-col relative overflow-hidden bg-background">
        {/* Unified 48px Article Header with 28px baseline-locked controls */}
        <View
          desktop={{ windowDrag: true }}
          class="flex-row items-center justify-between gap-2 pr-4 border-b border-border bg-background"
          style={{
            height: SIP_LAYOUT.TOP_BAR_H,
            paddingLeft: isFromWalk() && !sidebarVisible() ? SIP_LAYOUT.TRAFFIC_LIGHT_SAFE_LEFT : 16,
          }}
        >
        <View class="flex-row items-center gap-2 min-w-0">
          <If when={!props.hideSidebarToggle}>
            <View
              onPress={() => sidebarVisible.update((v) => !v)}
              role="button"
              tooltip={<SipTooltip label={() => (sidebarVisible() ? "收起左侧栏" : "展开左侧栏")} />}
              style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, width: SIP_LAYOUT.TOOLBAR_BTN_H, flexShrink: 0 }}
              class="items-center justify-center rounded-md hover:bg-accent active:opacity-75"
            >
              <Ico
                icon={sidebarVisible() ? PanelLeftClose : PanelLeftOpen}
                size={15}
                class="text-muted-foreground"
              />
            </View>
          </If>

          <If when={isFromWalk()}>
            <WalkReturn />
          </If>

          {/* Conditional Version Switcher: only rendered when >= 2 versions actually exist */}
          <If when={hasMultipleVersions()}>
            <View class="flex-row items-center gap-0.5 rounded-lg bg-muted p-0.5">
              <If when={Boolean(activeArticle()?.rewriteBody)}>
                <VersionChip id="rewrite" label={t("reader.versionRewrite")} />
              </If>
              <If when={Boolean(activeArticle()?.translationMd)}>
                <VersionChip id="translation" label={t("reader.versionTranslation")} />
              </If>
              <VersionChip id="original" label={t("reader.versionOriginal")} />
            </View>
          </If>

          {/* Automatic Bilingual Comparison Bar for Foreign Content (Shortcut: T) */}
          <If when={isForeignBody()}>
            <View
              testID="article-bilingual-bar"
              class="flex-row items-center gap-0.5 rounded-lg bg-muted p-0.5"
            >
              {(["bilingual", "zh", "orig"] as BilingualMode[]).map((mode) => {
                const active = () => bilingualMode() === mode;
                const label = () =>
                  mode === "bilingual"
                    ? t("reader.modeBilingual")
                    : mode === "zh"
                      ? t("reader.modeZh")
                      : t("reader.modeOriginal");
                return (
                  <View
                    testID={`bilingual-mode-${mode}`}
                    onPress={() => bilingualMode.set(mode)}
                    role="button"
                    style={{ cursor: "pointer", height: 24 }}
                    class={
                      active()
                        ? "flex-row items-center gap-1 rounded-md bg-white dark:bg-[#2B2926] border border-[#E5E3DD] dark:border-[#393631] px-2"
                        : "flex-row items-center gap-1 rounded-md border border-transparent px-2 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] active:opacity-75"
                    }
                  >
                    <Text
                      class={
                        active()
                          ? "text-[11.5px] font-medium text-foreground"
                          : "text-[11.5px] text-muted-foreground"
                      }
                    >
                      {label()}
                    </Text>
                  </View>
                );
              })}
              <View
                testID="bilingual-retranslate-btn"
                onPress={() => {
                  if (bilingualBusy()) return;
                  if (bilingualMode() === "orig") bilingualMode.set("bilingual");
                  runBilingualTranslation("refresh");
                }}
                role="button"
                tooltip={<SipTooltip label="重新翻译全文" />}
                style={{ cursor: bilingualBusy() ? "default" : "pointer", height: 24, width: 24 }}
                class="items-center justify-center rounded-md hover:bg-black/[0.05] dark:hover:bg-white/[0.07] active:opacity-75"
              >
                <Ico icon={RefreshCw} size={11} class="text-muted-foreground" />
              </View>
            </View>
          </If>
        </View>

        <If when={activeArticle()}>
          {(art) => (
            <View class="flex-row items-center gap-1">
              {/* Control 0: One-Click Article Read-Aloud (TTS with live waveform) */}
              <View
                onPress={() => void toggleReadAloud()}
                role="button"
                tooltip={<SipTooltip label={() => (ttsPlaying() ? t("reader.stopReadAloud") : t("reader.readAloudTooltip"))} shortcut="R" />}
                style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, minWidth: 74 }}
                class={
                  ttsPlaying() || ttsLoading()
                    ? "flex-row items-center justify-center gap-1.5 rounded-md bg-sip-dot/10 border border-sip-dot/30 px-2.5 active:opacity-80"
                    : "flex-row items-center justify-center gap-1.5 rounded-md border border-transparent px-2.5 hover:bg-accent active:opacity-75"
                }
              >
                <If
                  when={ttsLoading()}
                  else={
                    <If
                      when={ttsPlaying()}
                      else={
                        <Ico
                          icon={Volume2}
                          size={14}
                          class="text-muted-foreground"
                        />
                      }
                    >
                      <SipLiveEq playing={ttsPlaying} />
                    </If>
                  }
                >
                  <SipSpinner size={13} color={SIP_ACCENT.mark} trackColor="rgba(233,111,26,0.2)" />
                </If>
                <Text
                  class={
                    ttsPlaying() || ttsLoading()
                      ? "text-[11.5px] font-medium text-sip-accent"
                      : "text-[11.5px] text-muted-foreground"
                  }
                >
                  {ttsLoading() ? t("reader.synthesizing") : ttsPlaying() ? t("reader.stopReadAloud") : t("reader.readAloud")}
                </Text>
              </View>

              {/* Control 1: Typography Aa Popover */}
              <View ref={typoOpenAnchor.ref}
                onPress={() => {
                  moreOpen.set(false);
                  typoOpen.update((v) => !v);
                }}
                role="button"
                tooltip={<SipTooltip label={() => t("reader.typographyTooltip")} disabled={typoOpen} />}
                style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H }}
                class={
                  typoOpen()
                    ? "items-center justify-center rounded-md bg-[#F2F1EE] dark:bg-[#252421] px-2"
                    : "items-center justify-center rounded-md px-2 hover:bg-accent active:opacity-75"
                }
              >
                <Text class="text-[12px] font-semibold text-muted-foreground">Aa</Text>
              </View>

              {/* Control 2: Bookmark */}
              <View
                onPress={() => void toggleArticleBookmark(art())}
                role="button"
                tooltip={<SipTooltip label={() => (art().isBookmarked ? "取消收藏" : "收藏文章")} shortcut="S" />}
                style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, width: SIP_LAYOUT.TOOLBAR_BTN_H }}
                class="items-center justify-center rounded-md hover:bg-accent active:opacity-75"
              >
                <Ico
                  icon={Bookmark}
                  size={15}
                  class={
                    art().isBookmarked
                      ? SIP_ACCENT.text
                      : "text-muted-foreground"
                  }
                />
              </View>

              {/* X Bookmark Dedicated Quick Delete / Unbookmark Button */}
              <If when={art().origin === "x_bookmark"}>
                <View
                  testID="x-bookmark-delete-btn"
                  onPress={() => xDeleteDialogTarget.set(art())}
                  role="button"
                  tooltip={<SipTooltip label="移除或取消 X 书签" />}
                  style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, width: SIP_LAYOUT.TOOLBAR_BTN_H }}
                  class="items-center justify-center rounded-md hover:bg-accent active:opacity-75"
                >
                  <Ico icon={Trash2} size={14} class="text-muted-foreground" />
                </View>
              </If>

              {/* Control 3: Overflow More Menu (Archive / Read / Copy / Open URL) */}
              <View ref={moreOpenAnchor.ref}
                onPress={() => {
                  typoOpen.set(false);
                  moreOpen.update((v) => !v);
                }}
                role="button"
                tooltip={<SipTooltip label="更多操作" disabled={moreOpen} />}
                style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, width: SIP_LAYOUT.TOOLBAR_BTN_H }}
                class={
                  moreOpen()
                    ? "items-center justify-center rounded-md bg-[#F2F1EE] dark:bg-[#252421]"
                    : "items-center justify-center rounded-md hover:bg-accent active:opacity-75"
                }
              >
                <Ico icon={Ellipsis} size={15} class="text-muted-foreground" />
              </View>

              {/* Control 4: Expand Right AI Assistant (shown ONLY when right column is collapsed; close button lives inside right column!) */}
              <If when={!inspectorVisible()}>
                <AmbientRecallPill
                  connections={ambientConnections}
                  refining={ambientRefining}
                  onOpen={() => {
                    inspectorVisible.set(true);
                    inspectorTab.set("notes");
                  }}
                />
                <View
                  onPress={() => inspectorVisible.set(true)}
                  role="button"
                  tooltip={<SipTooltip label="展开 AI 伴读助手" />}
                  style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H }}
                  class="flex-row items-center gap-1.5 rounded-md border border-border hover:bg-accent active:opacity-75 px-2.5 ml-0.5"
                >
                  <Ico
                    icon={PanelRightOpen}
                    size={13}
                    class="text-muted-foreground"
                  />
                  <Text class="text-[12px] font-medium text-muted-foreground">
                    AI 助手
                  </Text>
                </View>
              </If>
            </View>
          )}
        </If>
      </View>

      {/* Floating Article Typography Card Popover (Native Popover Vibrancy) */}
      <If when={typoOpen()}>
        <Popup anchor={typoOpenAnchor} close={()=>typoOpen.set(false)}>
          <ReadingType title="文章阅读排版" hint="仅作用于正文"
            type={sipSettings} spacing={companionPrefs} onType={updateSipTypography}
            onSpacing={updateCompanionPrefs}
            bilingual={() => ({
              bilingualOrder: sipSettings().bilingualOrder ?? "orig-first",
              bilingualStyle: sipSettings().bilingualStyle ?? "subtle",
            })}
            onBilingual={(patch) => void updateSipTypography(patch)}
            english={() => ({
              englishFontFamily: sipSettings().englishFontFamily ?? "",
              englishFontSizeOffset: sipSettings().englishFontSizeOffset ?? 0,
            })}
            onEnglish={(patch) => void updateSipTypography(patch)}
            onBeforeOpenFontPicker={() => typoOpen.set(false)}
            reset={() => void resetTypographyScope("article")} />
        </Popup>
      </If>

      {/* Self-Evident Overflow Actions Menu */}
      <If when={moreOpen() && Boolean(activeArticle())}>
        <Popup anchor={moreOpenAnchor} close={()=>moreOpen.set(false)}>
          <View
            class="rounded-xl border border-border bg-card p-1.5 gap-0.5 shadow-lg"
            style={{ width: 224 }}
          >
            <View
              onPress={() => {
                moreOpen.set(false);
                void archiveAndAdvance();
              }}
              role="button"
              style={{ cursor: "pointer" }}
              class="flex-row items-center justify-between rounded-lg px-2.5 py-2 hover:bg-accent active:opacity-75"
            >
              <View class="flex-row items-center gap-2">
                <Ico icon={Archive} size={13} class="text-muted-foreground" />
                <Text class="text-[12px] text-foreground">归档并读下一篇</Text>
              </View>
              <Text class="text-[10px] font-mono text-muted-foreground">E</Text>
            </View>
            <View
              onPress={() => {
                moreOpen.set(false);
                const art = activeArticle();
                if (art) void toggleArticleRead(art);
              }}
              role="button"
              style={{ cursor: "pointer" }}
              class="flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-accent active:opacity-75"
            >
              <Ico
                icon={activeArticle()?.isRead ? Circle : CheckCircle2}
                size={13}
                class="text-muted-foreground"
              />
              <Text class="text-[12px] text-foreground">
                {activeArticle()?.isRead ? "标为未读" : "标为已读"}
              </Text>
            </View>
            <View class="my-1 border-t border-border" />
            <If when={isWebArticleEligibleForFulltext(activeArticle())}>
              <View
                testID="article-menu-fetch-fulltext"
                onPress={async () => {
                  const art = activeArticle();
                  if (!art || fulltextLoadingArticleId() === art.id) return;
                  moreOpen.set(false);
                  articleVersion.set("original");
                  await hydrateArticleFulltext(art, { force: true });
                }}
                role="button"
                style={{
                  cursor: fulltextLoadingArticleId() === activeArticle()?.id ? "default" : "pointer",
                }}
                class="flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-accent active:opacity-75"
              >
                <If
                  when={fulltextLoadingArticleId() === activeArticle()?.id}
                  else={<Ico icon={RefreshCw} size={13} class="text-muted-foreground" />}
                >
                  <SipSpinner size={13} color={SIP_ACCENT.mark} />
                </If>
                <Text class="text-[12px] text-foreground">
                  {fulltextLoadingArticleId() === activeArticle()?.id
                    ? "正在抓取原文全文…"
                    : "抓取原文全文"}
                </Text>
              </View>
            </If>
            <View
              onPress={() => {
                moreOpen.set(false);
                copyCurrentMarkdown();
              }}
              role="button"
              style={{ cursor: "pointer" }}
              class="flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-accent active:opacity-75"
            >
              <Ico icon={Copy} size={13} class="text-muted-foreground" />
              <Text class="text-[12px] text-foreground">复制为 Markdown</Text>
            </View>
            <View
              onPress={async () => {
                moreOpen.set(false);
                const art = activeArticle();
                if (!art || exportingPdf()) return;
                exportingPdf.set(true);
                notify("正在生成 A4 PDF…");
                try {
                  const zhMd =
                    articleVersion() === "rewrite" && art.rewriteBody
                      ? art.rewriteBody
                      : articleVersion() === "translation" && art.translationMd
                        ? art.translationMd
                        : null;
                  const html = buildArticlePdfHtml(art, { zhMarkdown: zhMd });
                  const res = await sipApi.exportPdf(displayTitle(), html);
                  notifyFileSaved(`已导出 PDF：${res.path.split("/").pop() || res.path}`, res.path);
                } catch (e) {
                  notify(`导出 PDF 失败：${String(e)}`, "error");
                } finally {
                  exportingPdf.set(false);
                }
              }}
              role="button"
              style={{ cursor: exportingPdf() ? "not-allowed" : "pointer" }}
              class={
                exportingPdf()
                  ? "flex-row items-center gap-2 rounded-lg px-2.5 py-2 opacity-60"
                  : "flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-accent active:opacity-75"
              }
            >
              <If when={exportingPdf()} else={<Ico icon={FileText} size={13} class="text-muted-foreground" />}>
                <SipSpinner size={12} color={SIP_ACCENT.mark} trackColor="rgba(233,111,26,0.2)" />
              </If>
              <Text class="text-[12px] text-foreground">{exportingPdf() ? "正在导出 PDF…" : "导出为 A4 PDF"}</Text>
            </View>
            <View
              onPress={async () => {
                moreOpen.set(false);
                const art = activeArticle();
                if (!art || exportingEpub()) return;
                exportingEpub.set(true);
                const resolvedMode =
                  articleVersion() === "rewrite" && art.rewriteBody
                    ? "rewrite"
                    : articleVersion() === "translation" && art.translationMd
                      ? "translation"
                      : isForeignBody() && bilingualMode() === "zh"
                        ? "translation"
                        : isForeignBody() && bilingualMode() === "bilingual"
                          ? "bilingual"
                          : "original";
                notify(
                  resolvedMode === "original"
                    ? "正在生成 EPUB 电子书…"
                    : "正在翻译并生成 EPUB 电子书…"
                );
                try {
                  const res = await sipApi.exportArticlesEpub({
                    items: [{ kind: "article", id: art.id }],
                    title: displayTitle(),
                    author: art.sourceName || "Sip 精选",
                    coverTheme: "paper",
                    contentMode: resolvedMode,
                    fetchFulltext: true,
                    includeHighlights: true,
                  });
                  notifyFileSaved(`已导出 EPUB：${res.fileName}`, res.path);
                } catch (e) {
                  notify(`导出 EPUB 失败：${String(e)}`, "error");
                } finally {
                  exportingEpub.set(false);
                }
              }}
              role="button"
              style={{ cursor: exportingEpub() ? "not-allowed" : "pointer" }}
              class={
                exportingEpub()
                  ? "flex-row items-center gap-2 rounded-lg px-2.5 py-2 opacity-60"
                  : "flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-accent active:opacity-75"
              }
            >
              <If when={exportingEpub()} else={<Ico icon={BookOpen} size={13} class="text-muted-foreground" />}>
                <SipSpinner size={12} color={SIP_ACCENT.mark} trackColor="rgba(233,111,26,0.2)" />
              </If>
              <Text class="text-[12px] text-foreground">{exportingEpub() ? "正在导出 EPUB…" : "导出为 EPUB 电子书"}</Text>
            </View>
            <View
              onPress={async () => {
                moreOpen.set(false);
                const art = activeArticle();
                if (!art || sendingEpubKindle()) return;
                sendingEpubKindle.set(true);
                const resolvedMode =
                  articleVersion() === "rewrite" && art.rewriteBody
                    ? "rewrite"
                    : articleVersion() === "translation" && art.translationMd
                      ? "translation"
                      : isForeignBody() && bilingualMode() === "zh"
                        ? "translation"
                        : isForeignBody() && bilingualMode() === "bilingual"
                          ? "bilingual"
                          : "original";
                notify("正在打包并推送到 Kindle…");
                try {
                  const res = await sipApi.sendArticlesEpubToKindle({
                    items: [{ kind: "article", id: art.id }],
                    title: displayTitle(),
                    author: art.sourceName || "Sip 精选",
                    coverTheme: "paper",
                    contentMode: resolvedMode,
                    fetchFulltext: true,
                  });
                  notify(`已推送到 Kindle：${res.fileName}`);
                } catch (e) {
                  notify(`推送 Kindle 失败：${String(e)}`, "error");
                } finally {
                  sendingEpubKindle.set(false);
                }
              }}
              role="button"
              style={{ cursor: sendingEpubKindle() ? "not-allowed" : "pointer" }}
              class={
                sendingEpubKindle()
                  ? "flex-row items-center gap-2 rounded-lg px-2.5 py-2 opacity-60"
                  : "flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-accent active:opacity-75"
              }
            >
              <If when={sendingEpubKindle()} else={<Ico icon={Send} size={13} class="text-muted-foreground" />}>
                <SipSpinner size={12} color={SIP_ACCENT.mark} trackColor="rgba(233,111,26,0.2)" />
              </If>
              <Text class="text-[12px] text-foreground">{sendingEpubKindle() ? "正在推送 Kindle…" : "发送到 Kindle（EPUB）"}</Text>
            </View>
            <View
              onPress={async () => {
                const art = activeArticle();
                if (!art || archivingOffline()) return;
                if (offlineArchiveUrl()) {
                  moreOpen.set(false);
                  void openUrl(offlineArchiveUrl()!);
                  return;
                }
                const targetId = art.id;
                archivingOffline.set(true);
                try {
                  const res = await sipApi.archiveArticleOffline(targetId);
                  if (res.archiveUrl) {
                    if (activeArticle()?.id === targetId) {
                      offlineArchiveUrl.set(res.archiveUrl);
                    }
                    moreOpen.set(false);
                    notify(
                      `已生成永久离线快照（内嵌 ${res.inlinedImages ?? 0} 张图片 · ${Math.round(res.bytes / 1024)} KB）`,
                      "info",
                      { label: "打开快照", onPress: () => void openUrl(res.archiveUrl!) }
                    );
                  }
                } catch (e) {
                  notify(`离线归档失败：${String(e)}`, "error");
                } finally {
                  archivingOffline.set(false);
                }
              }}
              role="button"
              style={{ cursor: archivingOffline() ? "default" : "pointer" }}
              class="flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-accent active:opacity-75"
            >
              <If
                when={archivingOffline()}
                else={<Ico icon={Download} size={13} class="text-muted-foreground" />}
              >
                <SipSpinner size={13} color={SIP_ACCENT.mark} />
              </If>
              <Text class="text-[12px] text-foreground">
                {archivingOffline()
                  ? "正在生成离线快照…"
                  : offlineArchiveUrl()
                    ? "打开离线永久快照"
                    : "永久离线归档（防死链）"}
              </Text>
            </View>
            <If when={activeArticle()?.origin === "x_bookmark"}>
              <View
                onPress={async () => {
                  const art = activeArticle();
                  if (!art || enrichingXLink()) return;
                  const targetId = art.id;
                  enrichingXLink.set(true);
                  try {
                    const res = await sipApi.enrichXBookmarkLink(targetId);
                    if (res.article) {
                      applyHydratedArticle(res.article);
                      if (activeArticle()?.id === targetId) {
                        activeArticle.set(res.article);
                      }
                    }
                    moreOpen.set(false);
                    notify(`已抓取关联外链全文并离线归档：${res.pageTitle}`);
                  } catch (e) {
                    notify(`外链抓取失败：${String(e)}`, "error");
                  } finally {
                    enrichingXLink.set(false);
                  }
                }}
                role="button"
                style={{ cursor: enrichingXLink() ? "default" : "pointer" }}
                class="flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-accent active:opacity-75"
              >
                <If
                  when={enrichingXLink()}
                  else={<Ico icon={Link2} size={13} class="text-muted-foreground" />}
                >
                  <SipSpinner size={13} color={SIP_ACCENT.mark} />
                </If>
                <Text class="text-[12px] text-foreground">
                  {enrichingXLink() ? "正在抓取外链全文…" : "抓取关联外链全文并归档"}
                </Text>
              </View>
              <View
                onPress={() => {
                  const art = activeArticle();
                  moreOpen.set(false);
                  if (art) xDeleteDialogTarget.set(art);
                }}
                role="button"
                style={{ cursor: "pointer" }}
                class="flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-accent active:opacity-75"
              >
                <Ico icon={Trash2} size={13} class="text-[#DC2626]" />
                <Text class="text-[12px] text-[#DC2626] dark:text-[#F87171]">
                  移除 / 取消 X 书签…
                </Text>
              </View>
            </If>
            <If when={Boolean(activeArticle()?.link)}>
              <View
                onPress={() => {
                  moreOpen.set(false);
                  const url = activeArticle()?.link;
                  if (url) void openUrl(url);
                }}
                role="button"
                style={{ cursor: "pointer" }}
                class="flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-accent active:opacity-75"
              >
                <Ico icon={ExternalLink} size={13} class="text-muted-foreground" />
                <Text class="text-[12px] text-foreground">在浏览器打开原文</Text>
              </View>
            </If>
          </View>
        </Popup>
      </If>

      {/* Calm Preview Return & Subscribe Banner when reading a Discover preview item */}
      <If when={Boolean(previewSession())}>
        {() => {
          const subscribedChannel = () => findSubscribedChannelForPreview();
          return (
            <View
              testID="article-preview-banner"
              class="flex-row items-center justify-between gap-3 px-6 py-2 bg-secondary border-b border-border"
            >
              <View class="flex-row items-center gap-2 flex-1 min-w-0">
                <View
                  onPress={() => returnFromPreview()}
                  role="button"
                  style={{ cursor: "pointer" }}
                  class="rounded-md border border-border bg-background px-2.5 py-1 hover:bg-accent active:opacity-75"
                >
                  <Text class="text-[11.5px] font-medium text-foreground">
                    ← 返回探索发现
                  </Text>
                </View>
                <Text class="line-clamp-1 text-[12px] text-muted-foreground">
                  {subscribedChannel()
                    ? `已订阅「${previewSession()?.title ?? ""}」`
                    : `正在预览「${previewSession()?.title ?? ""}」`}
                </Text>
              </View>
              <If
                when={Boolean(subscribedChannel())}
                else={
                  <View
                    onPress={() => void subscribeFromPreview()}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class="flex-row items-center gap-1.5 rounded-lg bg-primary px-3 py-1 hover:opacity-90 active:opacity-75"
                  >
                    <If when={previewSubBusy()}>
                      <SipSpinner size={11} color={activeThemePalette(colorScheme()).btnFg} />
                    </If>
                    <Text class="text-[11.5px] font-medium text-primary-foreground">
                      {previewSubBusy() ? "订阅中…" : "订阅此源"}
                    </Text>
                  </View>
                }
              >
                <View
                  onPress={() => {
                    const ch = subscribedChannel();
                    if (ch) void selectChannel(ch);
                  }}
                  role="button"
                  style={{ cursor: "pointer" }}
                  class="flex-row items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 hover:bg-emerald-500/15 active:opacity-75"
                >
                  <Text class="text-[11.5px] font-medium text-emerald-700 dark:text-emerald-300">
                    ✓ 已订阅 · 进入频道
                  </Text>
                </View>
              </If>
            </View>
          );
        }}
      </If>

      {/* Delicate 1.5px Reading Progress Hairline */}
      <If when={Boolean(activeArticle())}>
        <View class="w-full bg-muted" style={{ height: 1.5 }}>
          <View
            class="h-full"
            style={{
              width: `${Math.round(readProgress() * 100)}%`,
              backgroundColor: SIP_ACCENT.mark,
            }}
          />
        </View>
      </If>

      {/* Quiet dismissible first-touch showcase bar on the default curated stream */}
      <If when={activeChannel().mode === "qiaomu" && !previewSession() && !props.hideSidebarToggle}>
        <FirstTouchQuickBar />
      </If>

      {/* Unified Zero-Jitter Article Read-Aloud Bar */}
      <If when={ttsOpen() && Boolean(activeArticle())}>
        <TtsTransportBar
          onClose={stopTts}
          onLocate={locateSentence}
          showingOriginal={originalDuringSpeech}
          onToggleOriginal={() => {
            if (originalDuringSpeech()) {
              sipTts.setFollow(true);
              locateSentence();
            } else {
              sipTts.markManualScroll();
              originalDuringSpeech.set(true);
            }
          }}
          onRestart={() => startArticleReadAloud({ fromStart: true })}
        />
      </If>

      {/* Keep the formatted article mounted at its original scroll position. */}
      <If when={showSentences()}>
        <List
          testID="article-sentences"
          class="flex-1 bg-background"
          contentClass="px-8 py-8"
          ref={(r: ListRef) => { sentenceList = r; }}
          each={sipTts.items()}
          estimatedItemSize={88}
          keyExtractor={(_, i) => String(i)}
          initialScrollIndex={Math.max(0, Math.min(sipTts.index(), sipTts.items().length - 1))}
          onScrollDragStart={() => sipTts.markManualScroll()}
          onWheel={(e: any) => {
            if (!e?.ctrlKey && isVerticalWheelIntent({ deltaX: e?.deltaX, deltaY: e?.deltaY ?? 1 })) {
              sipTts.markManualScroll();
            }
          }}
        >
          {(item, i) => (
            <View class="items-center py-0.5">
              <View
                testID={"article-sentence-" + i()}
                role="button"
                style={{ maxWidth: sipSettings().maxWidth, cursor: "pointer" }}
                class={sipTts.index() === i()
                  ? "w-full rounded-lg px-4 py-2 bg-sip-dot/12"
                  : "w-full rounded-lg px-4 py-2 hover:bg-accent"}
                onPress={() => {
                  sipTts.playIndex(i());
                  sipTts.setFollow(true);
                }}
              >
                <Text
                  class={sipTts.index() === i() ? SIP_ACCENT.text : "text-foreground"}
                  style={editorialTextStyles().root}
                >{item().text}</Text>
              </View>
            </View>
          )}
        </List>
      </If>
      <Scroll
        style={{ display: showSentences() ? "none" : "flex" }}
        ref={(r) => { articleScrollRef = r; }}
        class={
          companionPrefs().articlePaper === "paper"
            ? "flex-1 bg-[#FBF8F1] dark:bg-[#141311]"
            : companionPrefs().articlePaper === "mist"
              ? "flex-1 bg-muted"
              : "flex-1 bg-background"
        }
        contentClass="px-12 py-10 items-center"
        onScroll={(e) => {
          const maxY = Math.max(1, e.contentSize.height - e.size.height);
          readProgress.set(Math.min(1, Math.max(0, e.offset.y / maxY)));
        }}
      >
          <If
            when={activeArticle()}
            else={
              <If
                when={streamLoading() || articleLoading()}
                else={
                  <If
                    when={Boolean(articleError())}
                    else={
                      <View class="py-24 items-center gap-2.5 max-w-[420px]">
                        <SipPixelFriend kind="read" />
                        <Text
                          class="text-[18px] font-medium text-foreground"
                          style={{ fontFamily: activeFontFamily() }}
                        >
                          选一篇文章开始阅读
                        </Text>
                        <Text class="text-[12px] text-[#706D67] dark:text-[#ADA9A2] text-center">
                          从左侧选择，或按 ⌘ K 快速跳转
                        </Text>
                      </View>
                    }
                  >
                    <View class="py-24 items-center gap-3 max-w-[420px]">
                      <SipPixelFriend kind="read" />
                      <Text class="text-[15px] font-medium text-foreground">
                        正文加载失败
                      </Text>
                      <Text class="text-[12px] text-muted-foreground text-center">
                        {articleError()}
                      </Text>
                      <SipButton
                        label="重试加载"
                        icon={RefreshCw}
                        variant="primary"
                        size="sm"
                        onPress={() => {
                          const artId = selectedArticleId() || lastResetArticleId;
                          if (artId) void openArticle(artId);
                        }}
                      />
                    </View>
                  </If>
                }
              >
                <View class="w-full" style={{ maxWidth: sipSettings().maxWidth }}>
                  <SipArticleSkeleton includeHeader />
                </View>
              </If>
            }
          >
            {(art) => (
              <View class="w-full gap-7" style={{ maxWidth: sipSettings().maxWidth }}>
                {/* Masthead: Social Author Card for social posts vs Editorial Masthead for long-form articles */}
                <If
                  when={isSocialArticle() && Boolean(socialMeta()) && !isHnArticle()}
                  else={
                    <If
                      when={isHnArticle()}
                      else={
                        <View class="gap-3.5 pb-6 border-b border-border">
                          <View class="flex-row flex-wrap items-center gap-2">
                            <Text class="text-[12px] font-semibold tracking-wide text-sip-accent">
                              {art().sourceName}
                            </Text>
                            <Text class="text-[12px] text-[#C8C4BC]">·</Text>
                            <Text class="text-[12px] text-muted-foreground">
                              {formatRelativeTime(art().publishedTs)}
                            </Text>
                            <If when={articleLoading()}>
                              <Text class="text-[12px] text-muted-foreground">正在加载全文…</Text>
                            </If>
                          </View>

                          <Text
                            class={
                              (isNonChineseText(displayTitle())
                                ? activeEnglishFontFamily()
                                : sipSettings().fontFamily) === "PingFang SC"
                                ? "text-[26px] leading-[37px] font-semibold tracking-tight text-foreground"
                                : "text-[28px] leading-[40px] tracking-tight text-foreground"
                            }
                            style={{
                              fontFamily: isNonChineseText(displayTitle())
                                ? activeEnglishFontFamily()
                                : activeFontFamily(),
                            }}
                          >
                            {displayTitle()}
                          </Text>

                          <If
                            when={
                              Boolean(art().title) &&
                              art().title.trim() !== displayTitle().trim()
                            }
                          >
                            <Text class="text-[13.5px] leading-snug text-muted-foreground">
                              {art().title}
                            </Text>
                          </If>
                        </View>
                      }
                    >
                      {(() => {
                        const hm = socialMeta();
                        const hnIdVal =
                          hm?.hn?.hnId ||
                          (art().id.includes(":hn:")
                            ? art().id.slice(art().id.lastIndexOf(":hn:") + 4)
                            : "");
                        const hnCommentsUrl =
                          hm?.hn?.commentsUrl ||
                          (hnIdVal
                            ? `https://news.ycombinator.com/item?id=${hnIdVal}`
                            : art().link);
                        const hnDomain = hm?.hn?.domain || hm?.linkCard?.domain || "";
                        return (
                          <View class="gap-2">
                            <View
                              testID="hn-title-discussion-link"
                              role="button"
                              tooltip={<SipTooltip label="打开 Hacker News 原始讨论" placement="top" />}
                              style={{ cursor: "pointer", alignSelf: "flex-start" }}
                              onPress={() => {
                                if (hnCommentsUrl) void openUrl(hnCommentsUrl);
                              }}
                              class="gap-1 hover:opacity-80 active:opacity-70"
                            >
                              <Text
                                class={
                                  (isNonChineseText(displayTitle())
                                    ? activeEnglishFontFamily()
                                    : sipSettings().fontFamily) === "PingFang SC"
                                    ? "text-[25px] leading-[35px] font-semibold tracking-tight text-foreground"
                                    : "text-[27px] leading-[38px] tracking-tight text-foreground"
                                }
                                style={{
                                  fontFamily: isNonChineseText(displayTitle())
                                    ? activeEnglishFontFamily()
                                    : activeFontFamily(),
                                }}
                              >
                                {displayTitle()}
                              </Text>
                              <If
                                when={
                                  Boolean(art().title) &&
                                  art().title.trim() !== displayTitle().trim()
                                }
                              >
                                <Text class="text-[13px] leading-snug text-muted-foreground">
                                  {art().title}
                                </Text>
                              </If>
                            </View>

                            <View class="flex-row flex-wrap items-center gap-3 pt-0.5">
                              <View class="flex-row items-center gap-1">
                                <Ico icon={ChevronUp} size={13.5} class={SIP_ACCENT.icon} />
                                <Text class="text-[12px] tabular-nums font-medium text-foreground/85">
                                  {`${hm?.likes ?? 0}`}
                                </Text>
                              </View>
                              <View class="flex-row items-center gap-1">
                                <Ico icon={MessageSquare} size={12} class="text-muted-foreground" />
                                <Text class="text-[12px] tabular-nums text-muted-foreground">
                                  {`${hm?.replies ?? 0}`}
                                </Text>
                              </View>
                              <If when={Boolean(hnDomain)}>
                                <View
                                  role="button"
                                  tooltip={<SipTooltip label="在浏览器打开原文链接" placement="top" />}
                                  style={{ cursor: "pointer" }}
                                  onPress={() => {
                                    if (art().link) void openUrl(art().link);
                                  }}
                                  class="flex-row items-center gap-1 hover:opacity-80 active:opacity-70"
                                >
                                  <Ico icon={Link2} size={11.5} class="text-muted-foreground" />
                                  <Text class="text-[12px] text-muted-foreground">{hnDomain}</Text>
                                </View>
                              </If>
                              <Text class="text-[12px] text-muted-foreground">
                                {formatRelativeTime(art().publishedTs)}
                              </Text>
                            </View>
                          </View>
                        );
                      })()}
                    </If>
                  }
                >
                  {(() => {
                    const m = socialMeta()!;
                    const badge = platformBadgeMeta(m.platform);
                    const prep = socialPrepared();
                    const displayHandle = formatDisplaySocialHandle(m.handle, m.author);
                    return (
                      <View
                        testID="article-social-masthead"
                        class="gap-4 pb-5 border-b border-border"
                      >
                        <If when={m.isRepost}>
                          <Text class="text-[11.5px] text-muted-foreground">
                            {m.repostBy ? `↻ ${m.repostBy} 转发` : "↻ 转发动态"}
                          </Text>
                        </If>
                        <View class="flex-row items-center justify-between gap-3">
                          <View class="flex-row items-center gap-3 flex-1 min-w-0">
                            <SocialAvatar
                              avatar={m.avatar}
                              author={m.author}
                              platform={m.platform}
                              size={40}
                              ringBgClass="border-white dark:border-[#111110]"
                            />
                            <View class="flex-1 min-w-0 gap-0.5">
                              <View class="flex-row items-center gap-2">
                                <Text class="line-clamp-1 text-[15px] font-semibold text-foreground">
                                  {m.author}
                                </Text>
                                <View class={`rounded-md px-1.5 py-0.5 ${badge.pillClass}`}>
                                  <Text class={`text-[10.5px] font-medium ${badge.textClass}`}>
                                    {badge.label}
                                  </Text>
                                </View>
                              </View>
                              <If when={displayHandle !== "" || art().publishedTs > 0}>
                                <View class="flex-row items-center gap-1.5">
                                  <If when={displayHandle !== ""}>
                                    <Text class="line-clamp-1 text-[12px] text-muted-foreground">
                                      {displayHandle}
                                    </Text>
                                  </If>
                                  <If when={art().publishedTs > 0}>
                                    <Text class="text-[12px] text-muted-foreground">
                                      {displayHandle ? `· ${formatRelativeTime(art().publishedTs)}` : formatRelativeTime(art().publishedTs)}
                                    </Text>
                                  </If>
                                </View>
                              </If>
                            </View>
                          </View>
                          <If when={Boolean(art().link)}>
                            <View
                              onPress={() => void openUrl(art().link)}
                              role="button"
                              style={{ cursor: "pointer", flexShrink: 0 }}
                              class="flex-row items-center gap-1 rounded-lg border border-border bg-card hover:bg-accent active:opacity-75 px-2.5 py-1.5"
                            >
                              <Ico icon={ExternalLink} size={11.5} class="text-muted-foreground" />
                              <Text class="text-[11.5px] text-muted-foreground">查看原帖</Text>
                            </View>
                          </If>
                        </View>

                        <If when={Boolean(prep?.hasDistinctHeadline && prep.headline)}>
                          <Text
                            class="text-[22px] leading-[32px] font-semibold tracking-tight text-foreground"
                            style={{ fontFamily: activeFontFamily() }}
                          >
                            {prep!.headline}
                          </Text>
                        </If>
                      </View>
                    );
                  })()}
                </If>

                {/* Inline Podcast Audio Bar */}
                <If when={Boolean(art().audioUrl)}>
                  <View class="flex-row items-center justify-between rounded-xl border border-border bg-muted px-4 py-3 gap-3">
                    <View class="flex-row items-center gap-3 flex-1">
                      <View
                        onPress={() => toggleInlineAudio(art().audioUrl!)}
                        role="button"
                        accessibilityLabel={audioActuallyPlaying() ? "暂停音频" : "播放音频"}
                        style={{ cursor: "pointer" }}
                        class="w-8 h-8 rounded-full bg-primary hover:opacity-90 active:opacity-75 items-center justify-center"
                      >
                        <If
                          when={audioLoadingState()}
                          else={
                            <Ico
                              icon={audioActuallyPlaying() ? Pause : Play}
                              size={14}
                              class="text-primary-foreground"
                            />
                          }
                        >
                          <SipSpinner
                            size={14}
                            color={activeThemePalette(colorScheme()).btnFg}
                            trackColor="rgba(128,128,128,0.28)"
                          />
                        </If>
                      </View>
                      <View class="flex-1 gap-0.5">
                        <View class="flex-row items-center gap-1.5">
                          <Ico icon={Headphones} size={12} class="text-muted-foreground" />
                          <Text class="text-[12px] font-medium text-foreground">
                            {audioLoadingState() ? "正在缓冲音频…" : "收听本期音频"}
                          </Text>
                        </View>
                        <Text
                          class="text-[11px] text-muted-foreground"
                          style={{ fontVariant: ["tabular-nums"] }}
                        >
                          {audioDur() > 0
                            ? `${formatDuration(audioTime())} / ${formatDuration(audioDur())}`
                            : "点击直接收听"}
                        </Text>
                      </View>
                    </View>
                    <View
                      onPress={() => void openInMediaBridge(art().link || art().audioUrl!)}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class="flex-row items-center gap-1.5 rounded-lg border border-border bg-background hover:bg-accent active:opacity-75 px-3 py-1.5"
                    >
                      <If
                        when={mediaBridgeBusy()}
                        else={<Ico icon={Subtitles} size={13} class={SIP_ACCENT.icon} />}
                      >
                        <SipSpinner size={12} color={SIP_ACCENT.mark} />
                      </If>
                      <Text class="text-[12px] font-medium text-foreground">
                        {mediaBridgeBusy() ? "打开中…" : "在播客页听并转写"}
                      </Text>
                    </View>
                  </View>
                </If>

                {/* Xiaoyuzhou Episode Link Bridge when RSS entry links to xiaoyuzhoufm.com/episode/ without enclosure */}
                <If
                  when={
                    !art().audioUrl &&
                    art().link.toLowerCase().includes("xiaoyuzhoufm.com/episode/")
                  }
                >
                  <View class="flex-row items-center justify-between rounded-xl border border-border bg-muted px-4 py-3 gap-3">
                    <View class="flex-1 gap-0.5">
                      <Text class="text-[13px] font-medium text-foreground">
                        小宇宙播客单集
                      </Text>
                      <Text class="line-clamp-1 text-[12px] text-muted-foreground">
                        点击可在 Sip 音视频工作台直接播放、转写字幕与精读
                      </Text>
                    </View>
                    <View
                      onPress={() => void openInMediaBridge(art().link)}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class="flex-row items-center gap-1.5 rounded-lg bg-primary hover:opacity-90 active:opacity-75 px-3 py-1.5"
                    >
                      <If when={mediaBridgeBusy()}>
                        <SipSpinner size={12} color={activeThemePalette(colorScheme()).btnFg} />
                      </If>
                      <Text class="text-[12px] font-medium text-primary-foreground">
                        {mediaBridgeBusy() ? "解析中…" : "打开单集播放"}
                      </Text>
                    </View>
                  </View>
                </If>

                {/* Inline Video Bridge (Podcast/YouTube only; Social posts use inline SocialVideoPlayer) */}
                <If when={Boolean(art().videoUrl) && !isSocialArticle() && art().origin !== "x_bookmark"}>
                  <View class="flex-row items-center justify-between rounded-xl border border-border bg-muted px-4 py-3 gap-3">
                    <View class="flex-1 gap-0.5">
                      <Text class="text-[13px] font-medium text-foreground">
                        本期包含关联视频
                      </Text>
                      <Text class="line-clamp-1 text-[12px] text-muted-foreground">
                        {art().videoUrl}
                      </Text>
                    </View>
                    <View
                      onPress={() => void openInMediaBridge(art().videoUrl!)}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class="flex-row items-center gap-1.5 rounded-lg bg-primary hover:opacity-90 active:opacity-75 px-3 py-1.5"
                    >
                      <If
                        when={mediaBridgeBusy()}
                        else={<Ico icon={Subtitles} size={13} class="text-primary-foreground" />}
                      >
                        <SipSpinner size={12} color={activeThemePalette(colorScheme()).btnFg} />
                      </If>
                      <Text class="text-[12px] font-medium text-primary-foreground">
                        {mediaBridgeBusy() ? "解析中…" : "在视频页观看并转写"}
                      </Text>
                    </View>
                  </View>
                </If>

                {/* Visual-first Gallery when platform displayHint is visual (e.g. Xiaohongshu) */}
                <If
                  when={(() => {
                    const m = socialMeta();
                    return (
                      isSocialArticle() &&
                      Boolean(m) &&
                      platformBadgeMeta(m!.platform).displayHint === "visual" &&
                      sipSettings().showImages &&
                      m!.images.length > 0
                    );
                  })()}
                >
                  {(() => {
                    const m = socialMeta()!;
                    return (
                      <AdaptiveMediaGrid
                        images={m.images}
                        maxCount={9}
                        maxSingleHeight={500}
                        testID="social-image-item"
                        onOpen={(idx) => openImageLightbox(m.images, idx, { originUrl: art().link })}
                      />
                    );
                  })()}
                </If>

                {/* Dedicated Dual-Core HN Reader (原文正文 默认 | 讨论速读 | 评论区) */}
                <If
                  when={isHnArticle() && Boolean(socialMeta())}
                  else={
                    <>
                {/* Native TextView / Bilingual Line-by-Line Body with persistent colored highlights */}
                <If
                  when={
                    articleLoading() &&
                    !art().rewriteBody &&
                    !art().translationMd &&
                    visibleArticleTextLength(art().contentHtml) < 120
                  }
                  else={
                    <If
                      when={
                        isForeignBody() &&
                        bilingualMode() !== "orig" &&
                        articleVersion() === "original" &&
                        art().origin !== "obsidian"
                      }
                      else={
                        <TextView
                          document={highlightedDoc()}
                          selectable
                          links="open"
                          contextMenu={articleContextMenu()}
                          onSelectionChange={handleSelectionChange}
                          onContextMenuSelect={handleTextContextMenu}
                          onImagePress={({ image }) =>
                            openDocumentImageLightbox(
                              preparedArticleDoc()?.images ?? [],
                              image.src,
                              activeArticle()?.link
                            )
                          }
                          styles={editorialTextStyles()}
                          class="text-foreground"
                        />
                      }
                    >
                      <If when={Boolean(bilingualError()) && !bilingualBusy()}>
                        <View
                          testID="bilingual-error-banner"
                          class="flex-row items-center justify-between gap-3 rounded-xl border border-border bg-muted/65 px-3.5 py-2.5 mb-3"
                        >
                          <Text class="text-[12px] text-muted-foreground flex-1">
                            {bilingualError()!}
                          </Text>
                          <View class="flex-row items-center gap-1.5" style={{ flexShrink: 0 }}>
                            <SipButton
                              size="xs"
                              variant="primary"
                              icon={RefreshCw}
                              label="重试"
                              testID="bilingual-error-retry-btn"
                              onPress={() => runBilingualTranslation("retry")}
                            />
                            <SipButton
                              size="xs"
                              variant="secondary"
                              label="AI 设置"
                              onPress={() => openSettingsPage("ai")}
                            />
                            <SipButton
                              size="xs"
                              variant="ghost"
                              label="仅看原文"
                              onPress={() => bilingualMode.set("orig")}
                            />
                          </View>
                        </View>
                      </If>
                      <BilingualArticleBody
                        rawHtml={rawOriginalHtml}
                        baseUrl={() => art().link}
                        translations={bilingualMap}
                        mode={bilingualMode}
                        order={() => sipSettings().bilingualOrder ?? "orig-first"}
                        style={() => sipSettings().bilingualStyle ?? "subtle"}
                        busy={bilingualBusy}
                        difficultWords={scannedWords}
                        fontFamily={activeFontFamily}
                        fontSize={() => sipSettings().fontSize}
                        lineHeight={() => sipSettings().lineHeight}
                        highlights={articleHighlights}
                        textStyles={editorialTextStyles}
                        contextMenu={articleContextMenu}
                        onSelectionChange={handleSelectionChange}
                        onContextMenuSelect={handleTextContextMenu}
                      />
                    </If>
                  }
                >
                  <SipArticleSkeleton />
                </If>

                {/* Auto-Fulltext Hydration Progress & Manual Recovery Strip (RSS / Briefing / Qiaomu) */}
                <If
                  when={
                    articleVersion() === "original" &&
                    fulltextLoadingArticleId() === art().id
                  }
                >
                  <View
                    testID="article-fulltext-loading-banner"
                    class="flex-row items-center gap-2.5 rounded-xl border border-border bg-muted/60 px-4 py-2.5"
                  >
                    <SipSpinner size={13} color={SIP_ACCENT.mark} />
                    <Text class="text-[12.5px] text-muted-foreground">
                      正在从原网页提取完整正文…
                    </Text>
                  </View>
                </If>
                <If
                  when={
                    articleVersion() === "original" &&
                    fulltextLoadingArticleId() !== art().id &&
                    isWebArticleEligibleForFulltext(art()) &&
                    (needsFulltextEnrichment(art()) || Boolean(fulltextErrorById()[art().id]))
                  }
                >
                  <View
                    testID="article-fulltext-banner"
                    class="flex-row items-center justify-between gap-3 rounded-xl border border-border bg-muted/60 px-4 py-3"
                  >
                    <Text class="text-[12.5px] text-muted-foreground flex-1">
                      {fulltextErrorById()[art().id] ||
                        "当前订阅源仅提供了封面图或简短摘要，可尝试提取原网页完整正文。"}
                    </Text>
                    <View class="flex-row items-center gap-1.5" style={{ flexShrink: 0 }}>
                      <SipButton
                        size="xs"
                        variant="primary"
                        icon={RefreshCw}
                        label={fulltextErrorById()[art().id] ? "重试提取" : "抓取原文全文"}
                        testID="article-fetch-fulltext-btn"
                        onPress={() => void hydrateArticleFulltext(art(), { force: true })}
                      />
                      <SipButton
                        size="xs"
                        variant="secondary"
                        icon={ExternalLink}
                        label="打开原文"
                        onPress={() => void openUrl(art().link)}
                      />
                    </View>
                  </View>
                </If>

                {/* Weibo Truncated Longtext Expand Card (when auto-hydration failed or needs login) */}
                <If
                  when={
                    isSocialArticle() &&
                    socialMeta()?.platform === "weibo" &&
                    Boolean(socialMeta()?.truncated) &&
                    articleVersion() === "original"
                  }
                >
                  <View
                    testID="weibo-truncated-banner"
                    class="rounded-xl border border-border bg-muted/60 px-4 py-3 gap-2"
                  >
                    <View class="flex-row items-center justify-between gap-3">
                      <Text class="text-[12.5px] text-muted-foreground flex-1">
                        该条微博为长文，当前仅展示前段摘要
                      </Text>
                      <View class="flex-row items-center gap-2" style={{ flexShrink: 0 }}>
                        <View
                          testID="weibo-expand-fulltext-btn"
                          onPress={() => void handleHydrateWeibo()}
                          role="button"
                          style={{
                            cursor: hydratingWeibo() ? "default" : "pointer",
                            opacity: hydratingWeibo() ? 0.72 : 1,
                          }}
                          class="flex-row items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 hover:opacity-90 active:opacity-75"
                        >
                          <If
                            when={hydratingWeibo()}
                            else={
                              <Ico
                                icon={RefreshCw}
                                size={12}
                                class="text-primary-foreground"
                              />
                            }
                          >
                            <SipSpinner
                              size={12}
                              color={activeThemePalette(colorScheme()).btnFg}
                            />
                          </If>
                          <Text class="text-[12px] font-medium text-primary-foreground">
                            {hydratingWeibo() ? "正在加载全文…" : "展开完整微博"}
                          </Text>
                        </View>
                        <If when={Boolean(art().link)}>
                          <View
                            onPress={() => void openUrl(art().link)}
                            role="button"
                            style={{ cursor: "pointer" }}
                            class="flex-row items-center gap-1 rounded-lg border border-border bg-card hover:bg-accent active:opacity-75 px-2.5 py-1.5"
                          >
                            <Ico icon={ExternalLink} size={11.5} class="text-muted-foreground" />
                            <Text class="text-[12px] text-muted-foreground">查看原帖</Text>
                          </View>
                        </If>
                      </View>
                    </View>
                    <If when={Boolean(weiboHydrateError())}>
                      <Text class="text-[11.5px] text-destructive">
                        {weiboHydrateError()!}
                      </Text>
                    </If>
                  </View>
                </If>

                {/* Social Media Video, Gallery, Link Cards & Collapsible Quoted Post (Zero left vertical bars!) */}
                <If when={isSocialArticle() && Boolean(socialMeta())}>
                  {(() => {
                    const m = socialMeta()!;
                    const q = m.quoted;
                    const resolvedVideo =
                      m.video ??
                      (art().videoUrl
                        ? { url: art().videoUrl!, poster: m.images[0] || art().image || null }
                        : null);
                    const allLinks =
                      m.links && m.links.length > 0
                        ? m.links
                        : m.linkCard
                          ? [m.linkCard]
                          : [];
                    const qLong = Boolean(q && (q.text.length > 120 || q.images.length > 0 || Boolean(q.video)));
                    const qExpanded = expandedQuoteId() === art().id;
                    const qZh = q?.text ? quotedZhMap()[q.text.trim()] : undefined;
                    return (
                      <View class="gap-4">
                        {/* Native Inline Video / GIF Player */}
                        <If when={Boolean(resolvedVideo)}>
                          <SocialVideoPlayer video={resolvedVideo!} originUrl={art().link} />
                        </If>

                        {/* Image Gallery with Click-to-Zoom Lightbox (non-visual platforms) */}
                        <If
                          when={
                            sipSettings().showImages &&
                            m.images.length > 0 &&
                            platformBadgeMeta(m.platform).displayHint !== "visual"
                          }
                        >
                          <AdaptiveMediaGrid
                            images={m.images}
                            maxCount={9}
                            maxSingleHeight={480}
                            testID="social-image-item"
                            onOpen={(idx) => openImageLightbox(m.images, idx, { originUrl: art().link })}
                          />
                        </If>

                        {/* External Link Cards with Inline Full-Text Reader */}
                        <Each of={allLinks}>
                          {(lc) => {
                            const isExpanded = () => expandedLinkUrl() === lc().url;
                            const isFetching = () => fetchingLinkUrl() === lc().url;
                            const toggleFulltext = async () => {
                              if (isExpanded()) {
                                expandedLinkUrl.set(null);
                                expandedLinkHtml.set("");
                                return;
                              }
                              if (isFetching() || fetchingLinkUrl()) return;
                              const targetId = art().id;
                              fetchingLinkUrl.set(lc().url);
                              try {
                                const res = await sipApi.fetchArticleFulltext(lc().url);
                                if (activeArticle()?.id !== targetId) return;
                                const html = res?.contentHtml?.trim() || "<p>未能提取外链正文，请点击「原链接」查看。</p>";
                                expandedLinkUrl.set(lc().url);
                                expandedLinkHtml.set(html);
                              } catch (err) {
                                if (activeArticle()?.id === targetId) {
                                  notify(`抓取外链正文失败：${String(err)}`, "error");
                                }
                              } finally {
                                if (fetchingLinkUrl() === lc().url) {
                                  fetchingLinkUrl.set(null);
                                }
                              }
                            };
                            return (
                              <View
                                class="rounded-2xl border border-border bg-secondary p-3.5 gap-3"
                                onContextMenu={(ev) => {
                                  const targetUrl = lc().url;
                                  if (!targetUrl) return;
                                  void Menu.popup(
                                    [
                                      { label: "抓取", onSelect: () => void clipExternalLinkToFolder(targetUrl) },
                                      { label: "打开链接", onSelect: () => void openUrl(targetUrl) },
                                      { label: "复制链接", onSelect: () => { void Clipboard.write({ text: targetUrl }); notify("已复制链接"); } },
                                    ],
                                    ev.pagePosition,
                                  );
                                }}
                              >
                                <View class="flex-row items-center gap-3.5">
                                  <If when={Boolean(lc().thumb)}>
                                    <Image
                                      src={lc().thumb!}
                                      class="rounded-xl object-cover bg-muted"
                                      style={{ width: 64, height: 64, flexShrink: 0 }}
                                    />
                                  </If>
                                  <View class="flex-1 min-w-0 gap-1">
                                    <View class="flex-row items-center gap-1.5">
                                      <Ico icon={Link2} size={11} class="text-muted-foreground" />
                                      <Text class="text-[11px] text-muted-foreground">{lc().domain || "外链"}</Text>
                                    </View>
                                    <Text class="line-clamp-2 text-[14px] font-medium text-foreground">
                                      {lc().title || lc().url}
                                    </Text>
                                    <If when={Boolean(lc().description)}>
                                      <Text class="line-clamp-2 text-[12px] text-muted-foreground">
                                        {lc().description}
                                      </Text>
                                    </If>
                                  </View>
                                  <View class="flex-col items-end gap-1.5" style={{ flexShrink: 0 }}>
                                    <View
                                      testID="social-link-reader-btn"
                                      onPress={() => void toggleFulltext()}
                                      role="button"
                                      style={{ cursor: "pointer" }}
                                      class="flex-row items-center gap-1 rounded-lg border border-border bg-card hover:bg-accent active:opacity-75 px-2.5 py-1"
                                    >
                                      <If when={isFetching()} else={<Ico icon={Languages} size={11} class={SIP_ACCENT.icon} />}>
                                        <SipSpinner size={11} color={SIP_ACCENT.mark} />
                                      </If>
                                      <Text class="text-[11px] font-medium text-foreground">
                                        {isFetching() ? "抓取中…" : isExpanded() ? "收起全文" : "抓全文阅读"}
                                      </Text>
                                    </View>
                                    <View
                                      onPress={() => void openUrl(lc().url)}
                                      role="button"
                                      style={{ cursor: "pointer" }}
                                      class="flex-row items-center gap-1 rounded-lg px-2 py-0.5 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] active:opacity-75"
                                    >
                                      <Text class="text-[11px] text-muted-foreground">原链接</Text>
                                      <Ico icon={ExternalLink} size={10} class="text-muted-foreground" />
                                    </View>
                                  </View>
                                </View>
                                <If when={isExpanded() && expandedLinkHtml() !== ""}>
                                  {(() => {
                                    const preparedLink = prepareDocumentImages(
                                      TextView.parseHtml(expandedLinkHtml()),
                                      { baseUrl: lc().url }
                                    );
                                    return (
                                      <View
                                        testID="social-link-fulltext"
                                        class="pt-3 border-t border-border"
                                      >
                                        <TextView
                                          document={preparedLink.doc}
                                          selectable
                                          links="open"
                                          contextMenu={articleContextMenu()}
                                          onContextMenuSelect={handleTextContextMenu}
                                          onImagePress={({ image }) =>
                                            openDocumentImageLightbox(
                                              preparedLink.images,
                                              image.src,
                                              lc().url
                                            )
                                          }
                                          styles={editorialTextStyles()}
                                          class="text-foreground"
                                        />
                                      </View>
                                    );
                                  })()}
                                </If>
                              </View>
                            );
                          }}
                        </Each>

                        {/* Collapsible Quoted Post Attachment (Zero left vertical accent bar!) */}
                        <If when={Boolean(q)}>
                          <View
                            testID="social-quote-card"
                            class="rounded-xl border border-border bg-sidebar p-4 gap-2.5"
                          >
                            <View class="flex-row items-center justify-between gap-2">
                              <View class="flex-row items-center gap-1.5 flex-1 min-w-0 overflow-hidden">
                                <View class="rounded bg-muted px-1.5 py-0.5" style={{ flexShrink: 0 }}>
                                  <Text class="text-[10.5px] font-medium text-muted-foreground">
                                    引用原帖
                                  </Text>
                                </View>
                                <Text class="line-clamp-1 text-[12.5px] font-semibold text-foreground">
                                  {q!.author}
                                </Text>
                                <If when={Boolean(q!.handle)}>
                                  <Text class="line-clamp-1 text-[11.5px] text-muted-foreground flex-1 min-w-0">
                                    {q!.handle}
                                  </Text>
                                </If>
                              </View>
                              <View class="flex-row items-center gap-1.5" style={{ flexShrink: 0 }}>
                                <If when={m.platform === "weibo" && Boolean(q!.truncated)}>
                                  <View
                                    testID="weibo-expand-quote-btn"
                                    onPress={() => void handleHydrateWeibo()}
                                    role="button"
                                    style={{
                                      cursor: hydratingWeibo() ? "default" : "pointer",
                                      opacity: hydratingWeibo() ? 0.72 : 1,
                                    }}
                                    class="flex-row items-center gap-1 rounded-md bg-background border border-border px-2 py-0.5 hover:bg-accent active:opacity-75"
                                  >
                                    <If when={hydratingWeibo()}>
                                      <SipSpinner size={10} color={SIP_ACCENT.mark} />
                                    </If>
                                    <Text class="text-[11px] font-medium text-sip-accent">
                                      {hydratingWeibo() ? "加载中…" : "展开完整引用"}
                                    </Text>
                                  </View>
                                </If>
                                <If when={qLong}>
                                  <View
                                    testID="social-quote-toggle"
                                    onPress={() =>
                                      expandedQuoteId.set(qExpanded ? null : art().id)
                                    }
                                    role="button"
                                    style={{ cursor: "pointer" }}
                                    class="rounded-md bg-background border border-border px-2 py-0.5 hover:bg-accent active:opacity-75"
                                  >
                                    <Text class="text-[11px] font-medium text-sip-accent">
                                      {qExpanded ? "收起引用" : `展开（${q!.text.length}字）`}
                                    </Text>
                                  </View>
                                </If>
                                <If when={Boolean(q!.url)}>
                                  <View
                                    onPress={() => void openUrl(q!.url!)}
                                    role="button"
                                    style={{ cursor: "pointer" }}
                                    class="flex-row items-center gap-0.5 rounded-md px-1.5 py-0.5 hover:bg-accent active:opacity-75"
                                  >
                                    <Text class="text-[11px] text-muted-foreground">原帖</Text>
                                    <Ico icon={ExternalLink} size={10} class="text-muted-foreground" />
                                  </View>
                                </If>
                              </View>
                            </View>

                            <If when={Boolean(q!.text)}>
                              <Text
                                class={
                                  qLong && !qExpanded
                                    ? "line-clamp-3 text-[13.5px] leading-[21px] text-muted-foreground"
                                    : "text-[13.5px] leading-[22px] text-foreground/85"
                                }
                              >
                                {q!.text}
                              </Text>
                            </If>

                            <If when={Boolean(qZh) && bilingualMode() !== "orig"}>
                              <View class="pt-2 border-t border-border/60 gap-0.5">
                                <Text class="text-[10.5px] font-medium text-sip-accent">
                                  引用译文
                                </Text>
                                <Text class="text-[13px] leading-[21px] text-[#3C3934] dark:text-[#D5D0C6]">
                                  {qZh}
                                </Text>
                              </View>
                            </If>

                            <If when={(!qLong || qExpanded) && Boolean(q!.video)}>
                              <SocialVideoPlayer video={q!.video!} compact originUrl={q!.url || art().link} />
                            </If>

                            <If when={(!qLong || qExpanded) && q!.images.length > 0}>
                              <View class="pt-1">
                                <AdaptiveMediaGrid
                                  images={q!.images}
                                  maxCount={4}
                                  maxSingleHeight={240}
                                  compact
                                  onOpen={(idx) =>
                                    openImageLightbox(q!.images, idx, {
                                      originUrl: q!.url || art().link,
                                    })
                                  }
                                />
                              </View>
                            </If>
                          </View>
                        </If>
                      </View>
                    );
                  })()}
                </If>
                    </>
                  }
                >
                  <HnReaderPane
                    article={art}
                    meta={() => socialMeta()!}
                    displayTitle={displayTitle}
                    rawOriginalHtml={rawOriginalHtml}
                    isForeignBody={isForeignBody}
                    bilingualMode={bilingualMode}
                    bilingualMap={bilingualMap}
                    bilingualBusy={bilingualBusy}
                    activeFontFamily={activeFontFamily}
                    articleHighlights={articleHighlights}
                    highlightedDoc={highlightedDoc}
                    editorialTextStyles={editorialTextStyles}
                    articleContextMenu={articleContextMenu}
                    onSelectionChange={handleSelectionChange}
                    onContextMenuSelect={handleTextContextMenu}
                    onImagePress={({ image }) =>
                      openDocumentImageLightbox(
                        preparedArticleDoc()?.images ?? [],
                        image.src,
                        art().link
                      )
                    }
                  />
                </If>

                {/* Fallback Media Gallery / Video for unhydrated legacy X Bookmarks */}
                <If
                  when={
                    art().origin === "x_bookmark" &&
                    !socialMeta() &&
                    (Boolean(art().videoUrl) ||
                      (sipSettings().showImages && xBookmarkFallbackImages().length > 0))
                  }
                >
                  <View class="gap-4">
                    <If when={Boolean(art().videoUrl)}>
                      <SocialVideoPlayer
                        video={{
                          url: art().videoUrl!,
                          poster: xBookmarkFallbackImages()[0] || art().image || null,
                        }}
                        originUrl={art().link}
                      />
                    </If>
                    <If when={sipSettings().showImages && xBookmarkFallbackImages().length > 0}>
                      <AdaptiveMediaGrid
                        images={xBookmarkFallbackImages()}
                        maxCount={9}
                        maxSingleHeight={500}
                        testID="x-bookmark-image-item"
                        onOpen={(idx) =>
                          openImageLightbox(xBookmarkFallbackImages(), idx, {
                            originUrl: art().link,
                          })
                        }
                      />
                    </If>
                  </View>
                </If>

                {/* Primary End-of-Article Active Recall ("记忆闪电") */}
                <AmbientRecallEndSection
                  connections={ambientConnections}
                  refining={ambientRefining}
                  engine={ambientEngine}
                  aiReady={ambientAiReady}
                  onOpenSource={openAmbientSource}
                  onCompareWithAi={compareAmbientWithAi}
                  onDismiss={dismissAmbientItem}
                  onRefresh={refreshAmbientConnections}
                  onCopied={() => notify("已带出处复制")}
                />

                {/* Readwise-Style End-of-Article Flow Bar */}
                <View class="mt-8 pt-6 border-t border-border flex-row items-center justify-between gap-3 pb-10">
                  <View class="gap-0.5">
                    <Text class="text-[12.5px] font-medium text-[#4B4843] dark:text-[#B8B4AD]">
                      已读完
                    </Text>
                    <Text class="text-[11px] text-muted-foreground">
                      E 归档 · S 收藏 · R 朗读
                    </Text>
                  </View>
                  <View class="flex-row items-center gap-2">
                    <View
                      onPress={() => void toggleArticleBookmark(art())}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class="flex-row items-center gap-1.5 rounded-xl border border-border bg-card hover:bg-accent active:opacity-75 px-3.5 py-2"
                    >
                      <Ico
                        icon={Bookmark}
                        size={13}
                        class={art().isBookmarked ? SIP_ACCENT.text : "text-muted-foreground"}
                      />
                      <Text class="text-[12px] text-foreground">
                        {art().isBookmarked ? "已收藏" : "收藏"}
                      </Text>
                    </View>
                    <If
                      when={!isFromWalk()}
                      else={
                        <View
                          onPress={() => void selectChannel({ mode: "walk", label: "随机漫步" })}
                          role="button"
                          style={{ cursor: "pointer" }}
                          class="flex-row items-center gap-1.5 rounded-xl bg-primary hover:opacity-90 active:opacity-75 px-4 py-2"
                        >
                          <Text class="text-[12px] font-medium text-primary-foreground">
                            返回随机漫步
                          </Text>
                        </View>
                      }
                    >
                      <View
                        onPress={() => void archiveAndAdvance()}
                        role="button"
                        style={{ cursor: "pointer" }}
                        class="flex-row items-center gap-1.5 rounded-xl bg-primary hover:opacity-90 active:opacity-75 px-4 py-2"
                      >
                        <Ico icon={Archive} size={13} class="text-primary-foreground" />
                        <Text class="text-[12px] font-medium text-primary-foreground">
                          {hasNextStreamArticle() ? "归档并读下一篇" : "归档本文"}
                        </Text>
                      </View>
                    </If>
                  </View>
                </View>
              </View>
            )}
          </If>
        </Scroll>

        <If when={selectedText().length > 0 && Boolean(activeArticle())}>
          <Overlay anchor={selectionAnchor()} placement="top" align="center" offset={8} margin={12}
            onPressOutside={dismissSelection} onCancel={dismissSelection}>
            <View onMouseEnter={()=>{pillHovered=true;cancelDismissTimer();}} onMouseLeave={()=>{pillHovered=false;}}>
              <SelectionBar prefix="article" passage={passage} close={dismissSelection} ask={askSelectedText}
                read={()=>{const t=selectedText();dismissSelection();if(t)startArticleReadAloud({selectionText:t});}}
                noteOpen={selectionNoteOpen} hold={v=>{savingSelection.set(v);if(!v)selectionNoteOpen.set(false);}}
                afterNote={()=>{inspectorVisible.set(true);inspectorTab.set("notes");}}
                canLookup={/[a-zA-Z]/.test(selectedText())}/>
            </View>
          </Overlay>
        </If>
      </View>

      {/* RIGHT COLUMN: Full-Height Independent 3-Tab Inspector (AI 对话 | 卡片 | 笔记) with its OWN Aa & Collapse */}
      <If when={inspectorVisible() && Boolean(activeArticle())}>
        <Splitter
          testID="splitter-inspector"
          value={() => Math.max(INSPECTOR_MIN_WIDTH, inspectorWidth())}
          min={INSPECTOR_MIN_WIDTH}
          max={520}
          defaultValue={INSPECTOR_DEFAULT_WIDTH}
          edge="left"
          onChange={(w) => inspectorWidth.set(Math.max(INSPECTOR_MIN_WIDTH, w))}
          onCommit={(w) => void updateSipTypography({ inspectorWidth: Math.max(INSPECTOR_MIN_WIDTH, w) })}
        />
        <View
          class="bg-muted flex-col relative overflow-hidden"
          style={{ width: Math.max(INSPECTOR_MIN_WIDTH, inspectorWidth()), flexShrink: 0 }}
        >
          <View
            desktop={{ windowDrag: true }}
            class="flex-row items-center justify-between gap-2 px-3 border-b border-border"
            style={{ height: SIP_LAYOUT.TOP_BAR_H }}
          >
            <View class="flex-row items-center gap-1 flex-1 min-w-0 overflow-hidden">
              <InspectorTabBtn id="ai" label="AI 对话" icon={Feather} />
              <InspectorTabBtn id="cards" label="卡片" icon={Layers} />
              <InspectorTabBtn id="notes" label="笔记" icon={Highlighter} badge={articleNoteCount} />
            </View>
            <View class="flex-row items-center gap-0.5" style={{ flexShrink: 0 }}>
              <View ref={inspectorAaOpenAnchor.ref}
                onPress={() => inspectorAaOpen.update((v) => !v)}
                role="button"
                tooltip={<SipTooltip label="伴读栏排版设置" disabled={inspectorAaOpen} />}
                style={{ cursor: "pointer" }}
                class={
                  inspectorAaOpen()
                    ? "rounded-md bg-card border border-border px-2 py-1"
                    : "rounded-md border border-transparent px-2 py-1 hover:bg-accent active:opacity-75"
                }
              >
                <Text class="text-[12px] font-semibold text-muted-foreground">Aa</Text>
              </View>
              <View
                onPress={() => {
                  inspectorAaOpen.set(false);
                  inspectorVisible.set(false);
                }}
                role="button"
                tooltip={<SipTooltip label="收起 AI 助手" />}
                style={{ cursor: "pointer" }}
                class="p-1.5 rounded-md hover:bg-accent active:opacity-75"
              >
                <Ico icon={PanelRightClose} size={15} class="text-muted-foreground" />
              </View>
            </View>
          </View>

          {/* Independent Inspector Typography Popover (Native Popover Vibrancy) */}
          <If when={inspectorAaOpen()}>
            <Popup anchor={inspectorAaOpenAnchor} close={()=>inspectorAaOpen.set(false)}>
              <View
                class="rounded-xl border border-border bg-card p-3.5 gap-3 shadow-lg"
                style={{ width: 282 }}
              >
                <View class="flex-row items-center justify-between pb-1 border-b border-border">
                  <View class="flex-row items-center gap-1.5">
                    <Text class="text-[11.5px] font-semibold text-foreground">
                      伴读栏排版
                    </Text>
                    <Text class="text-[10px] text-muted-foreground">独立于正文</Text>
                  </View>
                  <View
                    onPress={() => void resetTypographyScope("chat")}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class="rounded-md px-1.5 py-0.5 hover:bg-accent active:opacity-75"
                  >
                    <Text class="text-[10.5px] text-sip-accent">恢复默认</Text>
                  </View>
                </View>
                <FontChipStrip
                  title="问答字体"
                  modalTitle="AI 问答字体"
                  compact={true}
                  value={() => companionPrefs().chatFont}
                  onChange={(chatFont) => void updateCompanionPrefs({ chatFont })}
                  onBeforeOpenModal={() => inspectorAaOpen.set(false)}
                />
                <View class="flex-row items-center justify-between">
                  <Text class="text-[11px] font-medium text-muted-foreground">字号</Text>
                  <View class="flex-row items-center gap-2">
                    <View
                      onPress={() =>
                        void updateCompanionPrefs({
                          chatFontSize: Math.max(12, companionPrefs().chatFontSize - 1),
                        })
                      }
                      role="button"
                      style={{ cursor: "pointer" }}
                      class="rounded-md border border-border hover:bg-accent px-2.5 py-0.5"
                    >
                      <Text class="text-[12px] text-foreground">A-</Text>
                    </View>
                    <Text class="text-[12px] font-mono text-foreground">
                      {companionPrefs().chatFontSize}px
                    </Text>
                    <View
                      onPress={() =>
                        void updateCompanionPrefs({
                          chatFontSize: Math.min(20, companionPrefs().chatFontSize + 1),
                        })
                      }
                      role="button"
                      style={{ cursor: "pointer" }}
                      class="rounded-md border border-border hover:bg-accent px-2.5 py-0.5"
                    >
                      <Text class="text-[12px] text-foreground">A+</Text>
                    </View>
                  </View>
                </View>
                <View class="flex-row items-center justify-between">
                  <Text class="text-[11px] font-medium text-muted-foreground">行高</Text>
                  <View class="flex-row items-center gap-0.5 rounded-lg bg-muted p-0.5">
                    <Each
                      of={[
                        { v: 1.48, label: "紧凑" },
                        { v: 1.68, label: "舒适" },
                        { v: 1.92, label: "舒展" },
                      ]}
                    >
                      {(opt) => (
                        <View
                          onPress={() => void updateCompanionPrefs({ chatLineHeight: opt().v })}
                          role="button"
                          style={{ cursor: "pointer" }}
                          class={
                            Math.abs(companionPrefs().chatLineHeight - opt().v) < 0.08
                              ? "rounded-md bg-background px-2.5 py-0.5"
                              : "rounded-md px-2.5 py-0.5"
                          }
                        >
                          <Text class="text-[11px] text-foreground">
                            {opt().label}
                          </Text>
                        </View>
                      )}
                    </Each>
                  </View>
                </View>
                <View class="flex-row items-center justify-between">
                  <Text class="text-[11px] font-medium text-muted-foreground">段距</Text>
                  <View class="flex-row items-center gap-0.5 rounded-lg bg-muted p-0.5">
                    <Each
                      of={[
                        { v: 0.5, label: "紧凑" },
                        { v: 0.8, label: "适中" },
                        { v: 1.2, label: "宽裕" },
                      ]}
                    >
                      {(opt) => (
                        <View
                          onPress={() => void updateCompanionPrefs({ chatParaSpacing: opt().v })}
                          role="button"
                          style={{ cursor: "pointer" }}
                          class={
                            Math.abs(companionPrefs().chatParaSpacing - opt().v) < 0.1
                              ? "rounded-md bg-background px-2.5 py-0.5"
                              : "rounded-md px-2.5 py-0.5"
                          }
                        >
                          <Text class="text-[11px] text-foreground">
                            {opt().label}
                          </Text>
                        </View>
                      )}
                    </Each>
                  </View>
                </View>
                <View class="flex-row items-center justify-between">
                  <Text class="text-[11px] font-medium text-muted-foreground">字距</Text>
                  <View class="flex-row items-center gap-0.5 rounded-lg bg-muted p-0.5">
                    <Each
                      of={[
                        { v: 0, label: "标准" },
                        { v: 0.35, label: "微松" },
                        { v: 0.8, label: "舒展" },
                      ]}
                    >
                      {(opt) => (
                        <View
                          onPress={() => void updateCompanionPrefs({ chatLetterSpacing: opt().v })}
                          role="button"
                          style={{ cursor: "pointer" }}
                          class={
                            Math.abs(companionPrefs().chatLetterSpacing - opt().v) < 0.15
                              ? "rounded-md bg-background px-2.5 py-0.5"
                              : "rounded-md px-2.5 py-0.5"
                          }
                        >
                          <Text class="text-[11px] text-foreground">
                            {opt().label}
                          </Text>
                        </View>
                      )}
                    </Each>
                  </View>
                </View>
              </View>
            </Popup>
          </If>

            {/* Tab 1: AI 对话 (SubCast-style empty intro + real-time streaming replies) */}
            <If when={inspectorTab() === "ai"}>
              <View class="flex-1 flex-col overflow-hidden">
                <AiQuestionNavRail
                  items={() =>
                    articleChat()
                      .map((t, i) => ({ index: i, role: t.role, label: t.content }))
                      .filter((t) => t.role === "user")
                      .map(({ index, label }) => ({ index, label }))
                  }
                  activeIndex={() => jumpedArticleTurnIdx()}
                  onJump={(turnIdx) => {
                    articleChatScroll.pauseForJump();
                    jumpedArticleTurnIdx.set(turnIdx);
                    articleTurnRefs.get(turnIdx)?.reveal({ vertical: "start", animated: true });
                    if (articleJumpTimer) clearTimeout(articleJumpTimer);
                    articleJumpTimer = setTimeout(() => jumpedArticleTurnIdx.set(null), 1600);
                  }}
                />
                <Scroll
                  class="flex-1"
                  contentClass="p-3.5 gap-3"
                  onScroll={articleChatScroll.onScroll}
                  onScrollDragStart={articleChatScroll.onScrollDragStart}
                >
                  <If
                    when={
                      articleChat().length > 0 ||
                      Boolean(
                        articleChatStream() &&
                          articleChatStream()?.articleId === activeArticle()?.id
                      )
                    }
                    else={
                      <If
                        when={hasAiReady()}
                        else={
                          <View class="rounded-2xl border border-border bg-card p-4 gap-3 items-start my-2">
                            <View class="gap-1">
                              <Text class="text-[13.5px] font-semibold text-foreground">
                                连接 AI 模型开始提问
                              </Text>
                              <Text class="text-[12px] text-muted-foreground leading-[19px]">
                                免费双语翻译、Edge 神经朗读与离线查词已开箱可用。连接 DeepSeek / Gemini / OpenAI 或本机 Coding Agent 后，即可就文章内容实时深聊。
                              </Text>
                            </View>
                            <View class="flex-row items-center gap-2 flex-wrap">
                              <SipButton
                                label="去配置 AI 模型"
                                size="sm"
                                variant="primary"
                                onPress={() => openSettingsPage("ai")}
                              />
                              <SipButton
                                label="先看精读示范"
                                size="sm"
                                variant="secondary"
                                onPress={() =>
                                  void import("../store/firstTouch").then((m) =>
                                    m.openShowcasePodcast("zhangxiaojun")
                                  )
                                }
                              />
                            </View>
                          </View>
                        }
                      >
                        <AiChatEmptyIntro
                          kind="article"
                          disabled={() => Boolean(isThisArticleChatBusy() || articleVideoGen.busy())}
                          onSelect={(prompt) => void submitAiQuestion(prompt)}
                          onGenerateVideo={() => articleVideoGen.popoverOpen.set(true)}
                        />
                      </If>
                    }
                  >
                    <Each of={articleChat()}>
                      {(turn, idx) => (
                        <View
                          ref={(r) => {
                            if (r) articleTurnRefs.set(idx(), r);
                            else articleTurnRefs.delete(idx());
                          }}
                          class={
                            turn().role === "user"
                              ? "self-stretch"
                              : "self-stretch px-1 py-1.5 gap-1.5"
                          }
                        >
                          <If
                            when={turn().role === "user"}
                            else={
                              <View class="gap-1.5">
                                <AiArtifactMessage
                                  markdown={() => turn().content}
                                  onEditVideo={runArticleVideoGen}
                                  onRedrawImage={handleRedrawArticleImage}
                                  onImageToVideo={handleArticleImageToVideo}
                                  onImagePress={({ image }) =>
                                    openMarkdownImageLightbox(
                                      turn().content,
                                      image.src,
                                      activeArticle()?.link
                                    )
                                  }
                                  styles={{
                                    root: {
                                      fontSize: companionPrefs().chatFontSize,
                                      lineHeight: Math.round(
                                        companionPrefs().chatFontSize *
                                          companionPrefs().chatLineHeight
                                      ),
                                      fontFamily: resolveFontFamily(companionPrefs().chatFont),
                                      letterSpacing: companionPrefs().chatLetterSpacing,
                                    },
                                    paragraph: {
                                      marginBottom: Math.round(
                                        companionPrefs().chatFontSize *
                                          companionPrefs().chatParaSpacing
                                      ),
                                    },
                                  }}
                                  class="text-foreground"
                                />
                                <If
                                  when={
                                    turn().content.includes("尚未就绪") ||
                                    (turn().content.includes("抱歉，请求失败") &&
                                      /尚未就绪|API|密钥|Key|模型|Agent|401|403|quota|额度|provider/i.test(
                                        turn().content
                                      ))
                                  }
                                >
                                  <View class="flex-row items-center gap-2 pt-1">
                                    <SipButton
                                      label="去配置 AI 模型"
                                      size="xs"
                                      variant="primary"
                                      onPress={() => openSettingsPage("ai")}
                                    />
                                  </View>
                                </If>
                                <AiSourceStack
                                  sources={() => extractAnswerSources(turn().content)}
                                />
                                <AiAnswerActionBar
                                  modelLabel={() => turn().model || "AI"}
                                  content={() => turn().content}
                                  drawing={() => aiDrawingTurnIdx() === idx()}
                                  imageRatio={() => articleImageGen.ratio()}
                                  onDrawDiagram={(overrideRatio) =>
                                    void runArticleImageGen(
                                      buildDiagramPromptFromAnswer(turn().content, displayTitle()),
                                      overrideRatio
                                        ? `按 ${overrideRatio} 将上面的回答画成知识图解`
                                        : "将上面的回答画成知识图解",
                                      idx(),
                                      overrideRatio
                                    )
                                  }
                                  videoGenerating={() => articleVideoGen.busy()}
                                  suggestVideo={() => shouldSuggestVideoForAnswer(turn().content)}
                                  onGenerateVideo={() => articleVideoGen.popoverOpen.set(true)}
                                />
                              </View>
                            }
                          >
                            <AiUserMessageBubble
                              content={() => turn().content}
                              jumped={() => jumpedArticleTurnIdx() === idx()}
                              fontSize={() => companionPrefs().chatFontSize}
                              lineHeight={() =>
                                Math.round(
                                  companionPrefs().chatFontSize * companionPrefs().chatLineHeight
                                )
                              }
                            />
                          </If>
                        </View>
                      )}
                    </Each>
                  </If>

                  {/* Live Streaming Assistant Reply */}
                  <If when={isThisArticleChatBusy()}>
                    <If
                      when={Boolean(
                        articleChatStream() &&
                          articleChatStream()?.articleId === activeArticle()?.id &&
                          (articleChatStream()?.text ?? "").length > 0
                      )}
                      else={
                        <AiThinkingPill
                          label={() => "AI 正在结合全文思考…"}
                          steps={() => ["读取当前文章上下文", "流式生成精读回答"]}
                        />
                      }
                    >
                      <View class="self-stretch px-1 py-1.5 gap-1.5">
                        <AiArtifactMessage
                          markdown={() => articleChatStream()?.text ?? ""}
                          streaming={() => true}
                          streamingCaret={<AiStreamCaret />}
                          selectable
                          onImagePress={({ image }) =>
                            openMarkdownImageLightbox(
                              articleChatStream()?.text ?? "",
                              image.src,
                              activeArticle()?.link
                            )
                          }
                          styles={{
                            root: {
                              fontSize: companionPrefs().chatFontSize,
                              lineHeight: Math.round(
                                companionPrefs().chatFontSize * companionPrefs().chatLineHeight
                              ),
                              fontFamily: resolveFontFamily(companionPrefs().chatFont),
                              letterSpacing: companionPrefs().chatLetterSpacing,
                            },
                            paragraph: {
                              marginBottom: Math.round(
                                companionPrefs().chatFontSize * companionPrefs().chatParaSpacing
                              ),
                            },
                          }}
                          class="text-foreground"
                        />
                      </View>
                    </If>
                  </If>

                  <If when={articleImageGen.busy()}>
                    <ImageGenProgressBar
                      message={() => articleImageGen.stageMessage()}
                      aspectRatio={() => articleImageGen.currentJob()?.aspectRatio ?? articleImageGen.ratio()}
                    />
                  </If>

                  <If when={Boolean(articleImageGen.failedJob())}>
                    <ImageGenErrorCard
                      message={() => articleImageGen.failedJob()?.error ?? "生图失败"}
                      onRetry={() => void articleImageGen.retry()}
                      onDismiss={() => articleImageGen.dismissError()}
                    />
                  </If>

                  <If when={articleVideoGen.busy()}>
                    <VideoGenProgressBar
                      message={() => articleVideoGen.stageMessage()}
                      progress={articleVideoGen.progress}
                      previewPath={articleVideoGen.previewPath}
                      onCancel={() => void articleVideoGen.cancel()}
                    />
                  </If>

                  <If when={Boolean(articleVideoGen.failedJob())}>
                    <VideoGenErrorCard
                      message={() => articleVideoGen.failedJob()?.error ?? "视频生成失败"}
                      onRetry={() => void articleVideoGen.retry()}
                      onDismiss={() => articleVideoGen.dismissError()}
                    />
                  </If>

                  <If when={!isThisArticleChatBusy() && articleChat().length > 0}>
                    <AiFollowUpChips
                      suggestions={() => ["用通俗例子再讲一遍", "列出 3 个反方观点", "/视频 把本文核心洞见做成讲解短视频"]}
                      onPick={(p) => void submitAiQuestion(p)}
                    />
                  </If>
                  <View ref={articleChatScroll.bottomRef} style={{ height: 1 }} />
                </Scroll>

                <VideoGenSetupDialog
                  open={() => articleVideoGen.popoverOpen()}
                  onClose={() => articleVideoGen.popoverOpen.set(false)}
                  contentTitle={() => displayTitle()}
                  contentKindLabel={() => "文章"}
                  sourceLabel={() => activeArticle()?.contentHtml ? "当前正文" : "摘要或改写稿"}
                  suggestedQuery={() => extractPublicTopicHint(displayTitle())}
                  initialTopicPrompt={() => aiQuestion()}
                  options={() => articleVideoGen.options()}
                  onChange={(patch, o) => articleVideoGen.updateOptions(patch, o)}
                  liveJob={() => articleVideoGen.currentJob()}
                  onCancelJob={() => void articleVideoGen.cancel()}
                  busy={() => articleVideoGen.busy()}
                  onGenerate={({ action, topicPrompt }) => {
                    const defaultPrompt = `请直接基于《${displayTitle()}》这篇文章的原文核心内容，制作一条通俗、有洞见的知识讲解短视频（聚焦原文主旨、关键论据与启发，不要只复述简短对话回复）。`;
                    const finalPrompt = topicPrompt
                      ? `请基于《${displayTitle()}》的原文制作讲解短视频。额外要求：${topicPrompt}`
                      : defaultPrompt;
                    const label = topicPrompt ? `/视频 ${topicPrompt}` : "根据原文生成讲解视频";
                    void runArticleVideoGen(finalPrompt, label, action);
                    if (aiQuestion().trim()) aiQuestion.set("");
                    if (aiChatMode() === "video") aiChatMode.set("ask");
                  }}
                />

                {/* Unified ChatGPT / Qiaomu-agent Style Composer */}
                <AiUnifiedComposer
                  scope="article"
                  value={() => aiQuestion()}
                  onChange={(v) => aiQuestion.set(v)}
                  onSubmit={() => void submitAiQuestion()}
                  placeholder={() => "就这篇文章提问，或让 AI 画图解…"}
                  busy={() => isThisArticleChatBusy()}
                  mode={() => aiChatMode()}
                  onModeChange={(m) => { aiChatMode.set(m); if (m !== "video") articleVideoGen.popoverOpen.set(false); }}
                  ratio={() => articleImageGen.ratio()}
                  onRatioChange={(r) => articleImageGen.setRatio(r)}
                  imageStyle={() => articleImageGen.style()}
                  onImageStyleChange={(s) => articleImageGen.setStyle(s)}
                  onToggleVideoConfig={() => articleVideoGen.popoverOpen.update((v) => !v)}
                  videoConfigOpen={() => articleVideoGen.popoverOpen()}
                  quickPrompts={() => ARTICLE_PROMPTS}
                  onPickPrompt={(p) => void submitAiQuestion(p)}
                  hasTurns={() => articleChat().length > 0}
                  onClear={() => void clearActiveArticleChat()}
                />
              </View>
            </If>

            {/* Tab 2: 文章金句图文卡片 (inline Joka Xiaohongshu PPT with article photos + Lightbox) */}
            <If when={inspectorTab() === "cards"}>
              <MediaCardDeckPanel
                articleId={() => activeArticle()?.id ?? ""}
                article={() => activeArticle()}
                sourceKind="article"
              />
            </If>

            {/* Tab 3: 笔记 (Readwise Reader / Matter-style 3-state Document Note + Lazy Tag Picker + Inline Highlight Marginalia + Ambient Recall) */}
            <If when={inspectorTab() === "notes"}>
              {(() => {
                const panelFs = () => companionPrefs().chatFontSize;
                const panelFont = () => resolveFontFamily(companionPrefs().chatFont);
                const panelLh = () => Math.round(panelFs() * 1.58);
                const metaFs = () => Math.max(11, panelFs() - 2);
                return (
                  <Scroll class="flex-1" contentClass="p-3.5 gap-3">
                    {/* Calm 3-State Document Note + Lazy Tag Picker */}
                    <If when={activeArticle()}>
                      {(art) => {
                        const savedNote = () => (art().docNote ?? "").trim();
                        const isEmptyIdle = () => !docNoteEditing() && !savedNote();
                        const isDoneView = () => !docNoteEditing() && Boolean(savedNote());
                        const suggestedTags = computed(() =>
                          suggestArticleTags(art(), allLabels(), 3)
                        );
                        const filteredTags = computed(() =>
                          filterExistingTags(allLabels(), art().labels ?? [], tagQuery(), 16)
                        );
                        const exactTagExists = computed(() =>
                          hasExactTagMatch(allLabels(), art().labels ?? [], tagQuery())
                        );
                        const savedReceipt = () => {
                          const ts = docNoteSavedAt();
                          if (!ts) return "已记入知识本";
                          return `已记入知识本 · ${Date.now() - ts < 60_000 ? "刚刚" : formatRelativeTime(ts)}`;
                        };

                        const tagsRow = () => (
                          <View class="flex-row flex-wrap items-center gap-1.5">
                            <Each of={art().labels ?? []}>
                              {(lb) => (
                                <View class="flex-row items-center gap-1 rounded-md bg-secondary/80 px-2 py-0.5">
                                  <Text class="text-muted-foreground" style={{ fontSize: metaFs() }}>
                                    #{lb()}
                                  </Text>
                                  <View
                                    onPress={() =>
                                      void toggleArticleTag(art().id, art().labels ?? [], lb())
                                    }
                                    role="button"
                                    accessibilityLabel={`移除标签 ${lb()}`}
                                    style={{ cursor: "pointer" }}
                                    class="hover:opacity-70 active:opacity-50"
                                  >
                                    <Ico icon={X} size={10} class="text-muted-foreground" />
                                  </View>
                                </View>
                              )}
                            </Each>
                            <View
                              ref={tagPickerAnchor.ref}
                              testID="doc-note-tag-picker-btn"
                              onPress={() => {
                                tagQuery.set("");
                                tagPickerOpen.update((v) => !v);
                              }}
                              role="button"
                              style={{ cursor: "pointer" }}
                              class="flex-row items-center gap-1 rounded-md border border-border/75 bg-background px-2 py-0.5 hover:bg-accent active:opacity-75"
                            >
                              <Ico icon={Tag} size={10.5} class="text-muted-foreground" />
                              <Text class="text-muted-foreground" style={{ fontSize: metaFs() }}>
                                + 标签
                              </Text>
                            </View>
                          </View>
                        );

                        return (
                          <View class="gap-2">
                            {/* State 1: Empty & Idle — single quiet prompt row */}
                            <If when={isEmptyIdle()}>
                              <View
                                testID="doc-note-empty-trigger"
                                class="rounded-xl border border-border bg-card px-3.5 py-2.5 gap-2"
                              >
                                <View class="flex-row items-center justify-between gap-2">
                                  <View
                                    onPress={() => {
                                      docNoteDraft.set("");
                                      docNoteAutoState.set("idle");
                                      docNoteEditing.set(true);
                                    }}
                                    role="button"
                                    style={{ cursor: "pointer" }}
                                    class="flex-1 flex-row items-center gap-2 py-0.5 hover:opacity-80 active:opacity-65"
                                  >
                                    <Ico icon={PenLine} size={13} class="text-muted-foreground" />
                                    <Text
                                      class="text-muted-foreground"
                                      style={{ fontSize: Math.max(12.5, panelFs() - 1) }}
                                    >
                                      写下本篇笔记或读后感…
                                    </Text>
                                  </View>
                                  <If when={Boolean(art().localPath)}>
                                    <View
                                      onPress={() =>
                                        void openUrl(
                                          `obsidian://open?path=${encodeURIComponent(art().localPath!)}`
                                        )
                                      }
                                      role="button"
                                      style={{ cursor: "pointer" }}
                                      class="flex-row items-center gap-1 rounded-md bg-secondary px-2 py-0.5 hover:bg-muted active:opacity-75"
                                    >
                                      <Ico icon={FolderSync} size={10.5} class={SIP_ACCENT.icon} />
                                      <Text class="text-[10.5px] font-medium text-muted-foreground">
                                        Obsidian
                                      </Text>
                                    </View>
                                  </If>
                                </View>
                                {tagsRow()}
                              </View>
                            </If>

                            {/* State 2: Editing — auto-saving draft + explicit 完成 */}
                            <If when={docNoteEditing()}>
                              <View class="rounded-xl border border-sip-dot/60 bg-card p-3 gap-2.5">
                                <View class="rounded-lg bg-background px-2.5 py-2">
                                  <Input
                                    testID="doc-note-editor-input"
                                    value={docNoteDraft()}
                                    multiline
                                    autoFocus
                                    placeholder="写下笔记，支持 Markdown…"
                                    onChange={(e) => {
                                      docNoteDraft.set(e.value);
                                      scheduleDocNoteAutoSave(art().id, e.value);
                                    }}
                                    style={{
                                      minHeight: 88,
                                      fontSize: panelFs(),
                                      lineHeight: panelLh(),
                                      fontFamily: panelFont(),
                                    }}
                                    class="text-foreground"
                                  />
                                </View>
                                {tagsRow()}
                                <View class="flex-row items-center justify-between gap-2 pt-1 border-t border-border/60">
                                  <Text
                                    class="text-muted-foreground"
                                    style={{ fontSize: metaFs() }}
                                  >
                                    {docNoteAutoState() === "saving"
                                      ? "自动保存中…"
                                      : docNoteAutoState() === "saved"
                                        ? "已自动保存草稿"
                                        : "支持 Markdown"}
                                  </Text>
                                  <View class="flex-row items-center gap-1.5">
                                    <View
                                      onPress={() => {
                                        clearDocNoteTimer();
                                        docNoteDirtyArticleId = null;
                                        docNoteDraft.set(art().docNote ?? "");
                                        docNoteAutoState.set("idle");
                                        docNoteEditing.set(false);
                                      }}
                                      role="button"
                                      style={{ cursor: "pointer" }}
                                      class="rounded-md px-2.5 py-1 hover:bg-accent active:opacity-75"
                                    >
                                      <Text class="text-muted-foreground" style={{ fontSize: metaFs() }}>
                                        取消
                                      </Text>
                                    </View>
                                    <SipButton
                                      testID="doc-note-done-btn"
                                      label="完成"
                                      loadingLabel="保存中…"
                                      loading={() => savingDocNote()}
                                      variant="primary"
                                      size="xs"
                                      onPress={async () => {
                                        clearDocNoteTimer();
                                        docNoteDirtyArticleId = null;
                                        const trimmed = docNoteDraft().trim();
                                        savingDocNote.set(true);
                                        try {
                                          await saveArticleMeta(art().id, { docNote: trimmed });
                                          docNoteDraft.set(trimmed);
                                          docNoteAutoState.set("idle");
                                          docNoteEditing.set(false);
                                          if (trimmed) {
                                            docNoteSavedAt.set(Date.now());
                                            notify("已记入知识本");
                                          }
                                        } finally {
                                          savingDocNote.set(false);
                                        }
                                      }}
                                    />
                                  </View>
                                </View>
                              </View>
                            </If>

                            {/* State 3: Done / View — calm Markdown card + proximity receipt + destination link */}
                            <If when={isDoneView()}>
                              <View
                                testID="doc-note-card"
                                class="rounded-xl border border-border bg-card p-3.5 gap-2.5"
                              >
                                <View class="flex-row items-center justify-between gap-2">
                                  <View class="flex-row items-center gap-1.5">
                                    <Ico icon={Check} size={12.5} class={SIP_ACCENT.text} />
                                    <Text
                                      class={`font-medium ${SIP_ACCENT.text}`}
                                      style={{ fontSize: metaFs() }}
                                    >
                                      {savedReceipt()}
                                    </Text>
                                  </View>
                                  <If when={Boolean(art().localPath)}>
                                    <View
                                      onPress={() =>
                                        void openUrl(
                                          `obsidian://open?path=${encodeURIComponent(art().localPath!)}`
                                        )
                                      }
                                      role="button"
                                      style={{ cursor: "pointer" }}
                                      class="flex-row items-center gap-1 rounded-md bg-secondary px-2 py-0.5 hover:bg-muted active:opacity-75"
                                    >
                                      <Ico icon={FolderSync} size={10.5} class={SIP_ACCENT.icon} />
                                      <Text class="text-[10.5px] font-medium text-muted-foreground">
                                        Obsidian
                                      </Text>
                                    </View>
                                  </If>
                                </View>

                                <TextView
                                  markdown={savedNote()}
                                  selectable
                                  styles={{
                                    root: {
                                      fontSize: panelFs(),
                                      lineHeight: panelLh(),
                                      fontFamily: panelFont(),
                                    },
                                    paragraph: {
                                      marginBottom: Math.max(4, Math.round(panelFs() * 0.45)),
                                    },
                                  }}
                                  class="text-foreground"
                                />

                                {tagsRow()}

                                <View class="flex-row items-center justify-between gap-1.5 pt-2 border-t border-border/60">
                                  <View class="flex-row items-center gap-1">
                                    <View
                                      onPress={() => {
                                        docNoteDraft.set(savedNote());
                                        docNoteAutoState.set("idle");
                                        docNoteEditing.set(true);
                                      }}
                                      role="button"
                                      style={{ cursor: "pointer" }}
                                      class="flex-row items-center gap-1 rounded-md px-2 py-1 hover:bg-accent active:opacity-75"
                                    >
                                      <Ico icon={PenLine} size={11} class="text-muted-foreground" />
                                      <Text class="text-foreground" style={{ fontSize: metaFs() }}>
                                        编辑
                                      </Text>
                                    </View>
                                    <View
                                      testID="doc-note-open-knowledge-btn"
                                      onPress={() =>
                                        void openHighlightFromCommand(`docnote:${art().id}`)
                                      }
                                      role="button"
                                      style={{ cursor: "pointer" }}
                                      class="flex-row items-center gap-1 rounded-md px-2 py-1 hover:bg-accent active:opacity-75"
                                    >
                                      <Ico icon={BookMarked} size={11} class={SIP_ACCENT.text} />
                                      <Text class={SIP_ACCENT.text} style={{ fontSize: metaFs() }}>
                                        在知识本查看
                                      </Text>
                                    </View>
                                  </View>
                                  <View
                                    onPress={() => {
                                      void Clipboard.write({ text: savedNote() });
                                      notify("已复制笔记");
                                    }}
                                    role="button"
                                    accessibilityLabel="复制整篇笔记"
                                    tooltip={<SipTooltip label="复制 Markdown 笔记" />}
                                    style={{ cursor: "pointer" }}
                                    class="p-1.5 rounded-md hover:bg-accent active:opacity-75"
                                  >
                                    <Ico icon={Copy} size={12} class="text-muted-foreground" />
                                  </View>
                                </View>
                              </View>
                            </If>

                            {/* Lazy-User Tag Picker Popup (Picker-First) */}
                            <If when={tagPickerOpen()}>
                              <Popup
                                anchor={tagPickerAnchor}
                                close={() => tagPickerOpen.set(false)}
                              >
                                <View
                                  testID="tag-picker-popup"
                                  class="rounded-xl border border-border bg-card p-3 gap-2.5 shadow-lg"
                                  style={{ width: 264 }}
                                >
                                  <View class="rounded-lg border border-border bg-background px-2.5 py-1.5">
                                    <Input
                                      value={tagQuery()}
                                      autoFocus
                                      placeholder="搜索已有标签或回车新建…"
                                      onChange={(e) => tagQuery.set(e.value)}
                                      onSubmit={async () => {
                                        const clean = tagQuery().trim().replace(/^#/, "");
                                        if (!clean) return;
                                        tagQuery.set("");
                                        await toggleArticleTag(
                                          art().id,
                                          art().labels ?? [],
                                          clean
                                        );
                                      }}
                                      class="text-[12px] text-foreground"
                                    />
                                  </View>

                                  <If when={!tagQuery().trim() && suggestedTags().length > 0}>
                                    <View class="gap-1.5">
                                      <Text class="text-[10.5px] font-medium text-muted-foreground">
                                        推荐标签
                                      </Text>
                                      <View class="flex-row flex-wrap gap-1.5">
                                        <Each of={suggestedTags()}>
                                          {(tg) => (
                                            <View
                                              onPress={() =>
                                                void toggleArticleTag(
                                                  art().id,
                                                  art().labels ?? [],
                                                  tg()
                                                )
                                              }
                                              role="button"
                                              style={{ cursor: "pointer" }}
                                              class="flex-row items-center gap-1 rounded-md bg-sip-dot/12 px-2 py-1 hover:bg-sip-dot/20 active:opacity-75"
                                            >
                                              <Ico icon={Plus} size={10} class={SIP_ACCENT.text} />
                                              <Text class={`text-[11.5px] font-medium ${SIP_ACCENT.text}`}>
                                                {tg()}
                                              </Text>
                                            </View>
                                          )}
                                        </Each>
                                      </View>
                                    </View>
                                  </If>

                                  <If when={filteredTags().length > 0}>
                                    <View class="gap-1.5">
                                      <Text class="text-[10.5px] font-medium text-muted-foreground">
                                        {tagQuery().trim() ? "匹配标签" : "常用已有标签"}
                                      </Text>
                                      <View class="flex-row flex-wrap gap-1.5">
                                        <Each of={filteredTags()}>
                                          {(tg) => {
                                            const active = () =>
                                              (art().labels ?? []).some(
                                                (x) => x.toLowerCase() === tg().toLowerCase()
                                              );
                                            return (
                                              <View
                                                onPress={() =>
                                                  void toggleArticleTag(
                                                    art().id,
                                                    art().labels ?? [],
                                                    tg()
                                                  )
                                                }
                                                role="button"
                                                style={{ cursor: "pointer" }}
                                                class={
                                                  active()
                                                    ? "flex-row items-center gap-1 rounded-md bg-foreground/10 px-2 py-1 active:opacity-75"
                                                    : "flex-row items-center gap-1 rounded-md bg-secondary px-2 py-1 hover:bg-muted active:opacity-75"
                                                }
                                              >
                                                <Text class="text-[11.5px] text-foreground">
                                                  #{tg()}
                                                </Text>
                                                <If when={active()}>
                                                  <Ico
                                                    icon={Check}
                                                    size={10}
                                                    class={SIP_ACCENT.text}
                                                  />
                                                </If>
                                              </View>
                                            );
                                          }}
                                        </Each>
                                      </View>
                                    </View>
                                  </If>

                                  <If when={Boolean(tagQuery().trim()) && !exactTagExists()}>
                                    <View
                                      onPress={async () => {
                                        const clean = tagQuery().trim().replace(/^#/, "");
                                        if (!clean) return;
                                        tagQuery.set("");
                                        await toggleArticleTag(
                                          art().id,
                                          art().labels ?? [],
                                          clean
                                        );
                                      }}
                                      role="button"
                                      style={{ cursor: "pointer" }}
                                      class="flex-row items-center gap-1.5 rounded-lg bg-secondary px-2.5 py-1.5 hover:bg-muted active:opacity-75"
                                    >
                                      <Ico icon={Plus} size={11.5} class={SIP_ACCENT.text} />
                                      <Text class="text-[12px] text-foreground">
                                        新建标签「{tagQuery().trim().replace(/^#/, "")}」
                                      </Text>
                                    </View>
                                  </If>

                                  <If
                                    when={
                                      !tagQuery().trim() &&
                                      suggestedTags().length === 0 &&
                                      filteredTags().length === 0
                                    }
                                  >
                                    <Text class="text-[11.5px] text-muted-foreground">
                                      输入关键词回车即可创建第一个标签
                                    </Text>
                                  </If>
                                </View>
                              </Popup>
                            </If>
                          </View>
                        );
                      }}
                    </If>

                    <If
                      when={articleHighlights().length > 0}
                      else={
                        <Text
                          class="text-muted-foreground"
                          style={{
                            fontSize: Math.max(12, panelFs() - 1),
                            lineHeight: Math.round(Math.max(12, panelFs() - 1) * 1.55),
                          }}
                        >
                          在左侧正文划选任意句子，点击色点即可原地高亮并自动同步到这里。
                        </Text>
                      }
                    >
                      <Each of={articleHighlights()}>
                        {(h) => {
                          const col = () => parseHighlightColor(h().color, h().note || "");
                          const cleanNote = () => stripHighlightColorTag(h().note || "");
                          const isEditing = () => editingHighlightId() === h().id;
                          return (
                            <View class="rounded-xl border border-border bg-card p-3.5 gap-2.5">
                              <View class={`rounded-lg px-3 py-2 ${col().cardClass}`}>
                                <Text
                                  class="text-foreground"
                                  style={{
                                    fontSize: panelFs(),
                                    lineHeight: panelLh(),
                                    fontFamily: panelFont(),
                                  }}
                                >
                                  {h().quoteOrig}
                                </Text>
                              </View>
                              <If when={orphanedHighlightIds().has(h().id)}>
                                <View class="self-start rounded-full bg-muted px-2 py-0.5">
                                  <Text class="text-[10.5px] text-muted-foreground">
                                    原文已变动 · 保留摘录
                                  </Text>
                                </View>
                              </If>

                              {/* Readwise / Matter inline marginalia editor */}
                              <If
                                when={isEditing()}
                                else={
                                  <If when={cleanNote() !== ""}>
                                    <View
                                      onPress={() => {
                                        editingHighlightDraft.set(cleanNote());
                                        editingHighlightId.set(h().id);
                                      }}
                                      role="button"
                                      style={{ cursor: "pointer" }}
                                      class="rounded-lg bg-secondary/75 px-3 py-2 hover:bg-secondary active:opacity-80"
                                    >
                                      <Text
                                        class="text-foreground/90"
                                        style={{
                                          fontSize: Math.max(12, panelFs() - 1),
                                          lineHeight: Math.round(Math.max(12, panelFs() - 1) * 1.52),
                                        }}
                                      >
                                        {cleanNote()}
                                      </Text>
                                    </View>
                                  </If>
                                }
                              >
                                <View class="rounded-lg border border-sip-dot/50 bg-background px-2.5 py-2 gap-2">
                                  <Input
                                    value={editingHighlightDraft()}
                                    multiline
                                    autoFocus
                                    placeholder="写下你对这句话的想法…"
                                    onChange={(e) => editingHighlightDraft.set(e.value)}
                                    style={{
                                      minHeight: 48,
                                      fontSize: Math.max(12, panelFs() - 1),
                                      lineHeight: Math.round(Math.max(12, panelFs() - 1) * 1.52),
                                    }}
                                    class="text-foreground"
                                  />
                                  <View class="flex-row items-center justify-end gap-1.5">
                                    <View
                                      onPress={() => editingHighlightId.set(null)}
                                      role="button"
                                      style={{ cursor: "pointer" }}
                                      class="rounded-md px-2 py-0.5 hover:bg-accent active:opacity-75"
                                    >
                                      <Text class="text-muted-foreground" style={{ fontSize: metaFs() }}>
                                        取消
                                      </Text>
                                    </View>
                                    <SipButton
                                      label="完成"
                                      loadingLabel="保存中…"
                                      loading={() => savingHighlightNoteId() === h().id}
                                      variant="primary"
                                      size="xs"
                                      onPress={async () => {
                                        savingHighlightNoteId.set(h().id);
                                        try {
                                          const ok = await updateHighlightNoteById(
                                            h().id,
                                            editingHighlightDraft()
                                          );
                                          if (ok) editingHighlightId.set(null);
                                        } finally {
                                          savingHighlightNoteId.set(null);
                                        }
                                      }}
                                    />
                                  </View>
                                </View>
                              </If>

                              <View class="flex-row items-center justify-between pt-0.5">
                                <View class="flex-row items-center gap-1.5">
                                  <View
                                    style={{
                                      width: 8,
                                      height: 8,
                                      borderRadius: 4,
                                      backgroundColor: col().dot,
                                    }}
                                  />
                                  <Text class="text-muted-foreground" style={{ fontSize: metaFs() }}>
                                    {col().label}
                                  </Text>
                                </View>
                                <View class="flex-row items-center gap-1">
                                  <If when={!isEditing()}>
                                    <View
                                      onPress={() => {
                                        editingHighlightDraft.set(cleanNote());
                                        editingHighlightId.set(h().id);
                                      }}
                                      role="button"
                                      style={{ cursor: "pointer" }}
                                      class="flex-row items-center gap-1 rounded px-2 py-0.5 hover:bg-accent active:opacity-75"
                                    >
                                      <Ico icon={PenLine} size={11} class="text-muted-foreground" />
                                      <Text class="text-muted-foreground" style={{ fontSize: metaFs() }}>
                                        {cleanNote() ? "改想法" : "写想法"}
                                      </Text>
                                    </View>
                                  </If>
                                  <View
                                    onPress={() =>
                                      openPosterForQuote({
                                        quoteOrig: h().quoteOrig,
                                        quoteZh: h().quoteZh,
                                        showTitle: h().sourceAuthor,
                                        episodeTitle: h().sourceTitle,
                                        timeLabel: h().timeLabel,
                                        shareUrl: h().sourceUrl,
                                      })
                                    }
                                    role="button"
                                    style={{ cursor: "pointer" }}
                                    class="flex-row items-center gap-1 rounded px-2 py-0.5 hover:bg-accent active:opacity-75"
                                  >
                                    <Ico icon={ImageIcon} size={11} class={SIP_ACCENT.text} />
                                    <Text class="text-sip-accent" style={{ fontSize: metaFs() }}>
                                      做海报
                                    </Text>
                                  </View>
                                  <View
                                    onPress={() => void deleteHighlightById(h().id)}
                                    role="button"
                                    style={{ cursor: "pointer" }}
                                    class="p-1 rounded hover:bg-[#FEE2E2] dark:hover:bg-[#3B1818] active:opacity-75"
                                  >
                                    <Ico icon={Trash2} size={11.5} class="text-muted-foreground" />
                                  </View>
                                </View>
                              </View>
                            </View>
                          );
                        }}
                      </Each>
                    </If>

                    {/* Ambient Connections: Active Recall ("记忆闪电") */}
                    <AmbientRecallSection
                      connections={ambientConnections}
                      refining={ambientRefining}
                      engine={ambientEngine}
                      aiReady={ambientAiReady}
                      onOpenSource={openAmbientSource}
                      onCompareWithAi={compareAmbientWithAi}
                      onDismiss={dismissAmbientItem}
                      onRefresh={refreshAmbientConnections}
                      onCopied={() => notify("已带出处复制")}
                      fontSize={panelFs}
                      fontFamily={panelFont}
                    />

                    <If
                      when={noteComposerOpen()}
                      else={
                        <View
                          onPress={() => noteComposerOpen.set(true)}
                          role="button"
                          style={{ cursor: "pointer" }}
                          class="flex-row items-center justify-center gap-1.5 rounded-xl border border-dashed border-[#D5D1C7] dark:border-[#33312C] py-2.5 hover:bg-muted/60 active:bg-muted"
                        >
                          <Ico icon={Plus} size={13} class="text-muted-foreground" />
                          <Text class="text-muted-foreground" style={{ fontSize: Math.max(12, panelFs() - 1) }}>
                            记录新摘录
                          </Text>
                        </View>
                      }
                    >
                      <View class="rounded-xl border border-border bg-card p-3 gap-2">
                        <View class="rounded-lg border border-border bg-background px-2.5 py-1.5">
                          <Input
                            value={quoteInput()}
                            multiline
                            autoFocus
                            placeholder="粘贴你划选的关键段落…"
                            onChange={(e) => quoteInput.set(e.value)}
                            style={{ height: 68, fontSize: panelFs() }}
                            class="text-foreground"
                          />
                        </View>
                        <View class="rounded-lg border border-border bg-background px-2.5 py-1.5">
                          <Input
                            value={noteInput()}
                            placeholder="写一句思考批注（可选）…"
                            onChange={(e) => noteInput.set(e.value)}
                            style={{ fontSize: Math.max(12, panelFs() - 1) }}
                            class="text-foreground"
                          />
                        </View>
                        <View class="flex-row justify-end gap-2">
                          <View
                            onPress={() => noteComposerOpen.set(false)}
                            role="button"
                            style={{ cursor: "pointer" }}
                            class="rounded-md px-2.5 py-1 hover:bg-accent"
                          >
                            <Text class="text-[11px] text-muted-foreground">取消</Text>
                          </View>
                          <View
                            onPress={() => void handleSaveArticleHighlight()}
                            role="button"
                            style={{ cursor: savingManualHighlight() ? "not-allowed" : "pointer" }}
                            class={
                              savingManualHighlight()
                                ? "flex-row items-center gap-1 rounded-md bg-primary/70 px-3 py-1"
                                : "flex-row items-center gap-1 rounded-md bg-primary px-3 py-1 hover:opacity-90 active:opacity-75"
                            }
                          >
                            <If when={savingManualHighlight()}>
                              <SipSpinner size={10} color="#FFFFFF" trackColor="rgba(255,255,255,0.3)" />
                            </If>
                            <Text class="text-[11px] font-medium text-primary-foreground">
                              {savingManualHighlight() ? "保存中…" : "存入知识本"}
                            </Text>
                          </View>
                        </View>
                      </View>
                    </If>
                  </Scroll>
                );
              })()}
            </If>
          </View>
        </If>

    </View>
  );
}
