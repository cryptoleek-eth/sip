/**
 * [INPUT]: depends on nsh (Clipboard, Scroll, Text, View, colorScheme, computed, signal), TextView/TextViewInline from "nsh/base", sipApi from "../api/client", saveHighlight/notify from "../store/appStore", Passage from "../store/selection", SentenceAnalysisResult from "../types", SipDialog/SipDialogFooter from "./SipDialog", SipButton from "./SipButton", SipSpinner from "./SipArt", and Icons
 * [OUTPUT]: exports isAnalyzableEnglishSentence, openSentenceAnalysis, closeSentenceAnalysis, sentenceAnalysisVisible, and SentenceAnalysisDialog
 * [POS]: Global complex-sentence syntax dissection modal (Trunk-Only toggle, Slash chunking, Clause/Role map, Obstacle/Restore cards, and one-click save to highlights) mounted in SipShell and invoked from SelectionBar
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Clipboard, colorScheme, computed, Scroll, signal, Text, View } from "nsh";
import { TextView, type TextViewInline } from "nsh/base";
import { sipApi } from "../api/client";
import { notify, saveHighlight } from "../store/appStore";
import type { Passage } from "../store/selection";
import type { SentenceAnalysisChunk, SentenceAnalysisResult } from "../types";
import { Bookmark, Copy, GitBranch, Ico, RefreshCw } from "./Icons";
import { SipSpinner } from "./SipArt";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";

const activePassage = signal<Passage | null>(null);
const result = signal<SentenceAnalysisResult | null>(null);
const loading = signal(false);
const errorMsg = signal("");
const savingNote = signal(false);
const trunkOnly = signal(false);
const showSlashes = signal(true);
let ticket = 0;

export const sentenceAnalysisVisible = () => !!activePassage();

/**
 * Returns true when the selected text is a multi-word English phrase/sentence suitable for syntax dissection.
 */
