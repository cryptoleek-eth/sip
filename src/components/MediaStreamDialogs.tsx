/**
 * [INPUT]: depends on nsh (Clipboard, computed, Text, View, type Signal), Input from "nsh/base", MediaEpisode type, SIP_ACCENT token, Icons, PlatformIcon, SipButton, SipDialog
 * [OUTPUT]: exports MediaLinkImportDialog, MediaRenameDialog, and MediaDeleteDialog providing unified SipDialog-styled link import (with bordered input, clipboard paste, live platform detection, and scannable platform chips), episode rename, and local media deletion
 * [POS]: Dedicated dialog collection mounted by StreamList for media stream management actions
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Clipboard, computed, Text, View, type Signal } from "nsh";
import { Input } from "nsh/base";
import type { MediaEpisode } from "../types";
import { SIP_ACCENT } from "../utils/tokens";
import { CheckCircle2, Ico, Link2, Trash2, X } from "./Icons";
import { PlatformIcon } from "./PlatformIcon";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";

interface DetectedPlatform {
  label: string;
  platformKey?: string;
}

const SUPPORTED_PLATFORM_CHIPS: Array<{ label: string; platformKey?: string }> = [
  { label: "YouTube" },
  { label: "B站", platformKey: "bilibili" },
  { label: "小宇宙" },
  { label: "TED", platformKey: "ted" },
  { label: "X 视频", platformKey: "x" },
  { label: "Vimeo" },
  { label: "SoundCloud" },
  { label: "等 1,800+ 站点" },
];

function detectMediaPlatform(rawUrl: string): DetectedPlatform | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (lower.includes("youtube.com") || lower.includes("youtu.be")) {
    return { label: "YouTube" };
  }
  if (lower.includes("bilibili.com") || lower.includes("b23.tv")) {
    return { label: "B站", platformKey: "bilibili" };
  }
  if (lower.includes("xiaoyuzhoufm.com")) {
    return { label: "小宇宙" };
  }
  if (lower.includes("ted.com")) {
    return { label: "TED", platformKey: "ted" };
  }
  if (lower.includes("x.com") || lower.includes("twitter.com")) {
    return { label: "X 视频", platformKey: "x" };
  }
  if (lower.includes("vimeo.com")) {
    return { label: "Vimeo" };
  }
  if (lower.includes("soundcloud.com")) {
    return { label: "SoundCloud" };
  }
  if (lower.includes("podcasts.apple.com")) {
    return { label: "Apple Podcasts" };
  }
  if (lower.startsWith("http://") || lower.startsWith("https://")) {
    return { label: "通用音视频链接" };
  }
  return null;
}

export interface MediaLinkImportDialogProps {
  open: Signal<boolean>;
  url: Signal<string>;
  busy: Signal<boolean>;
  error: Signal<string | null>;
  onSubmit: () => void;
}

export function MediaLinkImportDialog(props: MediaLinkImportDialogProps) {
  const detected = computed(() => detectMediaPlatform(props.url()));
  const hasValue = computed(() => props.url().trim().length > 0);

  function handleClose() {
    if (!props.busy()) props.open.set(false);
  }

  async function pasteFromClipboard() {
    if (props.busy()) return;
    try {
      const text = (await Clipboard.readText())?.trim() ?? "";
      if (!text) {
        props.error.set("剪贴板里暂时没有可粘贴的链接。");
        return;
      }
      props.url.set(text);
      props.error.set(null);
    } catch {
      props.error.set("无法读取剪贴板，请直接按 Command+V 粘贴。");
    }
  }

  return (
    <SipDialog
      testID="media-link-import-dialog"
      open={props.open}
      title="粘贴音视频链接导入"
      subtitle="自动解析单集音频、视频与字幕，直接加入视听库"
      titleLeading={
        <View class="w-8 h-8 rounded-xl border border-border bg-card items-center justify-center">
          <Ico icon={Link2} size={15} strokeWidth={1.9} class={SIP_ACCENT.icon} />
        </View>
      }
      size="md"
      closeDisabled={() => props.busy()}
      onClose={handleClose}
      bodyClass="px-5 py-4 gap-3.5"
      footerLeft={
        <SipButton
          size="sm"
          variant="ghost"
          label="取消"
          disabled={() => props.busy()}
          onPress={handleClose}
        />
      }
      footerRight={
        <SipButton
          testID="media-link-import-submit"
          size="sm"
          variant="primary"
          label="导入并打开"
          loadingLabel="解析导入中…"
          loading={() => props.busy()}
          disabled={() => !hasValue() || props.busy()}
          onPress={props.onSubmit}
        />
      }
    >
      {/* Link Input Field */}
      <View class="gap-1.5">
        <View class="flex-row items-center justify-between gap-2">
          <Text class="text-[12px] font-medium text-foreground">单集链接</Text>
          <If
            when={Boolean(detected())}
            else={
              <Text class="text-[11px] text-muted-foreground">
                按 Enter 立即导入
              </Text>
            }
          >
            <View class="flex-row items-center gap-1.5 rounded-full border border-border bg-card px-2 py-0.5">
              <If
                when={Boolean(detected()?.platformKey)}
                else={
                  <Ico
                    icon={CheckCircle2}
                    size={11}
                    class="text-[#16A34A] dark:text-[#4ADE80]"
                  />
                }
              >
                <PlatformIcon
                  platform={detected()?.platformKey}
                  size={12}
                  variant="glyph"
                />
              </If>
              <Text class="text-[11px] font-medium text-foreground">
                已识别 · {detected()?.label}
              </Text>
            </View>
          </If>
        </View>

        <View
          class={`flex-row items-center gap-2 rounded-xl border bg-card px-3 py-2 ${
            props.error()
              ? "border-[#EF4444]/60 dark:border-[#F87171]/60"
              : "border-border"
          }`}
        >
          <Ico icon={Link2} size={14} class="text-muted-foreground" />
          <View class="flex-1 min-w-0">
            <Input
              testID="media-link-import-input"
              autoFocus
              value={props.url()}
              onChange={(e) => {
                props.url.set(e.value);
                props.error.set(null);
              }}
              onSubmit={props.onSubmit}
              placeholder="粘贴 YouTube、B站、小宇宙或音频链接…"
              class="w-full text-[13px] text-foreground"
            />
          </View>
          <If
            when={hasValue()}
            else={
              <View
                testID="media-link-import-paste"
                role="button"
                accessibilityLabel="从剪贴板粘贴链接"
                onPress={() => void pasteFromClipboard()}
                style={{ cursor: props.busy() ? "not-allowed" : "pointer", flexShrink: 0 }}
                class={`px-2 py-1 rounded-md border border-border bg-muted/60 ${
                  props.busy()
                    ? "opacity-40"
                    : "hover:bg-accent active:opacity-75"
                }`}
              >
                <Text class="text-[11px] font-medium text-foreground">粘贴</Text>
              </View>
            }
          >
            <View
              testID="media-link-import-clear"
              role="button"
              accessibilityLabel="清空链接"
              onPress={() => {
                if (props.busy()) return;
                props.url.set("");
                props.error.set(null);
              }}
              style={{ cursor: props.busy() ? "not-allowed" : "pointer", flexShrink: 0 }}
              class={`w-6 h-6 rounded-md items-center justify-center ${
                props.busy()
                  ? "opacity-40"
                  : "hover:bg-accent active:opacity-75"
              }`}
            >
              <Ico icon={X} size={13} class="text-muted-foreground" />
            </View>
          </If>
        </View>
      </View>

      {/* Inline Error Banner */}
      <If when={Boolean(props.error())}>
        <View class="rounded-xl border border-[#FCA5A5]/70 dark:border-[#7F1D1D] bg-[#FEF2F2] dark:bg-[#2A1215] px-3 py-2">
          <Text class="text-[12px] leading-[18px] text-[#B91C1C] dark:text-[#FCA5A5]">
            {props.error()}
          </Text>
        </View>
      </If>

      {/* Supported Platforms Summary Card */}
      <View class="rounded-xl border border-border bg-muted/45 px-3.5 py-3 gap-2">
        <Text class="text-[11px] font-medium text-muted-foreground">
          支持的主流平台
        </Text>
        <View class="flex-row flex-wrap items-center gap-1.5">
          {SUPPORTED_PLATFORM_CHIPS.map((chip) => (
            <View
              class="flex-row items-center gap-1.5 rounded-lg border border-border/80 bg-card px-2 py-1"
            >
              <If when={Boolean(chip.platformKey)}>
                <PlatformIcon
                  platform={chip.platformKey}
                  size={12}
                  variant="glyph"
                />
              </If>
              <Text class="text-[11px] text-foreground/85">{chip.label}</Text>
            </View>
          ))}
        </View>
        <Text class="text-[11px] leading-[16px] text-muted-foreground">
          支持视频页、播客单集与公开音频直链；导入后自动匹配字幕或按需转写。
        </Text>
      </View>
    </SipDialog>
  );
}

