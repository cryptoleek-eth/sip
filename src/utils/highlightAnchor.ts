/**
 * [INPUT]: depends on HighlightItem.id / quoteOrig / anchorJson / positionOrder (structural typing, zero DOM or NSH runtime dependencies)
 * [OUTPUT]: exports CONTEXT_LENGTH, FUZZY_THRESHOLD, normalizeText, foldTypography, contentVersionDigest, snapToWords, createHighlightAnchor, parseHighlightAnchor, anchorHighlight, bigramDice
 * [POS]: Pure W3C Web Annotation selector builder and 4-level progressive re-anchoring engine (position -> quote -> loose -> fuzzy -> orphaned) shared by ArticleReader, selection store, and tests
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */

export const CONTEXT_LENGTH = 32;
export const FUZZY_THRESHOLD = 0.75;

export interface HighlightAnchorQuote {
  exact: string;
  prefix?: string;
  suffix?: string;
}

export interface HighlightAnchorPosition {
  start: number;
  end: number;
}

export interface ParsedHighlightAnchor {
  quote?: HighlightAnchorQuote;
  position?: HighlightAnchorPosition;
  contentVersion?: string;
  legacyStart?: number;
  raw: Record<string, unknown>;
}

export type AnchorMethod = "position" | "quote" | "loose" | "fuzzy";

export type AnchorResult =
  | { start: number; end: number; method: AnchorMethod; orphaned?: false }
  | { orphaned: true };

export interface AnchorableHighlight {
  id: string;
  quoteOrig: string;
  anchorJson?: string | null;
  positionOrder?: number | null;
}

const TYPOGRAPHIC_VARIANTS = /[‘’‚‛′`´“”„‟″‐‑‒–—―−]/g;
const PLAIN_FORMS: Record<string, string> = {
  "“": '"',
  "”": '"',
  "„": '"',
  "‟": '"',
  "″": '"',
  "‐": "-",
  "‑": "-",
  "‒": "-",
  "–": "-",
  "—": "-",
  "―": "-",
  "−": "-",
};

const LATIN_WORD_CHAR = /[A-Za-z0-9\u00C0-\u024F\u0300-\u036F'’-]/;
const LOOSE_CHAR = /[\p{L}\p{N}]/u;
const CJK_CHAR = /[\u3400-\u9FFF\uF900-\uFAFF\u3040-\u30FF\uAC00-\uD7AF]/;
const CLOSING_PUNCT = /[.,;:!?。，；：！？、]/;
const OPENING_BRACKET = /["'“‘(\[（【《「『]/;
const CLOSING_BRACKET = /["'”’)\]）】》」』]/;

export function normalizeText(text: string): string {
  return (text || "").replace(/\s+/g, " ").trim();
}

/**
 * 1:1 typographic folding so character offsets stay identical between original and folded text.
 */
export function foldTypography(text: string): string {
  return (text || "").replace(TYPOGRAPHIC_VARIANTS, (ch) => PLAIN_FORMS[ch] ?? "'");
}

/**
 * Synchronous deterministic 64-bit (dual 32-bit FNV-1a) hex digest for normalized article text.
 * Uses pure 32-bit `Math.imul` so 500-paragraph documents hash in < 0.2ms without BigInt overhead.
 */
export function contentVersionDigest(normalizedText: string): string {
  let h1 = 0x811c9dc5 | 0;
  let h2 = 0x9e3779b9 | 0;
  const len = normalizedText.length;
  for (let i = 0; i < len; i++) {
    const c = normalizedText.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b);
  }
  return `v1:${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

function isLatinWordChar(ch: string | undefined): boolean {
  return !!ch && LATIN_WORD_CHAR.test(ch) && !CJK_CHAR.test(ch);
}

/**
 * Widens partial Latin word selections without greedily expanding across CJK characters.
 * Also includes trailing sentence punctuation and balanced closing quotes/brackets.
 */
export function snapToWords(
  text: string,
  rawStart: number,
  rawEnd: number
): { start: number; end: number } {
  const len = text.length;
  let start = Math.max(0, Math.min(len, rawStart));
  let end = Math.max(start, Math.min(len, rawEnd));
  if (start === end) return { start, end };

  // Expand Latin words only (never greedily expand across CJK characters)
  while (start > 0 && isLatinWordChar(text[start]) && isLatinWordChar(text[start - 1])) {
    start--;
  }
  while (end < len && isLatinWordChar(text[end - 1]) && isLatinWordChar(text[end])) {
    end++;
  }

  // Include immediate trailing sentence punctuation
  if (end < len && CLOSING_PUNCT.test(text[end])) {
    end++;
  }

  // If selection starts with an opening quote/bracket and ends right before a closing one, include it
  if (
    end < len &&
    OPENING_BRACKET.test(text[start]) &&
    CLOSING_BRACKET.test(text[end])
  ) {
    end++;
  } else if (
    start > 0 &&
    end < len &&
    OPENING_BRACKET.test(text[start - 1]) &&
    CLOSING_BRACKET.test(text[end])
  ) {
    start--;
    end++;
  }

  return { start, end };
}

function findAllOccurrences(haystack: string, needle: string): number[] {
  if (!needle) return [];
  const hits: number[] = [];
  let from = 0;
  while (from <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, from);
    if (idx === -1) break;
    hits.push(idx);
    from = idx + 1;
  }
  return hits;
}

function longestCommonSuffixLen(a: string, b: string): number {
  let n = 0;
  const max = Math.min(a.length, b.length);
  while (n < max && a[a.length - 1 - n] === b[b.length - 1 - n]) n++;
  return n;
}

function longestCommonPrefixLen(a: string, b: string): number {
  let n = 0;
  const max = Math.min(a.length, b.length);
  while (n < max && a[n] === b[n]) n++;
  return n;
}

function buildLooseForm(text: string): { text: string; offsets: number[] } {
  let out = "";
  const offsets: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (LOOSE_CHAR.test(ch)) {
      const lower = ch.toLowerCase();
      for (let j = 0; j < lower.length; j++) {
        out += lower[j];
        offsets.push(i);
      }
    }
  }
  return { text: out, offsets };
}

