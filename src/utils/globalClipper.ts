/**
 * [INPUT]: depends on Clipboard, Notifications, signal from "nsh", GlobalShortcut from "nsh/desktop", sipApi from "../api/client", classifyClipboardUrl from "./format", and appStore helpers (notify, saveHighlight, subscribeSmart, refreshObsidianSources)
 * [OUTPUT]: exports DEFAULT_GLOBAL_CLIP_SHORTCUT, globalClipRegistered, globalClipError, globalClipBusy, formatShortcutLabel, syncGlobalClipShortcut, unregisterGlobalClipShortcut, and triggerGlobalClipboardClip
 * [POS]: Jot-style global hotkey clipboard clipper letting users capture any copied URL (web/WeChat/social/media) or plain-text snippet into Sip silently without stealing window focus
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Clipboard, Notifications, signal } from "nsh";
import { GlobalShortcut } from "nsh/desktop";
import { sipApi } from "../api/client";
import { trackClientActivity } from "../store/activity";
import { classifyClipboardUrl } from "./format";

export const DEFAULT_GLOBAL_CLIP_SHORTCUT = "alt+shift+s";

export const GLOBAL_CLIP_SHORTCUT_PRESETS: Array<{ value: string; label: string }> = [
  { value: "alt+shift+s", label: "⌥⇧S (推荐)" },
  { value: "mod+shift+s", label: "⌘⇧S" },
  { value: "alt+shift+c", label: "⌥⇧C" },
  { value: "mod+shift+d", label: "⌘⇧D" },
];

export const globalClipRegistered = signal<string | null>(null);
export const globalClipError = signal<string | null>(null);
export const globalClipBusy = signal(false);

let lastClipText = "";
let lastClipAt = 0;

export interface GlobalClipHandlers {
  notify: (msg: string, tone?: "info" | "error") => void;
  saveSnippet: (text: string) => Promise<void>;
  subscribeMediaUrl: (url: string) => Promise<void>;
  onClippedFolderReady?: () => Promise<void>;
}

let activeHandlers: GlobalClipHandlers | null = null;

export function formatShortcutLabel(shortcut: string): string {
  return shortcut
    .split("+")
    .map((part) => {
      const p = part.trim().toLowerCase();
      if (p === "mod" || p === "cmd" || p === "meta") return "⌘";
      if (p === "alt" || p === "option") return "⌥";
      if (p === "shift") return "⇧";
      if (p === "ctrl" || p === "control") return "⌃";
      return p.toUpperCase();
    })
    .join("");
}

async function sendSilentSystemNotice(title: string, body: string) {
  try {
    const perm = await Notifications.permission();
    if (perm === "granted") {
      await Notifications.show({ id: `sip-clip-${Date.now()}`, title, body });
    }
  } catch {
    // Ignore when system notifications are unavailable
  }
}

export async function triggerGlobalClipboardClip(handlers?: GlobalClipHandlers): Promise<boolean> {
  const h = handlers ?? activeHandlers;
  if (!h || globalClipBusy()) return false;

  let raw = "";
  try {
    raw = (await Clipboard.readText()).trim();
  } catch {
    h.notify("无法读取系统剪贴板", "error");
    return false;
  }

  if (!raw) {
    h.notify("剪贴板为空，先复制任意链接或段落再按快捷键", "info");
    return false;
  }

  const now = Date.now();
  if (raw === lastClipText && now - lastClipAt < 2500) {
    return false;
  }
  lastClipText = raw;
  lastClipAt = now;

  globalClipBusy.set(true);
  const hit = classifyClipboardUrl(raw);
  const isBareUrl = /^https?:\/\/\S+$/i.test(raw);
  const targetUrl = hit?.url ?? (isBareUrl ? raw : null);

  if (hit?.kind === "media" && targetUrl) {
    try {
      await trackClientActivity(
        {
          id: `clip-media-${Date.now()}`,
          kind: "sync",
          title: "快捷收藏音视频",
          runningMessage: targetUrl,
          doneMessage: "已收入音视频列表",
        },
        async () => {
          await h.subscribeMediaUrl(targetUrl);
        }
      );
      h.notify("已后台收入音视频到 Sip");
      await sendSilentSystemNotice("已收入 Sip · 音视频", targetUrl);
      return true;
    } catch (e) {
      const msg = String(e).replace(/^Error:\s*/i, "");
      h.notify(`音视频收入失败：${msg}`, "error");
      return false;
    } finally {
      globalClipBusy.set(false);
    }
  }

  if (targetUrl) {
    try {
      const res = await trackClientActivity(
        {
          id: `clip-web-${Date.now()}`,
          kind: "sync",
          title: "快捷抓取网页全文",
          runningMessage: targetUrl,
          doneMessage: "已收入本地剪藏",
        },
        async () => sipApi.clipUrlToFolder(targetUrl)
      );
      const title = res?.title?.trim() || targetUrl;
      h.notify(`已收入「${title}」，抽空在剪藏细品`);
      await sendSilentSystemNotice("已收入 Sip 剪藏", title);
      if (h.onClippedFolderReady) {
        void h.onClippedFolderReady();
      }
      return true;
    } catch (e) {
      const msg = String(e).replace(/^Error:\s*/i, "");
      h.notify(`抓取失败：${msg}`, "error");
      await sendSilentSystemNotice("Sip 抓取受限", msg || targetUrl);
      return false;
    } finally {
      globalClipBusy.set(false);
    }
  }

  // Plain text snippet → save directly as a quick highlight/thought
  if (raw.length >= 4) {
    try {
      await h.saveSnippet(raw);
      const preview = raw.length > 36 ? `${raw.slice(0, 36)}…` : raw;
      h.notify("已收入随手闪念到金句本");
      await sendSilentSystemNotice("已收入 Sip 金句本", preview);
      return true;
    } catch (e) {
      h.notify(`保存闪念失败：${String(e)}`, "error");
      return false;
    } finally {
      globalClipBusy.set(false);
    }
  }

  globalClipBusy.set(false);
  return false;
}

