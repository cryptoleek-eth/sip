/**
 * [INPUT]: depends on Clipboard/signal/Text/View from "nsh", TextView from "nsh/base", aiArtifacts (AiArtifact, MindMapNode, splitAiArtifactSegments), appStore (notify, openAiArtifactModal, sipSettings), bookStore (bookAppearance, bookServer), fonts (resolveBookWebFont), tokens (SIP_ACCENT), Icons, SipTooltip, AiChatEmptyIntro (AiStreamCaret)
 * [OUTPUT]: 统一转发视频编辑、换画幅、单镜重做与重绘。exports AiArtifactCard (inline interactive preview card for mindmap/svg/html artifacts inside AI chat bubbles) and AiArtifactMessage (drop-in Markdown + Artifact renderer for Article, Media, and Book AI Q&A)
 * [POS]: Shared AI Artifact presentation layer mounted inside all 3 AI chat panels; clicking expand opens global AiArtifactModal
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Clipboard, colorScheme, Image, signal, Text, View, WebView } from "nsh";
import { TextView } from "nsh/base";
import { notify, openAiArtifactModal, sipSettings } from "../store/appStore";
import { bookAppearance, bookServer } from "../store/bookStore";
import {
  buildArtifactCanvasHtml,
  splitAiArtifactSegments,
  type AiArtifact,
  type MindMapNode,
} from "../utils/aiArtifacts";
import { resolveBookWebFont } from "../utils/fonts";
import { repairStreamingMarkdown } from "../utils/streamingMarkdown";
import { activeThemePalette, SIP_ACCENT } from "../utils/tokens";
import { AiStreamCaret } from "./AiChatEmptyIntro";
import { AiImageArtifactCard } from "./AiImageArtifactCard";
import { AiVideoArtifactCard } from "./AiVideoArtifactCard";
import type { AiImageArtifactData, ImageAspectRatio } from "../utils/imageArtifacts";
import type { VideoEditHandler } from "../utils/videoArtifacts";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  GitBranch,
  Ico,
  Layers,
  Maximize2,
  Play,
} from "./Icons";
import { SipTooltip } from "./SipTooltip";

const BRANCH_DOT_COLORS = [
  "#D4631E",
  "#2D7A56",
  "#2E67A0",
  "#B07518",
  "#7E4B8E",
  "#237882",
] as const;

export interface AiArtifactCardProps {
  artifact: () => AiArtifact;
  onSeekSeconds?: (seconds: number) => void;
  onImagePress?: (event: { image: { src: string } }) => void;
  onEditVideo?: VideoEditHandler;
  onRedrawImage?: (image: AiImageArtifactData, nextRatio: ImageAspectRatio) => void;
  onImageToVideo?: (image: AiImageArtifactData) => void;
}

export function AiArtifactCard(props: AiArtifactCardProps) {
  if (props.artifact().kind === "video" && props.artifact().video) {
    return (
      <AiVideoArtifactCard
        video={() => props.artifact().video!}
        onEdit={props.onEditVideo}
      />
    );
  }
  if (props.artifact().kind === "image" && props.artifact().image) {
    return (
      <AiImageArtifactCard
        image={() => props.artifact().image!}
        onImagePress={props.onImagePress}
        onRedrawWithRatio={props.onRedrawImage}
        onTurnIntoVideo={props.onImageToVideo}
      />
    );
  }
  const copied = signal(false);
  const collapsedIds = signal<Record<string, boolean>>({});

  function toggleBranch(id: string) {
    collapsedIds.set({
      ...collapsedIds(),
      [id]: !collapsedIds()[id],
    });
  }

  async function copySource() {
    const code = props.artifact().code;
    if (!code) return;
    try {
      await Clipboard.writeText(code);
      copied.set(true);
      setTimeout(() => copied.set(false), 1600);
    } catch {
      notify("复制失败", "error");
    }
  }

  function openFullscreen() {
    const art = props.artifact();
    if (art.streaming) return;
    openAiArtifactModal(art, props.onSeekSeconds);
  }

  const kindLabel = () => {
    const k = props.artifact().kind;
    if (k === "mindmap") return "思维导图";
    if (k === "mermaid") return "Mermaid 图表";
    if (k === "infographic") return "矢量信息图";
    if (k === "svg") return "矢量图解";
    return "交互图解";
  };

  const kindIcon = () => {
    const k = props.artifact().kind;
    if (k === "mindmap" || k === "mermaid") return GitBranch;
    if (k === "svg" || k === "infographic") return Layers;
    return Code2;
  };

  const metaLine = () => {
    const art = props.artifact();
    if (art.kind === "mindmap" && art.mindmap) {
      if (art.streaming) {
        return `思维导图 · 已生成 ${art.mindmap.nodeCount} 节点`;
      }
      return `思维导图 · ${art.mindmap.branchCount} 分支 · ${art.mindmap.nodeCount} 节点`;
    }
    if (art.streaming) {
      return `正在构建${kindLabel()}…`;
    }
    return `${kindLabel()} · 点击放大交互与导出`;
  };

  const branches = (): MindMapNode[] =>
    props.artifact().mindmap?.root.children ?? [];

  return (
    <View
      testID={`ai-artifact-card-${props.artifact().kind}`}
      class="rounded-xl border border-border bg-muted/25 overflow-hidden my-1"
    >
      {/* Header bar */}
      <View class="flex-row items-center justify-between gap-2 px-3 py-2.5 border-b border-border/70 bg-card/70">
        <View class="flex-row items-center gap-2 min-w-0 flex-1">
          <View
            class="w-6 h-6 rounded-lg items-center justify-center shrink-0"
            style={{ backgroundColor: "rgba(212, 99, 30, 0.12)" }}
          >
            <Ico icon={kindIcon()} size={13} class="text-[#D4631E] dark:text-[#F08C4B]" />
          </View>
          <View class="min-w-0 flex-1 gap-0.5">
            <Text class="text-[12.5px] font-semibold text-foreground line-clamp-1">
              {props.artifact().title}
            </Text>
            <Text class="text-[11px] text-muted-foreground line-clamp-1">
              {metaLine()}
            </Text>
          </View>
        </View>

        <View class="flex-row items-center gap-1 shrink-0">
          <View
            role="button"
            onPress={() => void copySource()}
            style={{ cursor: "pointer" }}
            class="h-7 w-7 rounded-lg border border-border bg-card items-center justify-center hover:bg-accent active:opacity-75"
          >
            <SipTooltip
              label={() =>
                copied()
                  ? "已复制"
                  : props.artifact().kind === "mindmap"
                    ? "复制 Markdown 大纲"
                    : "复制源码"
              }
            />
            <Ico
              icon={copied() ? Check : Copy}
              size={12.5}
              class={copied() ? "text-[#2D7A56]" : "text-muted-foreground"}
            />
          </View>

          <If when={!props.artifact().streaming}>
            <View
              testID="ai-artifact-expand-btn"
              role="button"
              onPress={openFullscreen}
              style={{ cursor: "pointer", backgroundColor: SIP_ACCENT.mark }}
              class="h-7 px-2 rounded-lg flex-row items-center gap-1 hover:opacity-90 active:opacity-75"
            >
              <SipTooltip label="全屏交互查看与导出" />
              <Ico icon={Maximize2} size={11.5} class="text-white" />
              <Text class="text-[11px] font-semibold text-white">放大</Text>
            </View>
          </If>
        </View>
      </View>

      {/* Body preview */}
      <If
        when={!props.artifact().streaming}
        else={
          <View class="px-3.5 py-3 flex-row items-center gap-2">
            <AiStreamCaret />
            <Text class="text-[12px] text-muted-foreground">
              {props.artifact().kind === "mindmap"
                ? "正在生成交互式思维导图，完成后可直接缩放与导出…"
                : "正在生成交互图解，完成后可直接点击打开画布…"}
            </Text>
          </View>
        }
      >
        <If
          when={props.artifact().kind === "mindmap"}
          else={
            <If
              when={
                props.artifact().kind === "mermaid" ||
                props.artifact().kind === "infographic"
              }
              else={
                <View
                  role="button"
                  onPress={openFullscreen}
                  style={{ cursor: "pointer" }}
                  class="px-3.5 py-3 gap-2 hover:bg-accent/40 active:opacity-80"
                >
                  <Text class="text-[12px] text-foreground/85 leading-[19px]">
                    {props.artifact().kind === "svg"
                      ? "已生成矢量图解，支持无损缩放、拖拽与高清 PNG 导出。"
                      : "已生成交互式 HTML 图解（Artifact），支持在画布中直接交互并导出独立网页。"}
                  </Text>
                  <View class="flex-row items-center gap-1.5">
                    <Text
                      class="text-[11.5px] font-medium"
                      style={{ color: SIP_ACCENT.mark }}
                    >
                      点击打开全屏交互画布 →
                    </Text>
                  </View>
                </View>
              }
            >
              {/* Inline live Mermaid / AntV Infographic SVG preview */}
              <View
                class="w-full"
                style={{ height: props.artifact().kind === "infographic" ? 248 : 220 }}
              >
                <WebView
                  html={buildArtifactCanvasHtml(
                    props.artifact(),
                    activeThemePalette(),
                    colorScheme() === "dark",
                    bookServer()?.baseUrl,
                    {
                      fontFamily: sipSettings().fontFamily,
                      ...resolveBookWebFont(
                        sipSettings().fontFamily,
                        bookAppearance(),
                        bookServer()?.baseUrl
                      ),
                    }
                  )}
                  class="w-full h-full"
                />
              </View>
            </If>
          }
        >
          {/* Compact interactive 2-level outline tree inside narrow inspector */}
          <View class="px-3 py-2.5 gap-1.5">
            <Each of={branches()}>
              {(branch, bIdx) => {
                const dotColor = () =>
                  BRANCH_DOT_COLORS[bIdx() % BRANCH_DOT_COLORS.length];
                const hasKids = () => branch().children.length > 0;
                const isCollapsed = () => Boolean(collapsedIds()[branch().id]);

                return (
                  <View class="rounded-lg bg-card/75 border border-border/60 px-2.5 py-2 gap-1.5">
                    <View
                      role="button"
                      onPress={() => {
                        if (hasKids()) toggleBranch(branch().id);
                        else openFullscreen();
                      }}
                      style={{ cursor: "pointer" }}
                      class="flex-row items-center gap-1.5"
                    >
                      <If
                        when={hasKids()}
                        else={
                          <View
                            class="w-2 h-2 rounded-full shrink-0"
                            style={{ backgroundColor: dotColor() }}
                          />
                        }
                      >
                        <Ico
                          icon={isCollapsed() ? ChevronRight : ChevronDown}
                          size={12}
                          class="text-muted-foreground shrink-0"
                        />
                        <View
                          class="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: dotColor() }}
                        />
                      </If>
                      <Text class="text-[12px] font-semibold text-foreground flex-1 leading-[18px]">
                        {branch().text}
                      </Text>
                      <If when={Boolean(branch().timeLabel && props.onSeekSeconds)}>
                        <View
                          role="button"
                          onPress={() => {
                            const sec = branch().timeSec;
                            if (typeof sec === "number") props.onSeekSeconds?.(sec);
                          }}
                          style={{ cursor: "pointer" }}
                          class="rounded-full bg-muted px-1.5 py-0.5 flex-row items-center gap-0.5 hover:bg-accent active:opacity-75"
                        >
                          <Ico icon={Play} size={9} class="text-muted-foreground" />
                          <Text class="text-[10px] font-mono text-muted-foreground">
                            {branch().timeLabel}
                          </Text>
                        </View>
                      </If>
                    </View>

                    <If when={hasKids() && !isCollapsed()}>
                      <View class="pl-4 gap-1">
                        <Each of={branch().children}>
                          {(leaf) => (
                            <View class="flex-row items-start gap-1.5">
                              <Text
                                class="text-[11px] leading-[17px] shrink-0"
                                style={{ color: dotColor() }}
                              >
                                •
                              </Text>
                              <Text class="text-[11.5px] text-foreground/85 flex-1 leading-[17px]">
                                {leaf().text}
                              </Text>
                              <If when={Boolean(leaf().timeLabel && props.onSeekSeconds)}>
                                <View
                                  role="button"
                                  onPress={() => {
                                    const sec = leaf().timeSec;
                                    if (typeof sec === "number") props.onSeekSeconds?.(sec);
                                  }}
                                  style={{ cursor: "pointer" }}
                                  class="rounded-full bg-muted px-1.5 py-0.5 flex-row items-center gap-0.5 shrink-0 hover:bg-accent active:opacity-75"
                                >
                                  <Ico icon={Play} size={9} class="text-muted-foreground" />
                                  <Text class="text-[10px] font-mono text-muted-foreground">
                                    {leaf().timeLabel}
                                  </Text>
                                </View>
                              </If>
                            </View>
                          )}
                        </Each>
                      </View>
                    </If>
                  </View>
                );
              }}
            </Each>

            <View
              role="button"
              onPress={openFullscreen}
              style={{ cursor: "pointer" }}
              class="pt-1 flex-row items-center justify-center gap-1 hover:opacity-80 active:opacity-65"
            >
              <Text class="text-[11px] text-muted-foreground">
                点击「放大查看」在全屏画布中缩放、折叠与导出高清 PNG
              </Text>
            </View>
          </View>
        </If>
      </If>
    </View>
  );
}