function containsCjk(text: string): boolean {
  return CJK_CHAR.test(text);
}

/**
 * Computes character-bigram Dice similarity (works accurately for both Latin and CJK).
 */
export function bigramDice(a: string, b: string): number {
  if (a === b) return a.length > 0 ? 1 : 0;
  if (a.length < 2 || b.length < 2) {
    return a && b && a === b ? 1 : 0;
  }
  const counts = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i++) {
    const bg = a.slice(i, i + 2);
    counts.set(bg, (counts.get(bg) ?? 0) + 1);
  }
  let overlap = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const bg = b.slice(i, i + 2);
    const c = counts.get(bg) ?? 0;
    if (c > 0) {
      overlap++;
      counts.set(bg, c - 1);
    }
  }
  return (2 * overlap) / (a.length - 1 + (b.length - 1));
}

function pickBestOccurrence(
  foldedText: string,
  hits: number[],
  matchLen: number,
  foldedPrefix: string,
  foldedSuffix: string,
  hintStart: number
): number {
  if (hits.length === 1) return hits[0];
  let best = hits[0];
  let bestScore = -1;
  let bestDist = Infinity;
  for (const idx of hits) {
    const before = foldedText.slice(Math.max(0, idx - CONTEXT_LENGTH), idx);
    const after = foldedText.slice(idx + matchLen, idx + matchLen + CONTEXT_LENGTH);
    const score =
      (foldedPrefix ? longestCommonSuffixLen(before, foldedPrefix) : 0) +
      (foldedSuffix ? longestCommonPrefixLen(after, foldedSuffix) : 0);
    const dist = Number.isFinite(hintStart) ? Math.abs(idx - hintStart) : idx;
    if (score > bestScore || (score === bestScore && dist < bestDist)) {
      bestScore = score;
      bestDist = dist;
      best = idx;
    }
  }
  return best;
}

