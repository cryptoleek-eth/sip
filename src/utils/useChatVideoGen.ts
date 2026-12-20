/**
 * [INPUT]: depends on nsh (computed, effect, signal), sipApi, appStore (unifiedSettings, notify), activity store (upsertClientActivity), videoArtifacts (VideoGenOptions, readVideoDefaultsFromSettings, serializeVideoArtifactBlock)
 * [OUTPUT]: 按任务隔离联网选择与重试快照，支持防抖与即时偏好持久化。返回首镜预览路径与当前任务状态。exports ChatVideoJobState, StartChatVideoInput, videoJobsByTarget, activeBackgroundVideoCount, useChatVideoGen hook scoped by targetKey with non-blocking background execution, Activity Center sync, and inline retry
 * [POS]: Shared per-target asynchronous background video-generation controller for Article, Media, and Book AI chat panels (never leaks progress across unrelated articles or blocks chat input)
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, effect, signal } from "nsh";
import { sipApi } from "../api/client";
import { upsertClientActivity } from "../store/activity";
import { notify, unifiedSettings } from "../store/appStore";
import {
  readVideoDefaultsFromSettings,
  serializeVideoArtifactBlock,
  videoOptionsToSubcastPatch,
  videoRunOptions,
  type VideoAction,
  type VideoGenOptions,
} from "./videoArtifacts";
import type { VideoSource } from "./videoSource";

export interface StartChatVideoInput {
  /** Stable per-item scope key, e.g. "article:<id>", "media:<id>", "book:<id>". */
  targetKey?: string;
  prompt: string;
  title?: string;
  source: VideoSource | (() => Promise<VideoSource>);
  contentKind: "article" | "media" | "book";
  images?: Array<{ url: string; caption?: string }>;
  action?: VideoAction;
  options?: VideoGenOptions;
  onOpen?: () => void;
  onSuccess: (markdown: string, modelLabel: string, targetKey: string) => void;
  onError: (errorMarkdown: string, targetKey: string) => void;
}

export interface ChatVideoJobState {
  targetKey: string;
  activityId: string;
  jobId: string | null;
  title: string;
  prompt: string;
  stageMessage: string;
  previewPath?: string;
  progress: number;
  status: "running" | "error";
  error?: string;
  retryInput?: StartChatVideoInput;
}

// Module-level registry so background jobs survive view/article switches and never bleed across targets
export const videoJobsByTarget = signal<Record<string, ChatVideoJobState>>({});
const activePollers = new Map<string, ReturnType<typeof setInterval>>();

export const activeBackgroundVideoCount = computed(() =>
  Object.values(videoJobsByTarget()).filter((j) => j.status === "running").length
);

function setJobForTarget(targetKey: string, next: ChatVideoJobState | null) {
  videoJobsByTarget.update((prev) => {
    const copy = { ...prev };
    if (next) copy[targetKey] = next;
    else delete copy[targetKey];
    return copy;
  });
}

function stopPollerFor(targetKey: string) {
  const t = activePollers.get(targetKey);
  if (t) {
    clearInterval(t);
    activePollers.delete(targetKey);
  }
}

