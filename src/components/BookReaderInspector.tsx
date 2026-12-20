/**
 * [INPUT]: videoSource 提供原文。useChatVideoGen 隔离单次联网与视频编辑。SIP_ACCENT 提供品牌橙。depends on nsh primitives, Input/TextView from "nsh/base", sipApi, appStore, bookStore.bookNotes, fonts, ChatModelPicker, AiChatEmptyIntro, textHighlights, Icons, SipButton
 * [OUTPUT]: 区分尚未搜索与搜索无结果。exports BookReaderInspector 4-tab right reading companion (AI 伴读 with full Markdown TextView rendering + 20 custom prompts + slash menu + drafts + save-as-note | 目录与书签与书内搜索 | 本书笔记 | 遵循 `cardsProvider`/`defaultProvider` 场景路由与张数设置的知识卡片)
 * [POS]: Right resizable inspector column paired with BookReaderWorkspace
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { colorScheme } from "nsh";
import { activeThemePalette, SIP_ACCENT } from "../utils/tokens";
import { cleanup, Clipboard, computed, effect, openUrl, Scroll, signal, Text, View, type ViewRef } from "nsh";
import { Input, TextView } from "nsh/base";
import { sipApi } from "../api/client";
import {
  activeChatModel,
  activeChatProviderId,
  companionPrefs,
  deleteHighlightById,
  highlights,
  notify,
  openKnowledgeHub,
  openPosterForQuote,
  requestChatFocus,
  saveHighlight,
  sipSettings,
  startAiStreamPoll,
  vocabBook,
} from "../store/appStore";
import { openWordCard } from "./WordCard";
import { resolveFontFamily } from "../utils/fonts";
import {
  bookNotes, openBookReader, weReadStatus, bookQuickPrompts,
  saveQuickPromptsList,
} from "../store/bookStore";
import type {
  BookBookmark,
  BookChatSession,
  BookItem,
  BookQuickPrompt,
  BookTocItem,
  HighlightItem,
} from "../types";
import { HIGHLIGHT_PALETTE, parseHighlightColor, stripHighlightColorTag } from "../utils/textHighlights";
import { AiChatEmptyIntro, AiStreamCaret } from "./AiChatEmptyIntro";
import { AiArtifactMessage } from "./AiArtifactCard";
import { bookVideoSource } from "../utils/videoSource";
import { useChatVideoGen } from "../utils/useChatVideoGen";
import { type VideoAction, detectVideoIntent, extractPublicTopicHint, shouldSuggestVideoForAnswer } from "../utils/videoArtifacts";
import { VideoGenErrorCard, VideoGenProgressBar } from "./VideoGenPopover";
import { VideoGenSetupDialog } from "./VideoGenSetupDialog";
import {
  buildMindMapPrompt,
  buildVisualArtifactPrompt,
} from "../utils/aiArtifacts";
import {
  AiAnswerActionBar,
  AiFollowUpChips,
  AiQuestionNavRail,
  AiReasoningTrace,
  AiSourceStack,
  AiThinkingPill,
  AiUnifiedComposer,
  buildClientGroundedSources,
  buildDiagramPromptFromAnswer,
  createChatAutoScroll,
  extractAnswerSources,
  detectImageIntent,
  parseImageCommand,
  splitThinkingAndBody,
  type AiComposerMode,
  type ImageAspectRatio,
  type VerifiedSourceAnchor,
} from "./AiChatPrimitives";
import { AiUserMessageBubble } from "./AiUserMessageBubble";
import { expandSlashQuickPrompt } from "../utils/quickPrompts";
import { useChatImageGen } from "../utils/useChatImageGen";
import type { AiImageArtifactData } from "../utils/imageArtifacts";
import type { VideoAspectRatio } from "../utils/videoArtifacts";
import { ImageGenErrorCard, ImageGenProgressBar } from "./AiImageArtifactCard";
import { openMarkdownImageLightbox } from "../utils/articleImages";
import {
  Bookmark,
  BookOpen,
  Check,
  Copy,
  Feather,
  Highlighter,
  Ico,
  ImageIcon,
  Layers,
  PenLine,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  SlidersHorizontal,
  Trash2,
  X,
} from "./Icons";
import {
  CARD_COUNT_MAX,
  CARD_COUNT_MIN,
  CARD_COUNT_PRESETS,
  isPresetCardCount,
  normalizeCardTargetCount,
} from "./ArtControls";
import { SipButton } from "./SipButton";

export interface BookAiContextState {
  kind: "selection" | "page" | "pdfFull" | "pdfFullTrimmed";
  label: string;
  text: string;
  sourceChars: number;
  cfi?: string;
  page?: number;
}

export interface BookSearchHit {
  cfi: string;
  page: number;
  chapter: string;
  excerpt: string;
}

export interface BookReaderInspectorProps {
  book: () => BookItem;
  tab: () => "ai" | "toc" | "notes" | "cards";
  requestedNavSubTab?: () => { tab: "toc" | "bookmarks" | "search"; n: number } | null;
  onTabChange: (t: "ai" | "toc" | "notes" | "cards") => void;
  width: () => number;
  toc: () => BookTocItem[];
  bookmarks: () => BookBookmark[];
  chats: () => BookChatSession[];
  initialDraft: () => string;
  currentCfi: () => string;
  currentPage: () => number;
  currentFraction: () => number;
  currentChapter: () => string;
  aiContext: () => BookAiContextState | null;
  onDetachAiContext: () => void;
  searchHits: () => BookSearchHit[];
  searchBusy: () => boolean;
  onRunSearch: (q: string) => void;
  onJumpTo: (opts: { cfi?: string; href?: string; page?: number; quote?: string; saveReturnPoint?: boolean }) => void;
  onBookmarksChanged: (list: BookBookmark[]) => void;
  onChatsChanged: (list: BookChatSession[]) => void;
  onRequestVideoChapter: () => Promise<string>;
  onRequestChapterText: () => Promise<string>;
}

export function BookReaderInspector(props: BookReaderInspectorProps) {
  // ── AI Companion State ─────────────────────────────────────────────────────
  const activeSessionId = signal<string>("");
  const draft = signal("");
  const sending = signal(false);
  const streamText = signal("");
  const liveSources = signal<VerifiedSourceAnchor[]>([]);
  const contextExpanded = signal(false);
  const promptManagerOpen = signal(false);
  const morePromptsOpen = signal(false);
  const editPrompts = signal<BookQuickPrompt[]>([]);
  const savingNoteKey = signal<string | null>(null);
  const savingNoteTitle = signal("");
  const savingNoteBody = signal("");
  const savingNoteQuote = signal("");
  const savingNoteCfi = signal("");
  const savingNotePage = signal(1);
  const savedKeys = signal<Record<string, boolean>>({});
  const confirmDeleteChatId = signal<string | null>(null);
  const aiChatMode = signal<AiComposerMode>("ask");
  const aiDrawingTurnIdx = signal<number | null>(null);
  const jumpedTurnIdx = signal<number | null>(null);
  const bookTurnRefs = new Map<number, ViewRef>();
  const chatScroll = createChatAutoScroll();
  let jumpHighlightTimer: ReturnType<typeof setTimeout> | null = null;
  cleanup(() => {
    if (jumpHighlightTimer) clearTimeout(jumpHighlightTimer);
    chatScroll.dispose();
  });
  const localBookImageTurns = signal<Array<{ bookId: string; role: "user" | "assistant"; content: string; model?: string; createdAt?: number }>>([]);
  const bookImageGen = useChatImageGen(() => `book:${props.book().id}`);
  const bookVideoGen = useChatVideoGen(() => `book:${props.book().id}`);

  function appendPersistedBookTurn(
    bookId: string,
    turn: { role: "user" | "assistant"; content: string; model?: string; createdAt?: number },
    sessionIdHint?: string
  ) {
    const createdAt = turn.createdAt ?? Date.now();
    void sipApi
      .appendChatTurns({
        targetKey: `book:${bookId}`,
        sessionId: sessionIdHint || activeSessionId() || undefined,
        turns: [{ role: turn.role, content: turn.content, model: turn.model, createdAt }],
      })
      .then((res) => {
        if (props.book().id !== bookId) return;
        if (Array.isArray(res?.sessions)) {
          props.onChatsChanged(res.sessions);
        }
        if (res?.session?.id && !activeSessionId()) {
          activeSessionId.set(res.session.id);
        }
      })
      .catch(() => {
        // Fallback to local turns only if native bridge is unavailable
        localBookImageTurns.update((list) => [
          ...list,
          { bookId, role: turn.role, content: turn.content, model: turn.model, createdAt },
        ]);
      });
  }

  async function runBookVideoGen(
    promptText: string,
    displayUserLabel?: string,
    action?: VideoAction
  ) {
    const book = props.book();
    const originSessionId = activeSessionId() || undefined;
    const cleanPrompt =
      promptText.trim() || `请将《${book.title}》核心洞见做成一条有创意的讲解短视频`;
    if (bookVideoGen.busy()) return;
    appendPersistedBookTurn(
      book.id,
      {
        role: "user",
        content: displayUserLabel || `/视频 ${cleanPrompt}`,
      },
      originSessionId
    );
    const images: Array<{ url: string; caption?: string }> = [];
    if (book.coverPath) {
      images.push({
        url: book.coverPath.startsWith("file://") ? book.coverPath : `file://${book.coverPath}`,
        caption: book.title,
      });
    }
    const ctx = props.aiContext();
    const isPdf = book.format.toLowerCase() === "pdf";
    const attached = ctx?.kind === "page" && !isPdf ? undefined : ctx?.text;
    const readChapter = isPdf ? props.onRequestChapterText : props.onRequestVideoChapter;
    await bookVideoGen.start({
      targetKey: `book:${book.id}`,
      prompt: cleanPrompt,
      title: `${book.title}${props.currentChapter() ? ` · ${props.currentChapter()}` : ""}`,
      source: async () => {
        if (props.book().id !== book.id) throw new Error("请返回原书再生成视频");
        const source = await bookVideoSource(attached, readChapter);
        if (props.book().id !== book.id) throw new Error("阅读位置已变更，请回原书重试");
        return source;
      },
      contentKind: "book",
      images,
      action,
      onOpen: () => {
        requestChatFocus(`book:${book.id}`);
        void openBookReader(book.id);
      },
      onSuccess: (markdown, modelLabel) => {
        appendPersistedBookTurn(
          book.id,
          {
            role: "assistant",
            content: markdown,
            model: modelLabel,
          },
          originSessionId
        );
      },
      onError: (errMd) => {
        appendPersistedBookTurn(
          book.id,
          {
            role: "assistant",
            content: errMd,
            model: "VideoGen",
          },
          originSessionId
        );
      },
    });
  }

  async function runBookImageGen(
    promptText: string,
    displayUserLabel?: string,
    turnIdx?: number,
    overrideRatio?: ImageAspectRatio,
    rawPrompt?: string
  ) {
    if (!promptText.trim() || bookImageGen.busy()) return;
    if (overrideRatio) bookImageGen.setRatio(overrideRatio);
    const book = props.book();
    const bookId = book.id;
    const originSessionId = activeSessionId() || undefined;
    if (turnIdx !== undefined) aiDrawingTurnIdx.set(turnIdx);
    appendPersistedBookTurn(
      bookId,
      { role: "user", content: displayUserLabel || `/画图 ${promptText}` },
      originSessionId
    );
    try {
      const ctx = props.aiContext();
      await bookImageGen.start({
        targetKey: `book:${bookId}`,
        prompt: promptText,
        rawPrompt: rawPrompt || promptText,
        title: `${book.title}${props.currentChapter() ? ` · ${props.currentChapter()}` : ""}`,
        body: ctx?.text || "",
        kindLabel: "电子书",
        aspectRatio: overrideRatio,
        onOpen: () => {
          requestChatFocus(`book:${bookId}`);
          void openBookReader(bookId);
        },
        onSuccess: (markdown, modelLabel) => {
          appendPersistedBookTurn(
            bookId,
            {
              role: "assistant",
              content: markdown,
              model: modelLabel,
            },
            originSessionId
          );
        },
        onError: (errMd) => {
          appendPersistedBookTurn(
            bookId,
            {
              role: "assistant",
              content: errMd,
              model: "ImageGen",
            },
            originSessionId
          );
        },
      });
    } finally {
      aiDrawingTurnIdx.set(null);
    }
  }

  function handleRedrawBookImage(image: AiImageArtifactData, nextRatio: ImageAspectRatio) {
    const basePrompt = image.rawPrompt || image.prompt || `《${props.book().title}》核心视觉图解`;
    void runBookImageGen(basePrompt, `按 ${nextRatio} 重画图解`, undefined, nextRatio, basePrompt);
  }

  function handleBookImageToVideo(image: AiImageArtifactData) {
    const vidRatio: VideoAspectRatio = image.aspectRatio === "4:3" ? "16:9" : image.aspectRatio;
    bookVideoGen.updateOptions({ aspectRatio: vidRatio });
    void runBookVideoGen(
      image.rawPrompt || image.prompt || `请基于《${props.book().title}》生成一条知识讲解短视频`,
      `按 ${vidRatio} 将图解延伸为讲解视频`
    );
  }

  // ── TOC / Bookmarks / Search Sub-tabs ──────────────────────────────────────
  const navSubTab = signal<"toc" | "bookmarks" | "search">("toc");
  const bookmarkInput = signal("");
  const searchQuery = signal("");
  const searchExecuted = signal(false);
  let lastReqNavN = 0;
  effect(() => {
    const req = props.requestedNavSubTab?.();
    if (req && req.n !== lastReqNavN) {
      lastReqNavN = req.n;
      navSubTab.set(req.tab);
    }
  });

  // ── Notes Sub-state ────────────────────────────────────────────────────────
  const colorFilter = signal<string>("all");
  const notesSubTab = signal<"highlights" | "vocab">("highlights");
  const bookVocabWords = computed(() => {
    const b = props.book();
    if (!b) return [];
    const bookKey = `book:${b.id}`;
    return (vocabBook()?.words ?? []).filter((w) => w.episodeId === bookKey || w.episodeTitle === b.title);
  });
  const editingNoteId = signal<string | null>(null);
  const editingNoteVal = signal("");

  // ── Book Knowledge Cards Sub-state ─────────────────────────────────────────
  const cardsLoading = signal(false);
  const cardsSlides = signal<
    { kind: string; kicker: string; title: string; subtitle: string; body: string; bullets: string[]; quote: string }[]
  >([]);
  const cardsSource = signal("");
  const cardIndex = signal(0);
  const bookCountOverride = signal<number | null | undefined>(undefined);
  const activeBookTargetCount = computed<number | null>(() =>
    bookCountOverride() !== undefined
      ? normalizeCardTargetCount(bookCountOverride()!)
      : normalizeCardTargetCount(sipSettings().cardTargetCount)
  );
  const loadedBookTargetCount = signal<number | null>(null);
  const bookCustomCountOpen = signal(false);
  const bookCustomCountInput = signal("");
  const isBookCustomCountActive = computed(
    () =>
      bookCustomCountOpen() ||
      (activeBookTargetCount() !== null && !isPresetCardCount(activeBookTargetCount()))
  );

  let lastBookId = "";
  let draftSaveTimer: ReturnType<typeof setTimeout> | null = null;
  let activeStopPoll: (() => void) | null = null;
  const autoCardsBooks = new Set<string>();

  cleanup(() => {
    if (draftSaveTimer) {
      clearTimeout(draftSaveTimer);
      draftSaveTimer = null;
    }
    activeStopPoll?.();
    activeStopPoll = null;
  });

  effect(() => {
    const b = props.book();
    if (b.id !== lastBookId) {
      lastBookId = b.id;
      draft.set(props.initialDraft() || "");
      const firstChat = props.chats()[0];
      activeSessionId.set(firstChat?.id ?? "");
      cardsSlides.set([]);
      cardIndex.set(0);
      bookCountOverride.set(undefined);
      loadedBookTargetCount.set(null);
      bookCustomCountOpen.set(false);
    }
  });

  effect(() => {
    const bId = props.book().id;
    if (
      props.tab() === "cards" &&
      sipSettings().autoGenerateCards === true &&
      cardsSlides().length === 0 &&
      !cardsLoading() &&
      !autoCardsBooks.has(bId)
    ) {
      autoCardsBooks.add(bId);
      void handleGenerateBookCards(false);
    }
  });

  const activeSession = computed<BookChatSession | null>(() => {
    const id = activeSessionId();
    const list = props.chats();
    return list.find((s) => s.id === id) ?? list[0] ?? null;
  });

  // Auto-scroll to latest message when opening AI tab, switching book/session, or attaching a new selection
  effect(() => {
    const isAi = props.tab() === "ai";
    const bid = props.book().id;
    const sid = activeSession()?.id ?? "";
    if (!isAi || !bid) return;
    void sid;
    chatScroll.scrollToBottom(false, true);
  });

  effect(() => {
    const ctx = props.aiContext();
    if (props.tab() === "ai" && ctx?.kind === "selection") {
      chatScroll.scrollToBottom(true, true);
    }
  });

  let prevTurnCount = 0;
  let prevLocalTurnCount = 0;
  effect(() => {
    const isAi = props.tab() === "ai";
    const turnCount = activeSession()?.turns.length ?? 0;
    const localCount = localBookImageTurns().filter((t) => t.bookId === props.book().id).length;
    const isSending = sending();
    if (!isAi) {
      prevTurnCount = turnCount;
      prevLocalTurnCount = localCount;
      return;
    }
    if (isSending || turnCount > prevTurnCount || localCount > prevLocalTurnCount) {
      chatScroll.scrollToBottom(true, true);
    }
    prevTurnCount = turnCount;
    prevLocalTurnCount = localCount;
  });

  effect(() => {
    const text = streamText();
    if (props.tab() === "ai" && sending() && text.length > 0) {
      chatScroll.followIfPinned(false);
    }
  });

  const allNotes=signal<HighlightItem[]>([]);
  let loadId=0;
  effect(()=>{
    const id=props.book().id;
    const local=highlights().filter(h=>h.sourceKind==="book" && h.sourceId===id);
    weReadStatus();
    const ticket=++loadId;
    allNotes.set(local);
    void bookNotes(id).then(items=>{if(ticket===loadId)allNotes.set(items);}).catch(()=>{});
  });
  const bookHighlights = computed<HighlightItem[]>(() => {
    const cf = colorFilter();
    return allNotes().filter((h) => {
      if (cf !== "all" && parseHighlightColor(h.color, h.note).id !== cf) return false;
      return true;
    });
  });

  const chatMarkdownStyles = computed(() => {
    const cp = companionPrefs();
    const scheme = colorScheme();
    const pal = activeThemePalette(scheme);
    const fs = Math.max(12.5, Math.min(18, cp.chatFontSize || 13.5));
    const lh = Math.round(fs * (cp.chatLineHeight || 1.65));
    const ff = resolveFontFamily(cp.chatFont);
    return {
      root: {
        fontSize: fs,
        lineHeight: lh,
        fontFamily: ff,
        letterSpacing: cp.chatLetterSpacing ?? 0.2,
      },
      paragraph: {
        marginBottom: Math.round(fs * (cp.chatParaSpacing || 0.55)),
      },
      heading: {
        fontFamily: ff,
        marginTop: 10,
        marginBottom: 4,
      },
      heading1: { fontSize: Math.round(fs * 1.24), lineHeight: Math.round(fs * 1.6) },
      heading2: { fontSize: Math.round(fs * 1.15), lineHeight: Math.round(fs * 1.5) },
      heading3: { fontSize: Math.round(fs * 1.07), lineHeight: Math.round(fs * 1.45) },
      blockquote: {
        borderLeftWidth: 0,
        borderWidth: 0,
        backgroundColor: pal.list,
        borderRadius: 10,
        paddingLeft: 12,
        paddingRight: 12,
        paddingTop: 8,
        paddingBottom: 8,
        marginTop: 6,
        marginBottom: 8,
      },
      link: { color: SIP_ACCENT.link(scheme) },
      code: {
        backgroundColor: pal.card,
        paddingHorizontal: 4,
        paddingVertical: 1,
        borderRadius: 4,
      },
      codeBlock: {
        backgroundColor: pal.list,
        borderWidth: 1,
        borderColor: pal.border,
        borderRadius: 8,
        padding: 10,
        marginTop: 6,
        marginBottom: 8,
      },
      rule: {
        borderTopColor: pal.border,
        marginTop: 12,
        marginBottom: 12,
      },
    };
  });

  function onDraftChange(next: string) {
    draft.set(next);
    if (draftSaveTimer) clearTimeout(draftSaveTimer);
    const bid = props.book().id;
    draftSaveTimer = setTimeout(() => {
      void sipApi.saveBookDraft(bid, next);
    }, 500);
  }

  async function sendQuestion(explicitPrompt?: string) {
    const rawQ = (explicitPrompt ?? draft()).trim();
    if (!rawQ || sending()) return;
    const q = expandSlashQuickPrompt(rawQ, "book") ?? rawQ;
    const vidIntent = detectVideoIntent(q);
    if (aiChatMode() === "video" || vidIntent.mode === "direct") {
      draft.set("");
      morePromptsOpen.set(false);
      const promptText = vidIntent.mode === "direct" ? vidIntent.prompt : q;
      await runBookVideoGen(promptText, q);
      return;
    }
    const intent = detectImageIntent(q);
    if (aiChatMode() === "draw" || intent.mode === "direct") {
      draft.set("");
      morePromptsOpen.set(false);
      const promptText = intent.mode === "direct" ? intent.prompt : (parseImageCommand(q) || q);
      await runBookImageGen(promptText, q, undefined, undefined, q);
      return;
    }
    const reqBookId = props.book().id;
    if (!explicitPrompt) {
      draft.set("");
      void sipApi.saveBookDraft(reqBookId, "");
    }
    morePromptsOpen.set(false);
    sending.set(true);
    streamText.set("");
    const ctxSnapshot = props.aiContext();
    liveSources.set(
      buildClientGroundedSources(
        ctxSnapshot?.text ?? "",
        ctxSnapshot?.page ?? props.currentPage()
      )
    );

    const streamKey = `book:${reqBookId}:${Date.now()}`;
    activeStopPoll?.();
    const stopPoll = startAiStreamPoll(
      streamKey,
      (text) => {
        if (props.book().id === reqBookId) streamText.set(text);
      },
      undefined,
      120
    );
    activeStopPoll = stopPoll;

    try {
      const ctx = props.aiContext();
      const res = await sipApi.askBook({
        bookId: reqBookId,
        sessionId: activeSessionId() || undefined,
        question: q,
        contextText: ctx?.text ?? "",
        sourceQuote: ctx?.kind === "selection" ? ctx.text : undefined,
        sourceLabel: ctx?.label,
        sourceCfi: ctx?.cfi ?? props.currentCfi(),
        sourcePage: ctx?.page ?? props.currentPage(),
        providerId: activeChatProviderId() || undefined,
        model: activeChatModel() || undefined,
        streamKey,
      });
      if (props.book().id === reqBookId) {
        props.onChatsChanged(res.sessions);
        activeSessionId.set(res.session.id);
      }
      if (intent.mode === "with_answer" && props.book().id === reqBookId) {
        const last = [...(res.session.turns ?? [])]
          .reverse()
          .find((m) => m.role === "assistant" && m.content.trim());
        if (last) {
          sending.set(false);
          streamText.set("");
          await runBookImageGen(
            buildDiagramPromptFromAnswer(last.content, props.book().title),
            "自动配图",
            undefined,
            undefined,
            q
          );
        }
      }
    } catch (e) {
      if (props.book().id === reqBookId) {
        notify(`AI 伴读失败：${String(e)}`, "error");
      }
    } finally {
      stopPoll();
      if (activeStopPoll === stopPoll) activeStopPoll = null;
      sending.set(false);
      streamText.set("");
      liveSources.set([]);
    }
  }

  async function handleAddBookmark() {
    const label = bookmarkInput().trim() || props.currentChapter() || `第 ${props.currentPage()} 页`;
    try {
      const res = await sipApi.addBookBookmark({
        bookId: props.book().id,
        label,
        cfi: props.currentCfi(),
        page: props.currentPage(),
        fraction: props.currentFraction(),
        chapter: props.currentChapter(),
      });
      props.onBookmarksChanged(res.bookmarks);
      bookmarkInput.set("");
      notify(`已添加书签「${label}」`);
    } catch (e) {
      notify(`添加书签失败：${String(e)}`, "error");
    }
  }

  async function handleDeleteBookmark(id: string) {
    try {
      await sipApi.deleteBookBookmark(id);
      props.onBookmarksChanged(props.bookmarks().filter((b) => b.id !== id));
    } catch (e) {
      notify(`删除书签失败：${String(e)}`, "error");
    }
  }

  async function handleExportBookNote() {
    try {
      const res = await sipApi.exportBookReadingNote(props.book().id);
      await Clipboard.write({ text: res.markdown });
      notify(`已复制《${props.book().title}》Markdown 阅读笔记`);
    } catch (e) {
      notify(`导出失败：${String(e)}`, "error");
    }
  }

  function startSaveAiReply(turnIdx: number, answer: string, prevUserQuote?: string | null, cfi?: string | null, page?: number | null) {
    const firstLine = answer
      .split("\n")
      .map((l) => l.replace(/^[#*\->\s]+/, "").trim())
      .find((l) => l.length >= 4 && !["总结", "摘要", "要点", "回答"].includes(l));
    savingNoteKey.set(`${activeSessionId()}:${turnIdx}`);
    savingNoteTitle.set((firstLine || `《${props.book().title}》AI 伴读笔记`).slice(0, 40));
    savingNoteBody.set(answer);
    savingNoteQuote.set(prevUserQuote || "");
    savingNoteCfi.set(cfi || props.currentCfi());
    savingNotePage.set(page || props.currentPage());
  }

  async function commitSaveAiReply() {
    const key = savingNoteKey();
    if (!key) return;
    const b = props.book();
    const title = savingNoteTitle().trim() || `《${b.title}》AI 伴读笔记`;
    const cfi = savingNoteCfi();
    const page = savingNotePage();
    const deepLink = `sip://book/${encodeURIComponent(b.id)}?cfi=${encodeURIComponent(cfi)}&page=${page}`;
    await saveHighlight({
      sourceKind: "book",
      sourceId: b.id,
      sourceTitle: b.title,
      sourceAuthor: b.author || "电子书",
      sourceUrl: deepLink,
      quoteOrig: savingNoteQuote() || title,
      quoteZh: "",
      note: `${title}\n\n${savingNoteBody()}`,
      color: "sky",
      timeLabel: `${props.currentChapter() || `第 ${page} 页`} · AI 伴读`,
    });
    savedKeys.update((m) => ({ ...m, [key]: true }));
    savingNoteKey.set(null);
  }

  async function handleGenerateBookCards(regenerate = false) {
    if (cardsLoading()) return;
    const reqBookId = props.book().id;
    const reqCount = activeBookTargetCount();
    cardsLoading.set(true);
    try {
      const chText = await props.onRequestChapterText();
      if (props.book().id !== reqBookId) return;
      const res = await sipApi.generateBookXhsSlides({
        id: reqBookId,
        chapterText: chText,
        regenerate,
        targetCount: reqCount,
      });
      if (props.book().id !== reqBookId) return;
      cardsSlides.set(res.slides);
      cardsSource.set(res.source);
      loadedBookTargetCount.set(reqCount);
      cardIndex.set(0);
      if (res.aiWarning) {
        notify(res.aiWarning, "error");
      }
    } catch (e) {
      if (props.book().id === reqBookId) {
        notify(`生成读书卡片失败：${String(e)}`, "error");
      }
    } finally {
      cardsLoading.set(false);
    }
  }

  function renderTocList(items: BookTocItem[], depth = 0) {
    return (
      <Each of={items}>
        {(item) => (
          <View>
            <View
              onPress={() => props.onJumpTo({ href: item().href, saveReturnPoint: true })}
              role="button"
              style={{ paddingLeft: 10 + depth * 14, cursor: "pointer" }}
              class="py-2 pr-2.5 rounded-lg hover:bg-accent active:opacity-75"
            >
              <Text class="line-clamp-1 text-[12.5px] text-foreground">
                {item().label}
              </Text>
            </View>
            <If when={item().subitems.length > 0}>{renderTocList(item().subitems, depth + 1)}</If>
          </View>
        )}
      </Each>
    );
  }

  return (
    <View
      class="border-l border-border bg-sidebar flex-col overflow-hidden"
      style={{ width: props.width(), flexShrink: 0 }}
    >
      {/* 4 Clean Underline Tabs */}
      <View class="flex-row items-center border-b border-border px-2 bg-card" style={{ height: 44 }}>
        {(
          [
            ["ai", "AI 伴读", Feather],
            ["toc", "目录", BookOpen],
            ["notes", "笔记", Highlighter],
            ["cards", "卡片", Layers],
          ] as const
        ).map(([key, label, icon]) => (
          <View
            onPress={() => props.onTabChange(key)}
            role="button"
            style={{ cursor: "pointer", height: 44 }}
            class={
              props.tab() === key
                ? "flex-1 flex-row items-center justify-center gap-1 border-b-2 border-sip-dot dark:border-[#FFA45C]"
                : "flex-1 flex-row items-center justify-center gap-1 border-b-2 border-transparent hover:bg-accent"
            }
          >
            <Ico
              icon={icon}
              size={12.5}
              class={props.tab() === key ? SIP_ACCENT.text : "text-muted-foreground"}
            />
            <Text
              class={
                props.tab() === key
                  ? "text-[12px] font-semibold text-foreground"
                  : "text-[12px] text-muted-foreground"
              }
            >
              {label}
              {key === "notes" && bookHighlights().length > 0 ? ` ${bookHighlights().length}` : ""}
            </Text>
          </View>
        ))}
      </View>

      {/* ── TAB 1: AI 伴读 ───────────────────────────────────────────────────── */}
      <If when={props.tab() === "ai"}>
        <View class="flex-1 flex-col overflow-hidden">
          {/* Session Bar */}
          <View class="px-3 py-2 border-b border-border flex-row items-center justify-between gap-2 bg-card/80">
            <Scroll horizontal class="flex-1" contentStyle={{ gap: 6, flexDirection: "row", alignItems: "center" }}>
              <View
                onPress={() => activeSessionId.set("")}
                role="button"
                style={{ cursor: "pointer" }}
                class={
                  !activeSessionId()
                    ? "rounded-md bg-primary px-2 py-1"
                    : "rounded-md border border-border px-2 py-1 hover:bg-accent"
                }
              >
                <Text
                  class={
                    !activeSessionId()
                      ? "text-[11px] font-medium text-primary-foreground"
                      : "text-[11px] text-muted-foreground"
                  }
                >
                  + 新对话
                </Text>
              </View>
              <Each of={props.chats()}>
                {(s) => (
                  <View
                    onPress={() => activeSessionId.set(s().id)}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class={
                      activeSession()?.id === s().id
                        ? "rounded-md bg-card border border-[#D8D3C8] dark:border-[#3A3834] px-2 py-1 flex-row items-center gap-1"
                        : "rounded-md border border-transparent hover:bg-accent px-2 py-1 flex-row items-center gap-1"
                    }
                  >
                    <Text class="line-clamp-1 text-[11px] text-foreground" style={{ maxWidth: 100 }}>
                      {s().title}
                    </Text>
                    <View
                      onPress={() => {
                        confirmDeleteChatId.set(s().id);
                      }}
                      role="button"
                      accessibilityLabel="删除对话"
                      style={{ cursor: "pointer" }}
                      class="p-0.5 rounded opacity-55 hover:opacity-100 hover:bg-accent active:opacity-75"
                    >
                      <Ico icon={X} size={10} class="text-muted-foreground" />
                    </View>
                  </View>
                )}
              </Each>
            </Scroll>
          </View>

          {/* Multi-turn Question Nav Rail */}
          <AiQuestionNavRail
            items={() =>
              (activeSession()?.turns ?? [])
                .map((t, i) => ({ index: i, role: t.role, label: t.content }))
                .filter((t) => t.role === "user")
                .map(({ index, label }) => ({ index, label }))
            }
            activeIndex={() => jumpedTurnIdx()}
            onJump={(turnIdx) => {
              chatScroll.pauseForJump();
              jumpedTurnIdx.set(turnIdx);
              bookTurnRefs.get(turnIdx)?.reveal({ vertical: "start", animated: true });
              if (jumpHighlightTimer) clearTimeout(jumpHighlightTimer);
              jumpHighlightTimer = setTimeout(() => jumpedTurnIdx.set(null), 1600);
            }}
          />

          {/* Chat Feed */}
          <Scroll
            class="flex-1"
            contentStyle={{ padding: 12, gap: 12 }}
            onScroll={chatScroll.onScroll}
            onScrollDragStart={chatScroll.onScrollDragStart}
          >
            <If when={!activeSession() || activeSession()!.turns.length === 0}>
              <AiChatEmptyIntro
                kind="book"
                title={() => `《${props.book().title}》AI 伴读`}
                disabled={() => Boolean(sending() || bookVideoGen.busy())}
                onSelect={(prompt) => void sendQuestion(prompt)}
                onGenerateVideo={() => bookVideoGen.popoverOpen.set(true)}
              />
            </If>

            <Each of={activeSession()?.turns ?? []}>
              {(turn, idx) => {
                const isUser = () => turn().role === "user";
                const prevUser = () => {
                  const list = activeSession()?.turns ?? [];
                  return idx() > 0 && list[idx() - 1]?.role === "user" ? list[idx() - 1] : null;
                };
                const saveKey = () => `${activeSession()?.id}:${idx()}`;
                const isJumped = () => jumpedTurnIdx() === idx();
                return (
                  <View
                    ref={(r) => {
                      if (r) bookTurnRefs.set(idx(), r);
                      else bookTurnRefs.delete(idx());
                    }}
                    class={
                      isUser()
                        ? "self-stretch"
                        : "self-stretch px-1 py-1.5 gap-2"
                    }
                  >
                    <If
                      when={isUser()}
                      else={
                        <View class="gap-1.5">
                          <AiReasoningTrace
                            thinking={() => splitThinkingAndBody(turn().content).thinking}
                          />
                          <AiArtifactMessage
                            markdown={() => splitThinkingAndBody(turn().content).body || turn().content}
                            onEditVideo={runBookVideoGen}
                            onRedrawImage={handleRedrawBookImage}
                            onImageToVideo={handleBookImageToVideo}
                            onImagePress={({ image }) =>
                              openMarkdownImageLightbox(turn().content, image.src)
                            }
                            styles={chatMarkdownStyles()}
                            class="text-foreground"
                          />
                        </View>
                      }
                    >
                      <AiUserMessageBubble
                        content={() => turn().content}
                        jumped={isJumped}
                        sourceQuote={() => turn().sourceQuote}
                        canJumpSource={() => Boolean(turn().sourceCfi || turn().sourcePage)}
                        onJumpSource={() =>
                          props.onJumpTo({
                            cfi: turn().sourceCfi ?? undefined,
                            page: turn().sourcePage ?? undefined,
                            saveReturnPoint: true,
                          })
                        }
                        fontSize={() => companionPrefs().chatFontSize}
                        lineHeight={() =>
                          Math.round(
                            companionPrefs().chatFontSize * companionPrefs().chatLineHeight
                          )
                        }
                      />
                    </If>

                    <If when={!isUser()}>
                      <AiSourceStack
                        sources={() =>
                          extractAnswerSources(
                            splitThinkingAndBody(turn().content).body,
                            turn().sources
                          )
                        }
                        onOpenSource={(target) => {
                          try {
                            const parsed = JSON.parse(target);
                            if (parsed?.kind === "book-citation") {
                              props.onJumpTo({
                                page: parsed.page,
                                quote: parsed.quote,
                                saveReturnPoint: true,
                              });
                              return;
                            }
                          } catch {}
                          if (/^https?:\/\//i.test(target)) {
                            void openUrl(target).catch(() => {});
                          }
                        }}
                      />
                      <AiAnswerActionBar
                        modelLabel={() =>
                          `${turn().interrupted ? "已中断 · " : ""}${turn().model || "AI"}`
                        }
                        content={() => splitThinkingAndBody(turn().content).body || turn().content}
                        drawing={() => aiDrawingTurnIdx() === idx()}
                        imageRatio={() => bookImageGen.ratio()}
                        onDrawDiagram={(overrideRatio) =>
                          void runBookImageGen(
                            buildDiagramPromptFromAnswer(turn().content, props.book().title),
                            overrideRatio
                              ? `按 ${overrideRatio} 将上面的回答画成知识图解`
                              : "将上面的回答画成知识图解",
                            idx(),
                            overrideRatio
                          )
                        }
                        videoGenerating={() => bookVideoGen.busy()}
                        suggestVideo={() => shouldSuggestVideoForAnswer(turn().content)}
                        onGenerateVideo={() => bookVideoGen.popoverOpen.set(true)}
                        onSaveNote={() =>
                          startSaveAiReply(
                            idx(),
                            turn().content,
                            prevUser()?.sourceQuote,
                            prevUser()?.sourceCfi,
                            prevUser()?.sourcePage
                          )
                        }
                      />
                    </If>
                  </View>
                );
              }}
            </Each>

            {/* Local Book Generated Image Turns */}
            <Each of={localBookImageTurns().filter((t) => t.bookId === props.book().id)}>
              {(imgTurn) => (
                <View
                  class={
                    imgTurn().role === "user"
                      ? "self-stretch"
                      : "self-stretch px-1 py-1.5 gap-1.5"
                  }
                >
                  <If
                    when={imgTurn().role === "user"}
                    else={
                      <View class="gap-1.5">
                        <AiArtifactMessage
                          markdown={() => imgTurn().content}
                          onEditVideo={runBookVideoGen}
                          onRedrawImage={handleRedrawBookImage}
                          onImageToVideo={handleBookImageToVideo}
                          onImagePress={({ image }) =>
                            openMarkdownImageLightbox(imgTurn().content, image.src)
                          }
                          styles={chatMarkdownStyles()}
                          class="text-foreground"
                        />
                        <AiAnswerActionBar
                          modelLabel={() => imgTurn().model || "ImageGen"}
                          content={() => imgTurn().content}
                        />
                      </View>
                    }
                  >
                    <AiUserMessageBubble
                      content={() => imgTurn().content}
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

            <If when={sending()}>
              <If
                when={streamText().length > 0}
                else={
                  <AiThinkingPill
                    label={() => "AI 正在结合书中语境思考…"}
                    steps={() => ["读取当前章节与选中段落", "流式生成伴读回答"]}
                  />
                }
              >
                <View class="self-stretch px-1 py-1.5 gap-1.5">
                  <AiReasoningTrace
                    thinking={() => splitThinkingAndBody(streamText()).thinking}
                    active={() => splitThinkingAndBody(streamText()).thinkingActive}
                  />
                  <If when={splitThinkingAndBody(streamText()).body.length > 0}>
                    <AiArtifactMessage
                      markdown={() => splitThinkingAndBody(streamText()).body}
                      streaming={() => true}
                      streamingCaret={<AiStreamCaret />}
                      styles={chatMarkdownStyles()}
                      class="text-foreground"
                    />
                  </If>
                  <AiSourceStack
                    sources={() =>
                      extractAnswerSources(
                        splitThinkingAndBody(streamText()).body,
                        liveSources()
                      )
                    }
                    onOpenSource={(target) => {
                      try {
                        const parsed = JSON.parse(target);
                        if (parsed?.kind === "book-citation") {
                          props.onJumpTo({
                            page: parsed.page,
                            quote: parsed.quote,
                            saveReturnPoint: true,
                          });
                        }
                      } catch {}
                    }}
                  />
                </View>
              </If>
            </If>

            <If when={!sending() && (activeSession()?.turns?.length ?? 0) > 0}>
              <AiFollowUpChips
                suggestions={() => ["用现实案例类比解释", "本章有哪些反直觉观点？", "/画图 把这一章核心概念画成结构图解"]}
                onPick={(p) => void sendQuestion(p)}
              />
            </If>
            <View ref={chatScroll.bottomRef} style={{ height: 1 }} />
          </Scroll>

          {/* Attached Source Context Card */}
          <If when={props.aiContext()}>
            {(ctx) => (
              <View class="mx-3 mb-2 rounded-xl border border-border bg-card p-2.5 gap-1">
                <View class="flex-row items-center justify-between">
                  <Text class="text-[11px] font-semibold text-muted-foreground">
                    {ctx()?.label ?? ""} · {ctx()?.sourceChars ?? 0} 字
                  </Text>
                  <View class="flex-row items-center gap-2">
                    <If when={ctx()?.kind === "selection" && (ctx()?.text.length ?? 0) > 120}>
                      <View
                        onPress={() => contextExpanded.update((v) => !v)}
                        role="button"
                        style={{ cursor: "pointer" }}
                      >
                        <Text class="text-[10.5px] text-muted-foreground">
                          {contextExpanded() ? "收起" : "展开"}
                        </Text>
                      </View>
                    </If>
                    <View onPress={props.onDetachAiContext} role="button" style={{ cursor: "pointer" }}>
                      <Ico icon={X} size={12} class="text-muted-foreground" />
                    </View>
                  </View>
                </View>
                <If when={ctx()?.kind === "selection" || ctx()?.kind === "page"}>
                  <Text
                    class={
                      contextExpanded()
                        ? "text-[11.5px] leading-[17px] text-muted-foreground"
                        : "line-clamp-3 text-[11.5px] leading-[17px] text-muted-foreground"
                    }
                  >
                    {(ctx()?.text ?? "").slice(0, contextExpanded() ? 1200 : 260)}
                  </Text>
                </If>
              </View>
            )}
          </If>

          {/* Custom Quick Prompts Strip (Top 3 + More + Manage) */}
          <View class="px-3 pb-1.5 flex-row flex-wrap items-center gap-1.5">
            <Each of={bookQuickPrompts().slice(0, 3)}>
              {(qp) => (
                <View
                  onPress={() => void sendQuestion(qp().prompt)}
                  role="button"
                  style={{ cursor: "pointer" }}
                  class="rounded-lg border border-border bg-white dark:bg-[#1B1A18] hover:bg-accent px-2.5 py-1 active:opacity-75"
                >
                  <Text class="text-[11.5px] text-foreground">{qp().name}</Text>
                </View>
              )}
            </Each>
            <If when={bookQuickPrompts().length > 3}>
              <View
                onPress={() => morePromptsOpen.update((v) => !v)}
                role="button"
                style={{ cursor: "pointer" }}
                class="rounded-lg border border-border bg-white dark:bg-[#1B1A18] hover:bg-accent px-2 py-1"
              >
                <Text class="text-[11.5px] text-muted-foreground">更多 ({bookQuickPrompts().length - 3})</Text>
              </View>
            </If>
            <View
              onPress={() => {
                editPrompts.set(bookQuickPrompts().map((p) => ({ ...p })));
                promptManagerOpen.set(true);
              }}
              role="button"
              style={{ cursor: "pointer" }}
              class="rounded-lg px-2 py-1 hover:bg-accent"
            >
              <Text class="text-[11.5px] text-muted-foreground">管理</Text>
            </View>
          </View>

          {/* More Prompts Popover */}
          <If when={morePromptsOpen()}>
            <View class="mx-3 mb-2 rounded-xl border border-border bg-card p-1.5 gap-0.5 shadow-lg">
              <Each of={bookQuickPrompts().slice(3)}>
                {(qp) => (
                  <View
                    onPress={() => {
                      morePromptsOpen.set(false);
                      draft.set("");
                      void sendQuestion(qp().prompt);
                    }}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class="rounded-lg px-2.5 py-1.5 hover:bg-accent"
                  >
                    <Text class="text-[12px] font-medium text-foreground">{qp().name}</Text>
                    <Text class="line-clamp-1 text-[11px] text-muted-foreground">{qp().prompt}</Text>
                  </View>
                )}
              </Each>
            </View>
          </If>

          <If when={bookImageGen.busy()}>
            <View class="px-3">
              <ImageGenProgressBar
                message={() => bookImageGen.stageMessage()}
                aspectRatio={() => bookImageGen.currentJob()?.aspectRatio ?? bookImageGen.ratio()}
              />
            </View>
          </If>

          <If when={Boolean(bookImageGen.failedJob())}>
            <View class="px-3">
              <ImageGenErrorCard
                message={() => bookImageGen.failedJob()?.error ?? "生图失败"}
                onRetry={() => void bookImageGen.retry()}
                onDismiss={() => bookImageGen.dismissError()}
              />
            </View>
          </If>

          <If when={bookVideoGen.busy()}>
            <View class="px-3">
              <VideoGenProgressBar
                message={() => bookVideoGen.stageMessage()}
                progress={bookVideoGen.progress}
                previewPath={bookVideoGen.previewPath}
                onCancel={() => void bookVideoGen.cancel()}
              />
            </View>
          </If>

          <If when={Boolean(bookVideoGen.failedJob())}>
            <View class="px-3">
              <VideoGenErrorCard
                message={() => bookVideoGen.failedJob()?.error ?? "视频生成失败"}
                onRetry={() => void bookVideoGen.retry()}
                onDismiss={() => bookVideoGen.dismissError()}
              />
            </View>
          </If>

          <VideoGenSetupDialog
            open={() => bookVideoGen.popoverOpen()}
            onClose={() => bookVideoGen.popoverOpen.set(false)}
            contentTitle={() => props.book().title}
            contentKindLabel={() => "电子书"}
            sourceLabel={() => props.aiContext()?.label || "当前章或书页"}
            suggestedQuery={() => extractPublicTopicHint(props.book().title)}
            initialTopicPrompt={() => draft()}
            options={() => bookVideoGen.options()}
            onChange={(patch, o) => bookVideoGen.updateOptions(patch, o)}
            liveJob={() => bookVideoGen.currentJob()}
            onCancelJob={() => void bookVideoGen.cancel()}
            busy={() => bookVideoGen.busy()}
            onGenerate={({ action, topicPrompt }) => {
              const title = props.book().title;
              const defaultPrompt = `请直接基于《${title}》当前章节的原文核心内容，制作一条通俗、有洞见的知识讲解短视频（聚焦书中核心概念与论证，不要只复述简短对话回复）。`;
              const finalPrompt = topicPrompt
                ? `请基于《${title}》当前章节制作讲解短视频。额外要求：${topicPrompt}`
                : defaultPrompt;
              const label = topicPrompt ? `/视频 ${topicPrompt}` : "根据本章原文生成讲解视频";
              void runBookVideoGen(finalPrompt, label, action);
              if (draft().trim()) onDraftChange("");
              if (aiChatMode() === "video") aiChatMode.set("ask");
            }}
          />

          {/* Unified ChatGPT / Qiaomu-agent Style Composer */}
          <AiUnifiedComposer
            scope="book"
            value={() => draft()}
            onChange={(v) => onDraftChange(v)}
            onSubmit={() => void sendQuestion()}
            placeholder={() => "围绕本书提问，或让 AI 画图解…"}
            busy={() => sending()}
            mode={() => aiChatMode()}
            onModeChange={(m) => { aiChatMode.set(m); if (m !== "video") bookVideoGen.popoverOpen.set(false); }}
            ratio={() => bookImageGen.ratio()}
            onRatioChange={(r) => bookImageGen.setRatio(r)}
            imageStyle={() => bookImageGen.style()}
            onImageStyleChange={(s) => bookImageGen.setStyle(s)}
            onToggleVideoConfig={() => bookVideoGen.popoverOpen.update((v) => !v)}
            videoConfigOpen={() => bookVideoGen.popoverOpen()}
            quickPrompts={() =>
              bookQuickPrompts().map((qp) => ({ id: qp.id, title: qp.name, prompt: qp.prompt }))
            }
            onPickPrompt={(p) => void sendQuestion(p)}
          />
        </View>
      </If>

      {/* ── TAB 2: 目录 / 书签 / 书内搜索 ────────────────────────────────────── */}
      <If when={props.tab() === "toc"}>
        <View class="flex-1 flex-col overflow-hidden">
          <View class="p-2.5 border-b border-border flex-row gap-1 bg-white/70 dark:bg-[#161514]">
            {(
              [
                ["toc", "目录"],
                ["bookmarks", `书签 (${props.bookmarks().length})`],
                ["search", "全书搜索"],
              ] as const
            ).map(([k, lbl]) => (
              <View
                onPress={() => navSubTab.set(k)}
                role="button"
                style={{ cursor: "pointer" }}
                class={
                  navSubTab() === k
                    ? "flex-1 items-center rounded-lg bg-primary py-1.5"
                    : "flex-1 items-center rounded-lg hover:bg-accent py-1.5"
                }
              >
                <Text
                  class={
                    navSubTab() === k
                      ? "text-[11.5px] font-medium text-primary-foreground"
                      : "text-[11.5px] text-muted-foreground"
                  }
                >
                  {lbl}
                </Text>
              </View>
            ))}
          </View>

          <If when={navSubTab() === "toc"}>
            <Scroll class="flex-1" contentStyle={{ padding: 8, gap: 2 }}>
              <If when={props.toc().length === 0}>
                <Text class="p-4 text-[12px] text-muted-foreground">本书暂无目录结构</Text>
              </If>
              {renderTocList(props.toc())}
            </Scroll>
          </If>

          <If when={navSubTab() === "bookmarks"}>
            <View class="p-3 border-b border-border flex-row gap-2">
              <View class="flex-1">
                <Input
                  value={bookmarkInput()}
                  onChange={(e) => { const v = e.value; bookmarkInput.set(v) }}
                  onSubmit={() => void handleAddBookmark()}
                  placeholder="命名当前位置书签…"
                  class="h-8 rounded-lg border border-border bg-card px-2.5 text-[12px] text-foreground"
                />
              </View>
              <SipButton label="添加" icon={Plus} variant="primary" onPress={() => void handleAddBookmark()} />
            </View>
            <Scroll class="flex-1" contentStyle={{ padding: 10, gap: 8 }}>
              <If when={props.bookmarks().length === 0}>
                <Text class="p-3 text-[12px] text-muted-foreground">暂无位置书签，可随时记录重要章节位置。</Text>
              </If>
              <Each of={props.bookmarks()}>
                {(bm) => (
                  <View
                    onPress={() =>
                      props.onJumpTo({ cfi: bm().cfi || undefined, page: bm().page, saveReturnPoint: true })
                    }
                    role="button"
                    style={{ cursor: "pointer" }}
                    class="rounded-xl border border-border bg-card p-3 flex-row items-center justify-between gap-2 hover:bg-accent active:opacity-80"
                  >
                    <View class="flex-1 min-w-0 gap-0.5">
                      <Text class="line-clamp-1 text-[12.5px] font-medium text-foreground">
                        {bm().label}
                      </Text>
                      <Text class="text-[11px] text-muted-foreground">
                        {bm().chapter || `第 ${bm().page} 页`} · {Math.round(bm().fraction * 100)}%
                      </Text>
                    </View>
                    <View
                      onPress={() => {
                        void handleDeleteBookmark(bm().id);
                      }}
                      role="button"
                      accessibilityLabel="删除书签"
                      style={{ cursor: "pointer" }}
                      class="p-1.5 rounded hover:bg-muted active:opacity-75"
                    >
                      <Ico icon={Trash2} size={12} class="text-muted-foreground" />
                    </View>
                  </View>
                )}
              </Each>
            </Scroll>
          </If>

          <If when={navSubTab() === "search"}>
            <View class="p-3 border-b border-border flex-row gap-2">
              <View class="flex-1">
                <Input
                  value={searchQuery()}
                  autoFocus
                  onChange={(e) => { const v = e.value; searchQuery.set(v); if (!v.trim()) searchExecuted.set(false); }}
                  onSubmit={() => { if (searchQuery().trim()) { searchExecuted.set(true); props.onRunSearch(searchQuery()); } }}
                  placeholder="搜索全书内容（支持中文单字）…"
                  class="h-8 rounded-lg border border-border bg-card px-2.5 text-[12px] text-foreground"
                />
              </View>
              <SipButton
                label="搜"
                loading={() => props.searchBusy()}
                icon={Search}
                variant="primary"
                onPress={() => { if (searchQuery().trim()) { searchExecuted.set(true); props.onRunSearch(searchQuery()); } }}
              />
            </View>
            <Scroll class="flex-1" contentStyle={{ padding: 10, gap: 8 }}>
              <If when={props.searchHits().length === 0 && !props.searchBusy()}>
                <Text class="p-3 text-[12px] text-muted-foreground">
                  {searchExecuted() && searchQuery().trim()
                    ? `未找到与「${searchQuery().trim()}」匹配的内容`
                    : "输入关键词回车搜全书，跳转后可一键返回"}
                </Text>
              </If>
              <Each of={props.searchHits()}>
                {(hit) => (
                  <View
                    onPress={() =>
                      props.onJumpTo({
                        cfi: hit().cfi || undefined,
                        page: hit().page || undefined,
                        saveReturnPoint: true,
                      })
                    }
                    role="button"
                    style={{ cursor: "pointer" }}
                    class="rounded-xl border border-border bg-card p-3 gap-1 hover:bg-accent active:opacity-80"
                  >
                    <Text class="text-[11px] font-medium text-sip-accent">
                      {hit().chapter || (hit().page ? `第 ${hit().page} 页` : "匹配位置")}
                    </Text>
                    <Text class="line-clamp-3 text-[12px] leading-[18px] text-foreground">
                      {hit().excerpt}
                    </Text>
                  </View>
                )}
              </Each>
            </Scroll>
          </If>
        </View>
      </If>

      {/* ── TAB 3: 本书笔记（划线批注 | 本书生词） ─── */}
      <If when={props.tab() === "notes"}>
        <View class="flex-1 flex-col overflow-hidden">
          <View class="px-3 py-2 border-b border-border flex-row items-center justify-between bg-white/70 dark:bg-[#161514]">
            <View class="flex-row items-center rounded-lg bg-secondary p-0.5">
              <View
                onPress={() => notesSubTab.set("highlights")}
                role="button"
                style={{ cursor: "pointer" }}
                class={notesSubTab() === "highlights" ? "rounded-md bg-card px-2 py-0.5" : "rounded-md px-2 py-0.5 hover:bg-muted/60 active:opacity-75"}
              >
                <Text class={notesSubTab() === "highlights" ? "text-[11px] font-medium text-foreground" : "text-[11px] text-muted-foreground"}>
                  划线笔记 {bookHighlights().length > 0 ? `(${bookHighlights().length})` : ""}
                </Text>
              </View>
              <View
                onPress={() => notesSubTab.set("vocab")}
                role="button"
                style={{ cursor: "pointer" }}
                class={notesSubTab() === "vocab" ? "rounded-md bg-card px-2 py-0.5" : "rounded-md px-2 py-0.5 hover:bg-muted/60 active:opacity-75"}
              >
                <Text class={notesSubTab() === "vocab" ? "text-[11px] font-medium text-foreground" : "text-[11px] text-muted-foreground"}>
                  本书生词 {bookVocabWords().length > 0 ? `(${bookVocabWords().length})` : ""}
                </Text>
              </View>
            </View>
            <If
              when={notesSubTab() === "highlights"}
              else={
                <SipButton
                  label="闪卡复习"
                  size="xs"
                  variant="secondary"
                  onPress={() => void openKnowledgeHub("vocab")}
                />
              }
            >
              <SipButton label="导出 MD" icon={Copy} variant="secondary" onPress={() => void handleExportBookNote()} />
            </If>
          </View>

          <If when={notesSubTab() === "vocab"}>
            <Scroll class="flex-1" contentStyle={{ padding: 12, gap: 8 }}>
              <If when={bookVocabWords().length === 0}>
                <View class="rounded-xl border border-border bg-card p-4 gap-1.5">
                  <Text class="text-[12.5px] font-semibold text-foreground">还没有收藏本书生词</Text>
                  <Text class="text-[12px] text-muted-foreground">
                    在书页中双击任意英文单词（或划词按 D/S），即可原地查词并一键收藏到本书生词表，书页正文也会自动以细虚线标注。
                  </Text>
                </View>
              </If>
              <Each of={bookVocabWords()}>
                {(w) => (
                  <View
                    onPress={() =>
                      openWordCard(
                        {
                          episodeId: w().episodeId,
                          episodeTitle: w().episodeTitle,
                          showTitle: w().showTitle || undefined,
                          sentence: w().sentence,
                          start: w().start,
                          end: w().end,
                        },
                        w().word,
                      )
                    }
                    role="button"
                    style={{ cursor: "pointer" }}
                    class="rounded-xl border border-border bg-card p-3 gap-1.5 hover:bg-secondary/35 active:opacity-85"
                  >
                    <View class="flex-row items-baseline justify-between gap-2">
                      <View class="flex-row items-baseline gap-2 flex-1 min-w-0">
                        <Text class="text-[13.5px] font-semibold text-foreground">{w().word}</Text>
                        <If when={Boolean(w().ipa)}>
                          <Text class="text-[11px] font-mono text-muted-foreground">{w().ipa}</Text>
                        </If>
                      </View>
                      <If when={Boolean(w().tag)}>
                        <Text class="text-[10px] text-muted-foreground">{w().tag}</Text>
                      </If>
                    </View>
                    <Text class="text-[12px] leading-[18px] text-foreground/85 line-clamp-2">{w().meaning}</Text>
                    <If when={Boolean(w().sentence)}>
                      <Text class="text-[11px] leading-[16px] text-muted-foreground line-clamp-2">{w().sentence}</Text>
                    </If>
                  </View>
                )}
              </Each>
            </Scroll>
          </If>

          <If when={notesSubTab() === "highlights"}>
          <View class="px-3 py-1.5 border-b border-border/70 flex-row items-center gap-1.5 bg-white/50 dark:bg-[#161514]">
            <View
              onPress={() => colorFilter.set("all")}
              role="button"
              style={{ cursor: "pointer" }}
              class={
                colorFilter() === "all"
                  ? "rounded-md bg-primary px-2 py-0.5"
                  : "rounded-md px-2 py-0.5 hover:bg-accent"
              }
            >
              <Text class={colorFilter() === "all" ? "text-[11px] text-primary-foreground" : "text-[11px] text-muted-foreground"}>
                全部
              </Text>
            </View>
            {HIGHLIGHT_PALETTE.map((c) => (
              <View
                onPress={() => colorFilter.set(c.id)}
                role="button"
                style={{
                  cursor: "pointer",
                  width: 16,
                  height: 16,
                  borderRadius: 99,
                  backgroundColor: c.dot,
                  borderWidth: 2,
                  borderColor:
                    colorFilter() === c.id
                      ? activeThemePalette(colorScheme()).ink
                      : "transparent",
                }}
              />
            ))}
          </View>

          <Scroll class="flex-1" contentStyle={{ padding: 12, gap: 10 }}>
            <If when={bookHighlights().length === 0}>
              <View class="rounded-xl border border-border bg-card p-4 gap-2">
                <Text class="text-[12.5px] font-semibold text-foreground">
                  {colorFilter() !== "all" ? "该颜色下暂无划线" : "还没有本书划线或笔记"}
                </Text>
                <Text class="text-[12px] text-muted-foreground">
                  {colorFilter() !== "all"
                    ? "切换到全部颜色查看本书其他划线。"
                    : "在左侧书页划选任意文字，即可五色高亮、写批注、翻译收录或保存 AI 回答。"}
                </Text>
                <If when={colorFilter() !== "all"}>
                  <SipButton
                    label="查看全部颜色"
                    size="xs"
                    variant="secondary"
                    onPress={() => colorFilter.set("all")}
                  />
                </If>
              </View>
            </If>
            <Each of={bookHighlights()}>
              {(hl) => {
                const cleanNote = () => stripHighlightColorTag(hl().note);
                const pal = () => parseHighlightColor(hl().color, hl().note);
                return (
                  <View class="rounded-xl border border-border bg-card p-3.5 gap-2">
                    <View class="flex-row items-center justify-between">
                      <View class="flex-row items-center gap-1.5">
                        <View class="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: pal().dot }} />
                        <Text class="text-[11px] text-muted-foreground">{hl().timeLabel || "书内摘录"}</Text>
                      </View>
                      <View class="flex-row items-center gap-1.5">
                        <If when={hl().sourceKind==="book"}>
                        <View
                          onPress={() => {
                            const url = hl().sourceUrl;
                            if (url.startsWith("sip://book/")) {
                              const qs = url.split("?")[1] || "";
                              const params = new URLSearchParams(qs);
                              props.onJumpTo({
                                cfi: params.get("cfi") || undefined,
                                page: Number(params.get("page")) || undefined,
                                saveReturnPoint: true,
                              });
                            }
                          }}
                          role="button"
                          style={{ cursor: "pointer" }}
                          class="rounded px-1.5 py-0.5 hover:bg-accent"
                        >
                          <Text class="text-[11px] font-medium text-sip-accent">↩ 原文</Text>
                        </View>
                        </If>
                        <View
                          onPress={() =>
                            openPosterForQuote({
                              quoteOrig: hl().quoteOrig,
                              quoteZh: hl().quoteZh || cleanNote(),
                              showTitle: props.book().author || "Sip · 细品",
                              episodeTitle: `《${props.book().title}》`,
                              timeLabel: hl().timeLabel,
                              shareUrl: "",
                            })
                          }
                          role="button"
                          style={{ cursor: "pointer" }}
                          class="p-1 rounded hover:bg-accent"
                        >
                          <Ico icon={ImageIcon} size={11.5} class="text-muted-foreground" />
                        </View>
                        <If when={hl().sourceKind==="book"}><View
                          onPress={() => void deleteHighlightById(hl().id)}
                          role="button"
                          style={{ cursor: "pointer" }}
                          class="p-1 rounded hover:bg-accent"
                        >
                          <Ico icon={Trash2} size={11.5} class="text-muted-foreground" />
                        </View></If>
                      </View>
                    </View>

                    {/* Soft rounded quote block without left vertical accent bar */}
                    <View class={`rounded-lg px-3 py-2 ${pal().cardClass}`}>
                      <Text class="text-[12.5px] leading-[19px] text-[#24231F] dark:text-[#F0EDE6]">
                        {hl().quoteOrig}
                      </Text>
                    </View>

                    <If when={editingNoteId() === hl().id}>
                      <View class="gap-1.5">
                        <Input
                          value={editingNoteVal()}
                          onChange={(e) => { const v = e.value; editingNoteVal.set(v) }}
                          class="h-8 rounded-lg border border-border px-2.5 text-[12px]"
                        />
                        <View class="flex-row justify-end gap-1.5">
                          <SipButton label="取消" variant="secondary" onPress={() => editingNoteId.set(null)} />
                          <SipButton
                            label="保存批注"
                            variant="primary"
                            onPress={async () => {
                              const nextNote = editingNoteVal().trim();
                              await sipApi.updateHighlightNote(hl().id, nextNote);
                              highlights.update((list) =>
                                list.map((x) => (x.id === hl().id ? { ...x, note: nextNote } : x))
                              );
                              editingNoteId.set(null);
                            }}
                          />
                        </View>
                      </View>
                    </If>

                    <If when={hl().sourceKind==="weread" && !!cleanNote()}>
                      <Text class="text-[12px] text-[#78726A]">{cleanNote()}</Text>
                    </If>
                    <If when={hl().sourceKind==="book" && editingNoteId() !== hl().id}>
                      <View
                        onPress={() => {
                          editingNoteId.set(hl().id);
                          editingNoteVal.set(cleanNote());
                        }}
                        role="button"
                        style={{ cursor: "pointer" }}
                      >
                        <If
                          when={Boolean(cleanNote())}
                          else={
                            <Text class="text-[12px] leading-[18px] text-muted-foreground">
                              点击添加批注…
                            </Text>
                          }
                        >
                          <TextView
                            markdown={cleanNote()}
                            styles={{
                              ...chatMarkdownStyles(),
                              root: {
                                ...chatMarkdownStyles().root,
                                fontSize: 12.5,
                                lineHeight: 20,
                              },
                            }}
                            class="text-muted-foreground"
                          />
                        </If>
                      </View>
                    </If>
                  </View>
                );
              }}
            </Each>
          </Scroll>
          </If>
        </View>
      </If>

      {/* ── TAB 4: 知识卡片（读书卡片组） ──────────────────────────────────── */}
      <If when={props.tab() === "cards"}>
        <View class="flex-1 flex-col overflow-hidden p-3.5 gap-3">
          <View class="flex-row items-center justify-between">
            <Text class="text-[12.5px] font-semibold text-foreground">
              知识卡片 {cardsSlides().length > 0 ? `· ${cardIndex() + 1} / ${cardsSlides().length}` : ""}
            </Text>
            <SipButton
              label={
                cardsSlides().length > 0
                  ? activeBookTargetCount() !== loadedBookTargetCount()
                    ? activeBookTargetCount() !== null
                      ? `按 ${activeBookTargetCount()} 张重绘`
                      : "按不限重绘"
                    : "重绘"
                  : activeBookTargetCount() !== null
                    ? `生成 ${activeBookTargetCount()} 张卡片`
                    : "生成卡片"
              }
              loadingLabel="提炼中…"
              loading={() => cardsLoading()}
              icon={RefreshCw}
              size="xs"
              variant={
                cardsSlides().length === 0 || activeBookTargetCount() !== loadedBookTargetCount()
                  ? "primary"
                  : "ghost"
              }
              onPress={() => void handleGenerateBookCards(cardsSlides().length > 0)}
            />
          </View>
          <View class="gap-1.5">
            <View class="flex-row flex-wrap items-center gap-1">
              <Text class="text-[11px] text-muted-foreground mr-1">张数</Text>
              {CARD_COUNT_PRESETS.map((opt) => {
                const active = () =>
                  !bookCustomCountOpen() && activeBookTargetCount() === opt.value;
                return (
                  <View
                    testID={`book-card-count-${opt.id}`}
                    onPress={() => {
                      bookCustomCountOpen.set(false);
                      bookCountOverride.set(opt.value);
                    }}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class={
                      active()
                        ? "rounded-md bg-primary border border-transparent px-2 py-0.5 active:opacity-75"
                        : "rounded-md border border-border bg-card hover:bg-accent px-2 py-0.5 active:opacity-75"
                    }
                  >
                    <Text
                      class={
                        active()
                          ? "text-[10.5px] font-medium text-primary-foreground"
                          : "text-[10.5px] text-muted-foreground"
                      }
                    >
                      {opt.label}
                    </Text>
                  </View>
                );
              })}
              <View
                testID="book-card-count-custom"
                onPress={() => {
                  const cur = activeBookTargetCount();
                  if (cur !== null) bookCustomCountInput.set(String(cur));
                  bookCustomCountOpen.set(true);
                }}
                role="button"
                style={{ cursor: "pointer" }}
                class={
                  isBookCustomCountActive()
                    ? "rounded-md bg-primary border border-transparent px-2 py-0.5 active:opacity-75"
                    : "rounded-md border border-border bg-card hover:bg-accent px-2 py-0.5 active:opacity-75"
                }
              >
                <Text
                  class={
                    isBookCustomCountActive()
                      ? "text-[10.5px] font-medium text-primary-foreground"
                      : "text-[10.5px] text-muted-foreground"
                  }
                >
                  {activeBookTargetCount() !== null &&
                  !isPresetCardCount(activeBookTargetCount())
                    ? `${activeBookTargetCount()} 张`
                    : "自定义"}
                </Text>
              </View>
            </View>
            <If when={isBookCustomCountActive()}>
              <View class="flex-row items-center gap-1.5">
                <View class="flex-1 rounded-lg border border-border bg-card px-2 py-1">
                  <Input
                    testID="book-card-count-input"
                    value={bookCustomCountInput()}
                    placeholder={`输入 ${CARD_COUNT_MIN}–${CARD_COUNT_MAX} 张`}
                    onChange={(e) => bookCustomCountInput.set(e.value)}
                    class="text-[11px] text-foreground"
                  />
                </View>
                <SipButton
                  label="确定"
                  size="xs"
                  variant="secondary"
                  onPress={() => {
                    const parsed = parseInt(bookCustomCountInput().trim(), 10);
                    const clamped = Number.isFinite(parsed)
                      ? normalizeCardTargetCount(parsed)
                      : null;
                    if (clamped === null) {
                      notify(`请输入 ${CARD_COUNT_MIN} 到 ${CARD_COUNT_MAX} 之间的整数`, "error");
                      return;
                    }
                    bookCustomCountInput.set(String(clamped));
                    bookCustomCountOpen.set(false);
                    bookCountOverride.set(clamped);
                  }}
                />
              </View>
            </If>
          </View>
          <If when={cardsSlides().length === 0 && !cardsLoading()}>
            <View class="rounded-xl border border-border bg-card p-4 gap-1.5">
              <Text class="text-[12.5px] font-medium text-foreground">提炼本书核心卡片</Text>
              <Text class="text-[12px] leading-[19px] text-muted-foreground">
                结合本书划线与当前章节，生成结构化精读卡片，可随时导出海报分享。
              </Text>
            </View>
          </If>
          <If when={cardsSlides().length > 0}>
            {() => {
              const slide = () => cardsSlides()[cardIndex()] ?? cardsSlides()[0];
              return (
                <View class="flex-1 flex-col gap-3">
                  <Scroll class="flex-1 rounded-2xl border border-[#E6E1D7] dark:border-[#2E2C28] bg-[#FAF8F2] dark:bg-[#1A1917]" contentStyle={{ padding: 18, gap: 10 }}>
                    <Text class="text-[10.5px] font-semibold text-sip-accent uppercase">
                      {slide().kicker || `《${props.book().title}》`}
                    </Text>
                    <Text class="text-[17px] font-bold leading-[24px] text-foreground">
                      {slide().title}
                    </Text>
                    <If when={Boolean(slide().subtitle)}>
                      <Text class="text-[12.5px] text-muted-foreground">{slide().subtitle}</Text>
                    </If>
                    <If when={Boolean(slide().body)}>
                      <Text class="text-[13px] leading-[21px] text-foreground">
                        {slide().body}
                      </Text>
                    </If>
                    <Each of={slide().bullets || []}>
                      {(b) => (
                        <View class="flex-row gap-2">
                          <Text class="text-[12px] text-sip-accent">•</Text>
                          <Text class="flex-1 text-[12.5px] leading-[19px] text-foreground">
                            {b()}
                          </Text>
                        </View>
                      )}
                    </Each>
                    <If when={Boolean(slide().quote)}>
                      <View class="rounded-xl bg-[#F0ECE2] dark:bg-[#23221F] p-3">
                        <Text class="text-[12.5px] leading-[19px] text-[#2B2822] dark:text-[#E5E0D6]">
                          “{slide().quote}”
                        </Text>
                      </View>
                    </If>
                  </Scroll>
                  <View class="flex-row items-center justify-between">
                    <SipButton
                      label="上一张"
                      variant="secondary"
                      disabled={() => cardIndex() <= 0}
                      onPress={() => cardIndex.update((i) => Math.max(0, i - 1))}
                    />
                    <SipButton
                      label="生成海报"
                      icon={ImageIcon}
                      variant="secondary"
                      onPress={() =>
                        openPosterForQuote({
                          quoteOrig: slide().quote || slide().title,
                          quoteZh: slide().body || slide().bullets.join("；"),
                          showTitle: props.book().author || "读书笔记",
                          episodeTitle: `《${props.book().title}》`,
                          timeLabel: cardsSource(),
                          shareUrl: "",
                        })
                      }
                    />
                    <SipButton
                      label="下一张"
                      variant="secondary"
                      disabled={() => cardIndex() >= cardsSlides().length - 1}
                      onPress={() => cardIndex.update((i) => Math.min(cardsSlides().length - 1, i + 1))}
                    />
                  </View>
                </View>
              );
            }}
          </If>
        </View>
      </If>

      {/* Custom Modal: Save AI Reply As Note */}
      <If when={Boolean(savingNoteKey())}>
        <View class="absolute inset-0 bg-black/35 items-center justify-center p-4">
          <View class="w-full rounded-2xl border border-border bg-card p-4 gap-3 shadow-xl">
            <Text class="text-[14px] font-semibold text-foreground">
              保存 AI 回答到本书笔记
            </Text>
            <Input
              value={savingNoteTitle()}
              onChange={(e) => { const v = e.value; savingNoteTitle.set(v) }}
              placeholder="笔记标题"
              class="h-8 rounded-lg border border-border bg-muted px-2.5 text-[12.5px] text-foreground"
            />
            <View class="flex-row justify-end gap-2">
              <SipButton label="取消" variant="secondary" onPress={() => savingNoteKey.set(null)} />
              <SipButton label="保存" variant="primary" onPress={() => void commitSaveAiReply()} />
            </View>
          </View>
        </View>
      </If>

      {/* Custom Modal: Confirm Delete Chat */}
      <If when={Boolean(confirmDeleteChatId())}>
        <View class="absolute inset-0 bg-black/35 items-center justify-center p-4">
          <View class="w-full rounded-2xl border border-border bg-card p-4 gap-3 shadow-xl">
            <Text class="text-[14px] font-semibold text-foreground">
              删除这条阅读对话？
            </Text>
            <Text class="text-[12px] text-muted-foreground">删除后无法恢复。</Text>
            <View class="flex-row justify-end gap-2">
              <SipButton label="取消" variant="secondary" onPress={() => confirmDeleteChatId.set(null)} />
              <SipButton
                label="确认删除"
                variant="accent"
                onPress={async () => {
                  const id = confirmDeleteChatId();
                  confirmDeleteChatId.set(null);
                  if (!id) return;
                  await sipApi.deleteBookChat(id);
                  const remaining = props.chats().filter((c) => c.id !== id);
                  props.onChatsChanged(remaining);
                  if (activeSessionId() === id) activeSessionId.set(remaining[0]?.id ?? "");
                }}
              />
            </View>
          </View>
        </View>
      </If>

      {/* Custom Modal: Manage Up to 20 Custom Quick Prompts */}
      <If when={promptManagerOpen()}>
        <View class="absolute inset-0 bg-black/40 items-center justify-center p-3">
          <View class="w-full max-h-[85%] rounded-2xl border border-border bg-card p-4 gap-3 shadow-2xl flex-col">
            <View class="flex-row items-center justify-between">
              <Text class="text-[14px] font-semibold text-foreground">
                自定义伴读提示词 ({editPrompts().length}/20)
              </Text>
              <View onPress={() => promptManagerOpen.set(false)} role="button" style={{ cursor: "pointer" }}>
                <Ico icon={X} size={14} class="text-muted-foreground" />
              </View>
            </View>
            <Scroll class="flex-1" contentStyle={{ gap: 8 }}>
              <Each of={editPrompts()}>
                {(item, idx) => (
                  <View class="rounded-xl border border-border p-2.5 gap-1.5">
                    <View class="flex-row items-center gap-2">
                      <View class="flex-1">
                        <Input
                          value={item().name}
                          onChange={(e) => {
                            const v = e.value;
                            editPrompts.update((arr) =>
                              arr.map((p, i) => (i === idx() ? { ...p, name: v } : p))
                            );
                          }}
                          placeholder="按钮名称"
                          class="h-7 rounded border border-border px-2 text-[12px]"
                        />
                      </View>
                      <View
                        onPress={() =>
                          editPrompts.update((arr) => arr.filter((_, i) => i !== idx()))
                        }
                        role="button"
                        style={{ cursor: "pointer" }}
                        class="p-1"
                      >
                        <Ico icon={Trash2} size={12} class="text-[#B91C1C]" />
                      </View>
                    </View>
                    <Input
                      value={item().prompt}
                      onChange={(e) => {
                        const v = e.value;
                        editPrompts.update((arr) =>
                          arr.map((p, i) => (i === idx() ? { ...p, prompt: v } : p))
                        );
                      }}
                      placeholder="实际发送给 AI 的完整 Prompt"
                      class="min-h-[44px] rounded border border-border px-2 py-1 text-[11.5px]"
                    />
                  </View>
                )}
              </Each>
            </Scroll>
            <View class="flex-row items-center justify-between pt-2 border-t border-border">
              <View class="flex-row gap-1.5">
                <SipButton
                  label="新增"
                  icon={Plus}
                  variant="secondary"
                  disabled={() => editPrompts().length >= 20}
                  onPress={() =>
                    editPrompts.update((arr) => [
                      ...arr,
                      { id: `custom-${Date.now()}`, name: "", prompt: "" },
                    ])
                  }
                />
                <SipButton
                  label="恢复默认"
                  icon={RotateCcw}
                  variant="secondary"
                  onPress={async () => {
                    await saveQuickPromptsList(null, true);
                    promptManagerOpen.set(false);
                  }}
                />
              </View>
              <SipButton
                label="保存"
                variant="primary"
                onPress={async () => {
                  await saveQuickPromptsList(editPrompts(), false);
                  promptManagerOpen.set(false);
                }}
              />
            </View>
          </View>
        </View>
      </If>
    </View>
  );
}
