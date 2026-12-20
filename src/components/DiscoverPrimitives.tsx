/**
 * [INPUT]: depends on nsh primitives (Image, Text, View), Input from "nsh/base", Icons, SipButton, SipTooltip, and tokens (SIP_ACCENT)
 * [OUTPUT]: exports shared Discover UI primitives (DiscoverSectionHeader, DiscoverToolbar, DiscoverFilterInput, DiscoverMonogram, DiscoverSourceCard, DiscoverNoticeBar, cleanTemplateDescription, formatCleanHost, chunkRows)
 * [POS]: Unified editorial directory design system shared across DiscoverView, WechatCatalogPanel, DiscoverBooksPanel, DiscoverSocialTab, and DiscoverManageTab
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Image, Text, View } from "nsh";
import { Input } from "nsh/base";
import { Check, Ico, Search, X } from "./Icons";
import { SipButton } from "./SipButton";

export function chunkRows<T>(list: T[], cols: number): T[][] {
  const rows: T[][] = [];
  for (let i = 0; i < list.length; i += cols) {
    rows.push(list.slice(i, i + cols));
  }
  return rows;
}

/**
 * Strip repetitive boilerplate copy (e.g. BestBlogs default template) so cards stay crisp and scannable.
 */
export function cleanTemplateDescription(
  description?: string | null,
  subtitle?: string | null,
): { badge?: string; summary: string } {
  const rawDesc = (description ?? "").trim();
  const rawSub = (subtitle ?? "").trim();

  if (
    rawDesc.includes("BestBlogs 公开维护的免费微信公众号 RSS 源") ||
    rawSub === "BestBlogs 精选公众号"
  ) {
    const cleaned = rawDesc
      .replace(/BestBlogs\s*公开维护的免费微信公众号\s*RSS\s*源[，,。.\s]*免登录直订[。.\s]*/g, "")
      .trim();
    return {
      badge: "BestBlogs 免费源",
      summary: cleaned,
    };
  }

  return {
    badge: rawSub || undefined,
    summary: rawDesc,
  };
}

/**
 * Turn verbose feed URLs into clean, readable host/path labels for subscription lists.
 */
