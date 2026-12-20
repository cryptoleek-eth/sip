/**
 * [INPUT]: depends on nsh (computed, signal), sipApi, ActivityHistoryRecord from ../types, activeTasks / notify / openArticleFromCommand / openEpisodeFromCommand / openSettingsPage / requestChatFocus from ./appStore, openBookReader from ./bookStore
 * [OUTPUT]: exports ActivityEntry, ActivityTabId, activityCenterTab, isDeliverableActivity, cleanDeliverableTitle, formatActivityMessage, mergedActivities, runningActivityCount, failedActivityCount, activityCenterOpen, activityHistoryLoading, hasOutputFiles, openActivityCenter, closeActivityCenter, refreshActivityHistory, rescanActivityHistory, openActivityOutputs, upsertClientActivity, trackClientActivity, dismissActivityEntry, clearTaskActivities, dismissCompletedActivities
 * [POS]: Unified background task and "生成产出" deliverable store aggregating live Rust backend tasks, frontend async jobs, and SQLite-persisted cross-restart task/artifact history with disk-enriched preview/duration/size metadata, smart tab routing, single-item dismiss, and scoped task clearing
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, signal } from "nsh";
import { sipApi } from "../api/client";
import type { ActivityHistoryRecord } from "../types";
import {
  activeTasks,
  notify,
  openArticleFromCommand,
  openEpisodeFromCommand,
  openSettingsPage,
  requestChatFocus,
} from "./appStore";
import { openBookReader } from "./bookStore";

export type ActivityStatus = "running" | "done" | "error";
export type ActivityTabId = "outputs" | "tasks";

export interface ActivityEntry {
  id: string;
  kind: string;
  title: string;
  message: string;
  status: ActivityStatus;
  progress?: number;
  updatedAt: number;
  source: "backend" | "client" | "history";
  targetKey?: string;
  artifactPath?: string;
  openLabel?: string;
  revealLabel?: string;
  previewUrl?: string;
  fileSizeBytes?: number;
  durationSec?: number;
  aspectRatio?: string;
  hasKit?: boolean;
  fileExists?: boolean;
  onOpen?: () => void;
  onReveal?: () => void;
  onRevealKit?: () => void;
  onCancel?: () => void;
  onRetry?: () => void;
}

export const activityCenterOpen = signal(false);
export const activityCenterTab = signal<ActivityTabId>("outputs");
export const activityHistoryLoading = signal(false);
export const hasOutputFiles = signal(false);
const clientTasks = signal<ActivityEntry[]>([]);
const persistedHistory = signal<ActivityHistoryRecord[]>([]);
const dismissedBackendIds = signal<Record<string, number>>({});

export function isDeliverableActivity(entry: {
  kind: string;
  artifactPath?: string | null;
}): boolean {
  return entry.kind === "video" || entry.kind === "ai" || Boolean(entry.artifactPath);
}

export function cleanDeliverableTitle(title: string, kind: string): string {
  const trimmed = title.trim();
  if (kind === "video" && trimmed.startsWith("讲解视频 · ")) {
    return trimmed.slice("讲解视频 · ".length).trim() || trimmed;
  }
  if (kind === "ai" && trimmed.startsWith("AI 生图 · ")) {
    return trimmed.slice("AI 生图 · ".length).trim() || trimmed;
  }
  return trimmed;
}

export function formatActivityMessage(
  entry: Pick<ActivityEntry, "kind" | "status" | "message">,
): string {
  const raw = (entry.message ?? "").trim();
  if (!raw) return entry.status === "error" ? "处理失败，请重试或忽略" : "";
  if (entry.status !== "error") return raw;
  if (/no speech detected/i.test(raw)) {
    return "未检测到人声（可能是纯音乐或静音）";
  }
  const cleaned = raw
    .replace(/^crispasr:\s*(warning|error):\s*/i, "")
    .replace(/\s+in\s+'\/[^']*'/gi, "")
    .replace(/'\/Users\/[^']*'/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  return cleaned || raw;
}

function resolveTargetOpen(
  targetKey?: string | null,
  focusChat = false,
): (() => void) | undefined {
  const raw = targetKey?.trim();
  if (!raw) return undefined;
  const colon = raw.indexOf(":");
  if (colon <= 0) return undefined;
  const scope = raw.slice(0, colon);
  const id = raw.slice(colon + 1).trim();
  if (!id) return undefined;
  if (scope === "article") {
    return () => {
      closeActivityCenter();
      if (focusChat) requestChatFocus(raw);
      void openArticleFromCommand(id);
    };
  }
  if (scope === "media") {
    return () => {
      closeActivityCenter();
      if (focusChat) requestChatFocus(raw);
      void openEpisodeFromCommand(id);
    };
  }
  if (scope === "book") {
    return () => {
      closeActivityCenter();
      if (focusChat) requestChatFocus(raw);
      void openBookReader(id);
    };
  }
  return undefined;
}