export function createHighlightAnchor(
  normalizedText: string,
  rawQuote: string,
  hintStart?: number,
  extra?: Record<string, unknown>
): { anchorJson: string; start: number; end: number } {
  const exact = normalizeText(rawQuote);
  const contentVersion = contentVersionDigest(normalizedText);
  const foldedText = foldTypography(normalizedText);
  const foldedExact = foldTypography(exact);

  let start = -1;
  let end = -1;

  if (exact && normalizedText) {
    const exactHits = findAllOccurrences(normalizedText, exact);
    if (exactHits.length > 0) {
      start =
        typeof hintStart === "number" && Number.isFinite(hintStart)
          ? exactHits.reduce((best, idx) =>
              Math.abs(idx - hintStart) < Math.abs(best - hintStart) ? idx : best
            )
          : exactHits[0];
      end = start + exact.length;
    } else {
      const foldedHits = findAllOccurrences(foldedText, foldedExact);
      if (foldedHits.length > 0) {
        start =
          typeof hintStart === "number" && Number.isFinite(hintStart)
            ? foldedHits.reduce((best, idx) =>
                Math.abs(idx - hintStart) < Math.abs(best - hintStart) ? idx : best
              )
            : foldedHits[0];
        end = start + foldedExact.length;
      } else {
        const looseHay = buildLooseForm(normalizedText);
        const looseNeedle = buildLooseForm(exact).text;
        const minLen = containsCjk(exact) ? 2 : 4;
        if (looseNeedle.length >= minLen) {
          const li = looseHay.text.indexOf(looseNeedle);
          if (li !== -1) {
            start = looseHay.offsets[li];
            end = looseHay.offsets[li + looseNeedle.length - 1] + 1;
          }
        }
      }
    }
  }

  const base: Record<string, unknown> = extra ? { ...extra } : {};
  if (start >= 0 && end >= start) {
    const storedExact = normalizedText.slice(start, end);
    const prefix = normalizedText.slice(Math.max(0, start - CONTEXT_LENGTH), start);
    const suffix = normalizedText.slice(end, Math.min(normalizedText.length, end + CONTEXT_LENGTH));
    base.quote = { exact: storedExact, prefix, suffix };
    base.position = { start, end };
    base.contentVersion = contentVersion;
    if (base.start === undefined) base.start = start;
    return { anchorJson: JSON.stringify(base), start, end };
  }

  base.quote = { exact };
  base.contentVersion = contentVersion;
  return { anchorJson: JSON.stringify(base), start: -1, end: -1 };
}

export function parseHighlightAnchor(anchorJson?: string | null): ParsedHighlightAnchor {
  if (!anchorJson || !anchorJson.trim()) return { raw: {} };
  try {
    const parsed = JSON.parse(anchorJson);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { raw: {} };
    }
    const raw = parsed as Record<string, unknown>;
    let quote: HighlightAnchorQuote | undefined;
    if (raw.quote && typeof raw.quote === "object") {
      const q = raw.quote as Record<string, unknown>;
      if (typeof q.exact === "string" && q.exact.trim()) {
        quote = {
          exact: q.exact,
          prefix: typeof q.prefix === "string" ? q.prefix : undefined,
          suffix: typeof q.suffix === "string" ? q.suffix : undefined,
        };
      }
    }
    let position: HighlightAnchorPosition | undefined;
    if (raw.position && typeof raw.position === "object") {
      const p = raw.position as Record<string, unknown>;
      if (
        typeof p.start === "number" &&
        typeof p.end === "number" &&
        Number.isFinite(p.start) &&
        Number.isFinite(p.end) &&
        p.start >= 0 &&
        p.end > p.start
      ) {
        position = { start: Math.floor(p.start), end: Math.floor(p.end) };
      }
    }
    const contentVersion =
      typeof raw.contentVersion === "string"
        ? raw.contentVersion
        : typeof raw.content_version === "string"
          ? raw.content_version
          : undefined;
    const legacyStart =
      typeof raw.start === "number" && Number.isFinite(raw.start) && raw.start >= 0
        ? Math.floor(raw.start)
        : undefined;
    return { quote, position, contentVersion, legacyStart, raw };
  } catch {
    return { raw: {} };
  }
}

function snapCandidateToBounds(text: string, start: number, end: number): { start: number; end: number } {
  let s = Math.max(0, Math.min(text.length, start));
  let e = Math.max(s, Math.min(text.length, end));
  while (s < e && /\s/.test(text[s])) s++;
  while (e > s && /\s/.test(text[e - 1])) e--;
  while (s > 0 && isLatinWordChar(text[s]) && isLatinWordChar(text[s - 1])) s--;
  while (e < text.length && isLatinWordChar(text[e - 1]) && isLatinWordChar(text[e])) e++;
  return { start: s, end: e };
}

