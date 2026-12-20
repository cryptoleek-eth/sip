/**
 * [INPUT]: VideoGenSetupDialog 真实弹窗组件、useChatVideoGen 控制器、合成 unifiedSettings 与拦截后的 sipApi
 * [OUTPUT]: 在独立窗口内回显提交的视频参数、主题提示词及最近一次 saveSettings 持久化快照
 * [POS]: 隔离外部模型与渲染器，供 VideoSetupDialog.test.tsx 验证居中制片弹窗交互与偏好持久化
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { sipApi } from "../src/api/client";
import { VideoGenSetupDialog } from "../src/components/VideoGenSetupDialog";
import { unifiedSettings } from "../src/store/appStore";
import { useChatVideoGen } from "../src/utils/useChatVideoGen";
import { VIDEO_CREATIVE_STYLES } from "../src/utils/videoArtifacts";
import type { UnifiedSettings } from "../src/types";

const submitted = signal("");
const savedSnapshot = signal("");
const submitCount = signal(0);
const openDialog = signal(true);

unifiedSettings.set({
  sip: {} as UnifiedSettings["sip"],
  subcast: {
    videoAspectRatio: "9:16",
    videoDurationSec: 0,
    videoProductionMode: "custom",
    videoCreativeStyle: "auto",
  },
  providers: [],
  asrPresets: [],
  ttsPresets: [],
  localModels: [],
} as UnifiedSettings);

sipApi.saveSettings = async (patch) => {
  const prev = unifiedSettings()!;
  const nextSub = { ...prev.subcast, ...(patch.subcast ?? {}) };
  const merged = { ...prev, subcast: nextSub };
  savedSnapshot.set(
    JSON.stringify({
      ratio: nextSub.videoAspectRatio,
      dur: nextSub.videoDurationSec,
      mode: nextSub.videoProductionMode,
      style: nextSub.videoCreativeStyle,
      primary: nextSub.videoPrimaryLang,
      secondary: nextSub.videoSecondaryLang,
    })
  );
  return merged;
};

sipApi.cancelChatVideo = async (jobId) => ({ ok: true, jobId });
sipApi.upsertActivityHistory = async () => ({ ok: true });
sipApi.startChatVideo = async (job) => {
  const preset = VIDEO_CREATIVE_STYLES.find((s) => s.id === job.creativeHint);
  submitted.set(
    JSON.stringify({
      prompt: job.prompt,
      style: preset ? preset.label : job.creativeHint,
      ratio: job.aspectRatio,
      dur: job.durationSec,
      mode: job.productionMode,
      research: job.researchMode,
      query: job.researchQuery ?? "",
      usePhotos: Boolean(job.useSourceImages),
    })
  );
  submitCount.update((n) => n + 1);
  return { jobId: "setup-test" };
};

function Harness() {
  const controller = useChatVideoGen(() => "article:setup-test");
  return (
    <Window id="main" title="制片弹窗测试" defaultSize={{ width: 900, height: 820 }}>
      <View class="flex-1 bg-background p-4 gap-3">
        <View
          role="button"
          testID="reopen-dialog"
          onPress={() => openDialog.set(true)}
          class="px-3 py-1.5 rounded-md bg-secondary self-start"
        >
          <Text class="text-foreground text-[12px]">打开制片弹窗</Text>
        </View>
        <Text testID="submit-count" class="text-foreground text-[11px]">
          {submitCount() > 0 ? `RUN:${submitCount()}` : "IDLE"}
        </Text>
        <Text testID="submitted-out" class="text-foreground text-[11px]">
          {submitted() ? `SUBMITTED:${submitted()}` : ""}
        </Text>
        <Text testID="saved-out" class="text-foreground text-[11px]">
          {savedSnapshot() ? `SAVED:${savedSnapshot()}` : ""}
        </Text>
        <VideoGenSetupDialog
          open={openDialog}
          onClose={() => openDialog.set(false)}
          contentTitle={() => "潮汐的另一面"}
          contentKindLabel={() => "文章"}
          sourceLabel={() => "当前正文"}
          suggestedQuery={() => "潮汐"}
          options={controller.options}
          onChange={controller.updateOptions}
          liveJob={controller.currentJob}
          onCancelJob={() => void controller.cancel()}
          busy={controller.busy}
          onGenerate={({ action, topicPrompt }) => {
            openDialog.set(false);
            const prompt = topicPrompt ? `额外要求：${topicPrompt}` : "默认原文讲解";
            void controller
              .start({
                action,
                prompt,
                title: "潮汐的另一面",
                contentKind: "article",
                source: { sourceText: "示例原文" },
                images: [{ url: "https://example.org/cover.jpg" }],
                onSuccess: () => {},
                onError: () => {},
              })
              .then(() => controller.cancel());
          }}
        />
      </View>
    </Window>
  );
}

mount(() => <Harness />);
