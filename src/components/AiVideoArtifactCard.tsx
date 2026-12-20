/**
 * [INPUT]: videoArtifacts 提供成片记录与编辑动作。VideoChoices 选择风格、画幅与镜头。
 * [OUTPUT]: AiVideoArtifactCard 预览、导出和定位成片。编辑时只回传本次选择和原任务编号。
 * [POS]: 文章、媒体和书籍伴读共享作品卡。换风格保留配音，不改下次创作的偏好。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Clipboard, Image, signal, Text, Video, View } from "nsh";
import { Dialog, Input } from "nsh/base";
import { sipApi } from "../api/client";
import { notify } from "../store/appStore";
import { SIP_ACCENT } from "../utils/tokens";
import {
  formatVideoDuration, videoTimingSummary, VIDEO_ASPECT_RATIOS, VIDEO_CREATIVE_STYLES,
  type AiVideoArtifactData, type VideoAction, type VideoAspectRatio, type VideoEditHandler,
} from "../utils/videoArtifacts";
import { VideoChoice, VideoStylePicker } from "./VideoChoices";
import { SipButton } from "./SipButton";
import {
  Clapperboard,
  Copy,
  Download,
  FolderOpen,
  Ico,
  Maximize2,
  PenLine,
  Play,
  Subtitles,
  Volume2,
  X,
} from "./Icons";
import { SipTooltip } from "./SipTooltip";

export interface AiVideoArtifactCardProps {
  video: () => AiVideoArtifactData;
  onEdit?: VideoEditHandler;
}

const EDIT_ACTIONS = [
  { id: "reshoot", label: "单镜重做" },
  { id: "reframe", label: "更换画幅" },
  { id: "manuscript", label: "应用分镜稿" },
  { id: "refine", label: "整片精修" },
  { id: "restyle", label: "更换风格" },
  { id: "create", label: "重新创作" },
] as const;

export function AiVideoArtifactCard(props: AiVideoArtifactCardProps) {
  const inlinePlaying = signal(false);
  const lightboxOpen = signal(false);
  const exporting = signal(false);
  const refineOpen = signal(false);
  const refineText = signal("");
  const edit = signal<VideoAction["mode"]>("refine");
  const style = signal("auto");
  const scene = signal("0");
  const ratio = signal<VideoAspectRatio>("9:16");
  const showTiming = signal(false);
  const sceneChoices = () => (props.video().scenes ?? []).map((title, i) => ({
    id: String(i), label: (i + 1) + " · " + title,
  }));
  const actions = () => EDIT_ACTIONS.filter((item) => {
    if (item.id === "reshoot") return Boolean(props.video().scenes?.length);
    if (item.id === "manuscript") return Boolean(props.video().kitPath);
    return true;
  });
  function editHint(): string {
    switch (edit()) {
      case "create": return "重新生成脚本与画面，不额外联网搜索。";
      case "manuscript": return "读取配套目录中编辑后的 storyboard.json，重制有变化的镜头。";
      case "reshoot":
      case "reframe":
        return props.video().productionMode === "custom"
          ? "保留配音。定制视频将按精品快制重新排版。"
          : "保留原配音和时间轴。";
      default: return "保留配音，以自由定制方式重新制作画面。";
    }
  }
  const asksForText = () => edit() === "refine" || edit() === "reshoot";
  const invalid = () => asksForText() && !refineText().trim();

  function submitEdit() {
    if (invalid()) return;
    const v = props.video();
    const prompt = v.prompt || v.title;
    const sourceJobId = v.id;
    const refineInstruction = refineText().trim();
    const mode = edit();
    refineOpen.set(false);
    refineText.set("");
    if (mode === "reshoot") {
      const sceneIndex = Number(scene());
      props.onEdit?.(prompt, `重做第 ${sceneIndex + 1} 镜 · ${refineInstruction}`, { mode, sourceJobId, sceneIndex, refineInstruction });
    } else if (mode === "reframe") {
      props.onEdit?.(prompt, "重新编排为 " + ratio(), { mode, sourceJobId, aspectRatio: ratio() });
    } else if (mode === "manuscript") {
      props.onEdit?.(prompt, "应用已编辑的分镜稿", { mode, sourceJobId });
    } else if (mode === "refine") {
      props.onEdit?.(prompt, "精修整片 · " + refineInstruction, { mode, sourceJobId, refineInstruction });
    } else if (mode === "restyle") {
      const creativeHint = style().trim() || "auto";
      const name = VIDEO_CREATIVE_STYLES.find((item) => item.id === creativeHint)?.label ?? "自定义风格";
      const label = creativeHint === "auto" ? "保留配音，自动选择新风格" : "保留配音，重绘为" + name;
      props.onEdit?.(prompt, label, { mode, sourceJobId, creativeHint });
    } else {
      props.onEdit?.(prompt, "更换创意，重新制作讲解视频");
    }
  }

  function renderPreviewInHD() {
    const v = props.video();
    const aspectRatio = VIDEO_ASPECT_RATIOS.find((item) => item.id === v.aspectRatio)?.id;
    if (!aspectRatio) return;
    props.onEdit?.(v.prompt || v.title, "按原画幅生成高清版", { mode: "reframe", sourceJobId: v.id, aspectRatio });
  }

  const isPortrait = () => {
    const v = props.video();
    return v.aspectRatio === "9:16" || v.aspectRatio === "3:4" || v.height > v.width;
  };

  async function handleExport() {
    if (exporting()) return;
    exporting.set(true);
    try {
      const v = props.video();
      const res = await sipApi.exportChatVideo({
        path: v.mp4Path || v.mp4Url,
        title: v.title,
      });
      notify(`已导出 MP4 到下载文件夹：${res.path}`);
    } catch (e) {
      notify(`导出 MP4 失败：${String(e).replace(/^Error:\s*/, "")}`, "error");
    } finally {
      exporting.set(false);
    }
  }

  async function handleReveal(showKit = false) {
    try {
      const v = props.video();
      await sipApi.revealChatVideo(v.mp4Path || v.mp4Url, showKit);
    } catch (e) {
      notify(`打开所在目录失败：${String(e).replace(/^Error:\s*/, "")}`, "error");
    }
  }

  function handleCopyPath() {
    const v = props.video();
    const p = v.mp4Path || v.mp4Url.replace(/^file:\/\//, "");
    if (!p) return;
    void Clipboard.write({ text: p });
    notify("已复制 MP4 本地路径");
  }

  function openLightbox() {
    inlinePlaying.set(false);
    lightboxOpen.set(true);
  }

  return (
    <View class="rounded-xl border border-border/80 bg-card overflow-hidden my-1">
      {/* Header bar */}
      <View class="flex-row items-center justify-between gap-2 px-3 py-2 border-b border-border/50 bg-secondary/25">
        <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
          <Ico icon={Clapperboard} size={13} class={SIP_ACCENT.icon} />
          <Text class="text-[12px] font-semibold text-foreground line-clamp-1">
            {props.video().title}
          </Text>
        </View>
        <View class="flex-row items-center gap-1 shrink-0">
          <View class="px-1.5 py-0.5 rounded bg-secondary/70">
            <Text class="text-[10px] text-muted-foreground">{props.video().aspectRatio}</Text>
          </View>
          <View class="px-1.5 py-0.5 rounded bg-secondary/70">
            <Text class="text-[10px] text-muted-foreground">
              {formatVideoDuration(props.video().durationSec)}
            </Text>
          </View>
        </View>
      </View>

      {/* Inline preview / player stage */}
      <View class="bg-black items-center justify-center relative">
        <If
          when={inlinePlaying()}
          else={
            <View
              role="button"
              class="w-full items-center justify-center relative"
              style={{ height: isPortrait() ? 270 : 190, cursor: "pointer" }}
              onPress={() => inlinePlaying.set(true)}
            >
              <If
                when={Boolean(props.video().posterUrl)}
                else={
                  <View class="w-full h-full bg-zinc-900" />
                }
              >
                <Image
                  src={props.video().posterUrl || ""}
                  class="w-full h-full"
                />
              </If>
              <View
                class="items-center justify-center rounded-full bg-black/65 border border-white/25 hover:bg-black/80"
                style={{
                  position: "absolute",
                  width: 48,
                  height: 48,
                }}
              >
                <Ico icon={Play} size={20} class="text-white" />
              </View>
              <View
                class="flex-row items-center gap-1.5 px-2 py-0.5 rounded-full bg-black/60"
                style={{ position: "absolute", bottom: 8, left: 8 }}
              >
                <If when={props.video().hasAudio}>
                  <Ico icon={Volume2} size={11} class="text-white" />
                </If>
                <If when={props.video().bilingual}>
                  <Ico icon={Subtitles} size={11} class="text-white" />
                </If>
                <Text class="text-[10px] text-white/90">
                  {props.video().archetype || "自由创意"}
                </Text>
              </View>
            </View>
          }
        >
          <View class="w-full" style={{ height: isPortrait() ? 340 : 220 }}>
            <Video
              src={props.video().mp4Url}
              poster={props.video().posterUrl || undefined}
              controls={true}
              paused={false}
              class="w-full h-full"
            />
          </View>
        </If>
      </View>

      {/* Footer actions */}
      <View class="flex-row items-center justify-between gap-2 px-3 py-2 border-t border-border/50 bg-card">
        <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
          <Text class="text-[11px] text-muted-foreground line-clamp-1">
            {[
              props.video().hasAudio ? props.video().primaryLang || "配音" : "静音",
              props.video().width + "×" + props.video().height,
              `${props.video().fps}fps`,
            ].join(" · ")}
          </Text>
        </View>
        <View class="flex-row items-center gap-1 shrink-0">
          <View
            role="button"
            style={{ cursor: "pointer" }}
            class="flex-row items-center gap-1 px-2 py-1 rounded-md bg-secondary/50 hover:bg-secondary/80 active:opacity-75"
            onPress={() => openLightbox()}
          >
            <SipTooltip label="放大播放" />
            <Ico icon={Maximize2} size={12} class="text-foreground" />
            <Text class="text-[11px] font-medium text-foreground">放大</Text>
          </View>
          <View
            role="button"
            style={{ cursor: "pointer" }}
            class="p-1.5 rounded-md bg-secondary/40 hover:bg-secondary/80 active:opacity-75"
            onPress={() => void handleExport()}
          >
            <SipTooltip label="导出 MP4 到下载文件夹" />
            <Ico icon={Download} size={12} class="text-foreground" />
          </View>
          <View
            role="button"
            style={{ cursor: "pointer" }}
            class="p-1.5 rounded-md bg-secondary/40 hover:bg-secondary/80 active:opacity-75"
            onPress={() => void handleReveal()}
          >
            <SipTooltip label="在 Finder 中显示视频" />
            <Ico icon={FolderOpen} size={12} class="text-foreground" />
          </View>
        </View>
      </View>
      <View class="flex-row flex-wrap items-center gap-1.5 px-3 pb-2">
        <If when={props.video().productionMode === "preview" && Boolean(props.onEdit)}>
          <SipButton size="xs" label="生成高清" variant="primary" onPress={renderPreviewInHD} />
        </If>
        <If when={Boolean(props.video().kitPath)}>
          <SipButton size="xs" label="发布素材" icon={FolderOpen} variant="secondary"
            tooltip="查看封面、文案、字幕与参考资料" onPress={() => void handleReveal(true)} />
        </If>
        <If when={Boolean(props.onEdit)}>
          <SipButton size="xs" label={() => refineOpen() ? "收起" : "编辑"} icon={PenLine}
            variant="secondary" onPress={() => {
              if (!refineOpen()) {
                scene.set("0");
                style.set("auto");
                edit.set(sceneChoices().length ? "reshoot" : "refine");
                ratio.set(VIDEO_ASPECT_RATIOS.find((v) => v.id !== props.video().aspectRatio)?.id ?? "9:16");
              }
              refineOpen.set(!refineOpen());
            }} />
        </If>
        <If when={Boolean(videoTimingSummary(props.video()))}>
          <SipButton size="xs" label={() => "耗时 " + formatVideoDuration((props.video().elapsedMs ?? 0) / 1000)}
            variant="ghost" onPress={() => showTiming.set(!showTiming())} />
        </If>
      </View>
      <If when={showTiming()}>
        <Text class="px-3 pb-2 text-[11px] text-muted-foreground">{videoTimingSummary(props.video())}</Text>
      </If>
      <If when={refineOpen() && Boolean(props.onEdit)}>
        <View class="gap-2 px-3 py-2 border-t border-border/50 bg-secondary/20">
          <View class="flex-row gap-2">
            <VideoChoice label="操作" testID="video-edit" above items={actions()} selected={edit}
              onSelect={(next) => { edit.set(next); refineText.set(""); }} />
            <If when={edit() === "reshoot"}>
              <VideoChoice label="镜头" testID="video-scene" above items={sceneChoices()} selected={scene}
                onSelect={(value) => scene.set(value)} />
            </If>
            <If when={edit() === "reframe"}>
              <VideoChoice label="画幅" testID="video-reframe" above items={VIDEO_ASPECT_RATIOS.filter((item) => item.id !== props.video().aspectRatio)}
                selected={ratio} onSelect={(value) => ratio.set(value)} />
            </If>
          </View>
          <If when={edit() === "restyle"}>
            <VideoStylePicker above selected={style} onSelect={(hint) => style.set(hint)} />
          </If>
          <If when={asksForText()}>
            <View class="rounded-lg border border-border bg-background px-2.5 py-1.5">
              <Input
                testID="video-instruction" value={refineText()} onChange={(e) => refineText.set(e.value)}
                onSubmit={() => submitEdit()} placeholder="输入画面要求，如用对比构图呈现差距"
                class="text-[11px] text-foreground"
              />
            </View>
          </If>
          <View class="flex-row items-center gap-2">
            <Text class="flex-1 min-w-0 text-[11px] text-muted-foreground">
              {editHint()}
            </Text>
            <SipButton size="xs" label="开始制作" variant="primary" disabled={invalid} onPress={submitEdit} />
          </View>
        </View>
      </If>

      {/* Lightbox Fullscreen Video Dialog */}
      <Dialog
        open={lightboxOpen()}
        onClose={() => lightboxOpen.set(false)}
      >
        <View
          class="rounded-2xl border border-white/15 bg-zinc-950 overflow-hidden shadow-2xl"
          style={{ width: 880, maxWidth: "92%", maxHeight: "90%" }}
        >
          {/* Lightbox Top Bar */}
          <View class="flex-row items-center justify-between gap-3 px-4 py-3 border-b border-white/10">
            <View class="flex-row items-center gap-2 min-w-0 flex-1">
              <Ico icon={Clapperboard} size={15} class={SIP_ACCENT.icon} />
              <Text class="text-[14px] font-semibold text-white line-clamp-1">
                {props.video().title}
              </Text>
              <Text class="text-[11px] text-white/60 shrink-0">
                {`${props.video().archetype || "自由创意"} · ${props.video().aspectRatio} · ${formatVideoDuration(props.video().durationSec)}`}
              </Text>
            </View>
            <View
              role="button"
              style={{ cursor: "pointer" }}
              class="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 active:opacity-75"
              onPress={() => lightboxOpen.set(false)}
            >
              <Ico icon={X} size={15} class="text-white" />
            </View>
          </View>

          {/* Lightbox Video Stage */}
          <View
            class="w-full bg-black items-center justify-center"
            style={{ height: isPortrait() ? 540 : 460 }}
          >
            <If when={lightboxOpen()}>
              <Video
                src={props.video().mp4Url}
                poster={props.video().posterUrl || undefined}
                controls={true}
                paused={false}
                class="w-full h-full"
              />
            </If>
          </View>

          {/* Lightbox Bottom Share & Export Bar */}
          <View class="flex-row items-center justify-between gap-2 px-4 py-3 border-t border-white/10 bg-zinc-950">
            <Text class="text-[11px] text-white/65 line-clamp-1 flex-1 min-w-0">
              {props.video().layoutMetaphor
                ? `视觉隐喻：${props.video().layoutMetaphor}`
                : "打开视频所在文件夹，或将 MP4 导出到下载目录"}
            </Text>
            <View class="flex-row items-center gap-2 shrink-0">
              <View
                role="button"
                style={{ cursor: "pointer" }}
                class="flex-row items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 active:opacity-75"
                onPress={() => handleCopyPath()}
              >
                <Ico icon={Copy} size={12} class="text-white" />
                <Text class="text-[12px] text-white">复制路径</Text>
              </View>
              <View
                role="button"
                style={{ cursor: "pointer" }}
                class="flex-row items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 active:opacity-75"
                onPress={() => void handleReveal()}
              >
                <Ico icon={FolderOpen} size={12} class="text-white" />
                <Text class="text-[12px] text-white">在 Finder 显示</Text>
              </View>
              <View
                role="button"
                style={{ cursor: "pointer", backgroundColor: SIP_ACCENT.mark }}
                class="flex-row items-center gap-1.5 px-3 py-1.5 rounded-lg active:opacity-75"
                onPress={() => void handleExport()}
              >
                <Ico icon={Download} size={12} class="text-white" />
                <Text class="text-[12px] font-medium text-white">
                  {exporting() ? "导出中…" : "导出 MP4"}
                </Text>
              </View>
            </View>
          </View>
        </View>
      </Dialog>
    </View>
  );
}