export function formatCleanHost(url: string): string {
  const raw = (url ?? "").trim();
  if (!raw) return "";
  if (raw.startsWith("wechat-mp://")) return "微信公众号直连";
  try {
    const u = new URL(raw.startsWith("http") ? raw : `https://${raw}`);
    const host = u.hostname.replace(/^www\./, "");
    const path = u.pathname && u.pathname !== "/" ? u.pathname.replace(/\/$/, "") : "";
    if (!path || path.length > 28) return host;
    return `${host}${path}`;
  } catch {
    return raw.replace(/^https?:\/\//, "").slice(0, 42);
  }
}

const MONOGRAM_TONES = [
  { bg: "bg-muted", text: "text-foreground" },
  { bg: "bg-sip-dot/12", text: "text-sip-accent" },
  { bg: "bg-muted/80", text: "text-muted-foreground" },
] as const;

function pickTone(seed: string) {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return MONOGRAM_TONES[hash % MONOGRAM_TONES.length];
}

/**
 * Calm editorial monogram or icon anchor for directory cards without avatars.
 */
export function DiscoverMonogram(props: {
  name: string;
  icon?: string;
  size?: number;
  tone?: "auto" | "wechat" | "accent" | "neutral";
  rounded?: "xl" | "full";
}) {
  const sz = props.size ?? 36;
  const radius = props.rounded === "full" ? "rounded-full" : "rounded-xl";
  const tone =
    props.tone === "wechat"
      ? { bg: "bg-emerald-500/10 dark:bg-emerald-400/12", text: "text-emerald-700 dark:text-emerald-300" }
      : props.tone === "accent"
        ? { bg: "bg-sip-dot/10", text: "text-sip-accent" }
        : props.tone === "neutral"
          ? { bg: "bg-muted", text: "text-muted-foreground" }
          : pickTone(props.name || "S");
  const initial = (props.name || "?").trim().slice(0, 1).toUpperCase();

  return (
    <View
      class={`items-center justify-center ${radius} ${tone.bg}`}
      style={{ width: sz, height: sz, flexShrink: 0 }}
    >
      <If
        when={Boolean(props.icon)}
        else={
          <Text class={`text-[13px] font-semibold ${tone.text}`}>
            {initial}
          </Text>
        }
      >
        <Ico icon={props.icon!} size={Math.round(sz * 0.44)} class={tone.text} />
      </If>
    </View>
  );
}

/**
 * Standardized editorial section header with optional subtitle and right ghost action.
 */
export function DiscoverSectionHeader(props: {
  title: string;
  subtitle?: string;
  actionLabel?: string;
  actionAccent?: boolean;
  actionTestID?: string;
  onAction?: () => void;
}) {
  return (
    <View class="flex-row items-end justify-between gap-3">
      <View class="flex-1 min-w-0 flex-col gap-0.5">
        <Text class="text-[15px] font-semibold tracking-tight text-foreground">
          {props.title}
        </Text>
        <If when={Boolean(props.subtitle)}>
          <Text class="text-[12px] text-muted-foreground line-clamp-1">
            {props.subtitle}
          </Text>
        </If>
      </View>
      <If when={Boolean(props.actionLabel && props.onAction)}>
        <View
          testID={props.actionTestID}
          onPress={props.onAction}
          role="button"
          style={{ cursor: "pointer", flexShrink: 0 }}
          class="rounded-lg px-2 py-1 hover:bg-accent active:opacity-75"
        >
          <Text
            class={
              props.actionAccent
                ? "text-[12px] font-medium text-sip-accent"
                : "text-[12px] text-muted-foreground"
            }
          >
            {props.actionLabel}
          </Text>
        </View>
      </If>
    </View>
  );
}

/**
 * Unified bordered search/filter input used inside Discover sub-tabs.
 */
export function DiscoverFilterInput(props: {
  value: () => string;
  onChange: (value: string) => void;
  onSubmit?: () => void;
  placeholder: string | (() => string);
  testID?: string;
  width?: number;
}) {
  const placeholderText = () =>
    typeof props.placeholder === "function" ? props.placeholder() : props.placeholder;

  return (
    <View
      class="flex-row items-center gap-2 rounded-xl border border-border bg-card px-3 py-1.5"
      style={props.width ? { width: props.width } : { flex: 1, minWidth: 180 }}
    >
      <Ico icon={Search} size={13} class="text-muted-foreground" />
      <View class="flex-1 min-w-0">
        <Input
          testID={props.testID}
          value={props.value()}
          placeholder={placeholderText()}
          onChange={(e) => props.onChange(e.value)}
          onSubmit={props.onSubmit}
          class="w-full text-[12.5px] text-foreground"
        />
      </View>
      <If when={props.value().trim() !== ""}>
        <View
          onPress={() => props.onChange("")}
          role="button"
          accessibilityLabel="清空筛选"
          style={{ cursor: "pointer" }}
          class="p-0.5 rounded hover:bg-accent active:opacity-75"
        >
          <Ico icon={X} size={12} class="text-muted-foreground" />
        </View>
      </If>
    </View>
  );
}

/**
 * Calm contextual notice/status strip (login prompts, connected import bars, direct entries).
 */
export function DiscoverNoticeBar(props: {
  testID?: string;
  message: string | (() => string);
  actionLabel?: string | (() => string);
  actionTestID?: string;
  actionVariant?: "primary" | "secondary";
  onAction?: () => void;
}) {
  const text = () => (typeof props.message === "function" ? props.message() : props.message);
  return (
    <View
      testID={props.testID}
      class="flex-row items-center justify-between gap-3 rounded-xl border border-border bg-sidebar px-3.5 py-2.5"
    >
      <Text class="flex-1 min-w-0 text-[12px] leading-[17px] text-muted-foreground">
        {text()}
      </Text>
      <If when={Boolean(props.actionLabel && props.onAction)}>
        <View style={{ flexShrink: 0 }}>
          <SipButton
            testID={props.actionTestID}
            size="xs"
            variant={props.actionVariant ?? "secondary"}
            label={props.actionLabel!}
            onPress={props.onAction!}
          />
        </View>
      </If>
    </View>
  );
}

/**
 * Unified 2-column editorial directory card for RSS blogs, WeChat accounts, Qiaomu sources, and Social creators.
 * Clicking the card body opens PreviewDrawer; right slot holds a single zero-jitter SipButton.
 */
export function DiscoverSourceCard(props: {
  title: string;
  badge?: string;
  badgePillClass?: string;
  badgeTextClass?: string;
  meta?: string;
  summary?: string;
  avatar?: string | null;
  icon?: string;
  monogramTone?: "auto" | "wechat" | "accent" | "neutral";
  avatarRounded?: "xl" | "full";
  subscribed: () => boolean;
  busy: () => boolean;
  subscribeLabel?: string;
  subscribedLabel?: string;
  subTestID?: string;
  onPreview: () => void;
  onSubscribe: () => void;
  onOpenSubscribed?: () => void;
}) {
  const roundedClass = props.avatarRounded === "full" ? "rounded-full" : "rounded-xl";
  const hasSecondaryLine = () => Boolean(props.meta || props.summary);

  return (
    <View class="flex-1 min-w-0 flex-row items-center justify-between gap-3 rounded-xl border border-border bg-card px-3.5 py-3 hover:bg-accent">
      <View
        onPress={props.onPreview}
        role="button"
        style={{ cursor: "pointer" }}
        class="flex-1 min-w-0 flex-row items-center gap-3 overflow-hidden active:opacity-75"
      >
        <If
          when={Boolean(props.avatar)}
          else={
            <DiscoverMonogram
              name={props.title}
              icon={props.icon}
              size={36}
              tone={props.monogramTone ?? "auto"}
              rounded={props.avatarRounded ?? "xl"}
            />
          }
        >
          <Image
            src={props.avatar!}
            class={`${roundedClass} bg-muted object-cover border border-border/60`}
            style={{ width: 36, height: 36, flexShrink: 0 }}
          />
        </If>

        <View class="flex-1 min-w-0 flex-col gap-0.5 overflow-hidden">
          <View class="flex-row items-center gap-1.5 min-w-0">
            <Text class="line-clamp-1 text-[13.5px] font-semibold text-foreground shrink">
              {props.title}
            </Text>
            <If when={Boolean(props.badge)}>
              <View
                class={`rounded-md px-1.5 py-0.5 ${props.badgePillClass ?? "bg-muted"}`}
                style={{ flexShrink: 0 }}
              >
                <Text
                  class={`text-[10px] font-medium ${props.badgeTextClass ?? "text-muted-foreground"}`}
                >
                  {props.badge}
                </Text>
              </View>
            </If>
          </View>

          <If when={Boolean(props.meta)}>
            <Text class="line-clamp-1 text-[11.5px] text-muted-foreground">
              {props.meta}
            </Text>
          </If>

          <If when={Boolean(props.summary)}>
            <Text class="line-clamp-2 text-[12px] leading-[17px] text-muted-foreground">
              {props.summary}
            </Text>
          </If>

          <If when={!hasSecondaryLine()}>
            <Text class="line-clamp-1 text-[11.5px] text-muted-foreground/80">
              点击预览最新内容
            </Text>
          </If>
        </View>
      </View>

      <View style={{ flexShrink: 0 }}>
        <If
          when={props.subscribed()}
          else={
            <SipButton
              testID={props.subTestID}
              size="xs"
              variant="primary"
              minWidth={56}
              label={props.subscribeLabel ?? "订阅"}
              loadingLabel="订阅中…"
              loading={props.busy}
              onPress={props.onSubscribe}
            />
          }
        >
          <SipButton
            testID={props.subTestID}
            size="xs"
            variant="success"
            icon={Check}
            minWidth={64}
            label={props.subscribedLabel ?? "已订阅"}
            loading={props.busy}
            onPress={() => {
              if (props.onOpenSubscribed) props.onOpenSubscribed();
              else props.onSubscribe();
            }}
          />
        </If>
      </View>
    </View>
  );
}
