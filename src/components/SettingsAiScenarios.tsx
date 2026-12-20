/**
 * [INPUT]: SIP_ACCENT 提供品牌橙。Popup/popupAnchor 提供根层下拉菜单。normalizeModelId 归一化模型 ID。depends on nsh primitives, appStore (unifiedSettings, localAgents, activeChatProviderId, activeChatModel, isProviderReadyInSettings, notify), sipApi.saveSettings, Icons
 * [OUTPUT]: exports SettingsAiScenarios per-scenario Provider, Model & conditional native reasoning-effort routing card (Global Default, Chat & Companion Q&A, Deep Read, AI Guide & HN Summary, Knowledge Cards, List Title Translation, Bilingual & Selection Translation, Subtitle Translation, Smart Chapters)
 * [POS]: Mounted inside SettingsAiPanel enabling multi-model, multi-tier & native effort assignment across Sip AI workflows
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { SIP_ACCENT } from "../utils/tokens";
import { computed, effect, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { sipApi } from "../api/client";
import {
  activeChatModel,
  activeChatProviderId,
  escapeDismissTick,
  invalidateTranslatedTitles,
  isProviderReadyInSettings,
  localAgents,
  notify,
  unifiedSettings,
} from "../store/appStore";
import { Check, ChevronsUpDown, Cpu, Ico, Layers, Search, Terminal, X } from "./Icons";
import { Popup, popupAnchor } from "./Popup";
import { normalizeModelId } from "./ProviderModelCatalog";
import { SettingsImageGenCard } from "./SettingsImageGenCard";
import { SettingsVideoGenCard } from "./SettingsVideoGenCard";
import { splitModelId } from "./SettingsPrimitives";
import { SipButton } from "./SipButton";
import { auxiliaryModelHealth, unhealthyAuxiliaryTasks } from "../utils/auxiliaryModelHealth";

interface PickerOption {
  value: string;
  label: string;
  sub?: string;
}

const MAX_SCENARIO_PICKER_ROWS = 80;

function ScenarioPicker(props: {
  testID?: string;
  searchTestID?: string;
  optTestIDPrefix?: string;
  value: () => string;
  displayLabel: () => string;
  options: () => PickerOption[];
  disabled?: () => boolean;
  onSelect: (val: string) => void;
  width?: number;
}) {
  const anchor = popupAnchor();
  const open = signal(false);
  const query = signal("");
  let lastEsc = escapeDismissTick();

  effect(() => {
    const t = escapeDismissTick();
    if (t !== lastEsc) {
      lastEsc = t;
      open.set(false);
      query.set("");
    }
  });

  const searchable = computed(() => props.options().length >= 8);
  const filtered = computed(() => {
    const all = props.options();
    const q = query().trim().toLowerCase();
    if (!q) return all;
    const tokens = q.split(/\s+/).filter(Boolean);
    return all.filter((opt) => {
      const hay = `${opt.label} ${opt.sub ?? ""} ${opt.value}`.toLowerCase();
      return tokens.every((t) => hay.includes(t));
    });
  });
  const visible = computed(() => filtered().slice(0, MAX_SCENARIO_PICKER_ROWS));
  const hiddenCount = computed(() => Math.max(0, filtered().length - MAX_SCENARIO_PICKER_ROWS));

  function closePopup() {
    open.set(false);
    query.set("");
  }

  return (
    <View class="relative">
      <View
        ref={anchor.ref}
        testID={props.testID}
        onPress={() => {
          if (props.disabled?.()) return;
          const next = !open();
          open.set(next);
          if (!next) query.set("");
        }}
        role="button"
        style={{
          cursor: props.disabled?.() ? "default" : "pointer",
          width: props.width ?? 176,
          opacity: props.disabled?.() ? 0.55 : 1,
        }}
        class="flex-row items-center justify-between gap-1.5 rounded-lg border border-border bg-card hover:bg-accent px-2.5 py-1.5 active:opacity-75"
      >
        <Text class="flex-1 min-w-0 line-clamp-1 text-[11.5px] font-medium text-foreground">
          {props.displayLabel()}
        </Text>
        <Ico icon={ChevronsUpDown} size={11} class="text-muted-foreground" />
      </View>

      <If when={open()}>
        <Popup anchor={anchor} close={closePopup} align="end">
          <View
            class="rounded-xl border border-border bg-card shadow-xl overflow-hidden flex-col"
            style={{ width: Math.max(260, (props.width ?? 176) + 74), maxHeight: 320 }}
          >
            <If when={searchable()}>
              <View class="flex-row items-center gap-2 border-b border-border bg-sidebar px-2.5 py-1.5">
                <Ico icon={Search} size={12} class="text-muted-foreground" />
                <View class="flex-1 min-w-0">
                  <Input
                    testID={props.searchTestID}
                    value={query()}
                    placeholder={`在 ${props.options().length} 项中搜索…`}
                    onChange={(e) => query.set(e.value)}
                    class="text-[11.5px] text-foreground"
                  />
                </View>
                <If when={query().length > 0}>
                  <View
                    onPress={() => query.set("")}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class="rounded p-0.5 hover:bg-accent active:opacity-75"
                  >
                    <Ico icon={X} size={11} class="text-muted-foreground" />
                  </View>
                </If>
                <Text class="text-[10px] font-mono text-muted-foreground" style={{ flexShrink: 0 }}>
                  {filtered().length}/{props.options().length}
                </Text>
              </View>
            </If>
            {/* Popup 外层高度为 auto（仅 maxHeight），Scroll 不可用 flex-1，且给 minHeight 避免首帧高度塌陷为 2px */}
            <Scroll
              style={{
                maxHeight: searchable() ? 276 : 316,
                minHeight: visible().length > 0 ? Math.min(searchable() ? 240 : 280, Math.max(44, visible().length * 32)) : 44,
              }}
              contentClass="p-1.5 gap-0.5"
            >
              <If
                when={visible().length > 0}
                else={
                  <View class="py-4 items-center">
                    <Text class="text-[11.5px] text-muted-foreground">没有匹配的选项</Text>
                  </View>
                }
              >
                <Each of={visible()}>
                  {(opt, idx) => {
                    const selected = () => props.value() === opt().value;
                    return (
                      <View
                        testID={props.optTestIDPrefix ? `${props.optTestIDPrefix}-${idx()}` : undefined}
                        onPress={() => {
                          closePopup();
                          props.onSelect(opt().value);
                        }}
                        role="button"
                        style={{ cursor: "pointer" }}
                        class={
                          selected()
                            ? "flex-row items-center justify-between gap-2 rounded-lg bg-sip-dot/10 px-2.5 py-1.5"
                            : "flex-row items-center justify-between gap-2 rounded-lg hover:bg-accent px-2.5 py-1.5 active:opacity-75"
                        }
                      >
                        <View class="flex-1 min-w-0">
                          <Text
                            class={
                              selected()
                                ? "line-clamp-1 text-[11.5px] font-medium text-sip-accent"
                                : "line-clamp-1 text-[11.5px] text-foreground"
                            }
                          >
                            {opt().label}
                          </Text>
                          <If when={Boolean(opt().sub)}>
                            <Text class="line-clamp-1 text-[10px] text-muted-foreground">
                              {opt().sub}
                            </Text>
                          </If>
                        </View>
                        <If when={selected()}>
                          <Ico icon={Check} size={11} class={SIP_ACCENT.icon} />
                        </If>
                      </View>
                    );
                  }}
                </Each>
                <If when={hiddenCount() > 0}>
                  <View class="py-1.5 items-center">
                    <Text class="text-[10.5px] text-muted-foreground">
                      还有 {hiddenCount()} 个，输入关键词继续筛选
                    </Text>
                  </View>
                </If>
              </If>
            </Scroll>
          </View>
        </Popup>
      </If>
    </View>
  );
}