export interface AiArtifactMessageProps {
  markdown: () => string;
  streaming?: () => boolean;
  streamingCaret?: any;
  selectable?: boolean;
  styles?: Record<string, any>;
  class?: string;
  onImagePress?: (event: { image: { src: string } }) => void;
  onLinkPress?: (event: { url: string }) => void;
  onSeekSeconds?: (seconds: number) => void;
  onEditVideo?: VideoEditHandler;
  onRedrawImage?: (image: AiImageArtifactData, nextRatio: ImageAspectRatio) => void;
  onImageToVideo?: (image: AiImageArtifactData) => void;
}

type MessageChunk =
  | { kind: "text"; content: string }
  | { kind: "image"; alt: string; src: string };

const LOCAL_MD_IMAGE_RE = /!\[([^\]]*)\]\((file:\/\/[^\n)]+\.(?:png|jpe?g|webp|gif))\)/gi;

function encodeFileUrl(raw: string): string {
  return raw.replace(/ /g, "%20").replace(/\(/g, "%28").replace(/\)/g, "%29");
}

function splitTextAndLocalImages(markdown: string): MessageChunk[] {
  const out: MessageChunk[] = [];
  let lastIndex = 0;
  LOCAL_MD_IMAGE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = LOCAL_MD_IMAGE_RE.exec(markdown)) !== null) {
    const before = markdown.slice(lastIndex, m.index).trim();
    if (before) out.push({ kind: "text", content: before });
    const alt = (m[1] ?? "").trim();
    const src = encodeFileUrl((m[2] ?? "").trim());
    if (src) out.push({ kind: "image", alt, src });
    lastIndex = m.index + m[0].length;
  }
  const tail = markdown.slice(lastIndex).trim();
  if (tail) out.push({ kind: "text", content: tail });
  return out.length > 0 ? out : [{ kind: "text", content: markdown }];
}

