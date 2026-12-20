/**
 * [INPUT]: depends on nsh primitives (Clipboard, computed, Image, Scroll, signal, Text, Video, View), nsh/base Input, sipApi, appStore (notify), briefingVideo store, Icons (zero sparkles), SipDialog, SipButton, SipTooltip
 * [OUTPUT]: exports BriefingVideoStudioDialog — Screening Room modal pairing adaptive <Video> playback, interactive news chapter strip, and one-click "跳进原文细品" on the left with a 2-tab right sidebar ("分镜与微调" with reshoot/reframe/restyle and "转发与发布" with MP4/cover export, Finder reveal, 5-platform social copy, and reference list copy)
 * [POS]: Post-generation review, surgical refinement, and publishing hub for 今日细品 video editions
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Clipboard, computed, Image, Scroll, signal, Text, Video, View } from "nsh";
import { Input } from "nsh/base";
import { sipApi } from "../api/client";
import { notify } from "../store/appStore";
import {
  briefingVideoByDate,
  briefingVideoPrefs,
  briefingVideoStudioOpen,
  briefingVideoStudioVariantKey,
  closeBriefingVideoStudio,
  formatShortDuration,
  launchBriefingVideo,
  openBriefingVideoSetup,
} from "../store/briefingVideo";
import type {
  BriefingVideoSceneDetail,
  BriefingVideoVariant,
  DailyBriefingPayload,
} from "../types";
import { SIP_ACCENT } from "../utils/tokens";
import type { BriefingOpenTarget } from "./DailyBriefingPanel";
import {
  BookOpen,
  Clapperboard,
  Copy,
  Download,
  FolderOpen,
  Ico,
  ImageIcon,
  PenLine,
  RefreshCw,
} from "./Icons";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";

interface BriefingVideoStudioDialogProps {
  briefing: () => DailyBriefingPayload | null;
  onOpenArticleInPlace: (target: BriefingOpenTarget) => void;
}

const SOCIAL_PLATFORMS = [
  { key: "channels", label: "视频号" },
  { key: "xhs", label: "小红书" },
  { key: "douyin", label: "抖音" },
  { key: "x", label: "X" },
  { key: "bilibili", label: "B站" },
] as const;

type SocialKey = (typeof SOCIAL_PLATFORMS)[number]["key"];

export function BriefingVideoStudioDialog(props: BriefingVideoStudioDialogProps) {
  const rightTab = signal<"storyboard" | "share">("storyboard");
  const activeSceneIdx = signal(0);
  const reshootIdx = signal<number | null>(null);
  const reshootNote = signal("");
  const socialPlatform = signal<SocialKey>("channels");
  const exportingMp4 = signal(false);
  const exportingCover = signal(false);
  const copiedKey = signal<string | null>(null);

  const curBriefing = () => props.briefing();
  const stateForDate = () => {
    const b = curBriefing();
    return b ? briefingVideoByDate()[b.date] ?? null : null;
  };
  const variants = () => stateForDate()?.variants ?? [];
  const activeVariant = computed<BriefingVideoVariant | null>(() => {
    const list = variants();
    if (list.length === 0) return null;
    const key = briefingVideoStudioVariantKey();
    if (key) {
      const hit = list.find((v) => v.key === key);
      if (hit) return hit;
    }
    return list.find((v) => !v.singleItemId) ?? list[0] ?? null;
  });

  const isPortrait = () => {
    const v = activeVariant();
    if (!v) return true;
    return v.aspectRatio === "9:16" || v.aspectRatio === "3:4" || v.height > v.width;
  };

  const activeScene = computed<BriefingVideoSceneDetail | null>(() => {
    const v = activeVariant();
    if (!v || v.scenes.length === 0) return null;
    const idx = Math.max(0, Math.min(activeSceneIdx(), v.scenes.length - 1));
    return v.scenes[idx] ?? null;
  });

  function resolveArticleTarget(itemId?: string | null): BriefingOpenTarget | null {
    const b = curBriefing();
    if (!b || !itemId) return null;
    const deep = b.deepReads.find((d) => d.id === itemId);
    if (deep) {
      return {
        kind: "deep",
        id: deep.id,
        title: deep.title,
        badge: deep.tag || "必精读",
      };
    }
    const brief = b.briefs.find((q) => q.id === itemId);
    if (brief) {
      return {
        kind: "brief",
        id: brief.id,
        title: brief.headline,
        badge: brief.group || "速览展开",
      };
    }
    return null;
  }

  function flashCopied(key: string, text: string, label: string) {
    if (!text.trim()) return;
    void Clipboard.write({ text });
    copiedKey.set(key);
    notify(`已复制${label}`);
    setTimeout(() => {
      if (copiedKey() === key) copiedKey.set(null);
    }, 1800);
  }

  async function handleExportMp4() {
    const v = activeVariant();
    if (!v || exportingMp4()) return;
    exportingMp4.set(true);
    try {
      const res = await sipApi.exportChatVideo({
        path: v.mp4Path || v.mp4Url,
        title: v.title,
      });
      notify(`已导出 MP4 到下载文件夹：${res.path}`);
    } catch (e) {
      notify(`导出 MP4 失败：${String(e).replace(/^Error:\s*/, "")}`, "error");
    } finally {
      exportingMp4.set(false);
    }
  }

  async function handleExportCover() {
    const v = activeVariant();
    if (!v || exportingCover()) return;
    exportingCover.set(true);
    try {
      const res = await sipApi.exportBriefingVideoCover({
        path: v.posterPath || v.posterUrl,
        title: v.title,
      });
      notify(`已保存封面图到下载文件夹：${res.path}`);
    } catch (e) {
      notify(`保存封面失败：${String(e).replace(/^Error:\s*/, "")}`, "error");
    } finally {
      exportingCover.set(false);
    }
  }

  async function handleRevealKit() {
    const v = activeVariant();
    if (!v) return;
    try {
      await sipApi.revealChatVideo(v.mp4Path || v.mp4Url, true);
    } catch (e) {
      notify(`打开目录失败：${String(e).replace(/^Error:\s*/, "")}`, "error");
    }
  }

  async function handleRerender() {
    const v = activeVariant();
    const b = curBriefing();
    if (!v || !b) return;
    const fmt =
      v.format === "full_edition" || v.format === "fast_landscape"
        ? v.format
        : "fast_vertical";
    const ratio =
      v.aspectRatio === "16:9" || v.aspectRatio === "3:4" || v.aspectRatio === "1:1"
        ? v.aspectRatio
        : "9:16";
    closeBriefingVideoStudio();
    await launchBriefingVideo({
      date: b.date,
      title: `${v.title} · 重新渲染`,
      params: {
        date: b.date,
        format: fmt,
        aspectRatio: ratio,
        singleItemId: v.singleItemId ?? null,
        selectedItemIds: v.selectedItemIds,
        reuseAction: {
          mode: "reframe",
          sourceJobId: v.jobId,
          aspectRatio: ratio,
        },
      },
    });
  }

  async function handleReframe() {
    const v = activeVariant();
    const b = curBriefing();
    if (!v || !b) return;
    const nextRatio = isPortrait() ? "16:9" : "9:16";
    closeBriefingVideoStudio();
    await launchBriefingVideo({
      date: b.date,
      title: `${b.headline} · ${nextRatio}`,
      params: {
        date: b.date,
        format: nextRatio === "16:9" ? "fast_landscape" : "fast_vertical",
        aspectRatio: nextRatio,
        singleItemId: v.singleItemId ?? null,
        selectedItemIds: v.selectedItemIds,
        reuseAction: {
          mode: "reframe",
          sourceJobId: v.jobId,
          aspectRatio: nextRatio,
        },
      },
    });
  }

  async function handleRestyle() {
    const v = activeVariant();
    const b = curBriefing();
    if (!v || !b) return;
    closeBriefingVideoStudio();
    await launchBriefingVideo({
      date: b.date,
      title: `${v.title} · 换风格`,
      params: {
        date: b.date,
        format: (v.format === "full_edition" || v.format === "fast_landscape"
          ? v.format
          : "fast_vertical"),
        aspectRatio: (v.aspectRatio === "16:9" || v.aspectRatio === "3:4" || v.aspectRatio === "1:1"
          ? v.aspectRatio
          : "9:16"),
        singleItemId: v.singleItemId ?? null,
        selectedItemIds: v.selectedItemIds,
        visualStyle: briefingVideoPrefs().visualStyle,
        reuseAction: {
          mode: "restyle",
          sourceJobId: v.jobId,
        },
      },
    });
  }

  async function handleReshoot(sceneIndex: number) {
    const v = activeVariant();
    const b = curBriefing();
    const note = reshootNote().trim();
    if (!v || !b || !note) return;
    reshootIdx.set(null);
    reshootNote.set("");
    closeBriefingVideoStudio();
    await launchBriefingVideo({
      date: b.date,
      title: `重做第 ${sceneIndex + 1} 镜 · ${note}`,
      params: {
        date: b.date,
        format: (v.format === "full_edition" || v.format === "fast_landscape"
          ? v.format
          : "fast_vertical"),
        aspectRatio: (v.aspectRatio === "16:9" || v.aspectRatio === "3:4" || v.aspectRatio === "1:1"
          ? v.aspectRatio
          : "9:16"),
        singleItemId: v.singleItemId ?? null,
        selectedItemIds: v.selectedItemIds,
        reuseAction: {
          mode: "reshoot",
          sourceJobId: v.jobId,
          sceneIndex,
          refineInstruction: note,
        },
      },
    });
  }

  const activeSocialText = () => {
    const v = activeVariant();
    if (!v?.social) return "";
    const raw = v.social[socialPlatform()] ?? "";
    const tags = (v.social.tags ?? [])
      .map((t) => `#${t.replace(/^#/, "")}`)
      .join(" ");
    return raw ? (tags ? `${raw}\n\n${tags}` : raw) : "";
  };

  return (
    <SipDialog
      open={briefingVideoStudioOpen}
      onClose={closeBriefingVideoStudio}
      width={940}
      maxHeight="90%"
      testID="briefing-video-studio-dialog"
      title={() => activeVariant()?.title || "今日细品 · 放映室"}
      subtitle={() => {
        const v = activeVariant();
        if (!v) return "";
        return `${v.aspectRatio} · ${formatShortDuration(v.durationSec)} · ${v.width}×${v.height} · ${v.fps}fps`;
      }}
      titleLeading={
        <View class="w-8 h-8 rounded-lg bg-secondary items-center justify-center">
          <Ico icon={Clapperboard} size={15} class={SIP_ACCENT.icon} />
        </View>
      }
      headerExtra={
        <View class="flex-row items-center gap-1.5 mr-2">
          <Each of={variants()}>
            {(item) => {
              const selected = () => activeVariant()?.key === item().key;
              return (
                <View
                  role="button"
                  onPress={() => {
                    briefingVideoStudioVariantKey.set(item().key);
                    activeSceneIdx.set(0);
                  }}
                  style={{ cursor: "pointer" }}
                  class={
                    selected()
                      ? "rounded-lg bg-primary px-2.5 py-1"
                      : "rounded-lg bg-secondary px-2.5 py-1 hover:bg-muted active:opacity-75"
                  }
                >
                  <Text
                    class={
                      selected()
                        ? "text-[11px] font-medium text-primary-foreground"
                        : "text-[11px] font-medium text-foreground"
                    }
                  >
                    {item().singleItemId ? "单篇" : item().aspectRatio}
                  </Text>
                </View>
              );
            }}
          </Each>
          <SipButton
            size="xs"
            variant="secondary"
            icon={RefreshCw}
            label="重新生成"
            tooltip="重新配置参数并从头生成新版视频"
            onPress={() => {
              closeBriefingVideoStudio();
              openBriefingVideoSetup(null);
            }}
          />
        </View>
      }
    >
      <If when={Boolean(stateForDate()?.isStale)}>
        <View class="flex-row items-center justify-between gap-2 rounded-xl bg-amber-500/10 border border-amber-500/25 px-3 py-2 mb-3">
          <Text class="text-[11.5px] text-foreground">
            本期简报内容已调整，当前视频基于较早版本生成。
          </Text>
          <SipButton
            size="xs"
            variant="secondary"
            label="按最新重制"
            onPress={() => {
              closeBriefingVideoStudio();
              openBriefingVideoSetup(null);
            }}
          />
        </View>
      </If>

      <If when={Boolean(activeVariant())}>
        <View class="flex-row gap-4" style={{ minHeight: 460 }}>
          {/* Left Column: Video Player + Chapter Strip + Jump to Original */}
          <View class="gap-3" style={{ flex: 5.5, minWidth: 0 }}>
            <View
              class="rounded-2xl border border-border bg-black/95 overflow-hidden items-center justify-center"
              style={{ height: 348 }}
            >
              <Video
                src={activeVariant()?.mp4Url ?? ""}
                poster={activeVariant()?.posterUrl || undefined}
                controls={true}
                paused={true}
                style={{
                  width: isPortrait() ? 200 : "100%",
                  height: isPortrait() ? 344 : 344,
                }}
              />
            </View>

            {/* Interactive Chapter Pills */}
            <If when={(activeVariant()?.scenes.length ?? 0) > 0}>
              <View class="gap-1.5">
                <Text class="text-[11px] font-medium text-muted-foreground">
                  章节导览（点击查看对应原文）
                </Text>
                <View class="flex-row flex-wrap gap-1.5">
                  <Each of={activeVariant()?.scenes ?? []}>
                    {(scene, idx) => {
                      const active = () => activeSceneIdx() === idx();
                      return (
                        <View
                          role="button"
                          onPress={() => activeSceneIdx.set(idx())}
                          style={{ cursor: "pointer" }}
                          class={
                            active()
                              ? "rounded-lg border border-primary bg-primary/10 px-2 py-1"
                              : "rounded-lg border border-border bg-card px-2 py-1 hover:bg-secondary active:opacity-75"
                          }
                        >
                          <Text class="text-[10.5px] text-foreground line-clamp-1">
                            {formatShortDuration(scene().startSec)} · {scene().headline}
                          </Text>
                        </View>
                      );
                    }}
                  </Each>
                </View>
              </View>
            </If>

            {/* Linked Original Article Card (Zero left vertical bar!) */}
            <If when={Boolean(activeScene())}>
              <View class="rounded-xl border border-border bg-secondary/25 px-3 py-2.5 flex-row items-center justify-between gap-3">
                <View class="flex-1 min-w-0 gap-0.5">
                  <Text class="text-[10.5px] text-muted-foreground">
                    {[
                      activeScene()?.chapterLabel,
                      activeScene()?.sourceCredit,
                      activeScene()
                        ? `${formatShortDuration(activeScene()!.startSec)}–${formatShortDuration(activeScene()!.endSec)}`
                        : "",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </Text>
                  <Text class="text-[12px] font-medium text-foreground line-clamp-1">
                    {activeScene()?.headline ?? ""}
                  </Text>
                </View>
                <If when={Boolean(resolveArticleTarget(activeScene()?.itemId))}>
                  <SipButton
                    size="xs"
                    variant="primary"
                    icon={BookOpen}
                    label="跳进原文细品"
                    onPress={() => {
                      const target = resolveArticleTarget(activeScene()?.itemId);
                      if (!target) return;
                      closeBriefingVideoStudio();
                      props.onOpenArticleInPlace(target);
                    }}
                  />
                </If>
              </View>
            </If>
          </View>

          {/* Right Column: 2 Tabs (Storyboard Refinement / Share & Publish) */}
          <View class="gap-2.5" style={{ flex: 4.5, minWidth: 0 }}>
            <View class="flex-row rounded-xl bg-secondary p-1 gap-1">
              <View
                role="button"
                onPress={() => rightTab.set("storyboard")}
                style={{ cursor: "pointer" }}
                class={
                  rightTab() === "storyboard"
                    ? "flex-1 rounded-lg bg-card py-1.5 items-center shadow-xs"
                    : "flex-1 rounded-lg py-1.5 items-center hover:bg-background/50 active:opacity-75"
                }
              >
                <Text class="text-[11.5px] font-medium text-foreground">分镜与微调</Text>
              </View>
              <View
                role="button"
                onPress={() => rightTab.set("share")}
                style={{ cursor: "pointer" }}
                class={
                  rightTab() === "share"
                    ? "flex-1 rounded-lg bg-card py-1.5 items-center shadow-xs"
                    : "flex-1 rounded-lg py-1.5 items-center hover:bg-background/50 active:opacity-75"
                }
              >
                <Text class="text-[11.5px] font-medium text-foreground">转发与发布</Text>
              </View>
            </View>

            {/* Tab A: Storyboard & Surgical Refinement */}
            <If when={rightTab() === "storyboard"}>
              <View class="flex-row flex-wrap items-center gap-1.5">
                <SipButton
                  size="xs"
                  variant="secondary"
                  icon={RefreshCw}
                  label="重新渲染"
                  tooltip="保留原脚本与配音，用最新引擎快速重新渲染"
                  onPress={() => void handleRerender()}
                />
                <SipButton
                  size="xs"
                  variant="secondary"
                  icon={RefreshCw}
                  label={() => (isPortrait() ? "一键转 16:9 横屏" : "一键转 9:16 竖屏")}
                  tooltip="保留原配音和时间轴，秒换画幅"
                  onPress={() => void handleReframe()}
                />
                <SipButton
                  size="xs"
                  variant="secondary"
                  icon={PenLine}
                  label="换风格重绘"
                  tooltip="保留配音，使用当前风格重绘全片"
                  onPress={() => void handleRestyle()}
                />
              </View>

              <Scroll style={{ height: 420 }}>
                <View class="gap-2 pr-1">
                  <Each of={activeVariant()?.scenes ?? []}>
                    {(scene, idx) => (
                      <View
                        class={
                          activeSceneIdx() === idx()
                            ? "rounded-xl border border-primary/40 bg-card p-2.5 gap-1.5"
                            : "rounded-xl border border-border/80 bg-card p-2.5 gap-1.5"
                        }
                      >
                        <View class="flex-row items-start gap-2">
                          <View
                            style={{ width: 46, height: 34, flexShrink: 0 }}
                            class="rounded-md overflow-hidden border border-border/60 bg-secondary items-center justify-center"
                          >
                            <If
                              when={Boolean(scene().thumbUrl)}
                              else={<Ico icon={ImageIcon} size={12} class="text-muted-foreground" />}
                            >
                              <Image
                                src={scene().thumbUrl!}
                                style={{ width: 46, height: 34 }}
                                class="object-cover"
                              />
                            </If>
                          </View>
                          <View class="flex-1 min-w-0 gap-0.5">
                            <View class="flex-row items-center justify-between gap-1">
                              <Text class="text-[11.5px] font-semibold text-foreground line-clamp-1 flex-1">
                                {idx() + 1}. {scene().headline}
                              </Text>
                              <Text class="text-[10px] font-mono text-muted-foreground">
                                {formatShortDuration(scene().startSec)}
                              </Text>
                            </View>
                            <Text class="text-[10.5px] text-muted-foreground line-clamp-2">
                              {scene().narration}
                            </Text>
                          </View>
                        </View>

                        <View class="flex-row items-center justify-between gap-2">
                          <Text class="text-[10px] text-muted-foreground">
                            {scene().sourceCredit || scene().chapterLabel || scene().shot}
                          </Text>
                          <View class="flex-row items-center gap-1">
                            <If when={Boolean(resolveArticleTarget(scene().itemId))}>
                              <SipButton
                                size="xs"
                                variant="ghost"
                                label="原文"
                                onPress={() => {
                                  const t = resolveArticleTarget(scene().itemId);
                                  if (!t) return;
                                  closeBriefingVideoStudio();
                                  props.onOpenArticleInPlace(t);
                                }}
                              />
                            </If>
                            <SipButton
                              size="xs"
                              variant="ghost"
                              label="单镜重做"
                              onPress={() => {
                                reshootIdx.set(reshootIdx() === idx() ? null : idx());
                                reshootNote.set("");
                              }}
                            />
                          </View>
                        </View>

                        <If when={reshootIdx() === idx()}>
                          <View class="flex-row items-center gap-1.5 pt-1 border-t border-border/60">
                            <View class="flex-1 rounded-md border border-border bg-background px-2 py-1">
                              <Input
                                value={reshootNote()}
                                onChange={(e) => reshootNote.set(e.value)}
                                placeholder="例如：把构图改成左右对比大字"
                                class="text-[11px] text-foreground"
                              />
                            </View>
                            <SipButton
                              size="xs"
                              variant="primary"
                              label="应用"
                              disabled={() => !reshootNote().trim()}
                              onPress={() => void handleReshoot(idx())}
                            />
                          </View>
                        </If>
                      </View>
                    )}
                  </Each>
                </View>
              </Scroll>
            </If>

            {/* Tab B: Share & Publish Kit */}
            <If when={rightTab() === "share"}>
              <View class="flex-row flex-wrap gap-1.5">
                <SipButton
                  size="sm"
                  variant="primary"
                  icon={Download}
                  label="导出 MP4"
                  loading={exportingMp4}
                  loadingLabel="导出中…"
                  onPress={() => void handleExportMp4()}
                />
                <SipButton
                  size="sm"
                  variant="secondary"
                  icon={ImageIcon}
                  label="保存封面"
                  loading={exportingCover}
                  loadingLabel="保存中…"
                  onPress={() => void handleExportCover()}
                />
                <SipButton
                  size="sm"
                  variant="secondary"
                  icon={FolderOpen}
                  label="配套目录"
                  tooltip="在 Finder 打开字幕、封面、文案和分镜稿目录"
                  onPress={() => void handleRevealKit()}
                />
              </View>

              <Scroll style={{ height: 420 }}>
                <View class="gap-3 pr-1">
                  {/* Multi-platform Social Copy */}
                  <View class="rounded-xl border border-border bg-card p-3 gap-2">
                    <View class="flex-row items-center justify-between">
                      <Text class="text-[12px] font-semibold text-foreground">
                        各平台发布文案
                      </Text>
                      <SipButton
                        size="xs"
                        variant="secondary"
                        icon={Copy}
                        done={() => copiedKey() === `social:${socialPlatform()}`}
                        doneLabel="已复制"
                        label="复制文案"
                        disabled={() => !activeSocialText()}
                        onPress={() =>
                          flashCopied(
                            `social:${socialPlatform()}`,
                            activeSocialText(),
                            "平台文案"
                          )
                        }
                      />
                    </View>
                    <View class="flex-row flex-wrap gap-1">
                      {SOCIAL_PLATFORMS.map((p) => (
                        <View
                          role="button"
                          onPress={() => socialPlatform.set(p.key)}
                          style={{ cursor: "pointer" }}
                          class={
                            socialPlatform() === p.key
                              ? "rounded-md bg-primary px-2 py-0.5"
                              : "rounded-md bg-secondary px-2 py-0.5 hover:bg-muted active:opacity-75"
                          }
                        >
                          <Text
                            class={
                              socialPlatform() === p.key
                                ? "text-[10.5px] font-medium text-primary-foreground"
                                : "text-[10.5px] text-foreground"
                            }
                          >
                            {p.label}
                          </Text>
                        </View>
                      ))}
                    </View>
                    <Text class="text-[11.5px] leading-[18px] text-foreground/90">
                      {activeSocialText() || "配套文案已生成，可在「配套目录」的 social.md 查看。"}
                    </Text>
                  </View>

                  {/* Reference List (for pinned comments / WeChat groups) */}
                  <View class="rounded-xl border border-border bg-card p-3 gap-2">
                    <View class="flex-row items-center justify-between">
                      <View>
                        <Text class="text-[12px] font-semibold text-foreground">
                          本期提及原文清单
                        </Text>
                        <Text class="text-[10px] text-muted-foreground">
                          适合发完视频直接贴到评论区置顶或微信群
                        </Text>
                      </View>
                      <SipButton
                        size="xs"
                        variant="secondary"
                        icon={Copy}
                        done={() => copiedKey() === "ref"}
                        doneLabel="已复制"
                        label="一键复制"
                        disabled={() => !activeVariant()?.referenceList?.trim()}
                        onPress={() =>
                          flashCopied(
                            "ref",
                            activeVariant()?.referenceList ?? "",
                            "原文清单"
                          )
                        }
                      />
                    </View>
                    <Text class="text-[11px] leading-[17px] text-muted-foreground">
                      {activeVariant()?.referenceList?.trim() || "暂无原文清单"}
                    </Text>
                  </View>
                </View>
              </Scroll>
            </If>
          </View>
        </View>
      </If>
    </SipDialog>
  );
}
