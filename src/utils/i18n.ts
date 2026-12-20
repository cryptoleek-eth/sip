/**
 * [INPUT]: depends on computed, locale, localeSettings, signal from "nsh"; depends on setLocale, t from "nsh/i18n"
 * [OUTPUT]: exports SipUiLanguage, ResolvedUiLocale, SIP_UI_LANGUAGE_OPTIONS, DEFAULT_SIP_UI_LANGUAGE, currentUiLanguage, resolvedUiLocale, normalizeSipUiLanguage, resolveSystemUiLocale, getUiLanguageAutonym, applySipUiLanguage, and re-exports typed t from "nsh/i18n"
 * [POS]: Single source of truth for reactive multi-language UI switching, OS locale resolution (handling macOS zh-Hans-CN / zh-Hant-HK subtags), and autonym metadata across Sip
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
import { computed, locale, localeSettings, signal } from "nsh";
import { setLocale, t } from "nsh/i18n";

export { t };

export type ResolvedUiLocale = "zh-CN" | "en" | "zh-TW" | "ja";
export type SipUiLanguage = "system" | ResolvedUiLocale;

export const DEFAULT_SIP_UI_LANGUAGE: SipUiLanguage = "system";

export interface UiLanguageOption {
  id: ResolvedUiLocale;
  /** Native language name (autonym) — intentionally never translated so users can always recover. */
  autonym: string;
  /** Compact script badge for settings cards & command palette. */
  badge: string;
  /** BCP 47 tag shown as subtle metadata. */
  tag: ResolvedUiLocale;
}

export const SIP_UI_LANGUAGE_OPTIONS: readonly UiLanguageOption[] = [
  { id: "zh-CN", autonym: "简体中文", badge: "简", tag: "zh-CN" },
  { id: "en", autonym: "English", badge: "EN", tag: "en" },
  { id: "zh-TW", autonym: "繁體中文", badge: "繁", tag: "zh-TW" },
  { id: "ja", autonym: "日本語", badge: "日", tag: "ja" },
];

const SUPPORTED_EXPLICIT: ReadonlySet<string> = new Set<ResolvedUiLocale>([
  "zh-CN",
  "en",
  "zh-TW",
  "ja",
]);

export function normalizeSipUiLanguage(raw?: string | null): SipUiLanguage {
  const trimmed = (raw ?? "").trim();
  if (!trimmed || trimmed === "system") return "system";
  if (SUPPORTED_EXPLICIT.has(trimmed)) return trimmed as ResolvedUiLocale;
  return matchBcp47ToSupported(trimmed) ?? "system";
}

/**
 * Maps an arbitrary OS BCP 47 tag (e.g. "zh-Hans-CN", "zh-Hant-HK", "ja-JP", "en-GB")
 * to one of Sip's bundled locale tags.
 */
export function matchBcp47ToSupported(tag: string): ResolvedUiLocale | null {
  const lower = tag.trim().replace(/_/g, "-").toLowerCase();
  if (!lower) return null;
  if (lower.startsWith("zh")) {
    if (
      lower.includes("hant") ||
      lower.includes("-tw") ||
      lower.includes("-hk") ||
      lower.includes("-mo")
    ) {
      return "zh-TW";
    }
    return "zh-CN";
  }
  if (lower.startsWith("ja")) return "ja";
  if (lower.startsWith("en")) return "en";
  return null;
}

/** Resolves the OS preferred languages list (or current locale) to a supported Sip locale. */
export function resolveSystemUiLocale(
  preferredLanguages?: readonly string[],
  fallbackLocale?: string,
): ResolvedUiLocale {
  const langs = preferredLanguages ?? localeSettings().languages ?? [];
  for (const tag of langs) {
    const hit = matchBcp47ToSupported(tag);
    if (hit) return hit;
  }
  const fb = matchBcp47ToSupported(fallbackLocale ?? locale());
  return fb ?? "en";
}

export function getUiLanguageAutonym(loc: ResolvedUiLocale): string {
  return SIP_UI_LANGUAGE_OPTIONS.find((o) => o.id === loc)?.autonym ?? loc;
}

export const currentUiLanguage = signal<SipUiLanguage>(DEFAULT_SIP_UI_LANGUAGE);

export const resolvedUiLocale = computed<ResolvedUiLocale>(() => {
  const pref = currentUiLanguage();
  if (pref !== "system") return pref;
  return resolveSystemUiLocale();
});

export function applySipUiLanguage(raw?: string | null): SipUiLanguage {
  const normalized = normalizeSipUiLanguage(raw);
  currentUiLanguage.set(normalized);
  const target: ResolvedUiLocale =
    normalized === "system" ? resolveSystemUiLocale() : normalized;
  setLocale(target);
  return normalized;
}