export interface MediaRenameDialogProps {
  target: Signal<MediaEpisode | null>;
  draft: Signal<string>;
  busy: Signal<boolean>;
  onSubmit: () => void;
}

export function MediaRenameDialog(props: MediaRenameDialogProps) {
  function handleClose() {
    if (!props.busy()) props.target.set(null);
  }

  return (
    <SipDialog
      open={() => Boolean(props.target())}
      title="重命名单集标题"
      subtitle="留空保存将恢复原始标题"
      size="sm"
      closeDisabled={() => props.busy()}
      onClose={handleClose}
      bodyClass="px-5 py-4 gap-3"
      footerLeft={
        <SipButton
          size="sm"
          variant="ghost"
          label="取消"
          disabled={() => props.busy()}
          onPress={handleClose}
        />
      }
      footerRight={
        <SipButton
          size="sm"
          variant="primary"
          label="保存"
          loadingLabel="保存中…"
          loading={() => props.busy()}
          disabled={() => props.busy()}
          onPress={props.onSubmit}
        />
      }
    >
      <View class="flex-row items-center gap-2 rounded-xl border border-border bg-card px-3 py-2">
        <View class="flex-1 min-w-0">
          <Input
            autoFocus
            value={props.draft()}
            onChange={(e) => props.draft.set(e.value)}
            onSubmit={props.onSubmit}
            placeholder="输入新标题（留空恢复原标题）"
            class="w-full text-[13px] text-foreground"
          />
        </View>
        <If when={props.draft().trim().length > 0}>
          <View
            role="button"
            accessibilityLabel="清空标题"
            onPress={() => {
              if (!props.busy()) props.draft.set("");
            }}
            style={{ cursor: props.busy() ? "not-allowed" : "pointer", flexShrink: 0 }}
            class="w-6 h-6 rounded-md items-center justify-center hover:bg-accent active:opacity-75"
          >
            <Ico icon={X} size={13} class="text-muted-foreground" />
          </View>
        </If>
      </View>
    </SipDialog>
  );
}

