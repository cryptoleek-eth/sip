/**
 * [INPUT]: depends on nsh (computed, signal, Storage), sipApi, appStore (notify), activity store (upsertClientActivity), and briefing video types from ../types
 * [OUTPUT]: exports briefingVideoPrefs, saveBriefingVideoPrefs, briefingAssetsByDate, briefingVideoByDate, briefingVideoJobsByDate, modal controls (setup/studio/pictorial), loadBriefingVideoContext, launchBriefingVideo, cancelBriefingVideo, maybeAutoPrebuildBriefingVideo, openBriefingVideoSetup, openBriefingVideoStudio, openBriefingPictorial, formatShortDuration, videoStageShortLabel
 * [POS]: Global reactive state and 3-tier pre-generation orchestrator (L1 asset prewarm, L2 opt-in daily auto-prebuild, L3 non-blocking background render) for 今日细品 video editions and live pictorial mode
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, signal, Storage } from "nsh";
import { sipApi } from "../api/client";
import type {
  BriefingPrewarmedAssets,
  BriefingVideoFormat,
  BriefingVideoPrefs,
  BriefingVideoState,
  BriefingVideoVariant,
  DailyBriefingPayload,
  StartBriefingVideoParams,
} from "../types";
import { upsertClientActivity } from "./activity";
import { notify } from "./appStore";

const PREFS_KEY = "sip.briefing.video.prefs.v1";
const AUTO_PREBUILT_DATE_KEY = "sip.briefing.video.autoprebuilt.date.v1";

export const DEFAULT_BRIEFING_VIDEO_PREFS: BriefingVideoPrefs = {
  format: "fast_vertical",
  aspectRatio: "9:16",
  visualStyle: "editorial_paper",
  useSourceImages: true,
  enableKeyArt: true,
  showSourceBadge: true,
  showSubtitles: true,
  bilingualSubtitles: false,
  ttsVoice: "",
  autoPrebuildDaily: false,
  brandOutro: {
    enabled: false,
    hostName: "",
    slogan: "每天几分钟，细品值得读的世界",
    showSipColophon: true,
  },
};

export interface BriefingVideoLiveJob {
  date: string;
  jobId: string;
  activityId: string;
  title: string;
  stage: string;
  message: string;
  progress: number;
  previewPath?: string;
  status: "running" | "error";
  error?: string;
}

export const briefingVideoPrefs = signal<BriefingVideoPrefs>({ ...DEFAULT_BRIEFING_VIDEO_PREFS });
export const briefingAssetsByDate = signal<Record<string, BriefingPrewarmedAssets>>({});
export const briefingVideoByDate = signal<Record<string, BriefingVideoState>>({});
export const briefingVideoJobsByDate = signal<Record<string, BriefingVideoLiveJob>>({});

// Modal open state
export const briefingVideoSetupOpen = signal(false);
export const briefingVideoSetupSingleId = signal<string | null>(null);
export const briefingVideoStudioOpen = signal(false);
export const briefingVideoStudioVariantKey = signal<string | null>(null);
export const briefingPictorialOpen = signal(false);

const activePollers = new Map<string, ReturnType<typeof setInterval>>();
const prewarmedDates = new Set<string>();
let prefsHydrated = false;
let autoPrebuildLastDate: string | null = null;
let autoPrebuildHydrated = false;

export function parseBriefingVideoPrefs(raw: string | null): BriefingVideoPrefs {
  if (!raw) return { ...DEFAULT_BRIEFING_VIDEO_PREFS, brandOutro: { ...DEFAULT_BRIEFING_VIDEO_PREFS.brandOutro } };
  try {
    const parsed = JSON.parse(raw) as Partial<BriefingVideoPrefs>;
    const format: BriefingVideoFormat =
      parsed.format === "fast_landscape" || parsed.format === "full_edition"
        ? parsed.format
        : "fast_vertical";
    const aspectRatio =
      parsed.aspectRatio === "16:9" || parsed.aspectRatio === "3:4" || parsed.aspectRatio === "1:1"
        ? parsed.aspectRatio
        : "9:16";
    const visualStyle =
      parsed.visualStyle === "editorial_ink" ||
      parsed.visualStyle === "modern_news" ||
      parsed.visualStyle === "auto"
        ? parsed.visualStyle
        : "editorial_paper";
    return {
      format,
      aspectRatio,
      visualStyle,
      useSourceImages: typeof parsed.useSourceImages === "boolean" ? parsed.useSourceImages : true,
      enableKeyArt: typeof parsed.enableKeyArt === "boolean" ? parsed.enableKeyArt : true,
      showSourceBadge: typeof parsed.showSourceBadge === "boolean" ? parsed.showSourceBadge : true,
      showSubtitles: typeof parsed.showSubtitles === "boolean" ? parsed.showSubtitles : true,
      bilingualSubtitles: typeof parsed.bilingualSubtitles === "boolean" ? parsed.bilingualSubtitles : false,
      ttsVoice: typeof parsed.ttsVoice === "string" ? parsed.ttsVoice : "",
      autoPrebuildDaily: typeof parsed.autoPrebuildDaily === "boolean" ? parsed.autoPrebuildDaily : false,
      brandOutro: {
        enabled: Boolean(parsed.brandOutro?.enabled),
        hostName: typeof parsed.brandOutro?.hostName === "string" ? parsed.brandOutro.hostName : "",
        slogan:
          typeof parsed.brandOutro?.slogan === "string"
            ? parsed.brandOutro.slogan
            : DEFAULT_BRIEFING_VIDEO_PREFS.brandOutro.slogan,
        showSipColophon:
          typeof parsed.brandOutro?.showSipColophon === "boolean"
            ? parsed.brandOutro.showSipColophon
            : true,
      },
    };
  } catch {
    return { ...DEFAULT_BRIEFING_VIDEO_PREFS, brandOutro: { ...DEFAULT_BRIEFING_VIDEO_PREFS.brandOutro } };
  }
}

export async function hydrateBriefingVideoPrefs(): Promise<BriefingVideoPrefs> {
  if (prefsHydrated) return briefingVideoPrefs();
  prefsHydrated = true;
  try {
    const raw = await Storage.getItem(PREFS_KEY);
    const parsed = parseBriefingVideoPrefs(raw);
    briefingVideoPrefs.set(parsed);
    return parsed;
  } catch {
    return briefingVideoPrefs();
  }
}

export function saveBriefingVideoPrefs(patch: Partial<BriefingVideoPrefs>) {
  const cur = briefingVideoPrefs();
  const next: BriefingVideoPrefs = {
    ...cur,
    ...patch,
    brandOutro: patch.brandOutro
      ? { ...cur.brandOutro, ...patch.brandOutro }
      : cur.brandOutro,
  };
  briefingVideoPrefs.set(next);
  try {
    void Storage.setItem(PREFS_KEY, JSON.stringify(next)).catch(() => {});
  } catch {
    // ignore headless storage errors
  }
}

export function shouldAutoPrebuildToday(opts: {
  date: string;
  generatedByAi: boolean;
  autoPrebuildEnabled: boolean;
  lastAutoDate: string | null;
  hasExistingVariant: boolean;
  hasActiveJob: boolean;
}): boolean {
  if (!opts.autoPrebuildEnabled) return false;
  if (!opts.generatedByAi) return false;
  if (!opts.date) return false;
  if (opts.lastAutoDate === opts.date) return false;
  if (opts.hasExistingVariant || opts.hasActiveJob) return false;
  return true;
}

export function formatShortDuration(sec: number): string {
  const total = Math.max(0, Math.round(sec));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function videoStageShortLabel(stage?: string): string {
  switch (stage) {
    case "prepare":
    case "ffmpeg":
      return "备素材";
    case "director":
      return "编导中";
    case "keyart":
      return "补画中";
    case "tts":
    case "audio":
      return "配音中";
    case "rendering":
      return "渲染中";
    case "review":
      return "质检中";
    default:
      return "制片中";
  }
}

function setLiveJob(date: string, next: BriefingVideoLiveJob | null) {
  briefingVideoJobsByDate.update((prev) => {
    const copy = { ...prev };
    if (next) copy[date] = next;
    else delete copy[date];
    return copy;
  });
}

function stopPoller(date: string) {
  const t = activePollers.get(date);
  if (t) {
    clearInterval(t);
    activePollers.delete(date);
  }
}

function startPolling(date: string, jobId: string, title: string, activityId: string) {
  stopPoller(date);
  const tick = async () => {
    try {
      const status = await sipApi.getChatVideoStatus(jobId);
      const pct = Math.max(0.04, Math.min(0.99, Number(status.progress) || 0.1));
      if (status.status === "running") {
        setLiveJob(date, {
          date,
          jobId,
          activityId,
          title,
          stage: status.stage || "rendering",
          message: status.message || "正在制作今日细品视频…",
          progress: pct,
          previewPath: status.previewPath || undefined,
          status: "running",
        });
        upsertClientActivity({
          id: activityId,
          kind: "video",
          title,
          message: status.message || "正在制作视频早报…",
          status: "running",
          progress: pct,
          onCancel: () => void cancelBriefingVideo(date),
        });
        return;
      }

      stopPoller(date);
      if (status.status === "done") {
        setLiveJob(date, null);
        const refreshed = await sipApi.getBriefingVideoState(date).catch(() => null);
        const primary = refreshed?.variants?.[0];
        upsertClientActivity({
          id: activityId,
          kind: "video",
          title,
          message: "本期视频早报已就绪",
          status: "done",
          progress: 1,
          artifactPath: primary?.mp4Path,
          openLabel: "打开放映室",
          onOpen: () => {
            if (primary) openBriefingVideoStudio(primary.key);
          },
        });
        if (refreshed) {
          briefingVideoByDate.update((m) => ({ ...m, [date]: refreshed }));
          if (refreshed.variants.length > 0 && briefingVideoStudioOpen()) {
            briefingVideoStudioVariantKey.set(refreshed.variants[0].key);
          }
        }
        notify(`今日细品视频已就绪：${title}`);
      } else if (status.status === "cancelled") {
        setLiveJob(date, null);
        upsertClientActivity({
          id: activityId,
          kind: "video",
          title,
          message: "已取消制片",
          status: "error",
        });
      } else {
        const msg = status.error || status.message || "视频生成失败";
        setLiveJob(date, {
          date,
          jobId,
          activityId,
          title,
          stage: "error",
          message: msg,
          progress: 0,
          status: "error",
          error: msg,
        });
        upsertClientActivity({
          id: activityId,
          kind: "video",
          title,
          message: msg,
          status: "error",
        });
        notify(`视频制片失败：${msg}`, "error");
      }
    } catch {
      // Transient IPC hiccup; keep polling briefly
    }
  };
  void tick();
  const timer = setInterval(() => void tick(), 950);
  activePollers.set(date, timer);
}

export async function refreshBriefingVideoState(date: string): Promise<BriefingVideoState | null> {
  try {
    const state = await sipApi.getBriefingVideoState(date);
    briefingVideoByDate.update((m) => ({ ...m, [date]: state }));
    if (state.activeJob && state.activeJob.status === "running") {
      const existing = briefingVideoJobsByDate()[date];
      if (!existing || existing.jobId !== state.activeJob.jobId) {
        const activityId = `briefing-video-${date}-${state.activeJob.jobId}`;
        startPolling(date, state.activeJob.jobId, `今日细品视频 · ${date}`, activityId);
      }
    }
    return state;
  } catch {
    return null;
  }
}

export async function prewarmBriefingAssets(date: string, force = false): Promise<void> {
  if (!force && prewarmedDates.has(date)) return;
  prewarmedDates.add(date);
  try {
    const res = await sipApi.prewarmBriefingVideoAssets({ date, force });
    briefingAssetsByDate.update((m) => ({ ...m, [date]: res }));
  } catch {
    prewarmedDates.delete(date);
  }
}

function localTodayDateString(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export async function maybeAutoPrebuildBriefingVideo(
  briefing: DailyBriefingPayload
): Promise<void> {
  const prefs = await hydrateBriefingVideoPrefs();
  if (!autoPrebuildHydrated) {
    autoPrebuildHydrated = true;
    try {
      autoPrebuildLastDate = await Storage.getItem(AUTO_PREBUILT_DATE_KEY);
    } catch {
      autoPrebuildLastDate = null;
    }
  }
  const todayStr = localTodayDateString();
  // Only auto-prebuild today's edition
  if (briefing.date !== todayStr) return;

  const state = briefingVideoByDate()[briefing.date] ?? (await refreshBriefingVideoState(briefing.date));
  const ok = shouldAutoPrebuildToday({
    date: briefing.date,
    generatedByAi: briefing.generatedByAi,
    autoPrebuildEnabled: prefs.autoPrebuildDaily,
    lastAutoDate: autoPrebuildLastDate,
    hasExistingVariant: Boolean(state && state.variants.some((v) => !v.singleItemId)),
    hasActiveJob: Boolean(state?.activeJob || briefingVideoJobsByDate()[briefing.date]?.status === "running"),
  });
  if (!ok) return;

  autoPrebuildLastDate = briefing.date;
  try {
    await Storage.setItem(AUTO_PREBUILT_DATE_KEY, briefing.date);
  } catch {
    // ignore
  }
  notify("正在按你的设置自动预制今日视频早报…");
  await launchBriefingVideo({
    date: briefing.date,
    title: `${briefing.headline} · 第${briefing.issueNumber}期`,
    params: {
      date: briefing.date,
      format: prefs.format,
      aspectRatio: prefs.aspectRatio,
      visualStyle: prefs.visualStyle,
      useSourceImages: prefs.useSourceImages,
      enableKeyArt: prefs.enableKeyArt,
      showSourceBadge: prefs.showSourceBadge,
      showSubtitles: prefs.showSubtitles,
      bilingualSubtitles: prefs.bilingualSubtitles,
      ttsVoice: prefs.ttsVoice || undefined,
      brandOutro: prefs.brandOutro,
    },
  });
}

export async function loadBriefingVideoContext(briefing: DailyBriefingPayload | null) {
  if (!briefing?.date) return;
  void hydrateBriefingVideoPrefs();
  // L1 silent image prewarming (zero LLM cost)
  void prewarmBriefingAssets(briefing.date, false);
  const state = await refreshBriefingVideoState(briefing.date);
  if (state && briefing.generatedByAi) {
    void maybeAutoPrebuildBriefingVideo(briefing);
  }
}

export async function launchBriefingVideo(input: {
  date: string;
  title: string;
  params: StartBriefingVideoParams;
}): Promise<string | null> {
  const { date, title, params } = input;
  const activityId = `briefing-video-${date}-${Date.now()}`;
  setLiveJob(date, {
    date,
    jobId: "",
    activityId,
    title,
    stage: "prepare",
    message: "正在提交视频制片任务…",
    progress: 0.04,
    status: "running",
  });
  upsertClientActivity({
    id: activityId,
    kind: "video",
    title,
    message: "正在准备素材与分镜…",
    status: "running",
    progress: 0.04,
    onCancel: () => void cancelBriefingVideo(date),
  });
  try {
    const res = await sipApi.startBriefingVideo({ ...params, date });
    setLiveJob(date, {
      date,
      jobId: res.jobId,
      activityId,
      title,
      stage: "prepare",
      message: "正在构思专属创意结构与分镜脚本…",
      progress: 0.08,
      status: "running",
    });
    startPolling(date, res.jobId, title, activityId);
    return res.jobId;
  } catch (e) {
    const msg = String(e).replace(/^Error:\s*/, "");
    setLiveJob(date, {
      date,
      jobId: "",
      activityId,
      title,
      stage: "error",
      message: msg,
      progress: 0,
      status: "error",
      error: msg,
    });
    upsertClientActivity({
      id: activityId,
      kind: "video",
      title,
      message: msg,
      status: "error",
    });
    notify(`启动视频制片失败：${msg}`, "error");
    return null;
  }
}