function shouldFocusChat(kind?: string, openLabel?: string | null): boolean {
  if (kind === "video" || kind === "ai") return true;
  if (openLabel && openLabel.includes("对话")) return true;
  return false;
}

function resolveArtifactReveal(
  artifactPath?: string | null,
  showKit = false,
): (() => void) | undefined {
  const path = artifactPath?.trim();
  if (!path) return undefined;
  return () => {
    void sipApi.revealChatVideo(path, showKit).catch((err) => {
      notify(`打开文件夹失败：${String(err)}`, "error");
    });
  };
}

function resolveFallbackOpen(
  kind: string,
  title: string,
  targetKey?: string | null,
  openLabel?: string | null,
): { onOpen?: () => void; openLabel?: string } {
  const direct = resolveTargetOpen(targetKey, shouldFocusChat(kind, openLabel));
  if (direct) {
    return { onOpen: direct, openLabel: openLabel ?? undefined };
  }
  if (kind === "sync" || /webdav|云同步/i.test(title)) {
    return {
      onOpen: () => {
        closeActivityCenter();
        openSettingsPage("books", "library");
      },
      openLabel: openLabel ?? "检查同步设置",
    };
  }
  return { openLabel: openLabel ?? undefined };
}

function persistClientRecord(entry: ActivityEntry) {
  if (entry.status !== "done" && entry.status !== "error") return;
  const record: ActivityHistoryRecord = {
    id: entry.id,
    kind: entry.kind,
    title: entry.title,
    message: entry.message,
    status: entry.status,
    targetKey: entry.targetKey ?? null,
    openLabel: entry.openLabel ?? null,
    artifactPath: entry.artifactPath ?? null,
    revealLabel: entry.revealLabel ?? null,
    updatedAt: entry.updatedAt,
    previewUrl: entry.previewUrl ?? null,
    fileSizeBytes: entry.fileSizeBytes ?? null,
    durationSec: entry.durationSec ?? null,
    aspectRatio: entry.aspectRatio ?? null,
    hasKit: entry.hasKit ?? null,
    fileExists: entry.fileExists ?? null,
  };
  persistedHistory.update((list) => {
    const rest = list.filter((it) => {
      if (it.id === record.id) return false;
      if (
        record.status === "done" &&
        record.targetKey &&
        it.status === "error" &&
        it.kind === record.kind &&
        it.targetKey === record.targetKey
      ) {
        return false;
      }
      return true;
    });
    return [record, ...rest].slice(0, 200);
  });
  if (record.artifactPath) {
    hasOutputFiles.set(true);
  }
  try {
    void sipApi.upsertActivityHistory(record).catch(() => {});
  } catch {
    // ignore in headless test environments without native bridge
  }
}

export async function refreshActivityHistory(limit = 100): Promise<void> {
  activityHistoryLoading.set(true);
  try {
    const res = await sipApi.activityHistory(limit);
    if (Array.isArray(res?.items)) {
      persistedHistory.set(res.items);
    }
    if (typeof res?.hasOutputFiles === "boolean") {
      hasOutputFiles.set(res.hasOutputFiles);
    }
  } catch {
    // ignore when backend is unavailable (e.g. headless unit test)
  } finally {
    activityHistoryLoading.set(false);
  }
}

export async function rescanActivityHistory(limit = 100): Promise<number> {
  activityHistoryLoading.set(true);
  try {
    const res = await sipApi.rescanActivityHistory(limit);
    if (Array.isArray(res?.items)) {
      persistedHistory.set(res.items);
    }
    const added = typeof res?.added === "number" ? res.added : 0;
    if (added > 0) {
      hasOutputFiles.set(true);
      notify(`已找回 ${added} 条本地历史产出`);
    } else {
      notify("没有发现新的本地历史产出");
    }
    return added;
  } catch (err) {
    notify(`扫描历史产出失败：${String(err)}`, "error");
    return 0;
  } finally {
    activityHistoryLoading.set(false);
  }
}

export async function openActivityOutputs(kind?: "video" | "image" | "all"): Promise<void> {
  try {
    await sipApi.openActivityOutputs(kind);
  } catch (err) {
    notify(`打开产出目录失败：${String(err)}`, "error");
  }
}

