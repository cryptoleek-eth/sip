/**
 * [INPUT]: depends on signal from "nsh", sipApi from ../api/client, types (RssArticle, XBookmarksStatus, XTombstone), appStore helpers
 * [OUTPUT]: exports X Bookmarks reactive state (xBookmarkCount, xStatus, xFolders, xDeleteDialogTarget), sync/delete/enrich/tombstone actions, and background heartbeat watcher
 * [POS]: Dedicated X Bookmarks state and orchestration module in src/store
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { effect, lifecycle, signal } from "nsh";
import { sipApi } from "../api/client";
import type { RssArticle, XBookmarksStatus, XTombstone } from "../types";

export const xBookmarkCount = signal(0);
export const xStatus = signal<XBookmarksStatus | null>(null);
export const xFolders = signal<{ name: string; count: number }[]>([]);
export const xTombstones = signal<XTombstone[]>([]);
export const xSyncing = signal(false);
export const xDeleteDialogTarget = signal<RssArticle | null>(null);

let watcherTimer: ReturnType<typeof setInterval> | null = null;
let lastApiAutoSyncAt = 0;

export async function refreshXStatus(includeTombstones = false): Promise<XBookmarksStatus | null> {
  try {
    const st = await sipApi.getXStatus();
    xStatus.set(st);
    xBookmarkCount.set(st.total ?? 0);
    xFolders.set(st.folders ?? []);
    if (includeTombstones) {
      const tb = await sipApi.listXTombstones(200);
      xTombstones.set(tb.tombstones ?? []);
    }
    return st;
  } catch {
    return null;
  }
}

export async function loadXTombstones(): Promise<XTombstone[]> {
  try {
    const tb = await sipApi.listXTombstones(200);
    xTombstones.set(tb.tombstones ?? []);
    return tb.tombstones ?? [];
  } catch {
    return [];
  }
}

export function startXBookmarksWatcher(onCountChanged?: () => void) {
  if (watcherTimer) return;
  let inFlight = false;
  let idleTick = 0;
  let lastKnownSyncedAt = 0;
  const checkNow = async (force = false) => {
    if (inFlight) return;
    const isActive = lifecycle() === "active";
    if (!force && !isActive) {
      idleTick++;
      if (idleTick % 2 !== 0) return; // Poll every 8s when side-by-side with Chrome
    } else {
      idleTick = 0;
    }
    inFlight = true;
    try {
      const prev = xBookmarkCount();
      const st = await refreshXStatus(false);
      if (!st) return;
      const maxSyncedAt = (st.accounts ?? []).reduce(
        (max, acc) => Math.max(max, Number(acc?.lastSyncedAt || 0)),
        0
      );
      const changed =
        st.total !== prev || (lastKnownSyncedAt > 0 && maxSyncedAt !== lastKnownSyncedAt);
      if (maxSyncedAt > 0) {
        lastKnownSyncedAt = maxSyncedAt;
      }
      if (changed && onCountChanged) {
        onCountChanged();
      }
      // Optional background Official X API v2 incremental sync (only while active)
      if (isActive && st.apiConnected && st.settings.apiAutoSync && !xSyncing()) {
        const intervalMs = Math.max(5, st.settings.apiSyncIntervalMin || 30) * 60_000;
        if (Date.now() - lastApiAutoSyncAt >= intervalMs) {
          lastApiAutoSyncAt = Date.now();
          xSyncing.set(true);
          try {
            const res = await sipApi.syncXViaApi(2);
            await refreshXStatus(false);
            if ((res.imported > 0 || res.updated > 0) && onCountChanged) {
              onCountChanged();
            }
          } catch {
            // Silent background failure
          } finally {
            xSyncing.set(false);
          }
        }
      }
    } finally {
      inFlight = false;
    }
  };
  effect(() => {
    if (lifecycle() === "active") {
      void checkNow(true);
    }
  });
  watcherTimer = setInterval(() => {
    void checkNow(false);
  }, 4_000);
}
