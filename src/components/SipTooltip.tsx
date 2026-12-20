/**
 * [INPUT]: os 提供运行平台。depends on nsh primitives (Text, View) and Tooltip / TooltipProps from "nsh/base"
 * [OUTPUT]: isMacPlatform 选择快捷键标记。exports SipTooltip (with SipTooltipProps) and formatPlatformShortcut, a custom theme-aware floating tooltip pill supporting cross-platform monospaced keyboard shortcut keycaps and zero hover jitter
 * [POS]: Shared custom tooltip primitive replacing native OS/browser tooltips across all icon-only toolbar controls, collapsed navigation rails, and compact icon buttons
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Text, View } from "nsh";
import { Tooltip, type TooltipProps } from "nsh/base";
import { platform } from "os";

export function isMacPlatform(): boolean {
  try {
    const os = platform();
    if (os) return os === "macos" || os === "darwin";
  } catch {
    // Fallback below for non-OS environments
  }
  const nav = (globalThis as { navigator?: { userAgent?: string; platform?: string } }).navigator;
  const ua = `${nav?.platform ?? ""} ${nav?.userAgent ?? ""}`;
  if (!ua.trim()) return true;
  return /Mac|iPhone|iPad|iPod/i.test(ua);
}

/**
 * Formats platform-aware shortcut tokens into clean keycap strings.
 * Examples: "Mod+Shift+K" -> ["⌘", "⇧", "K"] on macOS, ["Ctrl", "Shift", "K"] elsewhere.
 */
export function formatPlatformShortcut(shortcut: string, mac = isMacPlatform()): string[] {
  const raw = shortcut.trim();
  if (!raw) return [];
  if (!raw.includes("+")) {
    return [raw];
  }
  const mapToken = (tok: string): string => {
    const lower = tok.trim().toLowerCase();
    if (lower === "mod" || lower === "cmdorctrl" || lower === "cmd" || lower === "meta") {
      return mac ? "⌘" : "Ctrl";
    }
    if (lower === "ctrl" || lower === "control") return mac ? "⌃" : "Ctrl";
    if (lower === "shift") return mac ? "⇧" : "Shift";
    if (lower === "alt" || lower === "option") return mac ? "⌥" : "Alt";
    if (lower === "enter" || lower === "return") return mac ? "↵" : "Enter";
    if (lower === "esc" || lower === "escape") return "Esc";
    return tok.trim();
  };
  return raw
    .split("+")
    .map(mapToken)
    .filter(Boolean);
}

export interface SipTooltipProps {
  /** Primary tooltip text (string or reactive getter). */
  label: string | (() => string);
  /** Optional keyboard shortcut badge (e.g. "S", "R", "⌘K", "Mod+Shift+K"). */
  shortcut?: string | (() => string | undefined);
  /** Preferred side relative to the trigger (default "bottom"). */
  placement?: TooltipProps["placement"];
  /** Alignment along the chosen placement axis (default "center"). */
  align?: TooltipProps["align"];
  /** Pixel gap between trigger and bubble (default 6). */
  offset?: number;
  /** Hover delay in milliseconds before showing (default 260). */
  delay?: number;
  /** Disable tooltip display (e.g. while an anchored popover menu is open). */
  disabled?: boolean | (() => boolean);
}

/**
 * Custom Sip-styled tooltip bubble powered by NSH's `<Tooltip>` portal layer.
 * Keeps trigger geometry immutable (zero hover jitter) and auto-flips near viewport edges.
 */
export function SipTooltip(props: SipTooltipProps) {
  const resolvedLabel = () =>
    typeof props.label === "function" ? props.label() : props.label;
  const resolvedShortcut = () =>
    typeof props.shortcut === "function" ? props.shortcut() : props.shortcut;
  const resolvedDisabled = () =>
    typeof props.disabled === "function" ? props.disabled() : Boolean(props.disabled);
  const shortcutDisplay = () => {
    const s = resolvedShortcut();
    if (!s) return "";
    const mac = isMacPlatform();
    const keys = formatPlatformShortcut(s, mac);
    return mac ? keys.join("") : keys.join("+");
  };

  return (
    <Tooltip
      placement={props.placement ?? "bottom"}
      align={props.align ?? "center"}
      offset={props.offset ?? 6}
      margin={8}
      delay={props.delay ?? 260}
      disabled={resolvedDisabled()}
      class="flex-row items-center gap-1.5 rounded-lg border border-transparent dark:border-border bg-primary dark:bg-popover px-2.5 py-1 shadow-md"
    >
      <Text class="text-[11.5px] leading-[16px] font-medium text-primary-foreground dark:text-foreground">
        {resolvedLabel()}
      </Text>
      <If when={Boolean(shortcutDisplay())}>
        <View class="rounded bg-white/15 dark:bg-muted px-1.5 py-0.5">
          <Text class="text-[10px] leading-[12px] font-mono text-primary-foreground/85 dark:text-muted-foreground">
            {shortcutDisplay()}
          </Text>
        </View>
      </If>
    </Tooltip>
  );
}
