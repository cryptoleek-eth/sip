/**
 * [INPUT]: depends on AudioPlayer and signal from "nsh", sipApi from ../api/client, unifiedSettings and sipSettings from ../store/appStore, ttsCatalog, and ttsText
 * [OUTPUT]: OS-aware local playback; exports singleton sipTts (SipTtsController) providing single-active-session coordination, LRU audio caching, concurrent deduplication, adaptive prefetching (1 cloud / 3 local), live rate adjustment, paused seeking, and lossless voice audition/preview
 * [POS]: Central TTS playback controller shared by BookReaderWorkspace, DeepReader, ArticleReader, and TtsVoicePopover
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { AudioPlayer, signal } from "nsh";
import { sipApi } from "../api/client";
import { sipSettings, unifiedSettings } from "../store/appStore";
import {
  SYSTEM_ENGINE, speechUrl,
  getRecentTtsChoices,
  persistRecentTtsChoices,
  prependRecentChoice,
  resolveActiveTtsProfile,
  type TtsProfile,
} from "./ttsCatalog";
import { rememberTtsProgress } from "./ttsText";

export type TtsPlaybackState = "idle" | "loading" | "playing" | "paused" | "ended" | "error";

export interface TtsItem {
  text: string;
  cfi?: string;
  page?: number;
  id?: string;
}

export interface TtsOwnerCallbacks {
  onSegment?: (item: TtsItem, index: number) => void | Promise<void>;
  onClearHighlight?: () => void;
  onNeedNextSection?: () => void;
  hasNextSection?: () => boolean;
}

export interface TtsStartOptions {
  ownerId: string;
  items: TtsItem[];
  index?: number;
  rate?: number;
  paused?: boolean;
  profile?: TtsProfile;
  progressKey?: string;
  fingerprint?: string;
  selectionOnly?: boolean;
  callbacks?: TtsOwnerCallbacks;
}

interface SavedPreviewSession {
  ownerId: string;
  items: TtsItem[];
  index: number;
  rate: number;
  profile: TtsProfile;
  wasRunning: boolean;
  progressKey?: string;
  fingerprint?: string;
  selectionOnly?: boolean;
  callbacks?: TtsOwnerCallbacks;
}

const MAX_AUDIO_CACHE = 120;
const PREVIEW_OWNER_ID = "__tts_preview__";

function initialRate(): number {
  const fromSip = Number(sipSettings().readRate);
  if (Number.isFinite(fromSip) && fromSip >= 0.5 && fromSip <= 2.5) return fromSip;
  const fromSub = Number((unifiedSettings()?.subcast as Record<string, unknown> | undefined)?.ttsRate);
  if (Number.isFinite(fromSub) && fromSub >= 0.5 && fromSub <= 2.5) return fromSub;
  return 1.0;
}

export class SipTtsController {
  readonly ownerId = signal<string | null>(null);
  readonly state = signal<TtsPlaybackState>("idle");
  readonly items = signal<TtsItem[]>([]);
  readonly index = signal(0);
  readonly rate = signal(1.0);
  readonly error = signal<string | null>(null);
  readonly follow = signal(true);
  readonly awayFromReader = signal(false);
  readonly profile = signal<TtsProfile>(resolveActiveTtsProfile());
  readonly previewingVoice = signal<string | null>(null);

  private player: AudioPlayer | null = null;
  private generation = 0;
  private cache = new Map<string, string>();
  private pending = new Map<string, Promise<string>>();
  private callbacks: TtsOwnerCallbacks | undefined;
  private progressKey: string | undefined;
  private fingerprint: string | undefined;
  private selectionOnly = false;
  private deferred = false;
  private savedForPreview: SavedPreviewSession | null = null;

  constructor() {
    this.rate.set(initialRate());
  }

  private cacheKey(profile: TtsProfile, text: string): string {
    return JSON.stringify([
      profile.engine,
      profile.voice,
      profile.model || "",
      profile.resource || "",
      profile.baseUrl || "",
      text,
    ]);
  }

  private setCache(key: string, fileUrl: string): void {
    if (this.cache.has(key)) this.cache.delete(key);
    this.cache.set(key, fileUrl);
    if (this.cache.size > MAX_AUDIO_CACHE) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
  }

  private releasePlayer(): void {
    const old = this.player;
    this.player = null;
    if (old) {
      try {
        old.pause();
        old.dispose();
      } catch {
        // ignore dispose errors
      }
    }
  }

  private async synthesizeOne(profile: TtsProfile, text: string): Promise<string> {
    const key = this.cacheKey(profile, text);
    const cached = this.cache.get(key);
    if (cached) return cached;
    const inflight = this.pending.get(key);
    if (inflight) return inflight;

    const system = profile.engine === "macos" || profile.engine === "system";
    const isLocalMac = system && SYSTEM_ENGINE === "macos";
    const resolvedVoice =
      profile.voice || (isLocalMac ? (/[\u3400-\u9fff]/.test(text) ? "Tingting" : "Samantha") : "");

    const promise = sipApi
      .synthesizeBookTts({
        text,
        engine: system ? SYSTEM_ENGINE : profile.engine,
        voice: resolvedVoice,
        // Always synthesize at 1.0x so live AudioPlayer.rate changes are instant and share cache
        rate: 1.0,
        protocol: profile.protocol,
        model: profile.model,
        baseUrl: profile.baseUrl,
        resource: profile.resource,
      })
      .catch((err) => {
        if (!isLocalMac) throw err;
        return sipApi.synthesizeBookTts({ engine: "macos", text, rate: 1.0 });
      })
      .then((res) => {
        const rawPath = res.filePath || res.path;
        if (!rawPath) throw new Error("没有生成音频");
        const url = speechUrl(rawPath);
        this.setCache(key, url);
        return url;
      })
      .finally(() => {
        if (this.pending.get(key) === promise) this.pending.delete(key);
      });

    this.pending.set(key, promise);
    return promise;
  }

  /**
   * Ensures a TTS segment is synthesized and cached on disk without affecting active playback.
   * Returns the raw local filesystem path (without `file://`).
   */
  async ensureSegmentFile(profile: TtsProfile, text: string): Promise<string> {
    const url = await this.synthesizeOne(profile, text);
    return url.startsWith("file://") ? url.slice("file://".length) : url;
  }

  private recordProgress(idx: number, ended = false, immediate = false): void {
    if (this.ownerId() === PREVIEW_OWNER_ID) return;
    if (!this.progressKey || !this.fingerprint || this.selectionOnly) return;
    rememberTtsProgress(this.progressKey, this.fingerprint, idx, ended, immediate);
  }

  private recordRecentVoice(prof: TtsProfile): void {
    if (this.ownerId() === PREVIEW_OWNER_ID) return;
    const { list, changed } = prependRecentChoice(getRecentTtsChoices(), prof);
    if (changed) {
      void persistRecentTtsChoices(list).catch(() => {
        // non-fatal
      });
    }
  }

  isOwner(id: string): boolean {
    return this.ownerId() === id;
  }

  start(opts: TtsStartOptions): void {
    if (opts.ownerId !== PREVIEW_OWNER_ID) {
      this.savedForPreview = null;
      this.previewingVoice.set(null);
    }
    this.generation++;
    this.releasePlayer();
    if (this.ownerId() && this.ownerId() !== opts.ownerId) {
      this.callbacks?.onClearHighlight?.();
    }

    const prof = opts.profile ?? resolveActiveTtsProfile();
    const clampedIdx = Math.max(0, Math.min(opts.index ?? 0, Math.max(0, opts.items.length - 1)));
    const nextRate =
      typeof opts.rate === "number" && opts.rate >= 0.5 && opts.rate <= 2.5
        ? opts.rate
        : initialRate();

    this.ownerId.set(opts.ownerId);
    this.items.set(opts.items);
    this.index.set(clampedIdx);
    this.rate.set(nextRate);
    this.profile.set(prof);
    this.error.set(null);
    this.follow.set(true);
    this.awayFromReader.set(false);
    this.callbacks = opts.callbacks;
    this.progressKey = opts.progressKey;
    this.fingerprint = opts.fingerprint;
    this.selectionOnly = Boolean(opts.selectionOnly);
    this.deferred = Boolean(opts.paused);

    if (opts.items.length === 0) {
      this.state.set("idle");
      return;
    }

    if (opts.paused) {
      this.state.set("paused");
      const currentItem = opts.items[clampedIdx];
      if (currentItem) {
        void this.callbacks?.onSegment?.(currentItem, clampedIdx);
      }
      return;
    }

    void this.playCurrent(this.generation);
  }

  private async playCurrent(gen: number): Promise<void> {
    if (gen !== this.generation) return;
    this.releasePlayer();
    this.error.set(null);
    this.deferred = false;

    const list = this.items();
    const idx = this.index();
    const item = list[idx];
    if (!item) {
      if (this.callbacks?.hasNextSection?.() && this.follow()) {
        this.state.set("loading");
        this.callbacks.onNeedNextSection?.();
        return;
      }
      this.callbacks?.onClearHighlight?.();
      this.recordProgress(0, true, true);
      this.state.set("ended");
      if (this.ownerId() === PREVIEW_OWNER_ID) {
        this.stopPreview();
      }
      return;
    }

    this.state.set("loading");
    this.recordProgress(idx, false, false);
    const prof = this.profile();

    try {
      const url = await this.synthesizeOne(prof, item.text);
      if (gen !== this.generation) return;

      // Pre-warm next sentence on local models at faster playback rates
      if (prof.engine === "local" && this.rate() > 1 && list[idx + 1]) {
        await this.synthesizeOne(prof, list[idx + 1].text).catch(() => {});
        if (gen !== this.generation) return;
      }

      await this.callbacks?.onSegment?.(item, idx);
      if (gen !== this.generation) return;

      const audio = new AudioPlayer(url, { rate: this.rate() });
      this.player = audio;
      audio.on("end", () => {
        if (gen !== this.generation) return;
        this.index.set(idx + 1);
        void this.playCurrent(gen);
      });
      audio.on("error", (err) => {
        if (gen !== this.generation) return;
        this.releasePlayer();
        this.state.set("error");
        this.error.set(err?.message || "音频播放失败");
      });

      if (this.state() === "paused") return;
      await audio.play();
      if (gen !== this.generation) {
        audio.dispose();
        return;
      }
      if (this.state() === "paused") {
        audio.pause();
        return;
      }

      this.state.set("playing");
      this.recordRecentVoice(prof);

      // Adaptive speculative prefetch: 3 ahead for local models, 1 ahead for cloud/edge/macos
      if (this.ownerId() !== PREVIEW_OWNER_ID) {
        const ahead = prof.engine === "local" ? 3 : 1;
        for (let offset = 1; offset <= ahead && list[idx + offset]; offset++) {
          void this.synthesizeOne(prof, list[idx + offset].text).catch(() => {});
        }
      }
    } catch (e) {
      if (gen !== this.generation) return;
      this.releasePlayer();
      this.state.set("error");
      this.error.set(String(e instanceof Error ? e.message : e));
    }
  }

  /**
   * Seeks to a sentence index. Preserves paused state unless forcePlay is true.
   */
  seek(targetIndex: number, opts?: { forcePlay?: boolean }): void {
    const list = this.items();
    if (!list.length || !Number.isFinite(targetIndex)) return;
    const clamped = Math.max(0, Math.min(list.length - 1, Math.trunc(targetIndex)));
    const keepPaused = !opts?.forcePlay && this.state() === "paused";

    this.generation++;
    this.releasePlayer();
    this.index.set(clamped);
    this.error.set(null);

    if (keepPaused) {
      this.deferred = true;
      this.state.set("paused");
      this.recordProgress(clamped, false, false);
      const item = list[clamped];
      if (item) void this.callbacks?.onSegment?.(item, clamped);
    } else {
      this.deferred = false;
      void this.playCurrent(this.generation);
    }
  }

  skip(delta: number): void {
    this.seek(this.index() + delta);
  }

  playIndex(targetIndex: number): void {
    this.seek(targetIndex, { forcePlay: true });
  }

  pause(): void {
    const s = this.state();
    if (s !== "playing" && s !== "loading") return;
    this.state.set("paused");
    this.player?.pause();
    if (s === "loading") {
      this.deferred = true;
    }
  }

  toggle(): void {
    const s = this.state();
    if (s === "ended") {
      this.playIndex(0);
      return;
    }
    if (s === "error") {
      this.playIndex(this.index());
      return;
    }
    if (s === "playing" || s === "loading") {
      this.pause();
      return;
    }
    if (s === "paused") {
      if (this.deferred || !this.player) {
        this.deferred = false;
        void this.playCurrent(this.generation);
        return;
      }
      const gen = this.generation;
      this.state.set("playing");
      void this.player.play().catch((err) => {
        if (gen !== this.generation) return;
        this.state.set("error");
        this.error.set(String(err?.message || err));
      });
    }
  }

  setRate(next: number): void {
    const clamped = Math.max(0.5, Math.min(2.5, Number(next) || 1.0));
    this.rate.set(clamped);
    if (this.player) {
      this.player.rate = clamped;
    }
  }

  /**
   * Applies a newly selected voice/engine/model to the active session.
   * If currently auditioning a preview, restores the suspended session with the new profile
   * and resumes playback if it was running before preview.
   * Otherwise preserves paused state if currently paused.
   */
  applyProfile(nextProfile: TtsProfile): void {
    this.profile.set(nextProfile);
    if (this.ownerId() === PREVIEW_OWNER_ID) {
      this.previewingVoice.set(null);
      const saved = this.savedForPreview;
      this.savedForPreview = null;
      if (saved) {
        this.start({
          ...saved,
          profile: nextProfile,
          paused: !saved.wasRunning,
        });
      } else {
        this.stop(PREVIEW_OWNER_ID);
      }
      return;
    }
    if (this.savedForPreview) {
      this.savedForPreview.profile = nextProfile;
    }
    if (!this.ownerId()) return;
    const wasPaused = this.state() === "paused";
    const idx = this.index();
    this.generation++;
    this.releasePlayer();
    this.error.set(null);
    if (wasPaused) {
      this.deferred = true;
      this.state.set("paused");
    } else if (this.state() === "playing" || this.state() === "loading" || this.state() === "error") {
      void this.playCurrent(this.generation);
    } else {
      this.index.set(idx);
    }
  }

  setFollow(next: boolean): void {
    this.follow.set(next);
    if (next) {
      this.awayFromReader.set(false);
      const item = this.items()[this.index()];
      if (item) void this.callbacks?.onSegment?.(item, this.index());
    }
  }

  markManualScroll(): void {
    if (this.follow()) {
      this.follow.set(false);
      this.awayFromReader.set(true);
    }
  }

  /**
   * Lossless voice audition: suspends current reading session (if any), plays sample,
   * and restores the previous session in paused state when finished or stopped.
   */
  startPreview(profile: TtsProfile, sampleText = "细品慢读，不离开书页，留下一条真正有用的笔记。"): void {
    const previewKey = `${profile.engine}:${profile.voice}`;
    if (this.ownerId() === PREVIEW_OWNER_ID && this.previewingVoice() === previewKey && this.state() !== "ended") {
      this.stopPreview();
      return;
    }

    const curOwner = this.ownerId();
    if (curOwner && curOwner !== PREVIEW_OWNER_ID && !this.savedForPreview && this.items().length > 0) {
      const curState = this.state();
      this.savedForPreview = {
        ownerId: curOwner,
        items: this.items(),
        index: this.index(),
        rate: this.rate(),
        profile: this.profile(),
        wasRunning: curState === "playing" || curState === "loading",
        progressKey: this.progressKey,
        fingerprint: this.fingerprint,
        selectionOnly: this.selectionOnly,
        callbacks: this.callbacks,
      };
    }

    this.previewingVoice.set(previewKey);
    this.start({
      ownerId: PREVIEW_OWNER_ID,
      items: [{ text: sampleText }],
      index: 0,
      rate: 1.0,
      profile,
    });
  }

  stopPreview(): void {
    this.previewingVoice.set(null);
    if (this.ownerId() !== PREVIEW_OWNER_ID) return;
    const saved = this.savedForPreview;
    this.savedForPreview = null;
    if (saved) {
      this.start({
        ...saved,
        paused: true,
      });
    } else {
      this.stop(PREVIEW_OWNER_ID);
    }
  }

  stop(expectedOwnerId?: string): void {
    if (expectedOwnerId && this.ownerId() !== expectedOwnerId) {
      if (this.savedForPreview?.ownerId === expectedOwnerId) {
        this.savedForPreview = null;
      }
      return;
    }
    this.generation++;
    this.releasePlayer();
    this.callbacks?.onClearHighlight?.();
    this.recordProgress(this.index(), this.state() === "ended", true);
    this.callbacks = undefined;
    this.progressKey = undefined;
    this.fingerprint = undefined;
    this.selectionOnly = false;
    this.deferred = false;
    this.savedForPreview = null;
    this.previewingVoice.set(null);
    this.ownerId.set(null);
    this.items.set([]);
    this.index.set(0);
    this.error.set(null);
    this.awayFromReader.set(false);
    this.state.set("idle");
  }
}

export const sipTts = new SipTtsController();
