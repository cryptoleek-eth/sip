/**
 * [INPUT]: depends on nsh primitives (Clipboard, Text, View), AmbientConnection from ../types, formatRelativeTime from ../utils/format, SIP_ACCENT/SIP_LAYOUT from ../utils/tokens, Icons (no sparkles), SipArt (SipSpinner), and SipTooltip
 * [OUTPUT]: exports AmbientRecallPill (quiet top-bar active-recall indicator with edge-safe tooltip), AmbientRecallSection (right-panel cross-modal cards), AmbientRecallEndSection (end-of-article primary reading flow section), isAmbientAudioSource, isAmbientExtension, ambientModalityLabel, and ambientSourceActionLabel
 * [POS]: Active Recall ("记忆闪电") experience inside ArticleReader surfacing multi-source personal memories (highlights, doc notes, clippings, bookmarks, genuinely read articles, episodes, books) and clearly labeled library extensions with one-sentence AI connection reasons
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Clipboard, Text, View } from "nsh";
import type { AmbientConnection } from "../types";
import { formatRelativeTime } from "../utils/format";
import { SIP_ACCENT, SIP_LAYOUT } from "../utils/tokens";
import {
  Bookmark,
  BookOpen,
  Compass,
  Copy,
  FileText,
  Headphones,
  Ico,
  Link2,
  MessageSquare,
  Play,
  RefreshCw,
  X,
} from "./Icons";
import { SipSpinner } from "./SipArt";
import { SipTooltip } from "./SipTooltip";

const NON_AUDIO_KINDS = new Set([
  "weread",
  "book",
  "ebook",
  "obsidian",
  "article",
  "rss",
  "web_clip",
  "social",
  "x_bookmark",
  "clip",
  "doc_note",
  "bookmark",
  "read_article",
  "extension_article",
]);

function isDocNoteConn(conn: AmbientConnection): boolean {
  return (conn.highlightId?.startsWith("docnote:") ?? false) || conn.memoryKind === "doc_note";
}

export function isAmbientExtension(conn: AmbientConnection): boolean {
  return (
    conn.memoryTier === "extension" ||
    conn.memoryKind === "extension_article" ||
    conn.memoryKind === "extension_episode"
  );
}

export function isAmbientAudioSource(conn: AmbientConnection): boolean {
  if (isDocNoteConn(conn)) return false;
  const k = (conn.sourceKind || "").toLowerCase();
  if (NON_AUDIO_KINDS.has(k)) return false;
  if (
    k === "media" ||
    k === "episode" ||
    k === "podcast" ||
    k === "video" ||
    conn.memoryKind === "episode" ||
    conn.memoryKind === "extension_episode"
  ) {
    return true;
  }
  const label = (conn.timeLabel || "").trim();
  return /^\d{1,2}:\d{2}(?::\d{2})?$/.test(label);
}

export function ambientModalityLabel(conn: AmbientConnection): string {
  if (isDocNoteConn(conn)) return "整篇笔记";
  const mk = (conn.memoryKind || "").toLowerCase();
  const k = (conn.sourceKind || "").toLowerCase();
  const time = (conn.timeLabel || "").trim();

  if (mk === "clip") return "曾剪藏";
  if (mk === "bookmark") return "已收藏";
  if (mk === "read_article") return "读过";
  if (mk === "extension_article") return "相关延伸";
  if (mk === "extension_episode") return "相关播客";
  if (mk === "episode") return time ? `听过 · ${time}` : "听过的播客";
  if (mk === "book") return time ? `读过的书 · ${time}` : "读过的书";

  if (isAmbientAudioSource(conn)) {
    return time ? `播客原声 ${time}` : "播客/视频";
  }
  if (k === "weread") {
    const cleanChapter = time.replace(/^微信读书\s*[·•-]\s*/i, "").trim();
    return cleanChapter ? `微信读书 · ${cleanChapter}` : "微信读书";
  }
  if (k === "book" || k === "ebook") {
    return time ? `电子书 · ${time}` : "电子书";
  }
  if (k === "obsidian") return "本地笔记";
  if (k === "social" || k === "x_bookmark") return "社交动态";
  if (k === "clip") return "随手闪念";
  return "历史划线";
}

