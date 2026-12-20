/**
 * [INPUT]: depends on nsh (signal, Storage), sipApi from ../api/client, appStore (mediaShows, episodes, selectChannel, openEpisode, openPosterModal, notify), types (MediaEpisode, MediaShow)
 * [OUTPUT]: exports seedStarterMediaIfFresh, openShowcasePodcast, openShowcasePoster, markShowcaseDone, isShowcaseDone, completedShowcaseCount, showcaseLoadingId, pendingMediaCompanionTab, SHOWCASE_PODCASTS
 * [POS]: First-touch value discovery store letting new users jump straight into Zhang Xiaojun's bundled pre-generated deep-read podcast, Lex Fridman's bilingual video, and the 48-style Poster Studio with zero setup
 * [PROTOCOL]: Update this header on change, then check ../GEMINI.md
 */
import { Storage, signal } from "nsh";
import { sipApi } from "../api/client";
import type { MediaEpisode, MediaShow } from "../types";
import {
  mediaShows,
  notify,
  openEpisode,
  posterDraft,
  selectChannel,
} from "./appStore";

export type ShowcasePodcastKey = "zhangxiaojun" | "lex";
export type ShowcaseCardId = "zhangxiaojun" | "lex" | "briefing_audio" | "poster";
export type ShowcaseCompanionTab = "transcript" | "deep" | "cards" | "guide" | "chat";

export interface ShowcasePodcastSpec {
  key: ShowcasePodcastKey;
  url: string;
  hostMatch: string;
  titleHint: string;
  preferredTab: ShowcaseCompanionTab;
  readyToast: string;
}

export const SHOWCASE_PODCASTS: Record<ShowcasePodcastKey, ShowcasePodcastSpec> = {
  zhangxiaojun: {
    key: "zhangxiaojun",
    url: "https://zhangxiaojun.qiaomu.ai",
    hostMatch: "zhangxiaojun.qiaomu.ai",
    titleHint: "张小珺",
    preferredTab: "deep",
    readyToast: "已打开张小珺最新一期精读，点时间码可直跳原声",
  },
  lex: {
    key: "lex",
    url: "https://lex.qiaomu.ai",
    hostMatch: "lex.qiaomu.ai",
    titleHint: "Lex Fridman",
    preferredTab: "transcript",
    readyToast: "已打开 Lex Fridman 最新一期，点画面或字幕英文词即可查词",
  },
};

const SEEDED_STORAGE_KEY = "sip_starter_media_seeded_v1";
const DONE_STORAGE_KEY = "sip_first_touch_done_v1";

export const pendingMediaCompanionTab = signal<{
  episodeId: string;
  tab: ShowcaseCompanionTab;
} | null>(null);

export const showcaseLoadingId = signal<ShowcaseCardId | null>(null);
const completedIds = signal<string[]>([]);
let doneHydrated = false;
let starterSeedAttempted = false;

export async function hydrateShowcaseState(): Promise<void> {
  if (doneHydrated) return;
  doneHydrated = true;
  try {
    const raw = await Storage.getItem(DONE_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      completedIds.set(parsed.filter((v): v is string => typeof v === "string"));
    }
  } catch {
    // Ignore corrupt local state
  }
}

export function isShowcaseDone(id: ShowcaseCardId): boolean {
  return completedIds().includes(id);
}

export function completedShowcaseCount(): number {
  return completedIds().length;
}