export async function cancelBriefingVideo(date: string) {
  const job = briefingVideoJobsByDate()[date];
  if (!job?.jobId) {
    setLiveJob(date, null);
    return;
  }
  stopPoller(date);
  try {
    await sipApi.cancelChatVideo(job.jobId);
  } catch {
    // ignore
  }
  setLiveJob(date, null);
  upsertClientActivity({
    id: job.activityId,
    kind: "video",
    title: job.title,
    message: "已取消制片",
    status: "error",
  });
  notify("已取消本期视频制片");
}

export function openBriefingVideoSetup(singleItemId: string | null = null) {
  void hydrateBriefingVideoPrefs();
  briefingVideoSetupSingleId.set(singleItemId);
  briefingVideoSetupOpen.set(true);
}

export function closeBriefingVideoSetup() {
  briefingVideoSetupOpen.set(false);
  briefingVideoSetupSingleId.set(null);
}

export function openBriefingVideoStudio(variantKey?: string | null) {
  if (variantKey) briefingVideoStudioVariantKey.set(variantKey);
  briefingVideoStudioOpen.set(true);
}

export function closeBriefingVideoStudio() {
  briefingVideoStudioOpen.set(false);
}

export function openBriefingPictorial() {
  briefingPictorialOpen.set(true);
}

export function closeBriefingPictorial() {
  briefingPictorialOpen.set(false);
}

export function getPrimaryVariantForDate(date: string): BriefingVideoVariant | null {
  const state = briefingVideoByDate()[date];
  if (!state || state.variants.length === 0) return null;
  return state.variants.find((v) => !v.singleItemId) ?? state.variants[0] ?? null;
}

export const hasAnyBriefingVideoRunning = computed(() =>
  Object.values(briefingVideoJobsByDate()).some((j) => j.status === "running")
);
