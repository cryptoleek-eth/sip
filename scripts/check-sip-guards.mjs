#!/usr/bin/env node
/**
 * [INPUT]: scans src/components/** and src/components/SettingsView.tsx on disk
 * [OUTPUT]: exits 0 when all Sip design & engineering invariants pass, or exits 1 with exact file:line violations
 * [POS]: Automated CI/pre-release guard script inspired by makecindy/cindy's engineering-guards & check-settings-search
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const COMPONENTS_DIR = path.join(ROOT, "src", "components");
const SETTINGS_VIEW_PATH = path.join(COMPONENTS_DIR, "SettingsView.tsx");

const errors = [];

function walkTsx(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkTsx(full));
    } else if (entry.isFile() && /\.(tsx|ts)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function rel(file) {
  return path.relative(ROOT, file);
}

// 1. Settings Search Index coverage: every NAV_ITEMS section must be indexed in SETTINGS_SEARCH_INDEX
{
  const src = fs.readFileSync(SETTINGS_VIEW_PATH, "utf8");
  const navBlock = src.match(/const NAV_ITEMS[\s\S]*?\n\];/)?.[0] ?? "";
  const searchBlock = src.match(/const SETTINGS_SEARCH_INDEX[\s\S]*?\n\];/)?.[0] ?? "";

  const navIds = [...navBlock.matchAll(/id:\s*"([a-z0-9_-]+)"/g)].map((m) => m[1]);
  const indexedSections = new Set(
    [...searchBlock.matchAll(/section:\s*"([a-z0-9_-]+)"/g)].map((m) => m[1]),
  );

  for (const id of navIds) {
    if (!indexedSections.has(id)) {
      errors.push(
        `[settings-search] ${rel(SETTINGS_VIEW_PATH)}: NAV_ITEMS section "${id}" is missing from SETTINGS_SEARCH_INDEX`,
      );
    }
  }
}

// 2. Scan src/components for design & UX regressions
for (const file of walkTsx(COMPONENTS_DIR)) {
  const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
  const r = rel(file);

  lines.forEach((line, idx) => {
    const lineNo = idx + 1;

    // Rule A: No AI cliché Sparkles icons
    const trimmed = line.trim();
    const isComment = trimmed.startsWith("*") || trimmed.startsWith("//") || trimmed.startsWith("{/*");
    if (/\b(?:Sparkles|WandSparkles)\b|✨/.test(line) && !isComment) {
      errors.push(`[no-sparkles] ${r}:${lineNo}: forbidden AI sparkles icon/emoji`);
    }

    // Rule B: No left vertical accent bars (border-l-2 / border-l-4 / borderLeftWidth: 2..6)
    if (/\bborder-l-[2348]\b|borderLeftWidth:\s*[2-9]/.test(line)) {
      errors.push(`[no-left-bar] ${r}:${lineNo}: forbidden left vertical accent bar`);
    }

    // Rule C: No raw browser alert/confirm/prompt
    if (/(?:^|[^.\w])(?:window\.)?(?:alert|confirm|prompt)\s*\(/.test(line) && !line.trim().startsWith("//")) {
      errors.push(`[no-native-dialog] ${r}:${lineNo}: use SipDialog/notify instead of native alert/confirm/prompt`);
    }

    // Rule D: No microscopic text (< 9px)
    if (/\btext-\[[1-8](?:\.\d+)?px\]/.test(line)) {
      errors.push(`[min-font-size] ${r}:${lineNo}: font size below 9px is unreadable texture`);
    }

    // Rule E: No mixing font-mono and tabular-nums in the same class string
    if (/class(?:Name)?="[^"]*\bfont-mono\b[^"]*\btabular-nums\b/.test(line) ||
        /class(?:Name)?="[^"]*\btabular-nums\b[^"]*\bfont-mono\b/.test(line)) {
      errors.push(`[mono-numeral] ${r}:${lineNo}: do not combine font-mono with tabular-nums`);
    }
  });
}

// 3. Rust SipSettings <-> TypeScript SipSettings field drift guard
{
  const rustPath = path.join(ROOT, "ext", "sip-native", "src", "rss_db.rs");
  const tsPath = path.join(ROOT, "src", "types.ts");
  const rustSrc = fs.readFileSync(rustPath, "utf8");
  const tsSrc = fs.readFileSync(tsPath, "utf8");

  const rustBlock = rustSrc.match(/pub struct SipSettings\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
  const tsBlock = tsSrc.match(/export interface SipSettings\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";

  const snakeToCamel = (s) => s.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
  const rustFields = new Set(
    [...rustBlock.matchAll(/^\s*pub\s+([a-z0-9_]+)\s*:/gm)].map((m) => snakeToCamel(m[1])),
  );
  const tsFields = new Set(
    [...tsBlock.matchAll(/^\s*([a-zA-Z0-9_]+)\??\s*:/gm)].map((m) => m[1]),
  );

  for (const field of tsFields) {
    if (!rustFields.has(field)) {
      errors.push(`[settings-drift] ${rel(tsPath)}: SipSettings.${field} is missing in Rust rss_db::SipSettings`);
    }
  }
  for (const field of rustFields) {
    if (!tsFields.has(field)) {
      errors.push(`[settings-drift] ${rel(rustPath)}: SipSettings.${field} is missing in TS src/types.ts SipSettings`);
    }
  }
}

if (errors.length > 0) {
  console.error(`Sip engineering guard failed with ${errors.length} violation(s):`);
  for (const err of errors) console.error(`  - ${err}`);
  process.exit(1);
}

console.log(`✓ Sip engineering guards passed (${walkTsx(COMPONENTS_DIR).length} component files + SettingsView search index + SipSettings Rust/TS parity verified)`);