export function ambientSourceActionLabel(conn: AmbientConnection): string {
  if (isDocNoteConn(conn)) return "打开原笔记";
  const mk = (conn.memoryKind || "").toLowerCase();
  if (mk === "clip") return "打开剪藏";
  if (mk === "bookmark") return "打开原文";
  if (mk === "read_article") return "回看旧文";
  if (mk === "extension_article") return "阅读延伸";
  if (mk === "extension_episode") return "查看节目";
  if (mk === "episode") return "打开节目";
  if (mk === "book") return "回看原书";

  if (isAmbientAudioSource(conn)) {
    const time = (conn.timeLabel || "").trim();
    return /^\d{1,2}:\d{2}(?::\d{2})?$/.test(time) ? `听原声 ${time}` : "跳回节目";
  }
  const k = (conn.sourceKind || "").toLowerCase();
  if (k === "book" || k === "ebook" || k === "weread") return "回看原书";
  return "定位出处";
}

function ambientActionIcon(conn: AmbientConnection) {
  const mk = (conn.memoryKind || "").toLowerCase();
  if (isAmbientAudioSource(conn)) return Play;
  if (isDocNoteConn(conn) || mk === "clip") return FileText;
  if (mk === "bookmark") return Bookmark;
  if (mk === "extension_article" || mk === "extension_episode") return Compass;
  return BookOpen;
}

function ambientSectionSubtitle(connections: AmbientConnection[]): string {
  const hasExt = connections.some(isAmbientExtension);
  const hasMem = connections.some((c) => !isAmbientExtension(c));
  if (hasMem && hasExt) return "关联记忆与延伸";
  if (!hasMem && hasExt) return "库内相关延伸";
  return "关联记忆";
}

export function AmbientRecallPill(props: {
  connections: () => AmbientConnection[];
  refining?: () => boolean;
  onOpen: () => void;
}) {
  const hasAudio = () => props.connections().some(isAmbientAudioSource);
  const showPill = () => props.connections().length > 0 || Boolean(props.refining?.());

  return (
    <If when={showPill()}>
      <View
        testID="ambient-recall-pill"
        onPress={props.onOpen}
        role="button"
        accessibilityLabel="查看记忆闪电关联"
        tooltip={
          <SipTooltip
            align="end"
            label={
              hasAudio()
                ? "关联记忆与延伸（含播客原声），点击查看"
                : "关联记忆与延伸，点击查看"
            }
          />
        }
        style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H }}
        class="flex-row items-center gap-1.5 rounded-md px-2.5 bg-sip-dot/12 hover:opacity-90 active:opacity-75"
      >
        <If
          when={Boolean(props.refining?.()) && props.connections().length === 0}
          else={<Ico icon={hasAudio() ? Headphones : Link2} size={12} class={SIP_ACCENT.text} />}
        >
          <SipSpinner size={11} />
        </If>
        <Text class={`text-[11.5px] font-medium ${SIP_ACCENT.text}`}>
          {props.connections().length > 0
            ? `记忆闪电 · ${props.connections().length}`
            : "记忆匹配中…"}
        </Text>
      </View>
    </If>
  );
}

interface SharedCardListProps {
  connections: () => AmbientConnection[];
  refining?: () => boolean;
  engine?: () => "cache" | "ai" | "local";
  aiReady?: () => boolean;
  onOpenSource: (conn: AmbientConnection) => void;
  onCompareWithAi: (conn: AmbientConnection) => void;
  onDismiss?: (conn: AmbientConnection) => void;
  onRefresh?: () => void;
  onCopied: () => void;
}