export function isAnalyzableEnglishSentence(raw: string): boolean {
  const text = (raw || "").trim();
  if (text.length < 18 || text.length > 1400) return false;
  const cjk = text.match(/[\u4E00-\u9FFF]/g)?.length ?? 0;
  const nonSpace = text.replace(/\s+/g, "").length;
  if (nonSpace === 0 || cjk / nonSpace >= 0.2) return false;
  const words = text.match(/[A-Za-z]+(?:['’-][A-Za-z]+)*/g) ?? [];
  return words.length >= 4;
}

export function closeSentenceAnalysis(): boolean {
  if (!activePassage()) return false;
  if (savingNote()) return true;
  ticket++;
  activePassage.set(null);
  result.set(null);
  loading.set(false);
  errorMsg.set("");
  return true;
}

async function runAnalysis(p: Passage, force = false) {
  const id = ++ticket;
  loading.set(true);
  errorMsg.set("");
  if (force) result.set(null);
  try {
    const sentence = p.quote.quoteOrig.trim();
    const res = await sipApi.analyzeSentence({
      sentence,
      context: p.sentence && p.sentence !== sentence ? p.sentence : undefined,
      title: p.quote.sourceTitle || undefined,
      force,
    });
    if (id !== ticket) return;
    result.set(res);
  } catch (err) {
    if (id !== ticket) return;
    errorMsg.set(err instanceof Error ? err.message : String(err));
  } finally {
    if (id === ticket) loading.set(false);
  }
}

export function openSentenceAnalysis(p: Passage) {
  activePassage.set(p);
  result.set(null);
  errorMsg.set("");
  trunkOnly.set(false);
  showSlashes.set(true);
  void runAnalysis(p, false);
}

function roleBadgeStyle(role: string, isDark: boolean): { bg: string; fg: string } {
  const r = role.trim();
  if (r.includes("主语")) {
    return isDark ? { bg: "#3B2814", fg: "#FDBA74" } : { bg: "#FFF3E0", fg: "#B45309" };
  }
  if (r.includes("谓语")) {
    return isDark ? { bg: "#3B1D24", fg: "#FDA4AF" } : { bg: "#FFE4E6", fg: "#BE123C" };
  }
  if (r.includes("宾语") || r.includes("表语") || r.includes("补语")) {
    return isDark ? { bg: "#17322A", fg: "#6EE7B7" } : { bg: "#DCFCE7", fg: "#047857" };
  }
  if (r.includes("从句") || r.includes("定语") || r.includes("状语")) {
    return isDark ? { bg: "#1E2B44", fg: "#93C5FD" } : { bg: "#DBEAFE", fg: "#1D4ED8" };
  }
  return isDark ? { bg: "#2E2B27", fg: "#D6D0C8" } : { bg: "#F1EEE9", fg: "#57534E" };
}

function buildAnnotatedInlines(
  chunks: SentenceAnalysisChunk[],
  opts: { trunkOnly: boolean; showSlashes: boolean; isDark: boolean }
): TextViewInline[] {
  const out: TextViewInline[] = [];
  const ink = opts.isDark ? "#F3EFEA" : "#292524";
  const dimmed = opts.isDark ? "#6B655E" : "#B8B2AA";
  const slashColor = opts.isDark ? "#D97706" : "#C2410C";
  const trunkBg = opts.isDark ? "#3F2B13" : "#FEF3C7";

  chunks.forEach((chunk, idx) => {
    const text = (chunk.text || "").trim();
    if (!text) return;
    if (idx > 0) {
      if (opts.showSlashes) {
        out.push({
          type: "textStyle",
          color: slashColor,
          content: [{ type: "text", text: "  /  " }],
        });
      } else {
        out.push({ type: "text", text: " " });
      }
    }
    const isTrunk = Boolean(chunk.isTrunk);
    if (opts.trunkOnly) {
      if (isTrunk) {
        out.push({
          type: "highlight",
          color: trunkBg,
          content: [{ type: "strong", content: [{ type: "textStyle", color: ink, content: [{ type: "text", text }] }] }],
        });
      } else {
        out.push({
          type: "textStyle",
          color: dimmed,
          content: [{ type: "text", text }],
        });
      }
    } else if (isTrunk) {
      out.push({
        type: "highlight",
        color: trunkBg,
        content: [{ type: "textStyle", color: ink, content: [{ type: "text", text }] }],
      });
    } else {
      out.push({
        type: "textStyle",
        color: ink,
        content: [{ type: "text", text }],
      });
    }
  });
  return out;
}

export function SentenceAnalysisDialog() {
  const isDark = computed(() => colorScheme() === "dark");

  const annotatedDoc = computed(() => {
    const data = result();
    if (!data || !data.chunks || data.chunks.length === 0) return null;
    const inlines = buildAnnotatedInlines(data.chunks, {
      trunkOnly: trunkOnly(),
      showSlashes: showSlashes(),
      isDark: isDark(),
    });
    if (inlines.length === 0) return null;
    return {
      blocks: [{ type: "paragraph" as const, content: inlines }],
    };
  });

  function formatPlainSummary(data: SentenceAnalysisResult): string {
    const lines: string[] = [];
    if (data.summary) lines.push(`结构要点：${data.summary}`);
    if (data.trunk) lines.push(`核心主干：${data.trunk}${data.trunkZh ? `（${data.trunkZh}）` : ""}`);
    if (data.obstacles && data.obstacles.length > 0) {
      lines.push("阅读难点：");
      for (const o of data.obstacles) {
        lines.push(`- [${o.kind}] ${o.span}：${o.explanation}${o.restore ? `（还原：${o.restore}）` : ""}`);
      }
    }
    return lines.join("\n");
  }

  async function saveAsHighlight() {
    const p = activePassage();
    const data = result();
    if (!p || !data || savingNote()) return;
    savingNote.set(true);
    try {
      const note = formatPlainSummary(data);
      await saveHighlight(
        {
          ...p.quote,
          quoteZh: data.translation || p.quote.quoteZh || "",
          color: "sky",
          note,
          tags: ["长难句"],
        },
        "已保存长难句剖析到金句笔记"
      );
      p.onSaved?.();
    } finally {
      savingNote.set(false);
    }
  }

  function copyAnalysis() {
    const data = result();
    if (!data) return;
    const text = [
      data.sentence,
      data.translation ? `译文：${data.translation}` : "",
      formatPlainSummary(data),
    ]
      .filter(Boolean)
      .join("\n\n");
    void Clipboard.write({ text })
      .then(() => notify("已复制长难句剖析"))
      .catch(() => notify("复制失败", "error"));
  }

  return (
    <If when={sentenceAnalysisVisible()}>
      <SipDialog
        open={sentenceAnalysisVisible}
        onClose={closeSentenceAnalysis}
        width={640}
        testID="sentence-analysis-dialog"
        title="长难句语法剖析"
        subtitle={() => result()?.engineLabel || "拆解主干、从句与阅读难点"}
        headerExtra={
          <If when={Boolean(result())}>
            <View class="flex-row items-center gap-1.5">
              <View
                role="button"
                testID="sa-toggle-trunk"
                style={{ cursor: "pointer" }}
                class={
                  "rounded-lg px-2.5 py-1 border " +
                  (trunkOnly()
                    ? "bg-[#FEF3C7] dark:bg-[#3F2B13] border-[#F59E0B]/50"
                    : "bg-[#F4F2EE] dark:bg-[#2B2926] border-transparent hover:bg-black/[0.06] dark:hover:bg-white/[0.08]")
                }
                onPress={() => trunkOnly.set(!trunkOnly())}
              >
                <Text
                  class={
                    "text-[12px] font-medium " +
                    (trunkOnly()
                      ? "text-[#B45309] dark:text-[#FDBA74]"
                      : "text-[#57534E] dark:text-[#C5BFB8]")
                  }
                >
                  只看主干
                </Text>
              </View>
              <View
                role="button"
                testID="sa-toggle-slashes"
                style={{ cursor: "pointer" }}
                class={
                  "rounded-lg px-2.5 py-1 border " +
                  (showSlashes()
                    ? "bg-[#FEF3C7] dark:bg-[#3F2B13] border-[#F59E0B]/50"
                    : "bg-[#F4F2EE] dark:bg-[#2B2926] border-transparent hover:bg-black/[0.06] dark:hover:bg-white/[0.08]")
                }
                onPress={() => showSlashes.set(!showSlashes())}
              >
                <Text
                  class={
                    "text-[12px] font-medium " +
                    (showSlashes()
                      ? "text-[#B45309] dark:text-[#FDBA74]"
                      : "text-[#57534E] dark:text-[#C5BFB8]")
                  }
                >
                  意群断句 /
                </Text>
              </View>
            </View>
          </If>
        }
        footerLeft={
          <View class="flex-row items-center gap-2">
            <SipButton
              label="重新剖析"
              icon={RefreshCw}
              size="sm"
              variant="ghost"
              testID="sa-retry"
              disabled={() => loading()}
              onPress={() => {
                const p = activePassage();
                if (p) void runAnalysis(p, true);
              }}
            />
            <If when={Boolean(result())}>
              <SipButton
                label="复制"
                icon={Copy}
                size="sm"
                variant="ghost"
                testID="sa-copy"
                onPress={copyAnalysis}
              />
            </If>
          </View>
        }
        footerRight={
          <View class="flex-row items-center gap-2">
            <If when={Boolean(result())}>
              <SipButton
                label="收进笔记"
                icon={Bookmark}
                size="sm"
                variant="primary"
                testID="sa-save"
                loading={savingNote}
                onPress={saveAsHighlight}
              />
            </If>
            <SipButton label="关闭" size="sm" variant="secondary" onPress={closeSentenceAnalysis} />
          </View>
        }
      >
        <Scroll style={{ maxHeight: 520 }}>
          <View class="gap-3.5 px-5 py-4">
            {/* Loading State */}
            <If when={loading()}>
              <View class="rounded-xl border border-border bg-[#FAF8F5] dark:bg-[#23211E] px-4 py-8 items-center gap-2.5">
                <SipSpinner size={20} />
                <Text class="text-[13px] font-medium text-[#57534E] dark:text-[#C5BFB8]">
                  正在拆解句子主干、从句层级与阅读难点…
                </Text>
                <Text class="text-[12px] text-[#8A847C] dark:text-[#969088] line-clamp-2">
                  {activePassage()?.quote.quoteOrig || ""}
                </Text>
              </View>
            </If>

            {/* Error State */}
            <If when={!loading() && Boolean(errorMsg())}>
              <View class="rounded-xl border border-[#FCA5A5]/60 dark:border-[#7F1D1D] bg-[#FEF2F2] dark:bg-[#2B1718] px-4 py-3.5 gap-2">
                <Text class="text-[13px] font-medium text-[#B91C1C] dark:text-[#FCA5A5]">
                  长难句剖析未能完成
                </Text>
                <Text class="text-[12px] leading-[18px] text-[#7F1D1D] dark:text-[#FECACA]">
                  {errorMsg()}
                </Text>
              </View>
            </If>

            {/* Analysis Result */}
            <If when={!loading() ? result() : null}>
              {(data) => (
                <View class="gap-3.5">
                  {/* 1. Interactive Annotated Sentence Stage */}
                  <View class="rounded-xl border border-border bg-[#FAF8F5] dark:bg-[#22201D] px-4 py-3.5 gap-2">
                    <View class="flex-row items-center justify-between">
                      <Text class="text-[11.5px] font-semibold text-[#78716C] dark:text-[#A8A29E]">
                        {trunkOnly() ? "核心主干视图（已淡化修饰成分）" : "原句标注（琥珀色高亮为主干）"}
                      </Text>
                      <If when={Boolean(data().cached)}>
                        <Text class="text-[11px] text-[#A8A29E]">已缓存</Text>
                      </If>
                    </View>
                    <If
                      when={annotatedDoc()}
                      else={
                        <Text class="text-[16px] leading-[27px] text-[#292524] dark:text-[#F3EFEA]">
                          {data().sentence}
                        </Text>
                      }
                    >
                      {(doc) => (
                        <TextView
                          document={doc()}
                          selectable
                          styles={{
                            paragraph: {
                              fontSize: 16,
                              lineHeight: 28,
                            },
                          }}
                        />
                      )}
                    </If>
                    <If when={Boolean(data().translation)}>
                      <View class="pt-2 border-t border-border/70">
                        <Text class="text-[13.5px] leading-[22px] text-[#57534E] dark:text-[#C5BFB8]">
                          {data().translation}
                        </Text>
                      </View>
                    </If>
                  </View>

                  {/* 2. Core Trunk + One-line Summary */}
                  <If when={Boolean(data().trunk || data().summary)}>
                    <View class="rounded-xl border border-[#F5E3A8] dark:border-[#463A1D] bg-[#FFFBEB] dark:bg-[#262014] px-4 py-3 gap-1.5">
                      <View class="flex-row items-center gap-1.5">
                        <Ico icon={GitBranch} size={14} class="text-[#B45309] dark:text-[#FDBA74]" />
                        <Text class="text-[12px] font-semibold text-[#B45309] dark:text-[#FDBA74]">
                          核心主干
                        </Text>
                      </View>
                      <If when={Boolean(data().trunk)}>
                        <Text class="text-[14px] font-medium leading-[22px] text-[#292524] dark:text-[#F3EFEA]">
                          {data().trunk}
                        </Text>
                      </If>
                      <If when={Boolean(data().trunkZh)}>
                        <Text class="text-[13px] leading-[20px] text-[#78716C] dark:text-[#D6D0C8]">
                          {data().trunkZh}
                        </Text>
                      </If>
                      <If when={Boolean(data().summary)}>
                        <Text class="text-[12px] leading-[19px] text-[#92400E] dark:text-[#FCD34D] pt-1">
                          结构抓手：{data().summary}
                        </Text>
                      </If>
                    </View>
                  </If>

                  {/* 3. Reading Obstacles & Canonical Restore */}
                  <If when={Boolean(data().obstacles && data().obstacles.length > 0)}>
                    <View class="rounded-xl border border-border bg-card px-4 py-3 gap-2">
                      <Text class="text-[12px] font-semibold text-[#57534E] dark:text-[#C5BFB8]">
                        阅读难点与语序还原
                      </Text>
                      <Each of={data().obstacles}>
                        {(obs) => (
                          <View class="rounded-lg bg-[#F7F5F2] dark:bg-[#272522] px-3 py-2.5 gap-1">
                            <View class="flex-row items-center gap-2 flex-wrap">
                              <View class="rounded-md px-1.5 py-0.5 bg-[#FFE4E6] dark:bg-[#3B1D24]">
                                <Text class="text-[11px] font-semibold text-[#BE123C] dark:text-[#FDA4AF]">
                                  {obs().kind}
                                </Text>
                              </View>
                              <Text class="text-[13px] font-medium text-[#292524] dark:text-[#F3EFEA]">
                                {obs().span}
                              </Text>
                            </View>
                            <Text class="text-[12.5px] leading-[19px] text-[#57534E] dark:text-[#C5BFB8]">
                              {obs().explanation}
                            </Text>
                            <If when={Boolean(obs().restore)}>
                              <Text class="text-[12px] leading-[18px] text-[#047857] dark:text-[#6EE7B7]">
                                还原：{obs().restore}
                              </Text>
                            </If>
                          </View>
                        )}
                      </Each>
                    </View>
                  </If>

                  {/* 4. Syntactic Chunk Breakdown */}
                  <If when={Boolean(data().chunks && data().chunks.length > 0)}>
                    <View class="rounded-xl border border-border bg-card px-4 py-3 gap-2">
                      <Text class="text-[12px] font-semibold text-[#57534E] dark:text-[#C5BFB8]">
                        意群结构拆解
                      </Text>
                      <Each of={data().chunks}>
                        {(chunk) => {
                          const style = () => roleBadgeStyle(chunk().role || "", isDark());
                          return (
                            <View class="flex-row items-start gap-2.5 py-1.5 border-b border-border/50 last:border-b-0">
                              <View
                                class="rounded-md px-1.5 py-0.5 mt-0.5"
                                style={{ backgroundColor: style().bg }}
                              >
                                <Text
                                  class="text-[11px] font-semibold"
                                  style={{ color: style().fg }}
                                >
                                  {chunk().clause || chunk().role || "成分"}
                                </Text>
                              </View>
                              <View class="flex-1 gap-0.5">
                                <Text class="text-[13.5px] leading-[20px] font-medium text-[#292524] dark:text-[#F3EFEA]">
                                  {chunk().text}
                                </Text>
                                <If when={Boolean(chunk().note)}>
                                  <Text class="text-[12px] leading-[18px] text-[#78716C] dark:text-[#A8A29E]">
                                    {chunk().role && chunk().clause ? `${chunk().role} · ` : ""}
                                    {chunk().note}
                                  </Text>
                                </If>
                              </View>
                            </View>
                          );
                        }}
                      </Each>
                    </View>
                  </If>
                </View>
              )}
            </If>
          </View>
        </Scroll>
      </SipDialog>
    </If>
  );
}