interface ScenarioRowDef {
  id:
    | "default"
    | "chat"
    | "article"
    | "guide"
    | "briefing"
    | "cards"
    | "title"
    | "bilingual"
    | "translate"
    | "chapters";
  title: string;
  desc: string;
  pKey: string;
  mKey: string;
  eKey: string;
  googleModeKey?: "translateMode" | "bilingualTranslateMode" | "titleTranslateMode";
}

const SCENARIO_ROWS: readonly ScenarioRowDef[] = [
  {
    id: "default",
    title: "全局默认",
    desc: "未单独指定的 AI 功能均使用此兜底配置",
    pKey: "defaultProvider",
    mKey: "defaultModel",
    eKey: "defaultEffort",
  },
  {
    id: "chat",
    title: "AI 问答与伴读",
    desc: "文章、书籍与音视频伴读问答",
    pKey: "chatProvider",
    mKey: "chatModel",
    eKey: "chatEffort",
  },
  {
    id: "article",
    title: "深度精读",
    desc: "音视频深度精读长文，建议用推理模型",
    pKey: "articleProvider",
    mKey: "articleModel",
    eKey: "articleEffort",
  },
  {
    id: "guide",
    title: "AI 导读与速读",
    desc: "音视频导读、HN 讨论速读与学习画像",
    pKey: "guideProvider",
    mKey: "guideModel",
    eKey: "guideEffort",
  },
  {
    id: "briefing",
    title: "今日细品（每日晨报）",
    desc: "今日 3+10 简报编排与双语标题",
    pKey: "briefingProvider",
    mKey: "briefingModel",
    eKey: "briefingEffort",
  },
  {
    id: "cards",
    title: "知识卡片生成",
    desc: "小红书风格多页知识卡片提炼排版",
    pKey: "cardsProvider",
    mKey: "cardsModel",
    eKey: "cardsEffort",
  },
  {
    id: "title",
    title: "列表标题翻译",
    desc: "信息流与视听列表外语标题双语",
    pKey: "titleProvider",
    mKey: "titleModel",
    eKey: "titleEffort",
    googleModeKey: "titleTranslateMode",
  },
  {
    id: "bilingual",
    title: "双语对照与划词翻译",
    desc: "文章/动态双语对照、HN 评论与划词翻译",
    pKey: "bilingualProvider",
    mKey: "bilingualModel",
    eKey: "bilingualEffort",
    googleModeKey: "bilingualTranslateMode",
  },
  {
    id: "translate",
    title: "音视频字幕翻译",
    desc: "播客与视频双语字幕批量翻译",
    pKey: "translateProvider",
    mKey: "translateModel",
    eKey: "translateEffort",
    googleModeKey: "translateMode",
  },
  {
    id: "chapters",
    title: "智能章节切分",
    desc: "长播客与视频按话题自动提炼时间戳章节目录",
    pKey: "chaptersProvider",
    mKey: "chaptersModel",
    eKey: "chaptersEffort",
  },
];