function AmbientCard(props: {
  conn: () => AmbientConnection;
  onOpenSource: (conn: AmbientConnection) => void;
  onCompareWithAi: (conn: AmbientConnection) => void;
  onDismiss?: (conn: AmbientConnection) => void;
  onCopied: () => void;
  bodyFs: () => number;
  titleFs: () => number;
  metaFs: () => number;
  chipFs: () => number;
  noteFs: () => number;
  fontFamily?: () => string;
  compact?: boolean;
}) {
  const conn = props.conn;
  const audio = () => isAmbientAudioSource(conn());
  const isExt = () => isAmbientExtension(conn());
  const whenText = () => (conn().createdAt > 0 ? formatRelativeTime(conn().createdAt) : "");
  const quoteText = () => (conn().quoteOrig || conn().quoteZh || "").trim();
  const primaryText = () =>
    quoteText() || (isDocNoteConn(conn()) ? (conn().note || "").trim() : "");
  const thoughtText = () => (quoteText() && conn().note?.trim() ? conn().note.trim() : "");
  const reasonText = () => (conn().connectionReason || "").trim();
  const relationText = () => (conn().relationType || "").trim();
  const bodyLh = () => Math.round(props.bodyFs() * 1.56);
  const noteLh = () => Math.round(props.noteFs() * 1.5);

  return (
    <View
      testID={props.compact ? "ambient-recall-card-side" : "ambient-recall-card-end"}
      class="rounded-xl border border-border bg-card p-3.5 gap-2.5"
    >
      {/* Meta row: Identity badge + relation tag + time + dismiss button */}
      <View class="flex-row items-center justify-between gap-2">
        <View class="flex-row items-center gap-1.5 flex-wrap flex-1 min-w-0">
          <View
            class={
              isExt()
                ? "rounded-md bg-muted px-2 py-0.5"
                : "rounded-md bg-sip-dot/12 px-2 py-0.5"
            }
          >
            <Text
              class={isExt() ? "font-medium text-muted-foreground" : `font-medium ${SIP_ACCENT.text}`}
              style={{ fontSize: props.chipFs() }}
            >
              {ambientModalityLabel(conn())}
            </Text>
          </View>
          <If when={relationText() !== ""}>
            <View class="rounded-md bg-secondary px-1.5 py-0.5">
              <Text class="font-medium text-foreground/80" style={{ fontSize: props.chipFs() }}>
                {relationText()}
              </Text>
            </View>
          </If>
          <If when={whenText() !== ""}>
            <Text class="text-muted-foreground" style={{ fontSize: props.chipFs() }}>
              {whenText()}
            </Text>
          </If>
        </View>
        <If when={Boolean(props.onDismiss && conn().targetKey)}>
          <View
            onPress={() => props.onDismiss?.(conn())}
            role="button"
            accessibilityLabel="不相关，不再提示"
            tooltip={<SipTooltip align="end" label="不相关，不再提示" />}
            style={{ cursor: "pointer" }}
            class="p-1 rounded-md text-muted-foreground hover:bg-accent active:opacity-75"
          >
            <Ico icon={X} size={12} class="text-muted-foreground" />
          </View>
        </If>
      </View>

      {/* Source Title (clickable) */}
      <View
        onPress={() => props.onOpenSource(conn())}
        role="button"
        style={{ cursor: "pointer" }}
        class="hover:opacity-80 active:opacity-70"
      >
        <Text
          class="font-medium text-foreground line-clamp-2"
          style={{ fontSize: props.titleFs(), lineHeight: Math.round(props.titleFs() * 1.4) }}
        >
          《{conn().sourceTitle || "历史记录"}》
        </Text>
      </View>

      {/* One-sentence AI Connection Reason (soft rounded card, ZERO left accent bar) */}
      <If when={reasonText() !== ""}>
        <View class="rounded-lg bg-secondary/85 px-3 py-2">
          <Text
            class="text-foreground/90 font-medium"
            style={{ fontSize: props.noteFs(), lineHeight: noteLh() }}
          >
            {reasonText()}
          </Text>
        </View>
      </If>

      {/* Quote / Summary Snippet */}
      <If when={primaryText() !== ""}>
        <Text
          class={
            reasonText() !== ""
              ? "text-muted-foreground line-clamp-3"
              : "text-foreground/90 line-clamp-4"
          }
          style={{
            fontSize: props.bodyFs(),
            lineHeight: bodyLh(),
            fontFamily: props.fontFamily?.(),
          }}
        >
          {primaryText()}
        </Text>
      </If>

      {/* User's original thought */}
      <If when={thoughtText() !== ""}>
        <View class="rounded-lg bg-muted/60 px-2.5 py-1.5">
          <Text
            class="text-muted-foreground line-clamp-3"
            style={{ fontSize: props.noteFs(), lineHeight: noteLh() }}
          >
            当时想法：{thoughtText()}
          </Text>
        </View>
      </If>

      {/* Fallback matched terms ONLY when AI connectionReason is absent */}
      <If when={reasonText() === "" && conn().matchedTerms.length > 0}>
        <View class="flex-row flex-wrap gap-1.5">
          <Each of={conn().matchedTerms.slice(0, 3)}>
            {(term) => (
              <View class="rounded-md bg-muted px-2 py-0.5">
                <Text class="text-muted-foreground" style={{ fontSize: props.chipFs() }}>
                  #{term()}
                </Text>
              </View>
            )}
          </Each>
        </View>
      </If>

      {/* Footer Actions */}
      <View class="flex-row items-center justify-between gap-1.5 pt-2 border-t border-border/60">
        <View class="flex-row items-center gap-1.5 flex-wrap flex-1 min-w-0">
          <View
            onPress={() => props.onOpenSource(conn())}
            role="button"
            style={{ cursor: "pointer" }}
            class="flex-row items-center gap-1 rounded-md bg-secondary px-2.5 py-1 hover:bg-muted active:opacity-75"
          >
            <Ico
              icon={ambientActionIcon(conn())}
              size={11}
              class={audio() ? SIP_ACCENT.text : "text-foreground"}
            />
            <Text class="font-medium text-foreground" style={{ fontSize: props.metaFs() }}>
              {ambientSourceActionLabel(conn())}
            </Text>
          </View>

          <View
            onPress={() => props.onCompareWithAi(conn())}
            role="button"
            tooltip={<SipTooltip label="带着这条关联让 AI 对比当前文章观点" />}
            style={{ cursor: "pointer" }}
            class="flex-row items-center gap-1 rounded-md bg-secondary px-2.5 py-1 hover:bg-muted active:opacity-75"
          >
            <Ico icon={MessageSquare} size={11} class={SIP_ACCENT.text} />
            <Text class="font-medium text-foreground" style={{ fontSize: props.metaFs() }}>
              对照追问
            </Text>
          </View>
        </View>

        <View
          onPress={() => {
            const copyBody = primaryText() || thoughtText() || reasonText();
            void Clipboard.write({
              text: `${copyBody}\n—— ${conn().sourceTitle}`,
            });
            props.onCopied();
          }}
          role="button"
          accessibilityLabel="带出处复制"
          tooltip={<SipTooltip align="end" label="带出处复制" />}
          style={{ cursor: "pointer" }}
          class="p-1.5 rounded-md hover:bg-accent active:opacity-75"
        >
          <Ico icon={Copy} size={12} class="text-muted-foreground" />
        </View>
      </View>
    </View>
  );
}