export async function markShowcaseDone(id: ShowcaseCardId): Promise<void> {
  const prev = completedIds();
  if (prev.includes(id)) return;
  const next = [...prev, id];
  completedIds.set(next);
  try {
    await Storage.setItem(DONE_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Best-effort persistence
  }
}

function findMatchingShow(shows: MediaShow[], spec: ShowcasePodcastSpec): MediaShow | null {
  const host = spec.hostMatch.toLowerCase();
  const hint = spec.titleHint.toLowerCase();
  return (
    shows.find((s) => (s.feedUrl || "").toLowerCase().includes(host)) ??
    shows.find((s) => (s.title || "").toLowerCase().includes(hint)) ??
    null
  );
}

function pickBestShowcaseEpisode(list: MediaEpisode[], preferDeep: boolean): MediaEpisode | null {
  if (list.length === 0) return null;
  if (preferDeep) {
    const withDeep = list.find((ep) => Boolean(ep.deep));
    if (withDeep) return withDeep;
  }
  return list[0] ?? null;
}

/**
 * Quietly seeds the bundled, pre-generated Zhang Xiaojun showcase episode (deep-read + guide + Q&A)
 * for brand-new users with zero network and zero API key requirements.
 */
export async function seedStarterMediaIfFresh(): Promise<void> {
  if (starterSeedAttempted) return;
  starterSeedAttempted = true;
  try {
    const already = await Storage.getItem(SEEDED_STORAGE_KEY);
    if (already === "1") return;
    if (mediaShows().length > 0) {
      await Storage.setItem(SEEDED_STORAGE_KEY, "1");
      return;
    }
    const res = await sipApi.seedStarterMedia(false);
    if (res.shows?.length) {
      mediaShows.set(res.shows);
    }
    await Storage.setItem(SEEDED_STORAGE_KEY, "1");
  } catch {
    // Do not block startup
  }
}

/**
 * Ensures the curated showcase podcast is ready, switches directly to its
 * pre-generated or latest episode, and opens the highest-impact companion tab.
 */
export async function openShowcasePodcast(key: ShowcasePodcastKey): Promise<boolean> {
  if (showcaseLoadingId()) return false;
  const spec = SHOWCASE_PODCASTS[key];
  showcaseLoadingId.set(key);
  try {
    // Fast offline-guaranteed path for Zhang Xiaojun: seed bundled complete deep-read + guide + Q&A in 0ms
    if (key === "zhangxiaojun") {
      const seeded = await sipApi.seedStarterMedia(true);
      if (seeded.shows?.length) {
        mediaShows.set(seeded.shows);
      }
      void Storage.setItem(SEEDED_STORAGE_KEY, "1").catch(() => {});
      const show =
        findMatchingShow(mediaShows(), spec) ??
        seeded.shows?.find((s) => s.id === seeded.showId) ??
        null;
      const showId = show?.id ?? seeded.showId;
      const showTitle = show?.title ?? "张小珺Jùn｜商业访谈录";
      const epId = seeded.episodeId;

      pendingMediaCompanionTab.set({ episodeId: epId, tab: spec.preferredTab });
      await selectChannel({ mode: "media", showId, label: showTitle });
      const resolvedId = await openEpisode(epId);
      if (resolvedId && resolvedId !== epId) {
        pendingMediaCompanionTab.set({ episodeId: resolvedId, tab: spec.preferredTab });
      }
      void markShowcaseDone(key);
      notify(spec.readyToast);
      return true;
    }

    let show = findMatchingShow(mediaShows(), spec);
    if (!show) {
      const sub = await sipApi.subscribeMedia(spec.url);
      const showsList = sub.shows?.length ? sub.shows : (await sipApi.listShows()).shows;
      mediaShows.set(showsList);
      show = sub.added?.show ?? findMatchingShow(showsList, spec);
    }
    if (!show) {
      notify(`暂时无法加载「${spec.titleHint}」，请检查网络连接`, "error");
      return false;
    }

    const page = await sipApi.listEpisodes(show.id, 30, 0);
    const target = pickBestShowcaseEpisode(page.episodes ?? [], spec.preferredTab === "deep");
    if (!target) {
      await selectChannel({ mode: "media", showId: show.id, label: show.title });
      notify(`已订阅「${show.title}」，稍后可刷新查看最新单集`);
      return true;
    }

    // Hydrate transcript, curated deep-read, and instant reading guide before revealing the workspace
    const hydrated = await sipApi.fetchTranscript(target.id).catch(() => null);
    const hydratedId = hydrated?.episodeId || target.id;

    pendingMediaCompanionTab.set({ episodeId: hydratedId, tab: spec.preferredTab });
    await selectChannel({ mode: "media", showId: show.id, label: show.title });
    const resolvedId = await openEpisode(hydratedId);
    if (resolvedId && resolvedId !== hydratedId) {
      pendingMediaCompanionTab.set({ episodeId: resolvedId, tab: spec.preferredTab });
    }
    void markShowcaseDone(key);
    notify(spec.readyToast);
    return true;
  } catch (e) {
    notify(`打开样片失败：${String(e)}`, "error");
    return false;
  } finally {
    if (showcaseLoadingId() === key) {
      showcaseLoadingId.set(null);
    }
  }
}

/**
 * Opens the 48-style Poster Studio immediately with an evergreen bilingual quote
 * so first-time users can experience poster styling without creating highlights first.
 */
export function openShowcasePoster(): void {
  posterDraft.set({
    quoteOrig:
      "Read what you love until you love to read. Reading is the ultimate meta-skill and can be traded for anything else.",
    quoteZh:
      "读你所爱，直到爱上阅读。阅读是终极元技能，可以换取世间几乎一切能力。",
    showTitle: "Sip · 细品示范金句",
    episodeTitle: "The Almanack of Naval Ravikant",
    timeLabel: "48 款精选海报模板",
    shareUrl: "https://sip.qiaomu.ai",
  });
  void markShowcaseDone("poster");
}
