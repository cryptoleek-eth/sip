/**
 * [INPUT]: depends on expect, test from "nsh/test"; depends on static JSON imports from ../locales/{zh-CN,en,zh-TW,ja}.json; depends on i18n helpers from ../src/utils/i18n and formatRelativeTime from ../src/utils/format
 * [OUTPUT]: verifies 4-locale JSON key & placeholder parity, BCP 47 OS locale resolution, reactive locale switching, and locale-aware relative time formatting
 * [POS]: Automated regression suite for Sip multi-language UI support
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "nsh/test";
import enDict from "../locales/en.json";
import jaDict from "../locales/ja.json";
import zhCNDict from "../locales/zh-CN.json";
import zhTWDict from "../locales/zh-TW.json";
import { formatRelativeTime } from "../src/utils/format";
import {
  applySipUiLanguage,
  matchBcp47ToSupported,
  normalizeSipUiLanguage,
  resolvedUiLocale,
  resolveSystemUiLocale,
  t,
} from "../src/utils/i18n";

function flattenKeys(obj: Record<string, unknown>, prefix = ""): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      Object.assign(out, flattenKeys(v as Record<string, unknown>, key));
    } else {
      out[key] = String(v ?? "");
    }
  }
  return out;
}

function extractPlaceholders(text: string): string[] {
  const found = text.match(/%\{[^}]+\}/g) ?? [];
  return [...new Set(found)].sort();
}

test("all 4 locale JSON files share identical keys and placeholder variables", () => {
  const loaded: Record<string, Record<string, string>> = {
    "zh-CN": flattenKeys(zhCNDict as unknown as Record<string, unknown>),
    en: flattenKeys(enDict as unknown as Record<string, unknown>),
    "zh-TW": flattenKeys(zhTWDict as unknown as Record<string, unknown>),
    ja: flattenKeys(jaDict as unknown as Record<string, unknown>),
  };
  const baseKeys = Object.keys(loaded["zh-CN"]).sort();
  expect(baseKeys.length).toBeGreaterThan(50);

  for (const loc of Object.keys(loaded)) {
    const keys = Object.keys(loaded[loc]).sort();
    expect(keys).toEqual(baseKeys);
    for (const k of baseKeys) {
      expect(loaded[loc][k].trim().length).toBeGreaterThan(0);
      expect(extractPlaceholders(loaded[loc][k])).toEqual(
        extractPlaceholders(loaded["zh-CN"][k]),
      );
    }
  }
});

test("maps macOS and Windows BCP 47 tags to supported Sip locales accurately", () => {
  expect(matchBcp47ToSupported("zh-Hans-CN")).toBe("zh-CN");
  expect(matchBcp47ToSupported("zh-CN")).toBe("zh-CN");
  expect(matchBcp47ToSupported("zh-SG")).toBe("zh-CN");
  expect(matchBcp47ToSupported("zh-Hant-TW")).toBe("zh-TW");
  expect(matchBcp47ToSupported("zh-Hant-HK")).toBe("zh-TW");
  expect(matchBcp47ToSupported("zh-MO")).toBe("zh-TW");
  expect(matchBcp47ToSupported("ja-JP")).toBe("ja");
  expect(matchBcp47ToSupported("en-US")).toBe("en");
  expect(matchBcp47ToSupported("en-GB")).toBe("en");
  expect(matchBcp47ToSupported("fr-FR")).toBeNull();

  expect(resolveSystemUiLocale(["fr-FR", "zh-Hans-CN"])).toBe("zh-CN");
  expect(resolveSystemUiLocale(["de-DE", "ja-JP"])).toBe("ja");
  expect(resolveSystemUiLocale(["es-ES"], "es-ES")).toBe("en");
  expect(normalizeSipUiLanguage("system")).toBe("system");
  expect(normalizeSipUiLanguage("zh-Hant-HK")).toBe("zh-TW");
  expect(normalizeSipUiLanguage("unknown")).toBe("system");
});

test("switches reactive UI strings and relative time immediately without restart", () => {
  applySipUiLanguage("zh-CN");
  expect(resolvedUiLocale()).toBe("zh-CN");
  expect(t("nav.discover")).toBe("探索发现");
  expect(t("settings.title")).toBe("设置");
  expect(formatRelativeTime(Date.now() - 10_000)).toBe("刚刚");

  applySipUiLanguage("en");
  expect(resolvedUiLocale()).toBe("en");
  expect(t("nav.discover")).toBe("Discover");
  expect(t("settings.title")).toBe("Settings");
  expect(formatRelativeTime(Date.now() - 10_000)).toBe("Just now");

  applySipUiLanguage("zh-TW");
  expect(resolvedUiLocale()).toBe("zh-TW");
  expect(t("nav.bookshelf")).toBe("電子書架");
  expect(t("settings.title")).toBe("設定");

  applySipUiLanguage("ja");
  expect(resolvedUiLocale()).toBe("ja");
  expect(t("nav.discover")).toBe("見つける");
  expect(t("settings.title")).toBe("設定");
  expect(formatRelativeTime(Date.now() - 10_000)).toBe("たった今");

  // Restore system default
  applySipUiLanguage("system");
});