export interface MediaDeleteDialogProps {
  target: Signal<MediaEpisode | null>;
  busy: Signal<boolean>;
  onDelete: (deleteManagedCopy: boolean) => void;
}

export function MediaDeleteDialog(props: MediaDeleteDialogProps) {
  function handleClose() {
    if (!props.busy()) props.target.set(null);
  }

  return (
    <SipDialog
      open={() => Boolean(props.target())}
      title="移除本地音视频"
      subtitle="仅引用模式永远不会删除你的原始文件"
      size="sm"
      closeDisabled={() => props.busy()}
      onClose={handleClose}
      bodyClass="px-5 py-4 gap-3"
      footerLeft={
        <SipButton
          size="sm"
          variant="ghost"
          label="取消"
          disabled={() => props.busy()}
          onPress={handleClose}
        />
      }
      footerRight={
        <>
          <SipButton
            size="sm"
            variant="secondary"
            label="仅移除记录"
            disabled={() => props.busy()}
            onPress={() => props.onDelete(false)}
          />
          <SipButton
            size="sm"
            variant="danger"
            icon={Trash2}
            label="移除并删除副本"
            loadingLabel="移除中…"
            loading={() => props.busy()}
            disabled={() => props.busy()}
            onPress={() => props.onDelete(true)}
          />
        </>
      }
    >
      <View class="rounded-xl border border-border bg-card px-3.5 py-3 gap-1">
        <Text class="text-[11px] font-medium text-muted-foreground">
          即将移除的本地单集
        </Text>
        <Text class="text-[13px] font-medium text-foreground line-clamp-2">
          {props.target()?.title ?? ""}
        </Text>
      </View>
    </SipDialog>
  );
}
