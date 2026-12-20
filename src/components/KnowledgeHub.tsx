/**
 * [INPUT]: appStore 提供 activeChannel、vocabBook、sipSettings、sidebarVisible 与 selectChannel。SIP_ACCENT 与 SIP_LAYOUT 提供统一主题色与顶栏安全间距。
 * [OUTPUT]: exports KnowledgeHub（「知识本」统一工作台壳：顶部单行分段 Tab 栏切换金句 / 生词本 / 学习统计，仅 1 项开启时自动收起 Tab 栏）
 * [POS]: SipShell 主内容区「知识本」容器，收敛原金句/生词本/学习统计三个独立视图
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, Text, View } from "nsh";
import {
  activeChannel,
  selectChannel,
  sidebarVisible,
  sipSettings,
  vocabBook,
} from "../store/appStore";
import { t } from "../utils/i18n";
import { SIP_ACCENT, SIP_LAYOUT } from "../utils/tokens";
import { HighlightsView } from "./HighlightsView";
import {
  BarChart3,
  BookMarked,
  GraduationCap,
  Highlighter,
  Ico,
  PanelLeftClose,
  PanelLeftOpen,
} from "./Icons";
import { StatsView } from "./StatsView";
import { SipTooltip } from "./SipTooltip";
import { VocabView } from "./VocabView";

type KnowledgeTabId = "highlights" | "vocab" | "stats";

export function KnowledgeHub() {
  const dueCount = computed(() => vocabBook()?.stats.dueCount ?? 0);

  const showHighlights = () => sipSettings().showHighlights !== false;
  const showVocab = () => sipSettings().showVocab !== false;
  const showStats = () => sipSettings().showStats !== false;
  const showHubBar = computed(
    () => Number(showHighlights()) + Number(showVocab()) + Number(showStats()) > 1
  );
  const currentTab = computed<KnowledgeTabId>(() => {
    const m = activeChannel().mode;
    if (m === "vocab" || m === "stats") return m;
    return "highlights";
  });

  function switchTab(id: KnowledgeTabId) {
    if (id === "highlights") {
      void selectChannel({ mode: "highlights", label: t("nav.highlightsFull") });
    } else if (id === "vocab") {
      void selectChannel({ mode: "vocab", label: t("nav.vocabFull") });
    } else {
      void selectChannel({ mode: "stats", label: t("nav.stats") });
    }
  }

  return (
    <View testID="knowledge-hub" class="flex-1 flex-col bg-background overflow-hidden">
      <If when={showHubBar()}>
        <View
          desktop={{ windowDrag: true }}
          class="flex-row items-center justify-between border-b border-border bg-background pr-4"
          style={{
            height: SIP_LAYOUT.TOP_BAR_H,
            paddingLeft: sidebarVisible() ? 16 : SIP_LAYOUT.TRAFFIC_LIGHT_SAFE_LEFT,
          }}
        >
          <View class="flex-row items-center gap-3 min-w-0">
            <View
              onPress={() => sidebarVisible.update((v) => !v)}
              role="button"
              accessibilityLabel={sidebarVisible() ? t("common.collapseSidebar") : t("common.expandSidebar")}
              tooltip={<SipTooltip label={() => (sidebarVisible() ? t("common.collapseSidebar") : t("common.expandSidebar"))} />}
              style={{ cursor: "pointer" }}
              class="p-1.5 rounded-md hover:bg-accent active:opacity-75"
            >
              <Ico
                icon={sidebarVisible() ? PanelLeftClose : PanelLeftOpen}
                size={15}
                class="text-muted-foreground"
              />
            </View>
            <View class="flex-row items-center gap-1.5">
              <Ico icon={BookMarked} size={15} class={SIP_ACCENT.icon} />
              <Text class="text-[14.5px] font-semibold text-foreground">{t("knowledge.title")}</Text>
            </View>

            {/* Segmented Tab Strip (zero left vertical bars, zero hover/async layout jitter) */}
            <View class="flex-row items-center gap-0.5 rounded-lg bg-muted p-0.5">
              <If when={showHighlights()}>
                <View
                  testID="knowledge-tab-highlights"
                  onPress={() => switchTab("highlights")}
                  role="button"
                  style={{ cursor: "pointer", minHeight: 26 }}
                  class={
                    currentTab() === "highlights"
                      ? "flex-row items-center gap-1.5 rounded-md bg-card border border-border/80 px-2.5 py-0.5 shadow-xs"
                      : "flex-row items-center gap-1.5 rounded-md border border-transparent px-2.5 py-0.5 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] active:opacity-75"
                  }
                >
                  <Ico
                    icon={Highlighter}
                    size={12.5}
                    class={currentTab() === "highlights" ? SIP_ACCENT.text : "text-muted-foreground"}
                  />
                  <Text
                    class={
                      currentTab() === "highlights"
                        ? "text-[12px] font-medium text-foreground"
                        : "text-[12px] text-muted-foreground"
                    }
                  >
                    {t("knowledge.highlights")}
                  </Text>
                </View>
              </If>

              <If when={showVocab()}>
                <View
                  testID="knowledge-tab-vocab"
                  onPress={() => switchTab("vocab")}
                  role="button"
                  style={{ cursor: "pointer", minHeight: 26 }}
                  class={
                    currentTab() === "vocab"
                      ? "flex-row items-center gap-1.5 rounded-md bg-card border border-border/80 px-2.5 py-0.5 shadow-xs"
                      : "flex-row items-center gap-1.5 rounded-md border border-transparent px-2.5 py-0.5 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] active:opacity-75"
                  }
                >
                  <Ico
                    icon={GraduationCap}
                    size={12.5}
                    class={currentTab() === "vocab" ? SIP_ACCENT.text : "text-muted-foreground"}
                  />
                  <Text
                    class={
                      currentTab() === "vocab"
                        ? "text-[12px] font-medium text-foreground"
                        : "text-[12px] text-muted-foreground"
                    }
                  >
                    {t("knowledge.vocab")}
                  </Text>
                  <If when={dueCount() > 0}>
                    <Text class="text-[11px] font-mono text-muted-foreground/80">
                      {dueCount()}
                    </Text>
                  </If>
                </View>
              </If>

              <If when={showStats()}>
                <View
                  testID="knowledge-tab-stats"
                  onPress={() => switchTab("stats")}
                  role="button"
                  style={{ cursor: "pointer", minHeight: 26 }}
                  class={
                    currentTab() === "stats"
                      ? "flex-row items-center gap-1.5 rounded-md bg-card border border-border/80 px-2.5 py-0.5 shadow-xs"
                      : "flex-row items-center gap-1.5 rounded-md border border-transparent px-2.5 py-0.5 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] active:opacity-75"
                  }
                >
                  <Ico
                    icon={BarChart3}
                    size={12.5}
                    class={currentTab() === "stats" ? SIP_ACCENT.text : "text-muted-foreground"}
                  />
                  <Text
                    class={
                      currentTab() === "stats"
                        ? "text-[12px] font-medium text-foreground"
                        : "text-[12px] text-muted-foreground"
                    }
                  >
                    {t("knowledge.stats")}
                  </Text>
                </View>
              </If>
            </View>
          </View>
        </View>
      </If>

      <If when={currentTab() === "highlights"}>
        <HighlightsView embedded={showHubBar()} />
      </If>
      <If when={currentTab() === "vocab"}>
        <VocabView embedded={showHubBar()} />
      </If>
      <If when={currentTab() === "stats"}>
        <StatsView embedded={showHubBar()} />
      </If>
    </View>
  );
}