export function SettingsAiScenarios() {
  const savingKey = signal<string | null>(null);

  const sub = computed(() => (unifiedSettings()?.subcast ?? {}) as Record<string, unknown>);
  const savedProvs = computed(
    () => (sub().providers as Record<string, Record<string, unknown>> | undefined) ?? {}
  );

  const defaultProviderId = computed<string>(() => {
    const dp = sub().defaultProvider;
    return typeof dp === "string" && dp.trim() ? dp.trim() : "deepseek";
  });
  const defaultModelId = computed(() => {
    const dm = sub().defaultModel;
    const raw = typeof dm === "string" ? dm : "";
    return normalizeModelId(defaultProviderId(), raw);
  });

  function providerLabel(pid: string): string {
    if (pid.startsWith("cli-")) {
      const ag = localAgents().find((a) => a.id === pid);
      if (ag) return ag.name;
      const savedName = savedProvs()[pid]?.name;
      return typeof savedName === "string" && savedName ? savedName : pid.replace(/^cli-/, "");
    }
    const prov = unifiedSettings()?.providers?.find((p) => p.id === pid);
    return prov?.name || pid;
  }

  function providerDefaultModel(pid: string): string {
    const savedM = savedProvs()[pid]?.model;
    if (typeof savedM === "string" && savedM.trim()) {
      return normalizeModelId(pid, savedM);
    }
    const prov = unifiedSettings()?.providers?.find((p) => p.id === pid);
    return prov?.model ? normalizeModelId(pid, prov.model) : "";
  }

  function modelOptionsForProvider(pid: string, currentVal: string): string[] {
    const prov = unifiedSettings()?.providers?.find((p) => p.id === pid);
    const savedEntry = savedProvs()[pid];
    const savedList = Array.isArray(savedEntry?.models)
      ? (savedEntry.models as unknown[]).filter((x): x is string => typeof x === "string")
      : [];
    const presetList = prov?.models ?? [];
    const candidates = [
      providerDefaultModel(pid),
      currentVal,
      ...savedList,
      ...presetList,
    ];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of candidates) {
      const id = normalizeModelId(pid, raw);
      if (id && !seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
    return out;
  }

  function effortsForProviderModel(pid: string, modelId: string): string[] {
    const savedRaw = savedProvs()[pid]?.modelEfforts;
    const presetRaw = unifiedSettings()?.providers?.find((p) => p.id === pid)?.modelEfforts;
    const merged: Record<string, string[]> = {};
    for (const src of [presetRaw, savedRaw]) {
      if (src && typeof src === "object" && !Array.isArray(src)) {
        for (const [k, v] of Object.entries(src as Record<string, unknown>)) {
          if (Array.isArray(v)) {
            const clean = v.filter((x): x is string => typeof x === "string" && x.trim().length > 0);
            if (clean.length > 0) merged[k] = clean;
          }
        }
      }
    }
    const effModel = normalizeModelId(pid, modelId || providerDefaultModel(pid));
    if (effModel) {
      return merged[effModel] ?? [];
    }
    const first = Object.values(merged).find((arr) => arr.length > 0);
    return first ?? [];
  }

  const baseProviderChoices = computed<PickerOption[]>(() => {
    const list: PickerOption[] = [];
    const seen = new Set<string>();
    for (const ag of localAgents()) {
      seen.add(ag.id);
      list.push({
        value: ag.id,
        label: ag.name,
        sub: ag.login === "needsLogin" ? "本机 Agent · 需先登录" : "本机 Agent · 免 Key",
      });
    }
    for (const p of unifiedSettings()?.providers ?? []) {
      if (p.hasKey || !p.needsKey || p.id === defaultProviderId()) {
        if (!seen.has(p.id)) {
          seen.add(p.id);
          list.push({
            value: p.id,
            label: p.name,
            sub: p.needsKey ? "已配置 Key" : "免密钥",
          });
        }
      }
    }
    return list;
  });

  async function updateScenario(patch: Record<string, unknown>, label: string) {
    const u = unifiedSettings();
    if (!u || savingKey()) return;
    savingKey.set(label);
    try {
      const nextSub = { ...u.subcast, ...patch };
      const saved = await sipApi.saveSettings({ subcast: nextSub });
      unifiedSettings.set(saved);
      auxiliaryModelHealth.resetAll();

      const savedSub = (saved.subcast ?? {}) as Record<string, unknown>;
      const rawChatP = typeof savedSub.chatProvider === "string" ? savedSub.chatProvider.trim() : "";
      const rawDefP =
        typeof savedSub.defaultProvider === "string" && savedSub.defaultProvider.trim()
          ? savedSub.defaultProvider.trim()
          : "deepseek";
      const useChatP =
        Boolean(rawChatP) &&
        (isProviderReadyInSettings(saved, rawChatP) || !isProviderReadyInSettings(saved, rawDefP));
      const effChatP = useChatP ? rawChatP : rawDefP;
      const effChatM = useChatP
        ? (typeof savedSub.chatModel === "string" ? savedSub.chatModel : "")
        : (typeof savedSub.defaultModel === "string" ? savedSub.defaultModel : "");
      activeChatProviderId.set(effChatP);
      activeChatModel.set(normalizeModelId(effChatP, effChatM));

      if (
        "titleTranslateMode" in patch ||
        "titleProvider" in patch ||
        "titleModel" in patch ||
        "defaultProvider" in patch ||
        "defaultModel" in patch
      ) {
        invalidateTranslatedTitles();
      }

      notify(`已更新「${label}」模型配置`);
    } catch (e) {
      notify(`保存失败：${String(e)}`, "error");
    } finally {
      savingKey.set(null);
    }
  }

  return (
    <View class="rounded-2xl border border-border bg-card p-5 gap-3.5">
      <View class="flex-row items-center justify-between gap-2">
        <View class="flex-row items-center gap-2">
          <Ico icon={Layers} size={14} class={SIP_ACCENT.icon} />
          <Text class="text-[14px] font-semibold text-foreground">
            按场景分配模型
          </Text>
          <Text class="text-[12px] text-muted-foreground">
            · 按场景单独指定服务商与模型
          </Text>
        </View>
      </View>

      <If when={unhealthyAuxiliaryTasks().length > 0}>
        <View
          testID="auxiliary-model-health-notice"
          class="rounded-xl border border-amber-300/70 dark:border-amber-800/70 bg-amber-50/70 dark:bg-amber-950/30 p-3 gap-2"
        >
          <View class="flex-row items-center justify-between gap-2">
            <Text class="text-[12.5px] font-semibold text-amber-900 dark:text-amber-200">
              后台轻量 AI 任务运行异常（已自动保护冷却）
            </Text>
            <SipButton
              label="恢复重试"
              size="xs"
              variant="secondary"
              onPress={() => {
                auxiliaryModelHealth.resetAll();
                notify("已重置后台 AI 健康状态，后续请求将重新尝试");
              }}
            />
          </View>
          <View class="gap-1">
            <Each of={unhealthyAuxiliaryTasks()}>
              {(task) => (
                <Text class="text-[11.5px] text-amber-800 dark:text-amber-300/90">
                  · {task().label}（{task().status === "paused" ? "已暂停冷却" : "连续失败提醒"}）：{task().reason}
                </Text>
              )}
            </Each>
          </View>
        </View>
      </If>

      <View class="rounded-xl border border-border bg-sidebar overflow-hidden">
        <Each of={[...SCENARIO_ROWS]}>
          {(row, idx) => {
            const isDefaultRow = () => row().id === "default";
            const googleKey = () => row().googleModeKey;
            const supportsGoogle = () => Boolean(googleKey());
            const isGoogleTranslate = () => {
              const gk = googleKey();
              if (!gk) return false;
              const explicit = sub()[gk];
              if (explicit === "google") return true;
              if (gk === "titleTranslateMode" && explicit === undefined) {
                const tp = sub().titleProvider;
                const tm = sub().titleModel;
                const hasTitleCfg =
                  (typeof tp === "string" && tp.trim().length > 0) ||
                  (typeof tm === "string" && tm.trim().length > 0);
                return !hasTitleCfg;
              }
              if (gk === "bilingualTranslateMode" && explicit === undefined) {
                const bp = sub().bilingualProvider;
                const hasBp = typeof bp === "string" && bp.trim().length > 0;
                return !hasBp && sub().translateMode === "google";
              }
              return false;
            };

            const rawProvVal = (): string => {
              const v = sub()[row().pKey];
              return typeof v === "string" ? v : "";
            };

            const effProviderId = (): string => {
              if (isDefaultRow()) return defaultProviderId();
              return rawProvVal() || defaultProviderId();
            };

            const providerPickerVal = () => {
              if (isGoogleTranslate()) return "__google__";
              if (isDefaultRow()) return defaultProviderId();
              return rawProvVal() || "__default__";
            };

            const providerDisplay = () => {
              if (isGoogleTranslate()) return "免费翻译（B站/微软/谷歌）";
              if (isDefaultRow()) return providerLabel(defaultProviderId());
              if (!rawProvVal()) return `跟随默认（${providerLabel(defaultProviderId())}）`;
              return providerLabel(rawProvVal());
            };

            const providerOptions = computed<PickerOption[]>(() => {
              const opts: PickerOption[] = [];
              if (!isDefaultRow()) {
                opts.push({
                  value: "__default__",
                  label: `跟随全局默认（${providerLabel(defaultProviderId())}）`,
                });
              }
              if (supportsGoogle()) {
                opts.push({
                  value: "__google__",
                  label: "免费翻译（B站/微软/谷歌）",
                  sub: "免 Key 免费，优先 B 站翻译模型",
                });
              }
              const base = baseProviderChoices();
              const cur = rawProvVal();
              if (cur && !base.some((x) => x.value === cur)) {
                opts.push({ value: cur, label: providerLabel(cur) });
              }
              opts.push(...base);
              return opts;
            });

            const rawModelVal = () => {
              const v = sub()[row().mKey];
              return typeof v === "string" ? normalizeModelId(effProviderId(), v) : "";
            };

            const fallbackModelName = () => {
              if (!isDefaultRow() && !rawProvVal() && defaultModelId()) {
                return defaultModelId();
              }
              return providerDefaultModel(effProviderId()) || "Agent 默认";
            };

            const modelDisplay = () => {
              if (isGoogleTranslate()) return "免模型配置";
              const raw = rawModelVal();
              if (raw) return splitModelId(raw).shortName;
              const fb = fallbackModelName();
              return `默认（${splitModelId(fb).shortName}）`;
            };

            const modelOptions = computed<PickerOption[]>(() => {
              const pid = effProviderId();
              const list = modelOptionsForProvider(pid, rawModelVal());
              const opts: PickerOption[] = [
                {
                  value: "",
                  label: `跟随默认（${splitModelId(fallbackModelName()).shortName}）`,
                },
              ];
              for (const id of list) {
                const parts = splitModelId(id);
                opts.push({
                  value: id,
                  label: parts.shortName,
                  sub: parts.namespace || undefined,
                });
              }
              return opts;
            });

            const rawEffortVal = () => {
              const v = sub()[row().eKey];
              return typeof v === "string" ? v.trim() : "";
            };

            const availableEfforts = computed<string[]>(() => {
              if (isGoogleTranslate()) return [];
              const effModel = rawModelVal() || (!isDefaultRow() && !rawProvVal() ? defaultModelId() : "");
              return effortsForProviderModel(effProviderId(), effModel);
            });

            const effortOptions = computed<PickerOption[]>(() => [
              { value: "", label: "默认" },
              ...availableEfforts().map((lvl) => ({ value: lvl, label: lvl })),
            ]);

            return (
              <View
                class={
                  idx() > 0
                    ? "flex-row items-center justify-between gap-3 border-t border-border px-3.5 py-2.5"
                    : "flex-row items-center justify-between gap-3 px-3.5 py-2.5"
                }
              >
                <View class="flex-1 min-w-0 gap-0.5">
                  <View class="flex-row items-center gap-1.5">
                    <Ico
                      icon={effProviderId().startsWith("cli-") && !isGoogleTranslate() ? Terminal : Cpu}
                      size={12}
                      class={isDefaultRow() ? SIP_ACCENT.icon : "text-muted-foreground"}
                    />
                    <Text class="text-[12.5px] font-medium text-foreground">
                      {row().title}
                    </Text>
                  </View>
                  <Text class="text-[11px] text-muted-foreground line-clamp-1">{row().desc}</Text>
                </View>

                <View class="flex-row items-center gap-2" style={{ flexShrink: 0 }}>
                  <ScenarioPicker
                    testID={`scenario-provider-${row().id}`}
                    searchTestID={`scenario-provider-search-${row().id}`}
                    optTestIDPrefix={`scenario-provider-opt-${row().id}`}
                    value={providerPickerVal}
                    displayLabel={providerDisplay}
                    options={() => providerOptions()}
                    width={156}
                    onSelect={(val) => {
                      const gk = googleKey();
                      if (val === "__google__" && gk) {
                        void updateScenario(
                          { [gk]: "google", [row().pKey]: "", [row().mKey]: "", [row().eKey]: "" },
                          row().title
                        );
                        return;
                      }
                      const nextP = val === "__default__" ? "" : val;
                      const patch: Record<string, unknown> = {
                        [row().pKey]: nextP,
                        [row().mKey]: "",
                        [row().eKey]: "",
                      };
                      if (gk) {
                        patch[gk] = "auto";
                      }
                      void updateScenario(patch, row().title);
                    }}
                  />
                  <ScenarioPicker
                    testID={`scenario-model-${row().id}`}
                    searchTestID={`scenario-model-search-${row().id}`}
                    optTestIDPrefix={`scenario-model-opt-${row().id}`}
                    value={rawModelVal}
                    displayLabel={modelDisplay}
                    options={() => modelOptions()}
                    disabled={isGoogleTranslate}
                    width={184}
                    onSelect={(val) => {
                      const gk = googleKey();
                      const patch: Record<string, unknown> = {
                        [row().mKey]: val,
                        [row().eKey]: "",
                      };
                      if (gk && isGoogleTranslate()) {
                        patch[gk] = "auto";
                      }
                      void updateScenario(patch, row().title);
                    }}
                  />
                  <If when={availableEfforts().length > 0}>
                    <ScenarioPicker
                      testID={`scenario-effort-${row().id}`}
                      optTestIDPrefix={`scenario-effort-opt-${row().id}`}
                      value={rawEffortVal}
                      displayLabel={() => rawEffortVal() || "推理·默认"}
                      options={() => effortOptions()}
                      width={96}
                      onSelect={(val) => {
                        void updateScenario({ [row().eKey]: val }, row().title);
                      }}
                    />
                  </If>
                </View>
              </View>
            );
          }}
        </Each>
      </View>

      <SettingsImageGenCard />
      <SettingsVideoGenCard />
    </View>
  );
}