function ChatGeneratedImageCard(props: {
  src: () => string;
  alt: () => string;
  onPress?: () => void;
}) {
  const aspect = signal(1);
  const boxWidth = signal(280);
  const imgHeight = () => {
    const w = Math.max(180, boxWidth());
    const r = aspect();
    return Math.max(140, Math.min(460, Math.round(w / Math.max(0.45, Math.min(2.4, r)))));
  };

  return (
    <View
      onLayout={(e) => {
        if (e.bounds.size.width > 80) boxWidth.set(Math.floor(e.bounds.size.width));
      }}
      onPress={props.onPress}
      role="button"
      style={{ cursor: "pointer" }}
      class="w-full rounded-xl overflow-hidden border border-border bg-muted/40 my-1 active:opacity-90"
    >
      <Image
        src={props.src()}
        onLoad={(e) => {
          if (e.size.width > 0 && e.size.height > 0) {
            aspect.set(e.size.width / e.size.height);
          }
        }}
        style={{ width: boxWidth(), height: imgHeight() }}
        class="object-contain"
      />
    </View>
  );
}

/**
 * Drop-in replacement for <TextView markdown={...} /> in AI chat bubbles:
 * renders standard Markdown via TextView, upgrades local generated file:// images into crisp clickable native Image cards,
 * and upgrades mindmap/svg/html/video blocks into AiArtifactCard.
 */