export async function syncGlobalClipShortcut(
  enabled: boolean,
  shortcut: string,
  handlers: GlobalClipHandlers
): Promise<boolean> {
  activeHandlers = handlers;
  const normalized = (shortcut || DEFAULT_GLOBAL_CLIP_SHORTCUT).trim().toLowerCase();
  const prev = globalClipRegistered();

  if (!enabled) {
    if (prev) {
      try {
        GlobalShortcut.unregister(prev);
      } catch {
        // ignore
      }
      globalClipRegistered.set(null);
    }
    globalClipError.set(null);
    return true;
  }

  if (prev && prev !== normalized) {
    try {
      GlobalShortcut.unregister(prev);
    } catch {
      // ignore
    }
    globalClipRegistered.set(null);
  }

  if (globalClipRegistered() === normalized) {
    globalClipError.set(null);
    return true;
  }

  try {
    const ok = await GlobalShortcut.register(normalized, () => {
      void triggerGlobalClipboardClip();
    });
    if (ok) {
      globalClipRegistered.set(normalized);
      globalClipError.set(null);
      return true;
    }
    globalClipRegistered.set(null);
    globalClipError.set(`快捷键 ${formatShortcutLabel(normalized)} 可能已被其他应用占用，请在设置中更换`);
    return false;
  } catch (e) {
    globalClipRegistered.set(null);
    globalClipError.set(`注册全局快捷键失败：${String(e)}`);
    return false;
  }
}

export function unregisterGlobalClipShortcut() {
  const prev = globalClipRegistered();
  if (prev) {
    try {
      GlobalShortcut.unregister(prev);
    } catch {
      // ignore
    }
    globalClipRegistered.set(null);
  }
}
