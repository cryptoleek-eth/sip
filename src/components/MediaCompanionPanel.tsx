/**
 * [INPUT]: videoSource 提供原文。useChatVideoGen 隔离单次联网与视频编辑。FontChipStrip 提供字幕/精读/问答本机与内置字体切换。SelectionBar 按精读、导读与问答记录选文。study 核对时间引用并定位原声。DeepReader 负责逐句朗读。Popup 在根层显示菜单。SIP_ACCENT 提供品牌橙。articleImages 提供 Markdown 图片点击直达全局灯箱。depends on nsh primitives (TextView, Input, Scroll), appStore, MediaTranscriptBody, Icons, SipPixelFriend
 * [OUTPUT]: 精读正文与朗读模式互切，Markdown 正文图片支持点击灯箱放大。exports MediaCompanionPanel SubCast-style right panel (.ep-right) with clean underline tabs (字幕/导读/问答), Aa popover, and collapse toggle
 * [POS]: Resizable right companion column of MediaWorkspace paired with MediaWorkspace's left player stage via Splitter
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { DeepReader, readSentences, resumeLine } from "./DeepReader";
import { Popup, popupAnchor } from "./Popup";
import { colorScheme,Overlay,type Bounds } from "nsh";
import {SelectionBar} from "./SelectionTools";
import {companionPassage,type Passage} from "../store/selection";
import {sentenceFor} from "./WordCard";
import { activeThemePalette, SIP_ACCENT } from "../utils/tokens";
import { t } from "../utils/i18n";
import { cleanup, Clipboard, computed, effect, Scroll, signal, Text, View, type ViewRef } from "nsh";
import { citeTimes,hasCue,playbackTime,showCiteStamps } from "../store/study";
import { sipApi } from "../api/client";
import { buildChatPdfHtml, buildEpisodePdfHtml } from "../utils/exportPdfHtml";
import { Input, TextView } from "nsh/base";
import {
  activeEpisodeDetail,
  askActiveEpisode,
  cancelEpisodeChatPrep,
  cancelMediaAiJob,
  clipExternalLinkToFolder,
  companionPrefs,
  episodeChatPrep,
  episodeChatStream,
  episodeDeepStream,
  episodeGuideStream,
  escapeDismissTick,
  fallbackEpisodeChatToNotes,
  generateActiveDeepArticle,
  generateActiveGuide,
  getMediaAiJob,
  hasAiReady,
  mediaBusyLabel,
  mediaPanelWidth,
  notify,
  notifyFileSaved,
  openEpisode,
  openSettingsPage,
  requestChatFocus,
  resetTypographyScope,
  sipSettings,
  translatedTitles,
  unifiedSettings,
  updateCompanionPrefs,
  updateSipTypography,
} from "../store/appStore";
import { recognition } from "../store/transcription";
import type { EpisodeDetail } from "../types";
import { openMarkdownImageLightbox } from "../utils/articleImages";
import { resolveFontFamily } from "../utils/fonts";
import { formatDuration } from "../utils/format";
import {
  BookOpen,
  Volume2,
  Check,
  Columns2,
  Copy,
  Download,
  Feather,
  Ico,
  Layers,
  MessageSquare,
  PanelRightClose,
  RefreshCw,
  Rows2,
  Send,
  Subtitles,
} from "./Icons";
import { MEDIA_PROMPTS, AiChatEmptyIntro, AiStreamCaret } from "./AiChatEmptyIntro";
import { AiArtifactMessage } from "./AiArtifactCard";
import {
  AiAnswerActionBar,
  AiFollowUpChips,
  AiQuestionNavRail,
  AiSourceStack,
  AiThinkingPill,
  AiUnifiedComposer,
  buildDiagramPromptFromAnswer,
  extractAnswerSources,
  detectImageIntent,
  parseImageCommand,
  type AiComposerMode,
  type ImageAspectRatio,
} from "./AiChatPrimitives";
import { AiUserMessageBubble } from "./AiUserMessageBubble";
import { AsrQuickPickerPill } from "./AsrQuickPickerPill";
import { expandSlashQuickPrompt } from "../utils/quickPrompts";
import { useChatImageGen } from "../utils/useChatImageGen";
import { mediaVideoSource } from "../utils/videoSource";
import { useChatVideoGen } from "../utils/useChatVideoGen";
import type { AiImageArtifactData } from "../utils/imageArtifacts";
import { type VideoAction, detectVideoIntent, extractPublicTopicHint, shouldSuggestVideoForAnswer, type VideoAspectRatio } from "../utils/videoArtifacts";
import { ImageGenErrorCard, ImageGenProgressBar } from "./AiImageArtifactCard";
import { VideoGenErrorCard, VideoGenProgressBar } from "./VideoGenPopover";
import { VideoGenSetupDialog } from "./VideoGenSetupDialog";
import { FontChipStrip } from "./FontPicker";
import { MediaCardDeckPanel } from "./MediaCardDeckPanel";
import { SipTooltip } from "./SipTooltip";
import { MediaTranscriptBody } from "./MediaTranscriptBody";
import { SipAiCraftStage } from "./SipAiCraftStage";
import { SipPixelFriend } from "./SipPixelFriend";
import { SipSpinner } from "./SipArt";
import { SipButton } from "./SipButton";

export type CompanionTab = "transcript" | "deep" | "cards" | "guide" | "chat";

export interface MediaCompanionPanelProps {
  detail: () => EpisodeDetail;
  width?: () => number;
  activeTab: () => CompanionTab;
  setActiveTab: (t: CompanionTab) => void;
  activeSegmentIndex: () => number;
  autoFetchingSub: () => boolean;
  enginePickerOpen: () => boolean;
  setEnginePickerOpen: (v: boolean) => void;
  onSeek: (sec: number) => void;
  onCollapse: () => void;
  stopReading:()=>number;
  beforeReading:()=>void;
}

const mediaLinkContextMenu = [
  { id: "openLink", label: "打开链接" },
  { id: "copyLink", label: "复制链接" },
  { id: "clipLink", label: "抓取" },
  { id: "copy" },
];

function handleMediaLinkContextMenu(e: { id: string; url?: string | null }) {
  if (e.id !== "clipLink") return;
  const u = (e.url || "").trim();
  if (u.startsWith("http://") || u.startsWith("https://")) {
    void clipExternalLinkToFolder(u);
  } else {
    notify("请右键点击外部链接进行抓取", "error");
  }
}

export function MediaCompanionPanel(props: MediaCompanionPanelProps) {
  const selected=signal<{passage:Passage;bounds:Bounds}|null>(null);
  const closeSelection=()=>selected.set(null);
  effect(()=>{props.detail().episode.id;props.activeTab();closeSelection();});
  function selectText(section:string,content:string,e:{dragging:boolean;text:string;start?:number|null;pageBounds?:Bounds|null}){
    const text=e.text.trim();
    if(e.dragging||!text||!e.pageBounds)return;
    const sentence=sentenceFor(content,text,e.start);
    selected.set({passage:companionPassage(props.detail(),section,text,sentence,e.start),bounds:e.pageBounds});
  }
  function jumpToCue(e:{url:string}){
    const match=/^#sip-jump-(\d+)$/.exec(e.url);
    const d=props.detail();
    if(match && hasCue(d,Number(match[1]))){
      reading.set(null);
      props.onSeek(playbackTime(Number(match[1]),d.study));
    }
  }
  const aaOpenAnchor = popupAnchor();
  const aaOpen = signal(false);
  const questionInput = signal("");
  const resetNextChat = signal(false);
  const aiChatMode = signal<AiComposerMode>("ask");
  const mediaImageGen = useChatImageGen(() => `media:${props.detail().episode.id}`);
  const mediaVideoGen = useChatVideoGen(() => `media:${props.detail().episode.id}`);

  function appendPersistedMediaTurn(
    epId: string,
    turn: { role: "user" | "assistant"; content: string; model?: string; createdAt?: number }
  ) {
    const createdAt = turn.createdAt ?? Date.now();
    activeEpisodeDetail.update((cur) => {
      if (!cur || cur.episode.id !== epId) return cur;
      return {
        ...cur,
        chat: [...cur.chat, { role: turn.role, content: turn.content, model: turn.model }],
      };
    });
    void sipApi
      .appendChatTurns({
        targetKey: `media:${epId}`,
        turns: [{ role: turn.role, content: turn.content, model: turn.model, createdAt }],
      })
      .catch(() => {});
  }

  async function runMediaVideoGen(
    promptText: string,
    displayUserLabel?: string,
    action?: VideoAction
  ) {
    const ep = props.detail().episode;
    const cleanPrompt =
      promptText.trim() || `请将这期节目《${ep.title}》做成一条有洞见、有创意的讲解短视频`;
    if (mediaVideoGen.busy()) return;
    appendPersistedMediaTurn(ep.id, {
      role: "user",
      content: displayUserLabel || `/视频 ${cleanPrompt}`,
    });
    const images: Array<{ url: string; caption?: string }> = [];
    const cover = ep.cover || props.detail().show?.cover;
    if (cover) images.push({ url: cover, caption: ep.title });
    await mediaVideoGen.start({
      targetKey: `media:${ep.id}`,
      prompt: cleanPrompt,
      title: ep.title,
      source: mediaVideoSource(props.detail()),
      contentKind: "media",
      images,
      action,
      onOpen: () => {
        requestChatFocus(`media:${ep.id}`);
        void openEpisode(ep.id);
      },
      onSuccess: (markdown, modelLabel) => {
        appendPersistedMediaTurn(ep.id, {
          role: "assistant",
          content: markdown,
          model: modelLabel,
        });
      },
      onError: (errMd) => {
        appendPersistedMediaTurn(ep.id, {
          role: "assistant",
          content: errMd,
          model: "VideoGen",
        });
      },
    });
  }
  const aiDrawingTurnIdx = signal<number | null>(null);
  const jumpedChatIdx = signal<number | null>(null);
  const mediaTurnRefs = new Map<number, ViewRef>();
  let mediaJumpTimer: ReturnType<typeof setTimeout> | null = null;
  cleanup(() => {
    if (mediaJumpTimer) clearTimeout(mediaJumpTimer);
  });
  const localImageTurns = signal<Array<{ episodeId: string; role: "user" | "assistant"; content: string; model?: string; createdAt?: number }>>([]);
  const combinedMediaChat = computed(() => {
    const epId = props.detail().episode.id;
    const extra = localImageTurns().filter((t) => t.episodeId === epId);
    return [...props.detail().chat, ...extra];
  });

  async function runMediaImageGen(
    promptText: string,
    displayUserLabel?: string,
    turnIdx?: number,
    overrideRatio?: ImageAspectRatio,
    rawPrompt?: string
  ) {
    if (!promptText.trim() || mediaImageGen.busy()) return;
    if (overrideRatio) mediaImageGen.setRatio(overrideRatio);
    const d = props.detail();
    const epId = d.episode.id;
    if (turnIdx !== undefined) aiDrawingTurnIdx.set(turnIdx);
    appendPersistedMediaTurn(epId, {
      role: "user",
      content: displayUserLabel || `/画图 ${promptText}`,
    });
    try {
      const transcriptPreview = (d.transcript?.segments ?? [])
        .slice(0, 40)
        .map((c) => c.text)
        .join(" ");
      await mediaImageGen.start({
        targetKey: `media:${epId}`,
        prompt: promptText,
        rawPrompt: rawPrompt || promptText,
        title: d.episode.title,
        body: d.guide || transcriptPreview,
        kindLabel: "节目",
        aspectRatio: overrideRatio,
        onOpen: () => {
          requestChatFocus(`media:${epId}`);
          void openEpisode(epId);
        },
        onSuccess: (markdown, modelLabel) => {
          appendPersistedMediaTurn(epId, {
            role: "assistant",
            content: markdown,
            model: modelLabel,
          });
        },
        onError: (errMd) => {
          appendPersistedMediaTurn(epId, {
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

  function handleRedrawMediaImage(image: AiImageArtifactData, nextRatio: ImageAspectRatio) {
    const basePrompt = image.rawPrompt || image.prompt || `《${props.detail().episode.title}》核心视觉图解`;
    void runMediaImageGen(basePrompt, `按 ${nextRatio} 重画图解`, undefined, nextRatio, basePrompt);
  }

  function handleMediaImageToVideo(image: AiImageArtifactData) {
    const vidRatio: VideoAspectRatio = image.aspectRatio === "4:3" ? "16:9" : image.aspectRatio;
    mediaVideoGen.updateOptions({ aspectRatio: vidRatio });
    void runMediaVideoGen(
      image.rawPrompt || image.prompt || `请基于《${props.detail().episode.title}》生成一条知识讲解短视频`,
      `按 ${vidRatio} 将图解延伸为讲解视频`
    );
  }

  async function submitMediaQuestion(raw?: string) {
    const rawQ = (raw ?? questionInput()).trim();
    if (!rawQ || liveChatStream() || liveChatPrep()) return;
    if (!raw) questionInput.set("");
    const q = expandSlashQuickPrompt(rawQ, "media") ?? rawQ;
    const vidIntent = detectVideoIntent(q);
    if (aiChatMode() === "video" || vidIntent.mode === "direct") {
      const promptText = vidIntent.mode === "direct" ? vidIntent.prompt : q;
      await runMediaVideoGen(promptText, q);
      return;
    }
    const intent = detectImageIntent(q);
    if (aiChatMode() === "draw" || intent.mode === "direct") {
      const promptText = intent.mode === "direct" ? intent.prompt : (parseImageCommand(q) || q);
      await runMediaImageGen(promptText, q, undefined, undefined, q);
      return;
    }
    const shouldReset = resetNextChat();
    resetNextChat.set(false);
    await askActiveEpisode(props.detail().episode.id, q, shouldReset);
    if (intent.mode === "with_answer") {
      const msgs = props.detail().chat;
      const last = [...msgs].reverse().find((m) => m.role === "assistant" && m.content.trim());
      if (last) {
        await runMediaImageGen(
          buildDiagramPromptFromAnswer(last.content, props.detail().episode.title),
          "自动配图",
          undefined,
          undefined,
          q
        );
      }
    }
  }
  const copiedDeep = signal(false);
  const exportingPdf = signal<"deep" | "guide" | "chat" | null>(null);
  const exportedPdf = signal<"deep" | "guide" | "chat" | null>(null);
  const deepProgress = signal(0);
  const guideProgress = signal(0);
  const reading=signal<{id:string;lines:string[]}|null>(null);

  async function runExportPdf(kind: "deep" | "guide" | "chat", title: string, html: string) {
    if (exportingPdf()) return;
    exportingPdf.set(kind);
    try {
      const res = await sipApi.exportPdf(title, html);
      exportedPdf.set(kind);
      notifyFileSaved(`已导出 PDF：${res.path.split("/").pop() || res.path}`, res.path);
      setTimeout(() => {
        if (exportedPdf() === kind) exportedPdf.set(null);
      }, 2200);
    } catch (e) {
      notify(`导出 PDF 失败：${String(e)}`, "error");
    } finally {
      exportingPdf.set(null);
    }
  }
  let soundTick=props.stopReading();
  let lastEscTick = escapeDismissTick();

  effect(() => {
    const t = escapeDismissTick();
    if (t !== lastEscTick) {
      lastEscTick = t;
      aaOpen.set(false);
    }
  });

  const readFontFamily = computed(() => resolveFontFamily(companionPrefs().readFont));
  const chatFontFamily = computed(() => resolveFontFamily(companionPrefs().chatFont));
  const subMode = computed(() => sipSettings().subtitleMode || "bilingual");
  const zhFirst = computed(() => (sipSettings().subtitleOrder || "zh-first") === "zh-first");
  const isSideLayout = computed(() => (sipSettings().mediaLayout || "side") === "side");
  const subFontSize = computed(() => sipSettings().subtitleFontSize || 15);
  const videoOverlayOn = computed(() => sipSettings().videoSubtitleOverlay !== false);

  const activeDeepJob = computed(() => getMediaAiJob("deep", props.detail().episode.id));
  const activeGuideJob = computed(() => getMediaAiJob("guide", props.detail().episode.id));
  const liveDeepStreamText = computed(() => {
    const s = episodeDeepStream();
    return s && s.episodeId === props.detail().episode.id && s.text.length > 0 ? s.text : null;
  });
  const liveGuideStreamText = computed(() => {
    const s = episodeGuideStream();
    return s && s.episodeId === props.detail().episode.id && s.text.length > 0 ? s.text : null;
  });
  const liveChatStream = computed(() => {
    const s = episodeChatStream();
    return s && s.episodeId === props.detail().episode.id ? s : null;
  });
  const liveChatPrep = computed(() => {
    const p = episodeChatPrep();
    return p && p.episodeId === props.detail().episode.id ? p : null;
  });
  const hasTranscript = computed(() => Boolean(props.detail().transcript?.segments?.length));
  const missingTranscriptHint = computed(() => {
    if (hasTranscript()) return null;
    if (props.autoFetchingSub()) return "正在查找官方与共享字幕…";
    const rec = recognition(unifiedSettings());
    if (rec.unavailable) {
      return `尚无逐字稿 · ${rec.requestedName} 未配置密钥，请先配置或切回本机模型`;
    }
    return `尚无逐字稿 · 生成时将自动用 ${rec.shortLabel} 转写`;
  });

  effect(() => {
    void props.detail().episode.id;
    resetNextChat.set(false);
    deepProgress.set(0);
    guideProgress.set(0);
  });

  function AiStageProgressCard(pProps: {
    kind: "deep" | "guide";
    modelLabel: string;
    compact?: boolean;
    queueStatus?: () => string;
    onCancel?: () => void;
  }) {
    return (
      <SipAiCraftStage
        kind={pProps.kind}
        modelLabel={pProps.modelLabel}
        compact={pProps.compact}
        queueStatus={pProps.queueStatus}
        onCancel={pProps.onCancel}
      />
    );
  }

  /** Publication-grade Chinese editorial styles for Deep Read & AI Guide (SubCast ReadPrefs independent settings). */
  const editorialMarkdownStyles = computed(() => {
    const prefs = companionPrefs();
    const fs = prefs.readFontSize;
    const lh = Math.round(fs * prefs.readLineHeight);
    const ff = readFontFamily();
    const pal = activeThemePalette(colorScheme());
    return {
      root: {
        fontSize: fs,
        lineHeight: lh,
        fontFamily: ff,
        letterSpacing: prefs.readLetterSpacing,
      },
      paragraph: {
        marginBottom: Math.round(fs * prefs.readParaSpacing),
      },
      heading: {
        fontFamily: ff,
        color: pal.ink,
        fontWeight: "600" as const,
        marginTop: Math.round(fs * 1.7),
        marginBottom: Math.round(fs * 0.65),
      },
      heading1: {
        fontSize: Math.round(fs * 1.32),
        lineHeight: Math.round(fs * 1.78),
      },
      heading2: {
        fontSize: Math.round(fs * 1.18),
        lineHeight: Math.round(fs * 1.62),
      },
      heading3: {
        fontSize: Math.round(fs * 1.06),
        lineHeight: Math.round(fs * 1.52),
      },
      blockquote: {
        borderWidth: 0,
        backgroundColor: pal.list,
        color: pal.muted,
        borderRadius: 12,
        paddingLeft: 16,
        paddingRight: 16,
        paddingTop: 13,
        paddingBottom: 13,
        marginTop: 8,
        marginBottom: 18,
      },
      list: {
        marginBottom: 16,
      },
      listItem: {
        marginBottom: 8,
        lineHeight: Math.round(fs * 1.82),
      },
      listMarker: {
        color: SIP_ACCENT.link(colorScheme()),
      },
      link: {
        color: SIP_ACCENT.link(colorScheme()),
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
        marginBottom: 16,
      },
      image: {
        maxWidth: "100%" as const,
        objectFit: "contain" as const,
        borderRadius: 10,
        marginTop: 12,
        marginBottom: 12,
        cursor: "zoom-in" as const,
      },
    };
  });

  const chatMarkdownStyles = computed(() => {
    const prefs = companionPrefs();
    const fs = prefs.chatFontSize;
    const pal = activeThemePalette(colorScheme());
    return {
      root: {
        fontSize: fs,
        lineHeight: Math.round(fs * prefs.chatLineHeight),
        fontFamily: chatFontFamily(),
        letterSpacing: prefs.chatLetterSpacing,
      },
      paragraph: {
        marginBottom: Math.round(fs * prefs.chatParaSpacing),
      },
      blockquote: {
        borderWidth: 0,
        backgroundColor: pal.list,
        color: pal.muted,
        borderRadius: 10,
        paddingLeft: 13,
        paddingRight: 13,
        paddingTop: 9,
        paddingBottom: 9,
        marginTop: 6,
        marginBottom: 12,
      },
      link: {
        color: SIP_ACCENT.link(colorScheme()),
      },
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
        marginBottom: 10,
      },
    };
  });

  function estimateReadMeta(md: string, streaming = false): string {
    const clean = md.replace(/[#*_`>\-\s]/g, "");
    const chars = clean.length;
    if (streaming) {
      return chars > 0 ? `已写 ${chars.toLocaleString()} 字` : "准备中";
    }
    const mins = Math.max(1, Math.round(chars / 420));
    return `${mins} 分钟 · ${chars.toLocaleString()} 字`;
  }

  /** Strips a redundant leading H1 heading when it duplicates the episode title already shown in our editorial masthead. */
  function cleanLeadingTitle(md: string): string {
    return md.replace(/^\s*#\s+[^\n]+\n+/, "").trimStart();
  }

  // In SubCast's "below" mode, transcript sits under the video so the right panel opens on Deep Read / Guide / Q&A
  const shownTab = computed<CompanionTab>(() => {
    const t = props.activeTab();
    if (!isSideLayout() && t === "transcript") return "deep";
    return t;
  });
  effect(()=>{
    const n=props.stopReading();
    if(n!==soundTick || shownTab()!=="deep" || (reading() && reading()?.id!==props.detail().episode.id))reading.set(null);
    soundTick=n;
  });

  // Optional auto-generation when user explicitly enables autoGenerateDeep / autoGenerateGuide in Settings
  const autoDeepTriggered = new Set<string>();
  const autoGuideTriggered = new Set<string>();
  effect(() => {
    const tab = shownTab();
    const det = props.detail();
    const epId = det.episode.id;
    const hasSub = Boolean(det.transcript && det.transcript.segments.length > 0);
    if (!epId || !hasSub || !hasAiReady()) return;

    if (
      tab === "deep" &&
      sipSettings().autoGenerateDeep === true &&
      !det.deepArticle &&
      !liveDeepStreamText() &&
      !activeDeepJob() &&
      !autoDeepTriggered.has(epId)
    ) {
      autoDeepTriggered.add(epId);
      void generateActiveDeepArticle(epId, false);
    } else if (
      tab === "guide" &&
      sipSettings().autoGenerateGuide === true &&
      !det.guide &&
      !liveGuideStreamText() &&
      !activeGuideJob() &&
      !autoGuideTriggered.has(epId)
    ) {
      autoGuideTriggered.add(epId);
      void generateActiveGuide(epId, false);
    }
  });

  const panelW = () => (props.width ? props.width() : mediaPanelWidth());
  const headerW = signal(0);
  const effectiveHeaderW = () => (headerW() > 0 ? headerW() : panelW());

  const tabDisplayMode = (): "full" | "active-only" | "icons-only" => {
    const w = effectiveHeaderW();
    const fiveTabs = isSideLayout();
    if (fiveTabs) {
      if (w >= 404) return "full";
      if (w >= 296) return "active-only";
      return "icons-only";
    }
    if (w >= 340) return "full";
    if (w >= 260) return "active-only";
    return "icons-only";
  };

  function UnderlineTab(tabProps: { id: CompanionTab; label: string; icon: string }) {
    const active = () => shownTab() === tabProps.id;
    const showLabel = () => {
      const mode = tabDisplayMode();
      return mode === "full" || (mode === "active-only" && active());
    };
    return (
      <View
        onPress={() => props.setActiveTab(tabProps.id)}
        role="button"
        accessibilityLabel={tabProps.label}
        tooltip={<SipTooltip label={tabProps.label} disabled={showLabel} />}
        class={
          showLabel()
            ? "h-full flex-row items-center gap-1 px-2 hover:bg-muted/50 active:opacity-75"
            : "h-full w-8 flex-row items-center justify-center hover:bg-muted/50 active:opacity-75"
        }
        style={{
          cursor: "pointer",
          flexShrink: 0,
          borderBottomWidth: 2,
          borderBottomColor: active() ? SIP_ACCENT.mark : "transparent",
        }}
      >
        <Ico
          icon={tabProps.icon}
          size={showLabel() ? 12.5 : 14}
          class={
            active()
              ? SIP_ACCENT.text
              : "text-muted-foreground"
          }
        />
        <If when={showLabel()}>
          <Text
            class={
              active()
                ? "text-[12.5px] font-medium text-foreground"
                : "text-[12.5px] font-medium text-muted-foreground"
            }
          >
            {tabProps.label}
          </Text>
        </If>
      </View>
    );
  }

  return (
    <View
      class="bg-background flex-col overflow-hidden relative"
      style={{ width: panelW(), flexShrink: 0 }}
    >
      <If when={selected()}>{sel=>
        <Overlay anchor={sel().bounds} placement="top" offset={8} margin={12} onCancel={closeSelection} onPressOutside={closeSelection}>
          <SelectionBar prefix="companion" passage={()=>sel().passage} close={closeSelection}
            canLookup={/[a-zA-Z]/.test(sel().passage.quote.quoteOrig)}/>
        </Overlay>}
      </If>
      {/* SubCast-Style Right Panel Header: Responsive Underline Tabs (字幕 | 精读 | 卡片 | 导读 | 问答) + Aa + Collapse */}
      <View
        desktop={{ windowDrag: true }}
        onLayout={(e) => {
          const w = Math.round(e.bounds.size.width);
          if (w > 0 && w !== headerW()) headerW.set(w);
        }}
        class="flex-row items-center justify-between px-2.5 border-b border-border overflow-hidden"
        style={{ height: 44 }}
      >
        <View class="flex-row items-center gap-0.5 h-full flex-1 min-w-0 overflow-hidden">
          <If when={isSideLayout()}>
            <UnderlineTab id="transcript" label={t("media.tabTranscript")} icon={Subtitles} />
          </If>
          <UnderlineTab id="deep" label={t("media.tabDeep")} icon={BookOpen} />
          <UnderlineTab id="cards" label={t("media.tabCards")} icon={Layers} />
          <UnderlineTab id="guide" label={t("media.tabGuide")} icon={Feather} />
          <UnderlineTab id="chat" label={t("media.tabChat")} icon={MessageSquare} />
        </View>

        <View class="flex-row items-center gap-1" style={{ flexShrink: 0 }}>
          <If when={shownTab() !== "cards"}>
            <View ref={aaOpenAnchor.ref}
              onPress={() => aaOpen.update((v) => !v)}
              role="button"
              accessibilityLabel="伴读排版设置"
              tooltip={<SipTooltip label="排版设置" disabled={aaOpen} />}
              style={{ cursor: "pointer" }}
              class={
                aaOpen()
                  ? "rounded-md bg-muted px-2 py-1"
                  : "rounded-md px-2 py-1 hover:bg-muted active:opacity-75"
              }
            >
              <Text class="text-[12px] font-semibold text-muted-foreground">Aa</Text>
            </View>
          </If>
          <View
            onPress={() => {
              aaOpen.set(false);
              props.onCollapse();
            }}
            role="button"
            accessibilityLabel="收起伴读栏"
            tooltip={<SipTooltip label="收起伴读栏" />}
            style={{ cursor: "pointer" }}
            class="p-1.5 rounded-md hover:bg-muted active:opacity-75"
          >
            <Ico icon={PanelRightClose} size={15} class="text-muted-foreground" />
          </View>
        </View>
      </View>

      {/* SubCast Context-Aware Aa Customization Popover (adapts per active tab: 字幕 / 精读·导读 / 问答) */}
      <If when={aaOpen() && shownTab() !== "cards"}>
        <Popup anchor={aaOpenAnchor} close={()=>aaOpen.set(false)}>
          <View
            class="rounded-xl border border-border bg-card p-3.5 gap-3 shadow-lg"
            style={{ width: 296 }}
          >
            {/* Context 1: 字幕排版 */}
            <If when={shownTab() === "transcript"}>
              <View class="gap-3">
                <View class="flex-row items-center justify-between pb-1 border-b border-border">
                  <View class="flex-row items-center gap-1.5">
                    <Text class="text-[11.5px] font-semibold text-foreground">
                      {t("media.subtitleTypography")}
                    </Text>
                    <Text class="text-[10px] text-muted-foreground">{t("media.subtitleOnlyHint")}</Text>
                  </View>
                  <View
                    onPress={() => void resetTypographyScope("subtitle")}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class="rounded-md px-1.5 py-0.5 hover:bg-accent active:opacity-75"
                  >
                    <Text class="text-[10.5px] text-sip-accent">恢复默认</Text>
                  </View>
                </View>
                <View class="flex-row items-center justify-between">
                  <Text class="text-[11px] font-medium text-muted-foreground">{t("media.videoOverlayToggle")}</Text>
                  <View
                    onPress={() =>
                      void updateSipTypography({ videoSubtitleOverlay: !videoOverlayOn() })
                    }
                    role="button"
                    style={{ cursor: "pointer" }}
                    class="flex-row items-center gap-1.5"
                  >
                    <Text class="text-[11px] text-muted-foreground">
                      {videoOverlayOn() ? "已开启" : "已关闭"}
                    </Text>
                    <View
                      class={
                        videoOverlayOn()
                          ? "w-4 h-4 rounded bg-sip-dot items-center justify-center"
                          : "w-4 h-4 rounded border border-[#D4D1CB] dark:border-[#3D3B37]"
                      }
                    >
                      <If when={videoOverlayOn()}>
                        <Ico icon={Check} size={10} class="text-white" />
                      </If>
                    </View>
                  </View>
                </View>

                <View class="flex-row items-center justify-between">
                  <Text class="text-[11px] font-medium text-muted-foreground">{t("media.subtitleLanguage")}</Text>
                  <View class="flex-row items-center gap-0.5 rounded-lg bg-muted p-0.5">
                    <Each
                      of={[
                        { id: "bilingual" as const, label: () => t("reader.modeBilingual") },
                        { id: "zh" as const, label: () => t("reader.modeZh") },
                        { id: "en" as const, label: () => t("reader.modeOriginal") },
                      ]}
                    >
                      {(m) => (
                        <View
                          onPress={() => void updateSipTypography({ subtitleMode: m().id })}
                          role="button"
                          style={{ cursor: "pointer" }}
                          class={
                            subMode() === m().id
                              ? "rounded-md bg-background px-2.5 py-0.5"
                              : "rounded-md px-2.5 py-0.5"
                          }
                        >
                          <Text class="text-[11px] text-foreground">{m().label()}</Text>
                        </View>
                      )}
                    </Each>
                  </View>
                </View>

                <View class="flex-row items-center justify-between">
                  <Text class="text-[11px] font-medium text-muted-foreground">{t("media.bilingualOrder")}</Text>
                  <View class="flex-row items-center gap-0.5 rounded-lg bg-muted p-0.5">
                    <View
                      onPress={() => void updateSipTypography({ subtitleOrder: "zh-first" })}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class={
                        zhFirst()
                          ? "rounded-md bg-background px-2.5 py-0.5"
                          : "rounded-md px-2.5 py-0.5"
                      }
                    >
                      <Text class="text-[11px] text-foreground">{t("media.zhFirst")}</Text>
                    </View>
                    <View
                      onPress={() => void updateSipTypography({ subtitleOrder: "orig-first" })}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class={
                        !zhFirst()
                          ? "rounded-md bg-background px-2.5 py-0.5"
                          : "rounded-md px-2.5 py-0.5"
                      }
                    >
                      <Text class="text-[11px] text-foreground">{t("media.origFirst")}</Text>
                    </View>
                  </View>
                </View>

                <View class="flex-row items-center justify-between">
                  <Text class="text-[11px] font-medium text-muted-foreground">播放布局</Text>
                  <View class="flex-row items-center gap-0.5 rounded-lg bg-muted p-0.5">
                    <View
                      onPress={() => void updateSipTypography({ mediaLayout: "side" })}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class={
                        isSideLayout()
                          ? "flex-row items-center gap-1 rounded-md bg-background px-2 py-0.5"
                          : "flex-row items-center gap-1 rounded-md px-2 py-0.5"
                      }
                    >
                      <Ico icon={Columns2} size={11} class="text-muted-foreground" />
                      <Text class="text-[11px] text-foreground">左播右字幕</Text>
                    </View>
                    <View
                      onPress={() => void updateSipTypography({ mediaLayout: "below" })}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class={
                        !isSideLayout()
                          ? "flex-row items-center gap-1 rounded-md bg-background px-2 py-0.5"
                          : "flex-row items-center gap-1 rounded-md px-2 py-0.5"
                      }
                    >
                      <Ico icon={Rows2} size={11} class="text-muted-foreground" />
                      <Text class="text-[11px] text-foreground">上播下字幕</Text>
                    </View>
                  </View>
                </View>

                <FontChipStrip
                  title="字幕字体"
                  modalTitle="播客与视频字幕字体"
                  compact={true}
                  value={() => companionPrefs().subtitleFont}
                  onChange={(subtitleFont) => void updateCompanionPrefs({ subtitleFont })}
                  onBeforeOpenModal={() => aaOpen.set(false)}
                />

                <View class="flex-row items-center justify-between">
                  <Text class="text-[11px] font-medium text-muted-foreground">字幕字号</Text>
                  <View class="flex-row items-center gap-2">
                    <View
                      onPress={() =>
                        void updateSipTypography({ subtitleFontSize: Math.max(12, subFontSize() - 1) })
                      }
                      role="button"
                      style={{ cursor: "pointer" }}
                      class="rounded-md border border-border hover:bg-accent px-2.5 py-0.5"
                    >
                      <Text class="text-[12px] text-foreground">A-</Text>
                    </View>
                    <Text class="text-[12px] font-mono text-foreground">
                      {subFontSize()}px
                    </Text>
                    <View
                      onPress={() =>
                        void updateSipTypography({ subtitleFontSize: Math.min(24, subFontSize() + 1) })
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
                  <Text class="text-[11px] font-medium text-muted-foreground">字幕行高</Text>
                  <View class="flex-row items-center gap-0.5 rounded-lg bg-muted p-0.5">
                    <Each
                      of={[
                        { v: 1.4, label: "紧凑" },
                        { v: 1.6, label: "舒适" },
                        { v: 1.85, label: "舒展" },
                      ]}
                    >
                      {(opt) => (
                        <View
                          onPress={() => void updateCompanionPrefs({ subtitleLineHeight: opt().v })}
                          role="button"
                          style={{ cursor: "pointer" }}
                          class={
                            Math.abs(companionPrefs().subtitleLineHeight - opt().v) < 0.08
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
            </If>

            {/* Context 2: 精读与导读独立排版 (SubCast ReadPrefs.tsx) */}
            <If when={shownTab() === "deep" || shownTab() === "guide"}>
              <View class="gap-3">
                <View class="flex-row items-center justify-between pb-1 border-b border-border">
                  <View class="flex-row items-center gap-1.5">
                    <Text class="text-[11.5px] font-semibold text-foreground">
                      精读与导读排版
                    </Text>
                    <Text class="text-[10px] text-muted-foreground">独立设置</Text>
                  </View>
                  <View
                    onPress={() => void resetTypographyScope("read")}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class="rounded-md px-1.5 py-0.5 hover:bg-accent active:opacity-75"
                  >
                    <Text class="text-[10.5px] text-sip-accent">恢复默认</Text>
                  </View>
                </View>

                <FontChipStrip
                  title="字体"
                  modalTitle="精读与导读字体"
                  compact={true}
                  value={() => companionPrefs().readFont}
                  onChange={(readFont) => void updateCompanionPrefs({ readFont })}
                  onBeforeOpenModal={() => aaOpen.set(false)}
                />

                <View class="flex-row items-center justify-between">
                  <Text class="text-[11px] font-medium text-muted-foreground">字号</Text>
                  <View class="flex-row items-center gap-2">
                    <View
                      onPress={() =>
                        void updateCompanionPrefs({
                          readFontSize: Math.max(14, companionPrefs().readFontSize - 1),
                        })
                      }
                      role="button"
                      style={{ cursor: "pointer" }}
                      class="rounded-md border border-border hover:bg-accent px-2.5 py-0.5"
                    >
                      <Text class="text-[12px] text-foreground">A-</Text>
                    </View>
                    <Text class="text-[12px] font-mono text-foreground">
                      {companionPrefs().readFontSize}px
                    </Text>
                    <View
                      onPress={() =>
                        void updateCompanionPrefs({
                          readFontSize: Math.min(22, companionPrefs().readFontSize + 1),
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
                  <Text class="text-[11px] font-medium text-muted-foreground">行距</Text>
                  <View class="flex-row items-center gap-0.5 rounded-lg bg-muted p-0.5">
                    <Each
                      of={[
                        { v: 1.65, label: "紧凑" },
                        { v: 1.88, label: "适中" },
                        { v: 2.08, label: "舒展" },
                      ]}
                    >
                      {(opt) => (
                        <View
                          onPress={() => void updateCompanionPrefs({ readLineHeight: opt().v })}
                          role="button"
                          style={{ cursor: "pointer" }}
                          class={
                            Math.abs(companionPrefs().readLineHeight - opt().v) < 0.08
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
                        { v: 0.7, label: "紧凑" },
                        { v: 1.1, label: "适中" },
                        { v: 1.5, label: "宽裕" },
                      ]}
                    >
                      {(opt) => (
                        <View
                          onPress={() => void updateCompanionPrefs({ readParaSpacing: opt().v })}
                          role="button"
                          style={{ cursor: "pointer" }}
                          class={
                            Math.abs(companionPrefs().readParaSpacing - opt().v) < 0.1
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
                        { v: 0.4, label: "微松" },
                        { v: 0.9, label: "舒展" },
                      ]}
                    >
                      {(opt) => (
                        <View
                          onPress={() => void updateCompanionPrefs({ readLetterSpacing: opt().v })}
                          role="button"
                          style={{ cursor: "pointer" }}
                          class={
                            Math.abs(companionPrefs().readLetterSpacing - opt().v) < 0.15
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
                  <Text class="text-[11px] font-medium text-muted-foreground">纸面</Text>
                  <View class="flex-row items-center gap-0.5 rounded-lg bg-muted p-0.5">
                    <View
                      onPress={() => void updateCompanionPrefs({ readPaper: "default" })}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class={
                        companionPrefs().readPaper === "default"
                          ? "rounded-md bg-background px-3 py-0.5"
                          : "rounded-md px-3 py-0.5"
                      }
                    >
                      <Text class="text-[11px] text-foreground">默认</Text>
                    </View>
                    <View
                      onPress={() => void updateCompanionPrefs({ readPaper: "paper" })}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class={
                        companionPrefs().readPaper === "paper"
                          ? "rounded-md bg-background px-3 py-0.5"
                          : "rounded-md px-3 py-0.5"
                      }
                    >
                      <Text class="text-[11px] text-foreground">暖纸</Text>
                    </View>
                  </View>
                </View>

                <View class="flex-row items-center justify-between pt-1 border-t border-border">
                  <Text class="text-[11px] font-medium text-muted-foreground">播放布局</Text>
                  <View class="flex-row items-center gap-0.5 rounded-lg bg-muted p-0.5">
                    <View
                      onPress={() => void updateSipTypography({ mediaLayout: "side" })}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class={
                        isSideLayout()
                          ? "flex-row items-center gap-1 rounded-md bg-background px-2 py-0.5"
                          : "flex-row items-center gap-1 rounded-md px-2 py-0.5"
                      }
                    >
                      <Ico icon={Columns2} size={11} class="text-muted-foreground" />
                      <Text class="text-[11px] text-foreground">左播右字幕</Text>
                    </View>
                    <View
                      onPress={() => void updateSipTypography({ mediaLayout: "below" })}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class={
                        !isSideLayout()
                          ? "flex-row items-center gap-1 rounded-md bg-background px-2 py-0.5"
                          : "flex-row items-center gap-1 rounded-md px-2 py-0.5"
                      }
                    >
                      <Ico icon={Rows2} size={11} class="text-muted-foreground" />
                      <Text class="text-[11px] text-foreground">上播下字幕</Text>
                    </View>
                  </View>
                </View>
              </View>
            </If>

            {/* Context 3: AI 问答独立排版 (SubCast chatScale model) */}
            <If when={shownTab() === "chat"}>
              <View class="gap-3">
                <View class="flex-row items-center justify-between pb-1 border-b border-border">
                  <View class="flex-row items-center gap-1.5">
                    <Text class="text-[11.5px] font-semibold text-foreground">
                      AI 问答排版
                    </Text>
                    <Text class="text-[10px] text-muted-foreground">独立设置</Text>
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
                  onBeforeOpenModal={() => aaOpen.set(false)}
                />

                <View class="flex-row items-center justify-between">
                  <Text class="text-[11px] font-medium text-muted-foreground">问答字号</Text>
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
                          chatFontSize: Math.min(18, companionPrefs().chatFontSize + 1),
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
            </If>
          </View>
        </Popup>
      </If>

      {/* Tab 1: Synced Bilingual Transcript */}
      <If when={shownTab() === "transcript"}>
        <MediaTranscriptBody
          detail={props.detail}
          activeSegmentIndex={props.activeSegmentIndex}
          autoFetchingSub={props.autoFetchingSub}
          enginePickerOpen={props.enginePickerOpen}
          setEnginePickerOpen={props.setEnginePickerOpen}
          onSeek={props.onSeek}
        />
      </If>

      {/* Tab 2: SubCast Deep Read (精读长文 — supports Qiaomu Deep, Community Shared & AI Generated) */}
      <If when={shownTab() === "deep"}>
        <If when={reading()}>{session=><DeepReader id={session().id} lines={session().lines} close={()=>reading.set(null)}/>}</If>
        <If when={!reading()}>
        <View class="flex-1 flex-col overflow-hidden">
          <If when={Boolean(liveDeepStreamText() || props.detail().deepArticle)}>
            <View class="h-[2px] w-full bg-border/50">
              <View class="h-full bg-sip-dot" style={{ width: `${Math.round(deepProgress() * 100)}%` }} />
            </View>
          </If>
        <Scroll
          class={
            companionPrefs().readPaper === "paper"
              ? "flex-1 bg-[#FBF8F1] dark:bg-[#161513]"
              : "flex-1"
          }
          contentClass="px-7 py-6 pb-16 items-center"
          onScroll={(e) => {
            const maxY = Math.max(1, e.contentSize.height - e.size.height);
            deepProgress.set(Math.min(1, Math.max(0, e.offset.y / maxY)));
          }}
        >
          <If
            when={liveDeepStreamText() || props.detail().deepArticle}
            else={
              <View class="w-full items-center justify-center py-12 px-4 gap-4">
                <SipPixelFriend kind="deep" />
                <Text class="text-[15px] font-semibold text-foreground">
                  整期深度精读长文
                </Text>
                <If
                  when={hasAiReady()}
                  else={
                    <View class="items-center gap-3 pt-1">
                      <Text class="text-[12px] text-muted-foreground text-center max-w-[280px] leading-[18px]">
                        双语字幕与 Edge 朗读已开箱可用。连接任意大模型或本机 AI Agent 后即可生成整期深度精读。
                      </Text>
                      <View class="flex-row items-center gap-2">
                        <SipButton
                          label="去配置 AI 模型"
                          icon={BookOpen}
                          size="md"
                          variant="primary"
                          onPress={() => openSettingsPage("ai")}
                        />
                        <SipButton
                          label="先看精读示范"
                          size="md"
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
                  <View class="w-full items-center gap-3.5">
                    <If when={!activeDeepJob()}>
                      <SipButton
                        label="生成深度精读"
                        loadingLabel="正在生成精读…"
                        icon={BookOpen}
                        size="md"
                        variant="primary"
                        safetyTimeoutMs={0}
                        loading={() => Boolean(activeDeepJob())}
                        onPress={() => generateActiveDeepArticle(props.detail().episode.id, false)}
                      />
                    </If>
                    <If when={!activeDeepJob() && Boolean(missingTranscriptHint())}>
                      <Text class="text-[11.5px] text-muted-foreground text-center max-w-[300px] leading-[18px]">
                        {missingTranscriptHint()}
                      </Text>
                    </If>
                    <If when={activeDeepJob()}>
                      {(job) => (
                        <AiStageProgressCard
                          kind="deep"
                          modelLabel={job().modelLabel}
                          queueStatus={() => activeDeepJob()?.queueStatus ?? ""}
                          onCancel={() => void cancelMediaAiJob("deep", props.detail().episode.id)}
                        />
                      )}
                    </If>
                  </View>
                </If>
              </View>
            }
          >
            {(article) => {
              const ep = () => props.detail().episode;
              const isStreamingNow = () => Boolean(liveDeepStreamText());
              const lines=computed(()=>isStreamingNow()?[]:readSentences(cleanLeadingTitle(article())));
              const zhTitle = () => {
                const z = translatedTitles()[ep().id];
                return z && z !== ep().title ? z : null;
              };
              return (
                <View class="w-full gap-5" style={{ maxWidth: 640 }}>
                  {/* Editorial Deep Read Masthead */}
                  <View class="gap-2.5 pb-5 border-b border-border">
                    <View class="flex-row items-center justify-between gap-2">
                      <View class="flex-row items-center gap-1.5 flex-1 min-w-0 overflow-hidden">
                        <Text
                          class="text-[11.5px] font-semibold text-sip-accent"
                          style={{ flexShrink: 0 }}
                        >
                          {isStreamingNow() ? "撰写中…" : "精读"}
                        </Text>
                        <Text class="text-[11px] text-[#C8C4BC]" style={{ flexShrink: 0 }}>
                          ·
                        </Text>
                        <Text class="flex-1 min-w-0 line-clamp-1 text-[11.5px] text-muted-foreground">
                          {estimateReadMeta(article(), isStreamingNow())}
                        </Text>
                      </View>
                      <View class="flex-row items-center gap-0.5" style={{ flexShrink: 0 }}>
                        <If when={Boolean(activeDeepJob())}>
                          <SipButton
                            label="停止"
                            size="xs"
                            variant="ghost"
                            onPress={() => void cancelMediaAiJob("deep", ep().id)}
                          />
                        </If>
                        <SipButton
                          label="复制"
                          doneLabel="已复制"
                          icon={Copy}
                          size="xs"
                          variant="ghost"
                          done={copiedDeep}
                          onPress={() => {
                            void Clipboard.write({ text: article() });
                            copiedDeep.set(true);
                            setTimeout(() => copiedDeep.set(false), 2000);
                            notify("已复制精读长文");
                          }}
                        />
                        <SipButton
                          label="PDF"
                          loadingLabel="导出中…"
                          doneLabel="已导出"
                          icon={Download}
                          size="xs"
                          variant="ghost"
                          loading={() => exportingPdf() === "deep"}
                          done={() => exportedPdf() === "deep"}
                          onPress={() => {
                            const html = buildEpisodePdfHtml(props.detail(), "deep", article());
                            void runExportPdf("deep", `${ep().title} - 精读`, html);
                          }}
                        />
                        <SipButton
                          label="重写"
                          loadingLabel="生成中…"
                          icon={RefreshCw}
                          size="xs"
                          variant="ghost"
                          safetyTimeoutMs={0}
                          loading={() => Boolean(activeDeepJob())}
                          onPress={() => generateActiveDeepArticle(ep().id, true)}
                        />
                      </View>
                    </View>

                    <Text
                      class="text-[21px] leading-[31px] font-semibold tracking-tight text-foreground"
                      style={{ fontFamily: readFontFamily() }}
                    >
                      {zhTitle() || ep().title}
                    </Text>
                    <If when={Boolean(zhTitle())}>
                      <Text class="text-[12.5px] leading-snug text-muted-foreground">
                        {ep().title}
                      </Text>
                    </If>
                    <View class="flex-row items-center gap-1.5">
                      <If when={lines().length>0}>
                        <SipButton testID="deep-read" size="xs" variant="secondary" icon={Volume2}
                          label={()=>resumeLine(ep().id,lines())?"继续朗读":"朗读"}
                          onPress={()=>{props.beforeReading();reading.set({id:ep().id,lines:lines()});}}/>
                      </If>
                      <Text class="flex-1 min-w-0 line-clamp-1 text-[11.5px] text-muted-foreground">
                        {[
                          props.detail().show?.title || ep().showTitle || "",
                          ep().duration ? formatDuration(ep().duration) : "",
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </Text>
                    </View>
                  </View>

                  <If when={activeDeepJob() && !isStreamingNow()}>
                    <View class="items-center">
                      <AiStageProgressCard
                        kind="deep"
                        modelLabel={activeDeepJob()?.modelLabel ?? ""}
                        queueStatus={() => activeDeepJob()?.queueStatus ?? ""}
                        onCancel={() => void cancelMediaAiJob("deep", ep().id)}
                      />
                    </View>
                  </If>

                  <TextView
                    onSelectionChange={e=>selectText("AI 精读",article(),e)}
                    markdown={citeTimes(cleanLeadingTitle(article()),props.detail(),showCiteStamps())} onLinkPress={jumpToCue}
                    contextMenu={mediaLinkContextMenu}
                    onContextMenuSelect={handleMediaLinkContextMenu}
                    onImagePress={({ image }) =>
                      openMarkdownImageLightbox(
                        cleanLeadingTitle(article()),
                        image.src
                      )
                    }
                    streamingCaret={isStreamingNow() ? <AiStreamCaret /> : undefined}
                    selectable
                    links="open"
                    styles={editorialMarkdownStyles()}
                    class="text-[#23211E] dark:text-[#EAE6DD]"
                  />
                </View>
              );
            }}
          </If>
        </Scroll>
        </View>
        </If>
      </If>

      {/* Tab 2.5: Inline Joka Xiaohongshu Multi-Card PPT Deck (zero modal overlay!) */}
      <If when={shownTab() === "cards"}>
        <MediaCardDeckPanel episodeId={() => props.detail().episode.id} />
      </If>

      {/* Tab 3: AI Guide */}
      <If when={shownTab() === "guide"}>
        <View class="flex-1 flex-col overflow-hidden">
          <If when={Boolean(liveGuideStreamText() || props.detail().guide)}>
            <View class="h-[2px] w-full bg-border/50">
              <View class="h-full bg-sip-dot" style={{ width: `${Math.round(guideProgress() * 100)}%` }} />
            </View>
          </If>
        <Scroll
          class={
            companionPrefs().readPaper === "paper"
              ? "flex-1 bg-[#FBF8F1] dark:bg-[#161513]"
              : "flex-1"
          }
          contentClass="px-7 py-6 pb-16 items-center"
          onScroll={(e) => {
            const maxY = Math.max(1, e.contentSize.height - e.size.height);
            guideProgress.set(Math.min(1, Math.max(0, e.offset.y / maxY)));
          }}
        >
          <If
            when={liveGuideStreamText() || props.detail().guide}
            else={
              <View class="w-full items-center justify-center py-12 px-4 gap-4">
                <SipPixelFriend kind="guide" />
                <Text class="text-[15px] font-semibold text-foreground">
                  提炼核心观点与时间线
                </Text>
                <If
                  when={hasAiReady()}
                  else={
                    <View class="items-center gap-3 pt-1">
                      <Text class="text-[12px] text-muted-foreground text-center max-w-[280px] leading-[18px]">
                        尚未连接 AI 模型或本机 Agent，配置后即可一键提炼导读与时间线。
                      </Text>
                      <View class="flex-row items-center gap-2">
                        <SipButton
                          label="去配置 AI 模型"
                          icon={Feather}
                          size="md"
                          variant="primary"
                          onPress={() => openSettingsPage("ai")}
                        />
                        <SipButton
                          label="先看精读示范"
                          size="md"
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
                  <View class="w-full items-center gap-3.5">
                    <If when={!activeGuideJob()}>
                      <SipButton
                        label="生成 AI 导读"
                        loadingLabel="正在生成 AI 导读…"
                        icon={Feather}
                        size="md"
                        variant="primary"
                        safetyTimeoutMs={0}
                        loading={() => Boolean(activeGuideJob())}
                        onPress={() => generateActiveGuide(props.detail().episode.id, false)}
                      />
                    </If>
                    <If when={!activeGuideJob() && Boolean(missingTranscriptHint())}>
                      <Text class="text-[11.5px] text-muted-foreground text-center max-w-[300px] leading-[18px]">
                        {missingTranscriptHint()}
                      </Text>
                    </If>
                    <If when={activeGuideJob()}>
                      {(job) => (
                        <AiStageProgressCard
                          kind="guide"
                          modelLabel={job().modelLabel}
                          queueStatus={() => activeGuideJob()?.queueStatus ?? ""}
                          onCancel={() => void cancelMediaAiJob("guide", props.detail().episode.id)}
                        />
                      )}
                    </If>
                  </View>
                </If>
              </View>
            }
          >
            {(guide) => {
              const isStreamingGuide = () => Boolean(liveGuideStreamText());
              return (
                <View class="w-full gap-5" style={{ maxWidth: 640 }}>
                  <View class="flex-row items-center justify-between gap-2 pb-3.5 border-b border-border">
                    <View class="flex-row items-center gap-1.5 flex-1 min-w-0 overflow-hidden">
                      <Text
                        class="text-[12px] font-semibold text-sip-accent"
                        style={{ flexShrink: 0 }}
                      >
                        {isStreamingGuide() ? "提炼中…" : "导读"}
                      </Text>
                      <Text class="text-[11px] text-[#C8C4BC]" style={{ flexShrink: 0 }}>
                        ·
                      </Text>
                      <Text class="flex-1 min-w-0 line-clamp-1 text-[11.5px] text-muted-foreground">
                        {estimateReadMeta(guide(), isStreamingGuide())}
                      </Text>
                    </View>
                    <View class="flex-row items-center gap-0.5" style={{ flexShrink: 0 }}>
                      <If when={Boolean(activeGuideJob())}>
                        <SipButton
                          label="停止"
                          size="xs"
                          variant="ghost"
                          onPress={() => void cancelMediaAiJob("guide", props.detail().episode.id)}
                        />
                      </If>
                      <SipButton
                        label="PDF"
                        loadingLabel="导出中…"
                        doneLabel="已导出"
                        icon={Download}
                        size="xs"
                        variant="ghost"
                        loading={() => exportingPdf() === "guide"}
                        done={() => exportedPdf() === "guide"}
                        onPress={() => {
                          const html = buildEpisodePdfHtml(props.detail(), "guide", guide());
                          void runExportPdf("guide", `${props.detail().episode.title} - 导读`, html);
                        }}
                      />
                      <SipButton
                        label="重写"
                        loadingLabel="提炼中…"
                        icon={RefreshCw}
                        size="xs"
                        variant="ghost"
                        safetyTimeoutMs={0}
                        loading={() => Boolean(activeGuideJob())}
                        onPress={() => generateActiveGuide(props.detail().episode.id, true)}
                      />
                    </View>
                  </View>

                  <If when={activeGuideJob() && !isStreamingGuide()}>
                    <View class="items-center">
                      <AiStageProgressCard
                        kind="guide"
                        modelLabel={activeGuideJob()?.modelLabel ?? ""}
                        queueStatus={() => activeGuideJob()?.queueStatus ?? ""}
                        onCancel={() => void cancelMediaAiJob("guide", props.detail().episode.id)}
                      />
                    </View>
                  </If>

                  <TextView
                    onSelectionChange={e=>selectText("AI 导读",guide(),e)}
                    markdown={citeTimes(guide(),props.detail(),showCiteStamps())} onLinkPress={jumpToCue}
                    contextMenu={mediaLinkContextMenu}
                    onContextMenuSelect={handleMediaLinkContextMenu}
                    onImagePress={({ image }) => openMarkdownImageLightbox(guide(), image.src)}
                    streamingCaret={isStreamingGuide() ? <AiStreamCaret /> : undefined}
                    selectable
                    links="open"
                    styles={editorialMarkdownStyles()}
                    class="text-[#23211E] dark:text-[#EAE6DD]"
                  />
                </View>
              );
            }}
          </If>
        </Scroll>
        </View>
      </If>

      {/* Tab 4: AI Q&A (SubCast-style clean intro + real-time streaming answers) */}
      <If when={shownTab() === "chat"}>
        <View class="flex-1 flex-col overflow-hidden">
          <AiQuestionNavRail
            items={() =>
              resetNextChat()
                ? []
                : combinedMediaChat()
                    .map((t, i) => ({ index: i, role: t.role, label: t.content }))
                    .filter((t) => t.role === "user")
                    .map(({ index, label }) => ({ index, label }))
            }
            activeIndex={() => jumpedChatIdx()}
            onJump={(turnIdx) => {
              jumpedChatIdx.set(turnIdx);
              mediaTurnRefs.get(turnIdx)?.reveal({ vertical: "start", animated: true });
              if (mediaJumpTimer) clearTimeout(mediaJumpTimer);
              mediaJumpTimer = setTimeout(() => jumpedChatIdx.set(null), 1600);
            }}
          />
          <Scroll class="flex-1" contentClass="px-4 py-4 gap-3">
            <If
              when={
                (!resetNextChat() && props.detail().chat.length > 0) ||
                Boolean(liveChatStream()) ||
                Boolean(liveChatPrep())
              }
              else={
                <If
                  when={hasAiReady()}
                  else={
                    <View class="rounded-2xl border border-border bg-card p-4 gap-3 items-start my-2">
                      <View class="gap-1">
                        <Text class="text-[13.5px] font-semibold text-foreground">
                          连接 AI 模型开始问答
                        </Text>
                        <Text class="text-[12px] text-muted-foreground leading-[19px]">
                          配置 DeepSeek / OpenAI / Anthropic 或本机 Coding Agent 后，即可基于完整逐字稿实时对话。
                        </Text>
                      </View>
                      <SipButton
                        label="去配置 AI 模型"
                        size="sm"
                        variant="primary"
                        onPress={() => openSettingsPage("ai")}
                      />
                    </View>
                  }
                >
                  <AiChatEmptyIntro
                    kind="media"
                    disabled={() => Boolean(liveChatStream() || liveChatPrep() || mediaVideoGen.busy())}
                    waitBanner={() =>
                      !hasTranscript() ? (
                        <AsrQuickPickerPill autoFetching={() => props.autoFetchingSub()} />
                      ) : null
                    }
                    onSelect={(prompt) => {
                      const shouldReset = resetNextChat();
                      resetNextChat.set(false);
                      void askActiveEpisode(props.detail().episode.id, prompt, shouldReset);
                    }}
                    onGenerateVideo={() => mediaVideoGen.popoverOpen.set(true)}
                  />
                </If>
              }
            >
              <Each of={combinedMediaChat()}>
                {(turn, idx) => (
                  <View
                    ref={(r) => {
                      if (r) mediaTurnRefs.set(idx(), r);
                      else mediaTurnRefs.delete(idx());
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
                        <AiArtifactMessage
                          markdown={() =>
                            citeTimes(turn().content, props.detail(), showCiteStamps())
                          }
                          onLinkPress={jumpToCue}
                          onSeekSeconds={props.onSeek}
                          onEditVideo={runMediaVideoGen}
                          onRedrawImage={handleRedrawMediaImage}
                          onImageToVideo={handleMediaImageToVideo}
                          onImagePress={({ image }) =>
                            openMarkdownImageLightbox(turn().content, image.src)
                          }
                          styles={chatMarkdownStyles()}
                          class="text-foreground"
                        />
                      }
                    >
                      <AiUserMessageBubble
                        content={() => turn().content}
                        jumped={() => jumpedChatIdx() === idx()}
                        fontSize={() => companionPrefs().chatFontSize}
                        lineHeight={() =>
                          Math.round(
                            companionPrefs().chatFontSize * companionPrefs().chatLineHeight
                          )
                        }
                      />
                    </If>
                    <If when={turn().role === "assistant"}>
                      <AiSourceStack
                        sources={() =>
                          extractAnswerSources(
                            citeTimes(turn().content, props.detail(), showCiteStamps())
                          )
                        }
                        onOpenSource={(href) => jumpToCue({ url: href })}
                      />
                      <AiAnswerActionBar
                        modelLabel={() => turn().model || "AI"}
                        content={() => turn().content}
                        drawing={() => aiDrawingTurnIdx() === idx()}
                        imageRatio={() => mediaImageGen.ratio()}
                        onDrawDiagram={(overrideRatio) =>
                          void runMediaImageGen(
                            buildDiagramPromptFromAnswer(
                              turn().content,
                              props.detail().episode.title
                            ),
                            overrideRatio
                              ? `按 ${overrideRatio} 将上面的回答画成知识图解`
                              : "将上面的回答画成知识图解",
                            idx(),
                            overrideRatio
                          )
                        }
                        videoGenerating={() => mediaVideoGen.busy()}
                        suggestVideo={() => shouldSuggestVideoForAnswer(turn().content)}
                        onGenerateVideo={() => mediaVideoGen.popoverOpen.set(true)}
                      />
                    </If>
                  </View>
                )}
              </Each>
            </If>

            {/* Stage 1/2: Auto-Transcribing before AI Q&A */}
            <If when={liveChatPrep()}>
              {(prep) => {
                const pct = () => Math.max(0, Math.min(100, Math.round((prep().progress ?? 0) * 100)));
                return (
                  <View class="self-start rounded-2xl bg-card border border-border px-3.5 py-3 w-full max-w-[96%] gap-2.5">
                    <View class="flex-row items-center justify-between gap-2">
                      <Text class="text-[12.5px] font-semibold text-foreground flex-1 min-w-0 line-clamp-1">
                        步骤 1/2 · 正在获取逐字稿（{prep().engineLabel}）
                      </Text>
                      <If when={pct() > 0}>
                        <Text class="text-[11.5px] font-medium text-sip-accent">
                          {pct()}%
                        </Text>
                      </If>
                    </View>
                    <Text class="text-[11.5px] text-muted-foreground leading-[17px]">
                      {prep().message || "正在识别音频，完成后将自动继续回答…"}
                    </Text>
                    <View class="h-[4px] w-full rounded-full bg-secondary overflow-hidden">
                      <View
                        class="h-full rounded-full bg-sip-dot"
                        style={{ width: `${Math.max(6, pct())}%` }}
                      />
                    </View>
                    <View class="flex-row items-center gap-2 pt-0.5">
                      <SipButton
                        label="不等转写，先按简介回答"
                        size="xs"
                        variant="secondary"
                        onPress={() => fallbackEpisodeChatToNotes(props.detail().episode.id)}
                      />
                      <SipButton
                        label="取消"
                        size="xs"
                        variant="ghost"
                        onPress={() => void cancelEpisodeChatPrep(props.detail().episode.id)}
                      />
                    </View>
                  </View>
                );
              }}
            </If>

            {/* Live Streaming Episode Q&A Reply */}
            <If when={Boolean(liveChatStream())}>
              <If
                when={Boolean((liveChatStream()?.text.length ?? 0) > 0)}
                else={
                  <AiThinkingPill
                    label={() => mediaBusyLabel() || "AI 正在结合逐字稿思考…"}
                    steps={() => ["检索节目内容", "流式生成回答"]}
                  />
                }
              >
                <View class="self-stretch px-1 py-1.5 gap-1.5">
                  <AiArtifactMessage
                    markdown={() =>
                      citeTimes(liveChatStream()?.text ?? "", props.detail(), showCiteStamps())
                    }
                    streaming={() => true}
                    streamingCaret={<AiStreamCaret />}
                    onLinkPress={jumpToCue}
                    onSeekSeconds={props.onSeek}
                    onImagePress={({ image }) =>
                      openMarkdownImageLightbox(liveChatStream()?.text ?? "", image.src)
                    }
                    styles={chatMarkdownStyles()}
                    class="text-foreground"
                  />
                </View>
              </If>
            </If>

            <If when={mediaImageGen.busy()}>
              <ImageGenProgressBar
                message={() => mediaImageGen.stageMessage()}
                aspectRatio={() => mediaImageGen.currentJob()?.aspectRatio ?? mediaImageGen.ratio()}
              />
            </If>

            <If when={Boolean(mediaImageGen.failedJob())}>
              <ImageGenErrorCard
                message={() => mediaImageGen.failedJob()?.error ?? "生图失败"}
                onRetry={() => void mediaImageGen.retry()}
                onDismiss={() => mediaImageGen.dismissError()}
              />
            </If>

            <If when={mediaVideoGen.busy()}>
              <VideoGenProgressBar
                message={() => mediaVideoGen.stageMessage()}
                progress={mediaVideoGen.progress}
                previewPath={mediaVideoGen.previewPath}
                onCancel={() => void mediaVideoGen.cancel()}
              />
            </If>

            <If when={Boolean(mediaVideoGen.failedJob())}>
              <VideoGenErrorCard
                message={() => mediaVideoGen.failedJob()?.error ?? "视频生成失败"}
                onRetry={() => void mediaVideoGen.retry()}
                onDismiss={() => mediaVideoGen.dismissError()}
              />
            </If>

            <If when={!resetNextChat() && !liveChatStream() && !liveChatPrep() && combinedMediaChat().length > 0}>
              <AiFollowUpChips
                suggestions={() => ["提炼 3 条可执行建议", "这段观点有哪些局限？", "核心论点背后的依据是什么？"]}
                onPick={(p) => submitMediaQuestion(p)}
              />
            </If>
          </Scroll>

          <VideoGenSetupDialog
            open={() => mediaVideoGen.popoverOpen()}
            onClose={() => mediaVideoGen.popoverOpen.set(false)}
            contentTitle={() => props.detail().episode.title}
            contentKindLabel={() => "音视频"}
            sourceLabel={() => hasTranscript() ? "节目字幕" : "现有节目资料（暂无字幕）"}
            suggestedQuery={() => extractPublicTopicHint(props.detail().episode.title)}
            initialTopicPrompt={() => questionInput()}
            options={() => mediaVideoGen.options()}
            onChange={(patch, o) => mediaVideoGen.updateOptions(patch, o)}
            liveJob={() => mediaVideoGen.currentJob()}
            onCancelJob={() => void mediaVideoGen.cancel()}
            busy={() => mediaVideoGen.busy()}
            onGenerate={({ action, topicPrompt }) => {
              const title = props.detail().episode.title;
              const defaultPrompt = `请直接基于《${title}》这期节目的原文与导读核心内容，制作一条通俗、有洞见的知识讲解短视频（聚焦节目核心观点与案例，不要只复述简短对话回复）。`;
              const finalPrompt = topicPrompt
                ? `请基于这期节目《${title}》制作讲解短视频。额外要求：${topicPrompt}`
                : defaultPrompt;
              const label = topicPrompt ? `/视频 ${topicPrompt}` : "根据节目原文生成讲解视频";
              void runMediaVideoGen(finalPrompt, label, action);
              if (questionInput().trim()) questionInput.set("");
              if (aiChatMode() === "video") aiChatMode.set("ask");
            }}
          />

          {/* Unified ChatGPT / Qiaomu-agent Style Composer */}
          <AiUnifiedComposer
            scope="media"
            value={() => questionInput()}
            onChange={(v) => questionInput.set(v)}
            onSubmit={() => submitMediaQuestion()}
            placeholder={() => "就这期节目提问，或让 AI 画图解…"}
            busy={() => Boolean(liveChatStream() || liveChatPrep())}
            mode={() => aiChatMode()}
            onModeChange={(m) => { aiChatMode.set(m); if (m !== "video") mediaVideoGen.popoverOpen.set(false); }}
            ratio={() => mediaImageGen.ratio()}
            onRatioChange={(r) => mediaImageGen.setRatio(r)}
            imageStyle={() => mediaImageGen.style()}
            onImageStyleChange={(s) => mediaImageGen.setStyle(s)}
            onToggleVideoConfig={() => mediaVideoGen.popoverOpen.update((v) => !v)}
            videoConfigOpen={() => mediaVideoGen.popoverOpen()}
            quickPrompts={() => MEDIA_PROMPTS}
            onPickPrompt={(p) => submitMediaQuestion(p)}
            hasTurns={() => !resetNextChat() && combinedMediaChat().length > 0}
            exportingPdf={() => exportingPdf() === "chat"}
            onExportPdf={() => {
              const d = props.detail();
              const html = buildChatPdfHtml(
                d.episode.title,
                d.show?.title || d.episode.showTitle || "",
                d.chat,
                d.episode.link
              );
              void runExportPdf("chat", `${d.episode.title} - 问答`, html);
            }}
            onClear={() => {
              resetNextChat.set(true);
              localImageTurns.update((list) =>
                list.filter((t) => t.episodeId !== props.detail().episode.id)
              );
              notify("下一条消息将开启新对话");
            }}
          />
        </View>
      </If>
    </View>
  );
}
