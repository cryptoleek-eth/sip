/**
 * [INPUT]: depends on nsh (Clipboard, Each, Scroll, effect, signal, Text, View), Input from "nsh/base", sipApi.generateAiMemory, aiMemory store, aiMemoryPrompt utils, notify from appStore, SipDialog, SipButton, Icons
 * [OUTPUT]: exports AiMemoryDialog dual-mode reading memory editor (Guided AI builder + transparent MEMORY.md source editor)
 * [POS]: Global AI reading memory dialog mounted in SipShell and accessible from Cmd+K, ForYouView, or AI Settings
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Clipboard, effect, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { sipApi } from "../api/client";
import {
  aiMemoryModalOpen,
  closeAiMemoryModal,
  DEFAULT_AI_MEMORY_TEMPLATE,
  getAiMemoryMarkdown,
  saveAiMemoryMarkdown,
} from "../store/aiMemory";
import { notify } from "../store/appStore";
import {
  AI_MEMORY_AVOID_PRESETS,
  AI_MEMORY_LANGUAGE_PRESETS,
  AI_MEMORY_STYLE_PRESETS,
  AI_MEMORY_TOPIC_PRESETS,
  buildLocalMemoryMarkdown,
  parseMemoryToGuidedDraft,
  resolveGuidedLanguageRules,
  resolveGuidedStyleRules,
} from "../utils/aiMemoryPrompt";
import {
  BookOpen,
  Check,
  CheckCircle2,
  Copy,
  Feather,
  FileText,
  Ico,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  X,
} from "./Icons";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";

type MemoryEditorMode = "guided" | "markdown";

interface GenerateFeedback {
  tone: "ok" | "fallback" | "error";
  message: string;
}

function toggleItem(list: string[], item: string): string[] {
  return list.includes(item) ? list.filter((x) => x !== item) : [...list, item];
}

export function AiMemoryDialog() {
  const mode = signal<MemoryEditorMode>("guided");
  const draft = signal("");
  const saving = signal(false);

  // Guided configuration state (always compiles into the single MEMORY.md truth)
  const topics = signal<string[]>([]);
  const customTopicInput = signal("");
  const avoidTopics = signal<string[]>([]);
  const customAvoidInput = signal("");
  const replyStyleIds = signal<string[]>([]);
  const languagePrefIds = signal<string[]>([]);
  const extraNote = signal("");
  const includeFootprint = signal(true);

  // AI generation state & undo history
  const generating = signal(false);
  const guidedDirty = signal(false);
  const prevDraftBeforeAi = signal<string | null>(null);
  const genFeedback = signal<GenerateFeedback | null>(null);

  function syncGuidedFromMarkdown(md: string) {
    const parsed = parseMemoryToGuidedDraft(md);
    topics.set(parsed.topics);
    avoidTopics.set(parsed.avoidTopics);
    replyStyleIds.set(parsed.replyStyleIds);
    languagePrefIds.set(parsed.languagePrefIds);
    extraNote.set(parsed.extraNote);
    guidedDirty.set(false);
  }

  effect(() => {
    if (aiMemoryModalOpen()) {
      const current = getAiMemoryMarkdown();
      draft.set(current);
      syncGuidedFromMarkdown(current);
      prevDraftBeforeAi.set(null);
      genFeedback.set(null);
      customTopicInput.set("");
      customAvoidInput.set("");
    }
  });

  function currentGuidedDraft() {
    return {
      topics: topics(),
      avoidTopics: avoidTopics(),
      replyStyleIds: replyStyleIds(),
      languagePrefIds: languagePrefIds(),
      extraNote: extraNote(),
    };
  }

  function addCustomTopic() {
    const val = customTopicInput().trim();
    if (!val) return;
    const parts = val
      .split(/[、,，/；;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length === 0) return;
    const next = [...topics()];
    for (const p of parts) {
      if (!next.some((x) => x.toLowerCase() === p.toLowerCase())) {
        next.push(p);
      }
    }
    topics.set(next);
    customTopicInput.set("");
    guidedDirty.set(true);
    genFeedback.set(null);
  }

  function addCustomAvoid() {
    const val = customAvoidInput().trim();
    if (!val) return;
    const parts = val
      .split(/[、,，/；;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length === 0) return;
    const next = [...avoidTopics()];
    for (const p of parts) {
      if (!next.some((x) => x.toLowerCase() === p.toLowerCase())) {
        next.push(p);
      }
    }
    avoidTopics.set(next);
    customAvoidInput.set("");
    guidedDirty.set(true);
    genFeedback.set(null);
  }

  function switchMode(nextMode: MemoryEditorMode) {
    if (nextMode === mode()) return;
    if (nextMode === "markdown" && guidedDirty()) {
      // Reflect unsaved guided choices into the Markdown editor so nothing is lost
      const localMd = buildLocalMemoryMarkdown(currentGuidedDraft());
      if (localMd) {
        draft.set(localMd);
        guidedDirty.set(false);
      }
    } else if (nextMode === "guided") {
      syncGuidedFromMarkdown(draft());
    }
    mode.set(nextMode);
  }

  async function handleAiGenerate() {
    if (generating() || saving()) return;
    generating.set(true);
    genFeedback.set(null);
    const snapshot = draft();
    const g = currentGuidedDraft();
    try {
      const res = await sipApi.generateAiMemory({
        topics: g.topics,
        avoidTopics: g.avoidTopics,
        replyStyles: resolveGuidedStyleRules(g.replyStyleIds),
        languagePrefs: resolveGuidedLanguageRules(g.languagePrefIds),
        extraNote: g.extraNote,
        existingMarkdown: snapshot.trim() || undefined,
        includeFootprint: includeFootprint(),
      });
      prevDraftBeforeAi.set(snapshot);
      draft.set(res.markdown);
      guidedDirty.set(false);
      const fpParts: string[] = [];
      if (res.usedFootprint && res.footprintCounts) {
        const c = res.footprintCounts;
        if (c.feeds > 0) fpParts.push(`${c.feeds} 订阅`);
        if (c.shows > 0) fpParts.push(`${c.shows} 节目`);
        if (c.books > 0) fpParts.push(`${c.books} 藏书`);
        if (c.highlights > 0) fpParts.push(`${c.highlights} 金句`);
      }
      const fpSuffix = fpParts.length > 0 ? ` · 融合 ${fpParts.join(" / ")}` : "";
      genFeedback.set({
        tone: "ok",
        message: `AI 已优化生成（${res.markdown.trim().length} 字 · ${res.model}${fpSuffix}）`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const localMd = buildLocalMemoryMarkdown(g);
      if (localMd) {
        prevDraftBeforeAi.set(snapshot);
        draft.set(localMd);
        guidedDirty.set(false);
        genFeedback.set({
          tone: "fallback",
          message: `${msg}；已按当前勾选生成标准模板，可直接保存。`,
        });
      } else {
        genFeedback.set({
          tone: "error",
          message: msg,
        });
      }
    } finally {
      generating.set(false);
    }
  }

  function handleUndoAiGenerate() {
    const prev = prevDraftBeforeAi();
    if (prev === null) return;
    draft.set(prev);
    prevDraftBeforeAi.set(null);
    genFeedback.set(null);
    notify("已撤销本次生成，恢复为上一版记忆");
  }

  async function handleSave() {
    if (saving() || generating()) return;
    saving.set(true);
    try {
      let toSave = draft();
      if (mode() === "guided" && guidedDirty()) {
        toSave = buildLocalMemoryMarkdown(currentGuidedDraft());
        draft.set(toSave);
        guidedDirty.set(false);
      }
      await saveAiMemoryMarkdown(toSave);
      closeAiMemoryModal();
    } finally {
      saving.set(false);
    }
  }

  const customTopicsOnly = () =>
    topics().filter((t) => !AI_MEMORY_TOPIC_PRESETS.includes(t));
  const customAvoidOnly = () =>
    avoidTopics().filter((t) => !AI_MEMORY_AVOID_PRESETS.includes(t));

  const isBusy = () => saving() || generating();

  return (
    <SipDialog
      open={aiMemoryModalOpen}
      onClose={closeAiMemoryModal}
      closeDisabled={isBusy}
      title="AI 阅读记忆（MEMORY.md）"
      subtitle={() =>
        mode() === "guided"
          ? "点选关注话题与伴读风格，让 AI 帮你编排专属 MEMORY.md，随时可切到源码精修。"
          : "直接编辑纯 Markdown 源码，同时驱动推荐权重、随机漫步与 AI 伴读风格。"
      }
      titleIcon={Feather}
      size="xl"
      bodyClass="p-0"
      testID="ai-memory-dialog"
      headerExtra={
        <View
          testID="ai-memory-mode-switch"
          class="flex-row items-center rounded-lg border border-border bg-secondary/70 p-0.5 gap-0.5"
        >
          <View
            testID="ai-memory-tab-guided"
            role="button"
            onPress={() => switchMode("guided")}
            class={`flex-row items-center gap-1.5 rounded-md px-2.5 py-1 ${
              mode() === "guided"
                ? "bg-card text-foreground shadow-xs"
                : "hover:bg-accent/60 active:opacity-75"
            }`}
            style={{ cursor: "pointer" }}
          >
            <Ico
              icon={SlidersHorizontal}
              size={12}
              class={mode() === "guided" ? "text-foreground" : "text-muted-foreground"}
            />
            <Text
              class={`text-[11.5px] font-medium ${
                mode() === "guided" ? "text-foreground" : "text-muted-foreground"
              }`}
            >
              快捷引导
            </Text>
          </View>
          <View
            testID="ai-memory-tab-markdown"
            role="button"
            onPress={() => switchMode("markdown")}
            class={`flex-row items-center gap-1.5 rounded-md px-2.5 py-1 ${
              mode() === "markdown"
                ? "bg-card text-foreground shadow-xs"
                : "hover:bg-accent/60 active:opacity-75"
            }`}
            style={{ cursor: "pointer" }}
          >
            <Ico
              icon={FileText}
              size={12}
              class={mode() === "markdown" ? "text-foreground" : "text-muted-foreground"}
            />
            <Text
              class={`text-[11.5px] font-medium ${
                mode() === "markdown" ? "text-foreground" : "text-muted-foreground"
              }`}
            >
              Markdown 源码
            </Text>
          </View>
        </View>
      }
      footerLeft={
        <>
          <If when={mode() === "markdown"}>
            <SipButton
              label="填入示例模板"
              icon={RotateCcw}
              variant="ghost"
              size="sm"
              disabled={isBusy}
              onPress={() => {
                draft.set(DEFAULT_AI_MEMORY_TEMPLATE);
                guidedDirty.set(false);
              }}
            />
          </If>
          <SipButton
            label="复制"
            icon={Copy}
            variant="ghost"
            size="sm"
            disabled={() => isBusy() || (!draft().trim() && !guidedDirty())}
            onPress={() => {
              const text =
                mode() === "guided" && guidedDirty()
                  ? buildLocalMemoryMarkdown(currentGuidedDraft())
                  : draft();
              void Clipboard.writeText(text);
              notify("已复制 MEMORY.md 内容");
            }}
          />
        </>
      }
      footerRight={
        <>
          <SipButton
            label="取消"
            variant="ghost"
            size="sm"
            disabled={isBusy}
            onPress={closeAiMemoryModal}
          />
          <SipButton
            testID="ai-memory-save-btn"
            label="保存记忆"
            loadingLabel="保存中…"
            variant="primary"
            size="sm"
            fixedWidth={96}
            loading={saving}
            disabled={generating}
            onPress={() => void handleSave()}
          />
        </>
      }
    >
      <If when={mode() === "guided"}>
        <Scroll class="max-h-[540px]" contentClass="px-5 py-4 gap-4">
          {/* 1. 关注话题 */}
          <View class="gap-2">
            <View class="flex-row items-center justify-between">
              <Text class="text-[12.5px] font-semibold text-foreground">
                感兴趣的内容话题
              </Text>
              <Text class="text-[11px] text-muted-foreground">
                已选 {topics().length} 项 · 驱动推荐加权与每日简报
              </Text>
            </View>
            <View class="flex-row flex-wrap gap-1.5">
              <Each of={AI_MEMORY_TOPIC_PRESETS} key={(t) => t}>
                {(topic) => {
                  const active = () => topics().includes(topic());
                  return (
                    <View
                      role="button"
                      onPress={() => {
                        topics.set(toggleItem(topics(), topic()));
                        guidedDirty.set(true);
                        genFeedback.set(null);
                      }}
                      class={`flex-row items-center gap-1 rounded-full border px-2.5 py-1 ${
                        active()
                          ? "border-primary/40 bg-primary text-primary-foreground"
                          : "border-border bg-background hover:bg-accent/70 active:opacity-75"
                      }`}
                      style={{ cursor: "pointer" }}
                    >
                      <If when={active()}>
                        <Ico icon={Check} size={11} class="text-primary-foreground" />
                      </If>
                      <Text
                        class={`text-[11.5px] ${
                          active()
                            ? "font-medium text-primary-foreground"
                            : "text-foreground/85"
                        }`}
                      >
                        {topic()}
                      </Text>
                    </View>
                  );
                }}
              </Each>
              <Each of={customTopicsOnly()} key={(t) => t}>
                {(topic) => (
                  <View
                    role="button"
                    onPress={() => {
                      topics.set(topics().filter((x) => x !== topic()));
                      guidedDirty.set(true);
                      genFeedback.set(null);
                    }}
                    class="flex-row items-center gap-1 rounded-full border border-primary/40 bg-primary px-2.5 py-1 active:opacity-75"
                    style={{ cursor: "pointer" }}
                  >
                    <Text class="text-[11.5px] font-medium text-primary-foreground">
                      {topic()}
                    </Text>
                    <Ico icon={X} size={11} class="text-primary-foreground/85" />
                  </View>
                )}
              </Each>
            </View>
            <View class="flex-row items-center gap-2">
              <Input
                testID="ai-memory-custom-topic-input"
                value={customTopicInput()}
                onChange={(e) => customTopicInput.set(e.value)}
                onSubmit={addCustomTopic}
                placeholder="输入话题，逗号分隔，回车添加"
                class="flex-1 h-8 rounded-lg border border-border bg-background px-3 text-[12px] text-foreground"
              />
              <SipButton
                label="添加"
                icon={Plus}
                variant="secondary"
                size="xs"
                disabled={() => !customTopicInput().trim()}
                onPress={addCustomTopic}
              />
            </View>
          </View>

          {/* 2. 伴读与回复风格 */}
          <View class="gap-2">
            <View class="flex-row items-center justify-between">
              <Text class="text-[12.5px] font-semibold text-foreground">
                喜欢的伴读与回复风格
              </Text>
              <Text class="text-[11px] text-muted-foreground">可多选</Text>
            </View>
            <View class="flex-row flex-wrap gap-1.5">
              <Each of={AI_MEMORY_STYLE_PRESETS} key={(o) => o.id}>
                {(opt) => {
                  const active = () => replyStyleIds().includes(opt().id);
                  return (
                    <View
                      role="button"
                      onPress={() => {
                        replyStyleIds.set(toggleItem(replyStyleIds(), opt().id));
                        guidedDirty.set(true);
                        genFeedback.set(null);
                      }}
                      class={`flex-row items-center gap-1.5 rounded-lg border px-2.5 py-1.5 ${
                        active()
                          ? "border-primary/45 bg-primary/10"
                          : "border-border bg-background hover:bg-accent/70 active:opacity-75"
                      }`}
                      style={{ cursor: "pointer" }}
                    >
                      <If when={active()}>
                        <Ico icon={Check} size={11} class="text-primary" />
                      </If>
                      <Text
                        class={`text-[11.5px] ${
                          active() ? "font-medium text-foreground" : "text-foreground/80"
                        }`}
                      >
                        {opt().label}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            </View>
          </View>

          {/* 3. 不想看 / 降权方向 */}
          <View class="gap-2">
            <View class="flex-row items-center justify-between">
              <Text class="text-[12.5px] font-semibold text-foreground">
                不想看 / 降权方向（可选）
              </Text>
              <Text class="text-[11px] text-muted-foreground">
                推荐引擎会自动降权此类内容
              </Text>
            </View>
            <View class="flex-row flex-wrap gap-1.5">
              <Each of={AI_MEMORY_AVOID_PRESETS} key={(i) => i}>
                {(item) => {
                  const active = () => avoidTopics().includes(item());
                  return (
                    <View
                      role="button"
                      onPress={() => {
                        avoidTopics.set(toggleItem(avoidTopics(), item()));
                        guidedDirty.set(true);
                        genFeedback.set(null);
                      }}
                      class={`flex-row items-center gap-1 rounded-full border px-2.5 py-1 ${
                        active()
                          ? "border-foreground/30 bg-foreground/10"
                          : "border-border bg-background hover:bg-accent/70 active:opacity-75"
                      }`}
                      style={{ cursor: "pointer" }}
                    >
                      <If when={active()}>
                        <Ico icon={Check} size={11} class="text-foreground" />
                      </If>
                      <Text
                        class={`text-[11.5px] ${
                          active() ? "font-medium text-foreground" : "text-muted-foreground"
                        }`}
                      >
                        {item()}
                      </Text>
                    </View>
                  );
                }}
              </Each>
              <Each of={customAvoidOnly()} key={(i) => i}>
                {(item) => (
                  <View
                    role="button"
                    onPress={() => {
                      avoidTopics.set(avoidTopics().filter((x) => x !== item()));
                      guidedDirty.set(true);
                      genFeedback.set(null);
                    }}
                    class="flex-row items-center gap-1 rounded-full border border-foreground/30 bg-foreground/10 px-2.5 py-1 active:opacity-75"
                    style={{ cursor: "pointer" }}
                  >
                    <Text class="text-[11.5px] font-medium text-foreground">{item()}</Text>
                    <Ico icon={X} size={11} class="text-muted-foreground" />
                  </View>
                )}
              </Each>
            </View>
            <View class="flex-row items-center gap-2">
              <Input
                value={customAvoidInput()}
                onChange={(e) => customAvoidInput.set(e.value)}
                onSubmit={addCustomAvoid}
                placeholder="补充不想看的内容，回车添加"
                class="flex-1 h-8 rounded-lg border border-border bg-background px-3 text-[12px] text-foreground"
              />
              <SipButton
                label="添加"
                icon={Plus}
                variant="secondary"
                size="xs"
                disabled={() => !customAvoidInput().trim()}
                onPress={addCustomAvoid}
              />
            </View>
          </View>

          {/* 4. 翻译与生词偏好 */}
          <View class="gap-2">
            <Text class="text-[12.5px] font-semibold text-foreground">
              翻译与生词偏好
            </Text>
            <View class="flex-row flex-wrap gap-1.5">
              <Each of={AI_MEMORY_LANGUAGE_PRESETS} key={(o) => o.id}>
                {(opt) => {
                  const active = () => languagePrefIds().includes(opt().id);
                  return (
                    <View
                      role="button"
                      onPress={() => {
                        languagePrefIds.set(toggleItem(languagePrefIds(), opt().id));
                        guidedDirty.set(true);
                        genFeedback.set(null);
                      }}
                      class={`flex-row items-center gap-1.5 rounded-lg border px-2.5 py-1.5 ${
                        active()
                          ? "border-primary/45 bg-primary/10"
                          : "border-border bg-background hover:bg-accent/70 active:opacity-75"
                      }`}
                      style={{ cursor: "pointer" }}
                    >
                      <If when={active()}>
                        <Ico icon={Check} size={11} class="text-primary" />
                      </If>
                      <Text
                        class={`text-[11.5px] ${
                          active() ? "font-medium text-foreground" : "text-foreground/80"
                        }`}
                      >
                        {opt().label}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            </View>
          </View>

          {/* 5. 一句话补充 */}
          <View class="gap-1.5">
            <Text class="text-[12.5px] font-semibold text-foreground">
              一句话补充背景或要求（可选）
            </Text>
            <Input
              value={extraNote()}
              onChange={(e) => {
                extraNote.set(e.value);
                guidedDirty.set(true);
              }}
              placeholder="例：独立开发者，关注 AI 产品与真实案例"
              class="h-8 rounded-lg border border-border bg-background px-3 text-[12px] text-foreground"
            />
          </View>

          {/* 6. AI 优化生成动作区 + 预览 */}
          <View class="rounded-xl border border-border bg-secondary/45 p-3.5 gap-2.5">
            <View class="flex-row flex-wrap items-center justify-between gap-2">
              <View
                role="button"
                onPress={() => includeFootprint.set(!includeFootprint())}
                class="flex-row items-center gap-2 py-0.5 active:opacity-75"
                style={{ cursor: "pointer" }}
              >
                <View
                  class={`w-4 h-4 rounded items-center justify-center border ${
                    includeFootprint()
                      ? "border-primary bg-primary"
                      : "border-border bg-background"
                  }`}
                >
                  <If when={includeFootprint()}>
                    <Ico icon={Check} size={11} class="text-primary-foreground" />
                  </If>
                </View>
                <Ico icon={BookOpen} size={13} class="text-muted-foreground" />
                <Text class="text-[12px] text-foreground">
                  结合我的订阅、书架与金句足迹自动提炼
                </Text>
              </View>

              <SipButton
                testID="ai-memory-generate-btn"
                label="AI 优化生成记忆"
                loadingLabel="优化生成中…"
                icon={Feather}
                variant="accent"
                size="sm"
                minWidth={136}
                loading={generating}
                disabled={saving}
                onPress={() => void handleAiGenerate()}
              />
            </View>

            <If when={Boolean(genFeedback())}>
              <View class="flex-row flex-wrap items-center justify-between gap-2 rounded-lg bg-background/85 border border-border/80 px-3 py-2">
                <View class="flex-row items-center gap-1.5 flex-1 min-w-0">
                  <If when={genFeedback()?.tone === "ok"}>
                    <Ico icon={CheckCircle2} size={13} class="text-emerald-600 dark:text-emerald-400" />
                  </If>
                  <Text
                    class={`text-[11.5px] leading-[17px] flex-1 ${
                      genFeedback()?.tone === "error"
                        ? "text-destructive"
                        : "text-foreground/90"
                    }`}
                  >
                    {genFeedback()?.message ?? ""}
                  </Text>
                </View>
                <View class="flex-row items-center gap-1.5">
                  <If when={prevDraftBeforeAi() !== null}>
                    <SipButton
                      label="撤销生成"
                      icon={RotateCcw}
                      variant="ghost"
                      size="xs"
                      onPress={handleUndoAiGenerate}
                    />
                  </If>
                  <SipButton
                    label="去源码精修"
                    icon={FileText}
                    variant="secondary"
                    size="xs"
                    onPress={() => switchMode("markdown")}
                  />
                </View>
              </View>
            </If>

            <If when={Boolean(draft().trim())}>
              <View class="rounded-lg border border-border/75 bg-background px-3 py-2.5 gap-1.5">
                <View class="flex-row items-center justify-between">
                  <Text class="text-[11px] font-medium text-muted-foreground">
                    当前 MEMORY.md 预览{guidedDirty() ? "（点击生成或保存生效）" : ""}
                  </Text>
                  <Text class="text-[11px] font-mono text-muted-foreground">
                    {draft().trim().length} 字
                  </Text>
                </View>
                <Text class="text-[11.5px] leading-[18px] font-mono text-foreground/85 line-clamp-6">
                  {draft().trim()}
                </Text>
              </View>
            </If>
          </View>
        </Scroll>
      </If>

      <If when={mode() === "markdown"}>
        <View class="p-5 gap-2.5">
          <Input
            testID="ai-memory-input"
            multiline
            value={draft()}
            onChange={(e) => {
              draft.set(e.value);
              guidedDirty.set(false);
            }}
            placeholder={DEFAULT_AI_MEMORY_TEMPLATE}
            class="h-[320px] rounded-xl border border-border bg-background px-3.5 py-3 text-[12.5px] leading-[20px] font-mono text-foreground"
          />
          <View class="flex-row items-center justify-between">
            <Text class="text-[11px] text-muted-foreground">
              纯文本保存在本机，留空停用，支持云同步。
            </Text>
            <Text class="text-[11px] font-mono text-muted-foreground">
              {draft().trim().length} 字
            </Text>
          </View>
        </View>
      </If>
    </SipDialog>
  );
}