/** Right inspector sidebar section */
export function AmbientRecallSection(
  props: SharedCardListProps & {
    fontSize?: () => number;
    fontFamily?: () => string;
  }
) {
  const base = () => Math.max(12, Math.min(20, props.fontSize?.() ?? 14));
  const bodyFs = () => base();
  const noteFs = () => Math.max(12, bodyFs() - 1);
  const titleFs = () => Math.max(12.5, bodyFs() - 0.5);
  const headingFs = () => Math.max(12, bodyFs() - 1.5);
  const metaFs = () => Math.max(11, bodyFs() - 2);
  const chipFs = () => Math.max(10.5, bodyFs() - 2.5);
  const visible = () => props.connections().length > 0 || Boolean(props.refining?.());

  return (
    <If when={visible()}>
      <View testID="ambient-recall-section" class="pt-3 border-t border-border gap-2.5">
        <View class="flex-row items-center justify-between gap-2">
          <View class="flex-row items-center gap-1.5 min-w-0">
            <Ico icon={Link2} size={13} class={SIP_ACCENT.text} />
            <Text class="font-semibold text-foreground" style={{ fontSize: headingFs() }}>
              {props.connections().length > 0
                ? `记忆闪电 (${props.connections().length})`
                : "记忆闪电"}
            </Text>
            <If when={Boolean(props.refining?.())}>
              <SipSpinner size={11} />
            </If>
          </View>
          <View class="flex-row items-center gap-1.5">
            <If when={props.connections().length > 0}>
              <Text class="text-muted-foreground" style={{ fontSize: chipFs() }}>
                {ambientSectionSubtitle(props.connections())}
              </Text>
            </If>
            <If when={Boolean(props.onRefresh && props.aiReady?.())}>
              <View
                onPress={() => {
                  if (!props.refining?.()) props.onRefresh?.();
                }}
                role="button"
                accessibilityLabel="重新挖掘关联"
                tooltip={<SipTooltip align="end" label="重新挖掘关联" />}
                style={{ cursor: props.refining?.() ? "default" : "pointer" }}
                class={
                  props.refining?.()
                    ? "p-1 rounded-md opacity-45"
                    : "p-1 rounded-md hover:bg-accent active:opacity-75"
                }
              >
                <Ico icon={RefreshCw} size={11.5} class="text-muted-foreground" />
              </View>
            </If>
          </View>
        </View>

        <If when={Boolean(props.refining?.()) && props.connections().length === 0}>
          <View class="rounded-xl border border-border bg-secondary/40 px-3 py-2.5">
            <Text class="text-muted-foreground" style={{ fontSize: metaFs() }}>
              正在跨剪藏、收藏、旧文与播客筛选关联…
            </Text>
          </View>
        </If>

        <Each of={props.connections()}>
          {(conn) => (
            <AmbientCard
              conn={conn}
              onOpenSource={props.onOpenSource}
              onCompareWithAi={props.onCompareWithAi}
              onDismiss={props.onDismiss}
              onCopied={props.onCopied}
              bodyFs={bodyFs}
              titleFs={titleFs}
              metaFs={metaFs}
              chipFs={chipFs}
              noteFs={noteFs}
              fontFamily={props.fontFamily}
              compact
            />
          )}
        </Each>
      </View>
    </If>
  );
}

