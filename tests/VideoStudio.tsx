/**
 * [INPUT]: 真实视频面板、作品卡和合成的完成记录。
 * [OUTPUT]: 在窄栏回显视频请求、风格与原任务编号，不启动外部模型或渲染器。
 * [POS]: 隔离搜索请求、素材打开和任务提交。供 VideoStudio.test.tsx 驱动。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { AiVideoArtifactCard } from "../src/components/AiVideoArtifactCard";
import { VideoGenPopover } from "../src/components/VideoGenPopover";
import { VIDEO_CREATIVE_STYLES, type VideoAction } from "../src/utils/videoArtifacts";
import { useChatVideoGen } from "../src/utils/useChatVideoGen";
import { sipApi } from "../src/api/client";

const usePhotos = signal(false);
const card = signal(false);
const result = signal("");
const applied = signal("");
const clip = {
  id: "test-clip", title: "潮汐的另一面", mp4Url: "file:///video.mp4", mp4Path: "/video.mp4",
  durationSec: 45, fps: 24, width: 1080, height: 1920, aspectRatio: "9:16",
  archetype: "原理图解", hasAudio: true, bilingual: true, scenes: ["开场", "月球引力"],
  elapsedMs: 6000, timingsMs: { render: 5200 }, kitPath: "/kit",
};
sipApi.revealChatVideo = async (path, kit) => {
  result.set(kit ? "打开发布素材 " + path : path);
  return { ok: true, path };
};

sipApi.cancelChatVideo = async (jobId) => ({ ok: true, jobId });
sipApi.upsertActivityHistory = async () => ({ ok: true });
sipApi.startChatVideo = async (job) => {
  usePhotos.set(Boolean(job.useSourceImages && job.images?.length));
  const style = VIDEO_CREATIVE_STYLES.find((item) => item.id === job.creativeHint);
  applied.set([job.productionMode, job.sourceJobId ?? "new", style?.label ?? job.creativeHint].join(" "));
  result.set([job.mode, job.primaryLang, job.secondaryLang, job.researchMode, job.researchQuery,
    job.aspectRatio, job.sceneIndex, job.refineInstruction].filter((x) => x != null).join(" "));
  return { jobId: "test" };
};

function Studio() {
  const controller = useChatVideoGen(() => "article:test");
  controller.popoverOpen.set(true);
  async function submit(action?: VideoAction) {
    await controller.start({
      action, prompt: clip.title, contentKind: "article", source: { sourceText: "示例原文" },
      images: [{ url: "https://example.org/cover.jpg" }],
      onSuccess: () => {}, onError: (message) => result.set(message),
    });
    await controller.cancel();
  }
  return (
  <Window id="main" title="视频工作室" defaultSize={{ width: 420, height: 720 }}>
    <View class="flex-1 bg-background justify-end gap-2 pb-4">
      <View class="px-4" role="button" onPress={() => card.set(!card())}>
        <Text class="text-foreground">{card() ? "制作视频" : "显示成片"}</Text>
      </View>
      <If when={!card()}>
        <VideoGenPopover
          options={controller.options}
          onChange={controller.updateOptions}
          registerSubmit={controller.registerSubmit}
          onGenerate={submit}
          onClose={() => card.set(true)}
        />
      </If>
      <If when={card()}>
        <View class="px-3">
          <AiVideoArtifactCard video={() => clip} onEdit={(_, __, action) => submit(action)} />
        </View>
      </If>
      <View testID="composer" onPress={() => controller.submitComposer(() => {})}>
        <Text class="text-foreground text-[11px] px-4">{usePhotos() ? "使用配图" : "不使用配图"}</Text>
      </View>
      <Text class="text-foreground text-[11px] px-4">{result()}</Text>
      <Text class="text-foreground text-[11px] px-4">{applied()}</Text>
    </View>
  </Window>
  );
}

mount(() => <Studio />);