export function openActivityCenter(preferredTab?: ActivityTabId) {
  let chosen: ActivityTabId;
  if (preferredTab) {
    chosen = preferredTab;
  } else {
    const all = mergedActivities();
    const outputs = all.filter(isDeliverableActivity);
    const tasks = all.filter((it) => !isDeliverableActivity(it));
    if (outputs.some((it) => it.status === "running")) {
      chosen = "outputs";
    } else if (tasks.some((it) => it.status === "running")) {
      chosen = "tasks";
    } else if (outputs.length > 0) {
      chosen = "outputs";
    } else if (tasks.length > 0) {
      chosen = "tasks";
    } else {
      chosen = "outputs";
    }
  }
  activityCenterTab.set(chosen);
  activityCenterOpen.set(true);
  void refreshActivityHistory();
}

export function closeActivityCenter() {
  activityCenterOpen.set(false);
}

export function upsertClientActivity(
  entry: Omit<ActivityEntry, "source" | "updatedAt"> & { updatedAt?: number },
) {
  const fallback = resolveFallbackOpen(
    entry.kind,
    entry.title,
    entry.targetKey,
    entry.openLabel,
  );
  const next: ActivityEntry = {
    ...entry,
    source: "client",
    updatedAt: entry.updatedAt ?? Date.now(),
    openLabel: entry.openLabel ?? fallback.openLabel,
    onOpen: entry.onOpen ?? fallback.onOpen,
    onReveal: entry.onReveal ?? resolveArtifactReveal(entry.artifactPath),
    onRevealKit:
      entry.onRevealKit ??
      (entry.kind === "video" && entry.artifactPath && entry.hasKit
        ? resolveArtifactReveal(entry.artifactPath, true)
        : undefined),
  };
  const list = clientTasks().filter((it) => {
    if (it.id === next.id) return false;
    // When a retry starts or succeeds for the same (kind, targetKey), clear stale error cards.
    if (
      (next.status === "running" || next.status === "done") &&
      next.targetKey &&
      it.status === "error" &&
      it.kind === next.kind &&
      it.targetKey === next.targetKey
    ) {
      return false;
    }
    return true;
  });
  clientTasks.set([next, ...list].slice(0, 50));
  if (next.status === "done" || next.status === "error") {
    persistClientRecord(next);
  }
}

export async function trackClientActivity<T>(
  opts: {
    id: string;
    kind: string;
    title: string;
    runningMessage?: string;
    doneMessage?: string;
    targetKey?: string;
    artifactPath?: string;
    onOpen?: () => void;
    onRetry?: () => void;
  },
  runner: () => Promise<T>,
): Promise<T> {
  upsertClientActivity({
    id: opts.id,
    kind: opts.kind,
    title: opts.title,
    message: opts.runningMessage ?? "进行中…",
    status: "running",
    targetKey: opts.targetKey,
    onOpen: opts.onOpen,
    onRetry: opts.onRetry,
  });
  try {
    const res = await runner();
    upsertClientActivity({
      id: opts.id,
      kind: opts.kind,
      title: opts.title,
      message: opts.doneMessage ?? "已完成",
      status: "done",
      progress: 1,
      targetKey: opts.targetKey,
      artifactPath: opts.artifactPath,
      onOpen: opts.onOpen,
    });
    return res;
  } catch (err) {
    upsertClientActivity({
      id: opts.id,
      kind: opts.kind,
      title: opts.title,
      message: String(err),
      status: "error",
      targetKey: opts.targetKey,
      onRetry: opts.onRetry,
    });
    throw err;
  }
}

export function dismissActivityEntry(entry: ActivityEntry) {
  clientTasks.update((list) => list.filter((it) => it.id !== entry.id));
  persistedHistory.update((list) => list.filter((it) => it.id !== entry.id));
  if (entry.source === "backend" && entry.id.startsWith("backend:")) {
    const rawId = entry.id.slice("backend:".length);
    if (rawId) {
      dismissedBackendIds.update((map) => ({ ...map, [rawId]: entry.updatedAt }));
    }
  }
  try {
    void sipApi.dismissActivityHistory(entry.id).catch(() => {});
  } catch {
    // ignore in headless test environments
  }
}

export function clearTaskActivities() {
  clientTasks.update((list) =>
    list.filter((it) => it.status === "running" || isDeliverableActivity(it)),
  );
  const dismissed = { ...dismissedBackendIds() };
  for (const t of activeTasks()) {
    if (t.done) {
      dismissed[t.id] = t.updatedAt;
    }
  }
  dismissedBackendIds.set(dismissed);
  persistedHistory.update((list) => list.filter(isDeliverableActivity));
  try {
    void sipApi.clearCompletedActivityHistory("tasks").catch(() => {});
  } catch {
    // ignore in headless test environments
  }
}

export function dismissCompletedActivities() {
  clearTaskActivities();
}

function backendTaskTitle(kind: string): string {
  switch (kind) {
    case "transcribe":
      return "音视频转写";
    case "translate":
      return "字幕双语翻译";
    case "model":
      return "离线模型下载";
    default:
      return "后台任务";
  }
}