function findFuzzyAnchor(
  normalizedText: string,
  foldedText: string,
  foldedExact: string,
  foldedPrefix: string,
  foldedSuffix: string,
  hintStart: number
): { start: number; end: number } | null {
  const targetLen = foldedExact.length;
  if (targetLen < 6) return null;

  const anchorPoints = new Set<number>();
  const addPoint = (pos: number) => {
    const clamped = Math.max(0, Math.min(normalizedText.length, Math.floor(pos)));
    anchorPoints.add(clamped);
  };

  // 1. From stored position hint
  if (Number.isFinite(hintStart) && hintStart >= 0 && hintStart < normalizedText.length) {
    addPoint(hintStart);
    const step = Math.max(8, Math.floor(targetLen * 0.25));
    for (let d = -targetLen; d <= targetLen; d += step) {
      addPoint(hintStart + d);
    }
  }

  // 2. From prefix / suffix matches
  if (foldedPrefix.length >= 6) {
    const tail = foldedPrefix.slice(-Math.min(18, foldedPrefix.length));
    for (const idx of findAllOccurrences(foldedText, tail).slice(0, 8)) {
      addPoint(idx + tail.length);
    }
  }
  if (foldedSuffix.length >= 6) {
    const head = foldedSuffix.slice(0, Math.min(18, foldedSuffix.length));
    for (const idx of findAllOccurrences(foldedText, head).slice(0, 8)) {
      addPoint(idx - targetLen);
    }
  }

  // 3. From quote opening / closing anchors (works for both CJK and Latin)
  const isCjk = containsCjk(foldedExact);
  const headSeed = isCjk
    ? foldedExact.slice(0, Math.min(4, targetLen))
    : foldedExact.split(/\s+/)[0]?.slice(0, 12) || "";
  if (headSeed.length >= (isCjk ? 2 : 3)) {
    for (const idx of findAllOccurrences(foldedText, headSeed).slice(0, 16)) {
      addPoint(idx);
    }
  }
  const tailSeed = isCjk
    ? foldedExact.slice(Math.max(0, targetLen - 4))
    : foldedExact.split(/\s+/).slice(-1)[0]?.slice(-12) || "";
  if (tailSeed.length >= (isCjk ? 2 : 3)) {
    for (const idx of findAllOccurrences(foldedText, tailSeed).slice(0, 16)) {
      addPoint(idx + tailSeed.length - targetLen);
    }
  }

  // 4. Coarse scan fallback if no seed produced points on modest articles
  if (anchorPoints.size === 0 && normalizedText.length <= 24000) {
    const stride = Math.max(4, Math.floor(targetLen / 3));
    for (let i = 0; i < normalizedText.length; i += stride) {
      addPoint(i);
    }
  }

  const foldedQueryLower = foldedExact.toLowerCase();
  const lenDeltas = [0, -Math.ceil(targetLen * 0.1), Math.ceil(targetLen * 0.1)];
  let bestScore = FUZZY_THRESHOLD - 1e-9;
  let bestSpan: { start: number; end: number } | null = null;

  for (const rawStart of anchorPoints) {
    for (const delta of lenDeltas) {
      const approxLen = Math.max(4, targetLen + delta);
      const roughEnd = Math.min(normalizedText.length, rawStart + approxLen);
      const snapped = snapCandidateToBounds(normalizedText, rawStart, roughEnd);
      if (snapped.end <= snapped.start) continue;
      const cand = foldedText.slice(snapped.start, snapped.end).toLowerCase();
      const score = bigramDice(foldedQueryLower, cand);
      if (score >= FUZZY_THRESHOLD && score > bestScore) {
        bestScore = score;
        bestSpan = snapped;
      }
    }
  }

  // Refine best candidate locally by ±8 chars to tighten edges
  if (bestSpan) {
    let refined = bestSpan;
    let refinedScore = bigramDice(
      foldedQueryLower,
      foldedText.slice(refined.start, refined.end).toLowerCase()
    );
    const minS = Math.max(0, bestSpan.start - 8);
    const maxS = Math.min(bestSpan.end - 2, bestSpan.start + 8);
    const minE = Math.max(bestSpan.start + 2, bestSpan.end - 8);
    const maxE = Math.min(normalizedText.length, bestSpan.end + 8);
    for (let s = minS; s <= maxS; s++) {
      for (let e = minE; e <= maxE; e++) {
        if (e <= s) continue;
        const sc = bigramDice(foldedQueryLower, foldedText.slice(s, e).toLowerCase());
        if (sc > refinedScore) {
          refinedScore = sc;
          refined = { start: s, end: e };
        }
      }
    }
    return refined;
  }

  return null;
}