/** Primary end-of-article reading flow section */
export function AmbientRecallEndSection(props: SharedCardListProps) {
  const visible = () => props.connections().length > 0 || Boolean(props.refining?.());

  return (
    <If when={visible()}>
      <View
        testID="ambient-recall-end-section"
        class="mt-8 pt-6 border-t border-border gap-3"
      >
        <View class="flex-row items-center justify-between gap-3">
          <View class="flex-row items-center gap-2 min-w-0">
            <Ico icon={Link2} size={14} class={SIP_ACCENT.text} />
            <Text class="text-[14px] font-semibold text-foreground">
              记忆闪电
            </Text>
            <If when={props.connections().length > 0}>
              <Text class="text-[12px] text-muted-foreground">
                {ambientSectionSubtitle(props.connections())} · {props.connections().length}
              </Text>
            </If>
            <If when={Boolean(props.refining?.())}>
              <View class="flex-row items-center gap-1">
                <SipSpinner size={11} />
                <Text class="text-[11.5px] text-muted-foreground">
                  AI 精排中…
                </Text>
              </View>
            </If>
          </View>

          <If when={Boolean(props.onRefresh && props.aiReady?.())}>
            <View
              onPress={() => {
                if (!props.refining?.()) props.onRefresh?.();
              }}
              role="button"
              accessibilityLabel="重新挖掘关联"
              tooltip={<SipTooltip align="end" label="用当前 AI 引擎重新筛选关联" />}
              style={{ cursor: props.refining?.() ? "default" : "pointer" }}
              class={
                props.refining?.()
                  ? "flex-row items-center gap-1 rounded-md px-2 py-1 opacity-50"
                  : "flex-row items-center gap-1 rounded-md px-2 py-1 hover:bg-accent active:opacity-75"
              }
            >
              <Ico icon={RefreshCw} size={12} class="text-muted-foreground" />
              <Text class="text-[11.5px] text-muted-foreground">
                {props.refining?.() ? "筛选中…" : "重新挖掘"}
              </Text>
            </View>
          </If>
        </View>

        <If when={Boolean(props.refining?.()) && props.connections().length === 0}>
          <View class="rounded-xl border border-border bg-secondary/35 px-4 py-3">
            <Text class="text-[12.5px] text-muted-foreground">
              正在跨剪藏、收藏、读过的文章、播客与书架筛选真正相关的记忆…
            </Text>
          </View>
        </If>

        <View class="gap-2.5">
          <Each of={props.connections()}>
            {(conn) => (
              <AmbientCard
                conn={conn}
                onOpenSource={props.onOpenSource}
                onCompareWithAi={props.onCompareWithAi}
                onDismiss={props.onDismiss}
                onCopied={props.onCopied}
                bodyFs={() => 13.5}
                titleFs={() => 14.5}
                metaFs={() => 11.5}
                chipFs={() => 11}
                noteFs={() => 13}
              />
            )}
          </Each>
        </View>
      </View>
    </If>
  );
}