export const mergedActivities = computed<ActivityEntry[]>(() => {
  const dismissed = dismissedBackendIds();
  const seenIds = new Set<string>();
  const seenPaths = new Set<string>();
  const backend: ActivityEntry[] = [];

  for (const t of activeTasks()) {
    if (t.done && dismissed[t.id] === t.updatedAt) continue;
    const status: ActivityStatus = !t.done ? "running" : t.error ? "error" : "done";
    let targetKey: string | undefined;
    let onOpen: (() => void) | undefined;
    let onCancel: (() => void) | undefined;
    if (t.id.startsWith("transcribe:") || t.id.startsWith("translate:")) {
      const epId = t.id.slice(t.id.indexOf(":") + 1);
      if (epId) {
        targetKey = `media:${epId}`;
        onOpen = resolveTargetOpen(targetKey);
      }
    }
    if (status === "running") {
      if (t.id.startsWith("transcribe:")) {
        const epId = t.id.slice("transcribe:".length);
        if (epId) {
          onCancel = () => {
            void sipApi
              .controlTranscription(epId, "stop")
              .then(({ tasks }) => {
                if (Array.isArray(tasks)) activeTasks.set(tasks);
                notify("已停止音视频转写");
              })
              .catch((e) => notify(`停止转写失败：${String(e)}`, "error"));
          };
        }
      } else if (t.id.startsWith("translate:")) {
        onCancel = () => {
          void sipApi
            .cancelAiJob({ taskId: t.id })
            .then(() => {
              activeTasks.update((list) =>
                list.map((row) =>
                  row.id === t.id
                    ? {
                        ...row,
                        done: true,
                        stage: "stopped",
                        error: undefined,
                        message: "已取消翻译",
                        updatedAt: Date.now(),
                      }
                    : row,
                ),
              );
              notify("已停止字幕翻译");
            })
            .catch((e) => notify(`停止翻译失败：${String(e)}`, "error"));
        };
      }
    }
    const id = `backend:${t.id}`;
    seenIds.add(id);
    backend.push({
      id,
      kind: t.kind,
      title: backendTaskTitle(t.kind),
      message: t.error || t.message || (status === "running" ? "处理中…" : "已完成"),
      status,
      progress: typeof t.progress === "number" ? t.progress : undefined,
      updatedAt: t.updatedAt || Date.now(),
      source: "backend",
      targetKey,
      onOpen,
      onCancel,
    });
  }

  const liveClient = clientTasks();
  for (const item of liveClient) {
    seenIds.add(item.id);
    if (item.artifactPath) seenPaths.add(item.artifactPath);
  }

  const historyEntries: ActivityEntry[] = [];
  for (const rec of persistedHistory()) {
    if (seenIds.has(rec.id)) continue;
    if (rec.artifactPath && seenPaths.has(rec.artifactPath)) continue;
    seenIds.add(rec.id);
    if (rec.artifactPath) seenPaths.add(rec.artifactPath);
    const fallback = resolveFallbackOpen(
      rec.kind,
      rec.title,
      rec.targetKey,
      rec.openLabel,
    );
    const hasKit = rec.hasKit ?? undefined;
    historyEntries.push({
      id: rec.id,
      kind: rec.kind,
      title: rec.title,
      message: rec.message,
      status: rec.status === "error" ? "error" : "done",
      updatedAt: rec.updatedAt,
      source: "history",
      targetKey: rec.targetKey ?? undefined,
      artifactPath: rec.artifactPath ?? undefined,
      openLabel: fallback.openLabel,
      revealLabel: rec.revealLabel ?? undefined,
      previewUrl: rec.previewUrl ?? undefined,
      fileSizeBytes: rec.fileSizeBytes ?? undefined,
      durationSec: rec.durationSec ?? undefined,
      aspectRatio: rec.aspectRatio ?? undefined,
      hasKit,
      fileExists: rec.fileExists ?? undefined,
      onOpen: fallback.onOpen,
      onReveal: resolveArtifactReveal(rec.artifactPath),
      onRevealKit:
        rec.kind === "video" && rec.artifactPath && hasKit
          ? resolveArtifactReveal(rec.artifactPath, true)
          : undefined,
    });
  }

  const all = [...backend, ...liveClient, ...historyEntries];
  const rank = (s: ActivityStatus) => (s === "running" ? 0 : s === "error" ? 1 : 2);
  return all.sort((a, b) => rank(a.status) - rank(b.status) || b.updatedAt - a.updatedAt);
});

export const runningActivityCount = computed(
  () => mergedActivities().filter((it) => it.status === "running").length,
);

export const failedActivityCount = computed(
  () => mergedActivities().filter((it) => it.status === "error").length,
);