/**
 * 4-level progressive highlight anchoring:
 *   1. position (exact offset when contentVersion matches)
 *   2. quote (typography-folded exact search disambiguated by prefix/suffix & hint)
 *   3. loose (letters+digits lowercased across punctuation/spacing changes)
 *   4. fuzzy (bigram Dice similarity >= 0.75 over candidate windows)
 *   5. orphaned (never silently lost)
 */
export function anchorHighlight(
  normalizedText: string,
  contentVersion: string,
  highlight: AnchorableHighlight
): AnchorResult {
  const anchor = parseHighlightAnchor(highlight.anchorJson);
  const exact = normalizeText(anchor.quote?.exact || highlight.quoteOrig || "");
  if (!exact || !normalizedText) return { orphaned: true };

  const hintStart =
    anchor.position?.start ??
    anchor.legacyStart ??
    (typeof highlight.positionOrder === "number" && Number.isFinite(highlight.positionOrder)
      ? highlight.positionOrder
      : NaN);

  // Level 1: Direct position hit when contentVersion matches
  if (
    anchor.position &&
    anchor.contentVersion &&
    anchor.contentVersion === contentVersion
  ) {
    const { start, end } = anchor.position;
    if (start >= 0 && end <= normalizedText.length) {
      const slice = normalizedText.slice(start, end);
      if (slice === exact || foldTypography(slice) === foldTypography(exact)) {
        return { start, end, method: "position" };
      }
    }
  }

  const foldedText = foldTypography(normalizedText);
  const foldedExact = foldTypography(exact);
  const foldedPrefix = foldTypography(anchor.quote?.prefix || "");
  const foldedSuffix = foldTypography(anchor.quote?.suffix || "");

  // Level 2: Exact typography-folded quote search with context disambiguation
  const quoteHits = findAllOccurrences(foldedText, foldedExact);
  if (quoteHits.length > 0) {
    const start = pickBestOccurrence(
      foldedText,
      quoteHits,
      foldedExact.length,
      foldedPrefix,
      foldedSuffix,
      hintStart
    );
    return { start, end: start + foldedExact.length, method: "quote" };
  }

  // Level 3: Loose letters+digits match
  const looseNeedle = buildLooseForm(exact).text;
  const looseMin = containsCjk(exact) ? 2 : 4;
  if (looseNeedle.length >= looseMin) {
    const looseHay = buildLooseForm(normalizedText);
    const looseHits = findAllOccurrences(looseHay.text, looseNeedle);
    if (looseHits.length > 0) {
      let bestHit = looseHits[0];
      if (looseHits.length > 1) {
        const mappedStarts = looseHits.map((li) => looseHay.offsets[li]);
        const chosenStart = pickBestOccurrence(
          foldedText,
          mappedStarts,
          exact.length,
          foldedPrefix,
          foldedSuffix,
          hintStart
        );
        bestHit = looseHits[mappedStarts.indexOf(chosenStart)] ?? looseHits[0];
      }
      const start = looseHay.offsets[bestHit];
      const end = looseHay.offsets[bestHit + looseNeedle.length - 1] + 1;
      if (end > start) {
        return { start, end, method: "loose" };
      }
    }
  }

  // Level 4: Fuzzy bigram Dice similarity (>= 0.75)
  const fuzzy = findFuzzyAnchor(
    normalizedText,
    foldedText,
    foldedExact,
    foldedPrefix,
    foldedSuffix,
    hintStart
  );
  if (fuzzy) {
    return { start: fuzzy.start, end: fuzzy.end, method: "fuzzy" };
  }

  // Level 5: Orphaned — preserved in list, never silently discarded
  return { orphaned: true };
}