export function useChatVideoGen(getTargetKey?: () => string) {
  const resolveTargetKey = () => {
    const raw = getTargetKey?.().trim();
    return raw || "global";
  };

  const popoverOpen = signal(false);
  let activeSubmit: (() => void) | undefined;
  function registerSubmit(submit: () => void) {
    activeSubmit = submit;
    return () => { if (activeSubmit === submit) activeSubmit = undefined; };
  }
  function submitComposer(fallback: () => void) {
    if (popoverOpen()) activeSubmit?.();
    else fallback();
  }
  const options = signal<VideoGenOptions>(
    readVideoDefaultsFromSettings(
      (unifiedSettings()?.subcast ?? null) as Record<string, unknown> | null
    )
  );

  let lastSettings = "";
  effect(() => {
    const sub = unifiedSettings()?.subcast as Record<string, unknown> | undefined;
    if (!sub) return;
    const defaults = readVideoDefaultsFromSettings(sub);
    const key = JSON.stringify(defaults);
    if (key === lastSettings) return;
    lastSettings = key;
    options.set(defaults);
  });

  const currentJob = computed<ChatVideoJobState | null>(
    () => videoJobsByTarget()[resolveTargetKey()] ?? null
  );
  const busy = computed(() => currentJob()?.status === "running");
  const jobId = computed(() => currentJob()?.jobId ?? null);
  const previewPath = computed(() => currentJob()?.previewPath ?? "");
  const stageMessage = computed(() => currentJob()?.stageMessage ?? "");
  const progress = computed(() => currentJob()?.progress ?? 0);
  const failedJob = computed(() => {
    const j = currentJob();
    return j?.status === "error" ? j : null;
  });

  // 切换文章、节目或书籍后销毁弹层中的单次授权。
  let previousTarget = resolveTargetKey();
  effect(() => {
    const key = resolveTargetKey();
    if (previousTarget !== key) popoverOpen.set(false);
    previousTarget = key;
  });

  let persistSeq = 0;
  let persistTimer: ReturnType<typeof setTimeout> | null = null;

  async function flushPersistOptions() {
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    const u = unifiedSettings();
    if (!u) return;
    const seq = ++persistSeq;
    const snapshot = options();
    try {
      const saved = await sipApi.saveSettings({
        subcast: { ...u.subcast, ...videoOptionsToSubcastPatch(snapshot) },
      });
      if (seq === persistSeq) {
        lastSettings = JSON.stringify(
          readVideoDefaultsFromSettings(saved.subcast as Record<string, unknown>)
        );
        unifiedSettings.set(saved);
      }
    } catch {
      // Keep local selection active even if background persistence fails.
    }
  }

  function updateOptions(
    patch: Partial<VideoGenOptions>,
    opts?: { persist?: boolean; immediate?: boolean }
  ) {
    options.update((prev) => ({ ...prev, ...patch }));
    if (opts?.persist) {
      if (opts.immediate) {
        void flushPersistOptions();
      } else {
        if (persistTimer) clearTimeout(persistTimer);
        persistTimer = setTimeout(() => {
          persistTimer = null;
          void flushPersistOptions();
        }, 250);
      }
    }
  }

  function dismissError(explicitKey?: string) {
    const key = explicitKey || resolveTargetKey();
    const cur = videoJobsByTarget()[key];
    if (cur?.status === "error") {
      setJobForTarget(key, null);
    }
  }

  async function cancel(explicitKey?: string) {
    const key = explicitKey || resolveTargetKey();
    const cur = videoJobsByTarget()[key];
    stopPollerFor(key);
    setJobForTarget(key, null);
    if (cur) {
      try {
        if (cur.jobId) await sipApi.cancelChatVideo(cur.jobId);
      } catch {
        // best-effort cancel
      }
      upsertClientActivity({
        id: cur.activityId,
        kind: "video",
        title: `讲解视频 · ${cur.title || "当前内容"}`,
        message: "已取消视频生成",
        status: "done",
        progress: 0,
        targetKey: key,
        openLabel: "查看原对话",
        onOpen: cur.retryInput?.onOpen,
      });
      notify("已取消视频生成");
    }
  }

  async function start(request: StartChatVideoInput) {
    if (persistTimer) void flushPersistOptions();
    const input = { ...request, options: request.options ?? options() };
    const key = input.targetKey?.trim() || resolveTargetKey();
    if (videoJobsByTarget()[key]?.status === "running") {
      notify("当前内容正在后台制片中，无需重复发起");
      return;
    }

    if (key === resolveTargetKey()) popoverOpen.set(false);
    const displayTitle = input.title?.trim() || "当前内容";
    const activityId = `video:${key}:${Date.now().toString(36)}`;
    const isCurrent = () => videoJobsByTarget()[key]?.activityId === activityId;
    const mode = input.action?.mode ?? "create";

    const initialStageMsg = {
      refine: "正在载入原画面与配音…",
      restyle: "正在复用脚本与配音，准备重绘…",
      reframe: "正在复用配音，为新画幅重新排版…",
      manuscript: "正在读取分镜稿，核对改动的镜头…",
      reshoot: "正在保留其他镜头，准备局部重做…",
      create: "正在整理原文和素材…",
    }[mode];

    setJobForTarget(key, {
      targetKey: key,
      activityId,
      jobId: null,
      title: displayTitle,
      prompt: input.prompt,
      stageMessage: initialStageMsg,
      progress: 0.04,
      status: "running",
      retryInput: input,
    });

    upsertClientActivity({
      id: activityId,
      kind: "video",
      title: `讲解视频 · ${displayTitle}`,
      message: initialStageMsg,
      status: "running",
      progress: 0.04,
      targetKey: key,
      openLabel: "查看原对话",
      onOpen: input.onOpen,
      onCancel: () => void cancel(key),
    });

    try {
      const optionsForRun = videoRunOptions(input.options, input.action);
      if (mode === "create" && typeof input.source === "function") {
        input.source = await input.source();
        if (!isCurrent()) return;
      }
      const started = await sipApi.startChatVideo({
        ...optionsForRun,
        prompt: input.prompt,
        title: input.title,
        contentKind: input.contentKind,
        ...(mode === "create" ? input.source : {}),
        images: optionsForRun.useSourceImages ? input.images : undefined,
      });
      const id = started.jobId;
      if (!isCurrent()) {
        await sipApi.cancelChatVideo(id).catch(() => {});
        return;
      }
      setJobForTarget(key, {
        targetKey: key,
        activityId,
        jobId: id,
        title: displayTitle,
        prompt: input.prompt,
        stageMessage: initialStageMsg,
        progress: 0.08,
        status: "running",
        retryInput: input,
      });

      stopPollerFor(key);
      let pending = false;
      const timer = setInterval(async () => {
        if (pending || !isCurrent()) return;
        pending = true;
        try {
          const st = await sipApi.getChatVideoStatus(id);
          if (!isCurrent()) return;
          const msg = st.message || "正在后台生成讲解视频…";
          const prog = typeof st.progress === "number" ? st.progress : 0.2;

          if (st.status === "running") {
            setJobForTarget(key, {
              targetKey: key,
              activityId,
              jobId: id,
              title: displayTitle,
              prompt: input.prompt,
              stageMessage: msg,
              previewPath: st.previewPath || undefined,
              progress: prog,
              status: "running",
              retryInput: input,
            });
            upsertClientActivity({
              id: activityId,
              kind: "video",
              title: `讲解视频 · ${displayTitle}`,
              message: msg,
              status: "running",
              progress: prog,
              targetKey: key,
              openLabel: "查看原对话",
              onOpen: input.onOpen,
              onCancel: () => void cancel(key),
            });
            return;
          }

          if (st.status === "done" && st.result) {
            stopPollerFor(key);
            setJobForTarget(key, null);
            const md = serializeVideoArtifactBlock({
              ...st.result,
              prompt: input.prompt,
            });
            const sec = ((st.result.elapsedMs ?? 0) / 1000).toFixed(1);
            const label = [st.result.provider, st.result.model, sec + " 秒"].filter(Boolean).join(" · ");
            input.onSuccess(md, label, key);
            const mp4Path = st.result.mp4Path;
            upsertClientActivity({
              id: activityId,
              kind: "video",
              title: `讲解视频 · ${displayTitle}`,
              message: `已完成（${st.result.archetype || "AI 讲解"} · ${sec}s）`,
              status: "done",
              progress: 1,
              targetKey: key,
              artifactPath: mp4Path || undefined,
              previewUrl: st.result.posterUrl || undefined,
              durationSec: st.result.durationSec || undefined,
              aspectRatio: st.result.aspectRatio || undefined,
              hasKit: Boolean(st.result.kitPath),
              fileExists: true,
              openLabel: "查看文章与对话",
              revealLabel: "打开文件夹",
              onOpen: input.onOpen,
              onReveal: mp4Path
                ? () => {
                    void sipApi.revealChatVideo(mp4Path).catch((e) => {
                      notify(`打开文件夹失败：${String(e)}`, "error");
                    });
                  }
                : undefined,
            });
            notify(`《${displayTitle}》讲解视频已生成，可随时播放或放大转发`);
          } else if (st.status === "error" || st.status === "cancelled") {
            stopPollerFor(key);
            const errMsg =
              st.error || (st.status === "cancelled" ? "已取消视频生成" : "视频生成失败");
            if (st.status === "cancelled") {
              setJobForTarget(key, null);
              return;
            }
            setJobForTarget(key, {
              targetKey: key,
              activityId,
              jobId: null,
              title: displayTitle,
              prompt: input.prompt,
              stageMessage: "",
              progress: 0,
              status: "error",
              error: errMsg,
              retryInput: input,
            });
            upsertClientActivity({
              id: activityId,
              kind: "video",
              title: `讲解视频 · ${displayTitle}`,
              message: errMsg,
              status: "error",
              targetKey: key,
              openLabel: "查看原对话",
              onOpen: input.onOpen,
              onRetry: () => void start(input),
            });
            input.onError(
              `视频生成失败：${errMsg}\n\n你可以在「设置 → AI 模型 → AI 讲解视频生成」中调整模型、清晰度或 TTS 配置。`,
              key
            );
            notify(`《${displayTitle}》视频生成失败：${errMsg}`, "error");
          }
        } catch (e) {
          if (!isCurrent()) return;
          stopPollerFor(key);
          const msg = String(e).replace(/^Error:\s*/, "");
          setJobForTarget(key, {
            targetKey: key,
            activityId,
            jobId: null,
            title: displayTitle,
            prompt: input.prompt,
            stageMessage: "",
            progress: 0,
            status: "error",
            error: msg,
            retryInput: input,
          });
          upsertClientActivity({
            id: activityId,
            kind: "video",
            title: `讲解视频 · ${displayTitle}`,
            message: msg,
            status: "error",
            targetKey: key,
            openLabel: "查看原对话",
            onOpen: input.onOpen,
            onRetry: () => void start(input),
          });
          input.onError(`查询视频进度失败：${msg}`, key);
          notify(`视频生成中断：${msg}`, "error");
        } finally {
          pending = false;
        }
      }, 650);
      activePollers.set(key, timer);
    } catch (e) {
      if (!isCurrent()) return;
      const msg = String(e).replace(/^Error:\s*/, "");
      setJobForTarget(key, {
        targetKey: key,
        activityId,
        jobId: null,
        title: displayTitle,
        prompt: input.prompt,
        stageMessage: "",
        progress: 0,
        status: "error",
        error: msg,
        retryInput: input,
      });
      upsertClientActivity({
        id: activityId,
        kind: "video",
        title: `讲解视频 · ${displayTitle}`,
        message: msg,
        status: "error",
        targetKey: key,
        openLabel: "查看原对话",
        onOpen: input.onOpen,
        onRetry: () => void start(input),
      });
      input.onError(
        `视频生成启动失败：${msg}\n\n你可以在「设置 → AI 模型 → AI 讲解视频生成」中检查模型配置。`,
        key
      );
      notify(`视频生成失败：${msg}`, "error");
    }
  }

  async function retry(explicitKey?: string) {
    const key = explicitKey || resolveTargetKey();
    const job = videoJobsByTarget()[key];
    if (job?.retryInput) {
      await start(job.retryInput);
    }
  }

  return {
    currentJob,
    busy,
    jobId,
    stageMessage,
    previewPath,
    progress,
    failedJob,
    popoverOpen,
    registerSubmit,
    submitComposer,
    options,
    updateOptions,
    flushPersistOptions,
    start,
    cancel,
    retry,
    dismissError,
  };
}