export function AiArtifactMessage(props: AiArtifactMessageProps) {
  const segments = () =>
    splitAiArtifactSegments(props.markdown(), Boolean(props.streaming?.()));

  return (
    <View class="gap-1.5">
      <Each of={segments()}>
        {(seg, idx) => {
          const isLast = () => idx() === segments().length - 1;
          const chunks = () => {
            const raw = (seg() as { kind: "text"; content: string }).content;
            const prepared =
              props.streaming?.() && isLast() ? repairStreamingMarkdown(raw) : raw;
            return splitTextAndLocalImages(prepared);
          };
          return (
            <If
              when={seg().kind === "artifact"}
              else={
                <View class="gap-1.5">
                  <Each of={chunks()}>
                    {(chunk, cIdx) => {
                      const isLastChunk = () => isLast() && cIdx() === chunks().length - 1;
                      return (
                        <If
                          when={chunk().kind === "image"}
                          else={
                            <TextView
                              markdown={(chunk() as { kind: "text"; content: string }).content}
                              selectable
                              onImagePress={props.onImagePress}
                              onLinkPress={props.onLinkPress}
                              streamingCaret={
                                props.streaming?.() && isLastChunk()
                                  ? props.streamingCaret
                                  : undefined
                              }
                              styles={props.styles}
                              class={props.class ?? "text-foreground"}
                            />
                          }
                        >
                          <ChatGeneratedImageCard
                            src={() => (chunk() as { kind: "image"; src: string }).src}
                            alt={() => (chunk() as { kind: "image"; alt: string }).alt}
                            onPress={() =>
                              props.onImagePress?.({
                                image: { src: (chunk() as { kind: "image"; src: string }).src },
                              })
                            }
                          />
                        </If>
                      );
                    }}
                  </Each>
                </View>
              }
            >
              <AiArtifactCard
                artifact={() => (seg() as { kind: "artifact"; artifact: AiArtifact }).artifact}
                onSeekSeconds={props.onSeekSeconds}
                onImagePress={props.onImagePress}
                onEditVideo={props.onEditVideo}
                onRedrawImage={props.onRedrawImage}
                onImageToVideo={props.onImageToVideo}
              />
            </If>
          );
        }}
      </Each>
    </View>
  );
}
