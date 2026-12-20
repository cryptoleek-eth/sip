/**
 * [INPUT]: depends on nsh primitives (Image, Text, View), appStore (mediaShows, personalFeeds), discoverSearch (isDiscoverSubscribed, normDiscoverUrl, socialTrustTag, LinkDirectSpec), socialMeta (platformBadgeMeta), SipButton, Icons, types
 * [OUTPUT]: exports LinkDirectView, LocalHitsGrid, MediaList, SocialGrid, QiaomuGrid, RssGrid, BooksGrid card renderers (with zero-jitter selectedKey keyboard highlight ring) for CommandSearchCanvas
 * [POS]: Pure presentation card grids extracted from CommandSearchCanvas to keep file sizes modular
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Image, Text, View } from "nsh";
import { mediaShows, personalFeeds } from "../store/appStore";
import type {
  BrainSearchHit,
  DiscoverPreviewTarget,
  DiscoveryItem,
  HackerBookEntry,
  MediaSearchResult,
  QiaomuSource,
  SocialSearchPerson,
} from "../types";
import {
  isDiscoverSubscribed,
  normDiscoverUrl,
  socialTrustTag,
} from "../utils/discoverSearch";
import { platformBadgeMeta } from "../utils/socialMeta";
import { SIP_ACCENT } from "../utils/tokens";
import { SipSpinner } from "./SipArt";
import {
  BookOpen,
  Eye,
  FileText,
  FolderSync,
  Globe,
  Headphones,
  Highlighter,
  Ico,
  Mail,
  MessageCircle,
  Plus,
  Rss,
  Tv,
} from "./Icons";
import { SipButton } from "./SipButton";

export interface SubscribeSourceArgs {
  key: string;
  kind: "media" | "rss" | "social" | "qiaomu";
  url: string;
  label: string;
  group?: string;
  qiaomuSourceId?: string;
}

export interface OpenSubscribedArgs {
  kind: "media" | "rss" | "social" | "qiaomu";
  url: string;
  qiaomuSourceId?: string;
  title: string;
}

function chunkRows<T>(list: T[], cols: number): T[][] {
  const rows: T[][] = [];
  for (let i = 0; i < list.length; i += cols) {
    rows.push(list.slice(i, i + cols));
  }
  return rows;
}

function hitMeta(h: BrainSearchHit): { icon: string; badge: string } {
  switch (h.kind) {
    case "episode":
      return { icon: h.sourceKind === "youtube" ? Tv : Headphones, badge: "单集" };
    case "highlight":
      return { icon: Highlighter, badge: "金句" };
    case "book":
      return { icon: BookOpen, badge: "电子书" };
    case "obsidian":
      return { icon: FolderSync, badge: "笔记" };
    default:
      return { icon: FileText, badge: "文章" };
  }
}

function dividerIcon(div: string): string {
  switch (div) {
    case "微信公众号":
      return MessageCircle;
    case "播客":
      return Headphones;
    case "Newsletter":
      return Mail;
    default:
      return Globe;
  }
}

export function LinkDirectView(props: {
  trimmedQuery: () => string;
  linkSpec: () => {
    normalizedUrl: string;
    kind: "media" | "rss" | "social";
    isSinglePost: boolean;
    previewTarget: DiscoverPreviewTarget;
    singleLabel: string;
    previewLabel: string;
    subscribeLabel: string;
  };
  onLinkSingleRead: (raw: string) => void;
  onPreviewTarget: (target: DiscoverPreviewTarget) => void;
  onLinkSubscribe: (normalizedUrl: string, kind: "media" | "rss" | "social") => void;
  subscribing?: () => boolean;
  selectedKey?: () => string | null;
}) {
  const isBusy = () => Boolean(props.subscribing?.());
  const isSel = (k: string) => props.selectedKey?.() === k;
  return (
    <View class="flex-col gap-3">
      <Text class="text-[12px] font-semibold text-muted-foreground">链接直达</Text>
      <If when={props.linkSpec().isSinglePost}>
        <View
          testID="cmd-link-single"
          onPress={() => props.onLinkSingleRead(props.trimmedQuery())}
          role="button"
          style={{ cursor: "pointer" }}
          class={
            isSel("link:single")
              ? "flex-row items-center justify-between gap-3 rounded-xl border border-sip-dot bg-accent px-4 py-3 active:opacity-80"
              : "flex-row items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3 hover:bg-accent active:opacity-80"
          }
        >
          <View class="flex-row items-center gap-3 flex-1 min-w-0">
            <View class="w-9 h-9 rounded-lg bg-sip-dot/12 items-center justify-center">
              <Ico icon={BookOpen} size={16} class={SIP_ACCENT.icon} />
            </View>
            <View class="flex-1 min-w-0 flex-col gap-0.5">
              <Text class="line-clamp-1 text-[13.5px] font-semibold text-foreground">
                {props.linkSpec().singleLabel}
              </Text>
              <Text class="line-clamp-1 text-[11.5px] text-muted-foreground">
                立即抓取正文并在阅读器中打开
              </Text>
            </View>
          </View>
          <Text class={`text-[11px] font-medium ${SIP_ACCENT.text}`}>精读 →</Text>
        </View>
      </If>

      <View
        testID="cmd-link-preview"
        onPress={() => props.onPreviewTarget(props.linkSpec().previewTarget)}
        role="button"
        style={{ cursor: "pointer" }}
        class={
          isSel("link:preview")
            ? "flex-row items-center justify-between gap-3 rounded-xl border border-sip-dot bg-accent px-4 py-3 active:opacity-80"
            : "flex-row items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3 hover:bg-accent active:opacity-80"
        }
      >
        <View class="flex-row items-center gap-3 flex-1 min-w-0">
          <View class="w-9 h-9 rounded-lg bg-muted items-center justify-center">
            <Ico icon={Eye} size={16} class="text-muted-foreground" />
          </View>
          <View class="flex-1 min-w-0 flex-col gap-0.5">
            <Text class="line-clamp-1 text-[13.5px] font-semibold text-foreground">
              {props.linkSpec().previewLabel}
            </Text>
            <Text class="line-clamp-1 text-[11.5px] text-muted-foreground">
              {props.linkSpec().normalizedUrl}
            </Text>
          </View>
        </View>
        <Text class="text-[11px] font-medium text-muted-foreground">浮层内预览 →</Text>
      </View>

      <View
        testID="cmd-link-subscribe"
        onPress={() => {
          if (isBusy()) return;
          props.onLinkSubscribe(props.linkSpec().normalizedUrl, props.linkSpec().kind);
        }}
        role="button"
        style={{ cursor: isBusy() ? "not-allowed" : "pointer" }}
        class={`flex-row items-center justify-between gap-3 rounded-xl border ${
          isSel("link:subscribe") ? "border-sip-dot bg-accent" : "border-border bg-card"
        } px-4 py-3 ${
          isBusy() ? "opacity-75" : "hover:bg-accent active:opacity-80"
        }`}
      >
        <View class="flex-row items-center gap-3 flex-1 min-w-0">
          <View class="w-9 h-9 rounded-lg bg-muted items-center justify-center">
            <If
              when={isBusy()}
              else={<Ico icon={Plus} size={16} class="text-foreground" />}
            >
              <SipSpinner size={15} color={SIP_ACCENT.mark} />
            </If>
          </View>
          <View class="flex-1 min-w-0 flex-col gap-0.5">
            <Text class="line-clamp-1 text-[13.5px] font-semibold text-foreground">
              {props.linkSpec().subscribeLabel}
            </Text>
            <Text class="line-clamp-1 text-[11.5px] text-muted-foreground">
              订阅后自动拉取最新内容并打开频道
            </Text>
          </View>
        </View>
        <Text class="text-[11px] font-medium text-foreground">
          {isBusy() ? "订阅中…" : "订阅"}
        </Text>
      </View>
    </View>
  );
}

export function LocalHitsGrid(props: {
  items: () => BrainSearchHit[];
  onOpenLocalHit: (hit: BrainSearchHit) => void;
  selectedKey?: () => string | null;
}) {
  return (
    <View class="flex-col gap-2.5">
      <Each of={chunkRows(props.items(), 2)}>
        {(row) => (
          <View class="flex-row gap-3">
            <Each of={row()}>
              {(h) => {
                const meta = hitMeta(h());
                const navKey = () => `local:${h().kind}:${h().id}`;
                const isSel = () => props.selectedKey?.() === navKey();
                return (
                  <View
                    testID={`cmd-hit-${h().kind}-${h().id}`}
                    onPress={() => props.onOpenLocalHit(h())}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class={
                      isSel()
                        ? "flex-1 min-w-0 flex-row items-start gap-2.5 rounded-xl border border-sip-dot bg-accent px-3.5 py-2.5 active:opacity-80"
                        : "flex-1 min-w-0 flex-row items-start gap-2.5 rounded-xl border border-border bg-card px-3.5 py-2.5 hover:bg-accent active:opacity-80"
                    }
                  >
                    <View class="w-7 h-7 rounded-lg bg-muted items-center justify-center mt-0.5" style={{ flexShrink: 0 }}>
                      <Ico icon={meta.icon} size={13} class="text-muted-foreground" />
                    </View>
                    <View class="flex-1 min-w-0 flex-col gap-0.5">
                      <View class="flex-row items-center gap-1.5">
                        <Text class="line-clamp-1 text-[13px] font-semibold text-foreground flex-1">
                          {h().title || h().snippet}
                        </Text>
                        <View class="rounded bg-muted px-1.5 py-0.5" style={{ flexShrink: 0 }}>
                          <Text class="text-[10px] font-medium text-muted-foreground">
                            {meta.badge}
                          </Text>
                        </View>
                      </View>
                      <If when={Boolean(h().subtitle)}>
                        <Text class="line-clamp-1 text-[11.5px] text-muted-foreground">
                          {h().subtitle}
                        </Text>
                      </If>
                      <If when={Boolean(h().snippet) && h().snippet !== h().title}>
                        <Text class="line-clamp-1 text-[11.5px] text-muted-foreground">
                          {h().snippet}
                        </Text>
                      </If>
                    </View>
                  </View>
                );
              }}
            </Each>
            <If when={row().length < 2}>
              <View class="flex-1" />
            </If>
          </View>
        )}
      </Each>
    </View>
  );
}

export function MediaList(props: {
  items: () => MediaSearchResult[];
  subscribingKey: () => string | null;
  onPreviewTarget: (target: DiscoverPreviewTarget) => void;
  onSubscribeSource: (opts: SubscribeSourceArgs) => void;
  onOpenSubscribedChannel: (opts: OpenSubscribedArgs) => void;
  selectedKey?: () => string | null;
}) {
  return (
    <View class="flex-col gap-2">
      <Each of={props.items()}>
        {(r) => {
          const sub = () =>
            isDiscoverSubscribed(r().feedUrl, "media", mediaShows(), personalFeeds());
          const uKey = normDiscoverUrl(r().feedUrl);
          const key = `media:${uKey}`;
          const isSel = () => props.selectedKey?.() === key;
          const previewTarget: DiscoverPreviewTarget = {
            kind: "media",
            input: r().feedUrl,
            title: r().title,
            subtitle: r().author,
            intro: r().intro,
            cover: r().cover,
            isVideo: r().isVideo,
            hasDeep: r().hasDeep,
          };
          return (
            <View
              class={
                isSel()
                  ? "flex-row items-center justify-between gap-3 rounded-xl border border-sip-dot bg-accent px-3.5 py-2.5"
                  : "flex-row items-center justify-between gap-3 rounded-xl border border-border bg-card px-3.5 py-2.5 hover:bg-accent"
              }
            >
              <View
                onPress={() => props.onPreviewTarget(previewTarget)}
                role="button"
                style={{ cursor: "pointer" }}
                class="flex-1 min-w-0 flex-row items-center gap-3 overflow-hidden active:opacity-75"
              >
                <If
                  when={r().cover}
                  else={
                    <View class="w-11 h-11 rounded-lg bg-muted items-center justify-center border border-border" style={{ flexShrink: 0 }}>
                      <Ico
                        icon={r().isVideo ? Tv : Headphones}
                        size={17}
                        class="text-muted-foreground"
                      />
                    </View>
                  }
                >
                  {(img) => (
                    <Image
                      src={img()}
                      class="rounded-lg border border-black/5 bg-muted"
                      style={{ width: 44, height: 44, flexShrink: 0 }}
                    />
                  )}
                </If>
                <View class="flex-1 min-w-0 flex-col gap-0.5">
                  <View class="flex-row items-center gap-1.5">
                    <Text class="line-clamp-1 text-[13.5px] font-semibold text-foreground">
                      {r().title}
                    </Text>
                    <Text class="text-[11px] text-muted-foreground" style={{ flexShrink: 0 }}>
                      {r().isVideo ? "· 视频" : "· 播客"}
                    </Text>
                  </View>
                  <Text class="line-clamp-1 text-[12px] text-muted-foreground">
                    {r().episodes
                      ? `${r().author || "播客"} · ${r().episodes} 期`
                      : r().author || (r().isVideo ? "YouTube 频道" : "播客")}
                  </Text>
                </View>
              </View>
              <View class="flex-row items-center gap-1.5" style={{ flexShrink: 0 }}>
                <SipButton
                  size="xs"
                  variant="secondary"
                  icon={Eye}
                  label="预览"
                  testID={`cmd-discover-preview-media-${uKey}`}
                  onPress={() => props.onPreviewTarget(previewTarget)}
                />
                <SipButton
                  size="xs"
                  variant="primary"
                  icon={Plus}
                  label="订阅"
                  loading={() => props.subscribingKey() === key}
                  loadingLabel="订阅中…"
                  done={sub}
                  doneLabel="已订阅"
                  testID={`cmd-discover-sub-media-${uKey}`}
                  onPress={() => {
                    if (sub()) {
                      props.onOpenSubscribedChannel({
                        kind: "media",
                        url: r().feedUrl,
                        title: r().title,
                      });
                    } else {
                      props.onSubscribeSource({
                        key,
                        kind: "media",
                        url: r().feedUrl,
                        label: r().title,
                      });
                    }
                  }}
                />
              </View>
            </View>
          );
        }}
      </Each>
    </View>
  );
}

export function SocialGrid(props: {
  items: () => SocialSearchPerson[];
  subscribingKey: () => string | null;
  onPreviewTarget: (target: DiscoverPreviewTarget) => void;
  onSubscribeSource: (opts: SubscribeSourceArgs) => void;
  onOpenSubscribedChannel: (opts: OpenSubscribedArgs) => void;
  selectedKey?: () => string | null;
}) {
  return (
    <View class="flex-col gap-2.5">
      <Each of={chunkRows(props.items(), 2)}>
        {(row) => (
          <View class="flex-row gap-3">
            <Each of={row()}>
              {(p) => {
                const sub = () =>
                  isDiscoverSubscribed(p().inputUrl, "social", mediaShows(), personalFeeds());
                const badge = platformBadgeMeta(p().platform);
                const trust = socialTrustTag(p());
                const key = `soc:${p().platform}:${p().id}`;
                const isSel = () => props.selectedKey?.() === key;
                const previewTarget: DiscoverPreviewTarget = {
                  kind: "social",
                  input: p().inputUrl,
                  title: p().name,
                  platform: p().platform,
                  handle: p().handle,
                  avatar: p().avatar,
                  bio: p().bio,
                };
                return (
                  <View
                    class={
                      isSel()
                        ? "flex-1 min-w-0 flex-row items-center justify-between gap-2.5 rounded-xl border border-sip-dot bg-accent px-3.5 py-2.5"
                        : "flex-1 min-w-0 flex-row items-center justify-between gap-2.5 rounded-xl border border-border bg-card px-3.5 py-2.5 hover:bg-accent"
                    }
                  >
                    <View
                      onPress={() => props.onPreviewTarget(previewTarget)}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class="flex-1 min-w-0 flex-row items-center gap-2.5 overflow-hidden active:opacity-75"
                    >
                      <If
                        when={p().avatar}
                        else={
                          <View class="w-9 h-9 rounded-full bg-muted items-center justify-center border border-border" style={{ flexShrink: 0 }}>
                            <Text class="text-[12.5px] font-semibold text-sip-accent">
                              {p().name.slice(0, 1).toUpperCase()}
                            </Text>
                          </View>
                        }
                      >
                        {(av) => (
                          <Image
                            src={av()}
                            class="rounded-full bg-muted"
                            style={{ width: 36, height: 36, flexShrink: 0 }}
                          />
                        )}
                      </If>
                      <View class="flex-1 min-w-0 flex-col gap-0.5 overflow-hidden">
                        <View class="flex-row items-center gap-1.5">
                          <Text class="line-clamp-1 text-[13.5px] font-semibold text-foreground">
                            {p().name}
                          </Text>
                          <View class={`rounded px-1.5 py-0.5 ${badge.pillClass}`} style={{ flexShrink: 0 }}>
                            <Text class={`text-[10px] font-medium ${badge.textClass}`}>
                              {badge.label}
                            </Text>
                          </View>
                          <If when={trust !== null}>
                            <View
                              class={
                                trust?.tone === "curated"
                                  ? "rounded bg-[#FFF3E6] dark:bg-[#322315] px-1.5 py-0.5"
                                  : trust?.tone === "verified"
                                    ? "rounded bg-[#EBF5FF] dark:bg-[#17283D] px-1.5 py-0.5"
                                    : "rounded bg-muted px-1.5 py-0.5"
                              }
                              style={{ flexShrink: 0 }}
                            >
                              <Text
                                class={
                                  trust?.tone === "curated"
                                    ? "text-[10px] font-medium text-[#C85A11] dark:text-[#FDBA74]"
                                    : trust?.tone === "verified"
                                      ? "text-[10px] font-medium text-[#1D4ED8] dark:text-[#93C5FD]"
                                      : "text-[10px] font-medium text-muted-foreground"
                                }
                              >
                                {trust?.label ?? ""}
                              </Text>
                            </View>
                          </If>
                        </View>
                        <Text class="line-clamp-1 text-[11.5px] text-muted-foreground">
                          {[p().handle, p().followers].filter(Boolean).join(" · ")}
                        </Text>
                        <If when={p().bio !== ""}>
                          <Text class="line-clamp-1 text-[11.5px] text-muted-foreground">
                            {p().bio}
                          </Text>
                        </If>
                      </View>
                    </View>
                    <View class="flex-row items-center gap-1.5" style={{ flexShrink: 0 }}>
                      <SipButton
                        size="xs"
                        variant="secondary"
                        label="预览"
                        testID={`cmd-discover-preview-soc-${p().platform}-${p().id}`}
                        onPress={() => props.onPreviewTarget(previewTarget)}
                      />
                      <SipButton
                        size="xs"
                        variant="primary"
                        icon={Plus}
                        label="订阅"
                        loading={() => props.subscribingKey() === key}
                        loadingLabel="订阅中…"
                        done={sub}
                        doneLabel="已订阅"
                        testID={`cmd-discover-sub-soc-${p().platform}-${p().id}`}
                        onPress={() => {
                          if (sub()) {
                            props.onOpenSubscribedChannel({
                              kind: "social",
                              url: p().inputUrl,
                              title: p().name,
                            });
                          } else {
                            props.onSubscribeSource({
                              key,
                              kind: "social",
                              url: p().inputUrl,
                              label: p().name,
                            });
                          }
                        }}
                      />
                    </View>
                  </View>
                );
              }}
            </Each>
            <If when={row().length < 2}>
              <View class="flex-1" />
            </If>
          </View>
        )}
      </Each>
    </View>
  );
}

export function QiaomuGrid(props: {
  items: () => QiaomuSource[];
  subscribingKey: () => string | null;
  onPreviewTarget: (target: DiscoverPreviewTarget) => void;
  onSubscribeSource: (opts: SubscribeSourceArgs) => void;
  onOpenSubscribedChannel: (opts: OpenSubscribedArgs) => void;
  selectedKey?: () => string | null;
}) {
  return (
    <View class="flex-col gap-2.5">
      <Each of={chunkRows(props.items(), 2)}>
        {(row) => (
          <View class="flex-row gap-3">
            <Each of={row()}>
              {(src) => {
                const sub = () => src().subscribed !== false;
                const key = `qm:${src().id}`;
                const isSel = () => props.selectedKey?.() === key;
                const previewTarget: DiscoverPreviewTarget = {
                  kind: "qiaomu",
                  sourceId: src().id,
                  title: src().name,
                  divider: src().divider,
                  siteUrl: src().siteUrl,
                };
                return (
                  <View
                    class={
                      isSel()
                        ? "flex-1 min-w-0 flex-row items-center justify-between gap-2.5 rounded-xl border border-sip-dot bg-accent px-3.5 py-2.5"
                        : "flex-1 min-w-0 flex-row items-center justify-between gap-2.5 rounded-xl border border-border bg-card px-3.5 py-2.5 hover:bg-accent"
                    }
                  >
                    <View
                      onPress={() => props.onPreviewTarget(previewTarget)}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class="flex-1 min-w-0 flex-row items-center gap-2.5 overflow-hidden active:opacity-75"
                    >
                      <View class="w-8 h-8 rounded-lg bg-muted items-center justify-center" style={{ flexShrink: 0 }}>
                        <Ico icon={dividerIcon(src().divider)} size={14} class="text-sip-accent" />
                      </View>
                      <View class="flex-1 min-w-0 flex-col gap-0.5">
                        <Text class="line-clamp-1 text-[13.5px] font-semibold text-foreground">
                          {src().name}
                        </Text>
                        <Text class="line-clamp-2 text-[11.5px] leading-[16px] text-muted-foreground">
                          {src().description?.trim()
                            ? `${src().divider} · ${src().description!.trim()}`
                            : `乔木精选 · ${src().divider}`}
                        </Text>
                      </View>
                    </View>
                    <View class="flex-row items-center gap-1.5" style={{ flexShrink: 0 }}>
                      <SipButton
                        size="xs"
                        variant="secondary"
                        label="预览"
                        testID={`cmd-discover-preview-qm-${src().id}`}
                        onPress={() => props.onPreviewTarget(previewTarget)}
                      />
                      <SipButton
                        size="xs"
                        variant="primary"
                        icon={Plus}
                        label="订阅"
                        loading={() => props.subscribingKey() === key}
                        loadingLabel="订阅中…"
                        done={sub}
                        doneLabel="已订阅"
                        testID={`cmd-discover-sub-qm-${src().id}`}
                        onPress={() => {
                          if (sub()) {
                            props.onOpenSubscribedChannel({
                              kind: "qiaomu",
                              url: src().siteUrl || "",
                              qiaomuSourceId: src().id,
                              title: src().name,
                            });
                          } else {
                            props.onSubscribeSource({
                              key,
                              kind: "qiaomu",
                              url: src().siteUrl || "",
                              qiaomuSourceId: src().id,
                              label: src().name,
                            });
                          }
                        }}
                      />
                    </View>
                  </View>
                );
              }}
            </Each>
            <If when={row().length < 2}>
              <View class="flex-1" />
            </If>
          </View>
        )}
      </Each>
    </View>
  );
}

export function RssGrid(props: {
  items: () => DiscoveryItem[];
  subscribingKey: () => string | null;
  onPreviewTarget: (target: DiscoverPreviewTarget) => void;
  onSubscribeSource: (opts: SubscribeSourceArgs) => void;
  onOpenSubscribedChannel: (opts: OpenSubscribedArgs) => void;
  selectedKey?: () => string | null;
}) {
  return (
    <View class="flex-col gap-2.5">
      <Each of={chunkRows(props.items(), 2)}>
        {(row) => (
          <View class="flex-row gap-3">
            <Each of={row()}>
              {(item) => {
                const sub = () =>
                  isDiscoverSubscribed(item().url, "rss", mediaShows(), personalFeeds());
                const key = `rss:${normDiscoverUrl(item().url)}`;
                const isSel = () => props.selectedKey?.() === key;
                const previewTarget: DiscoverPreviewTarget = {
                  kind: "rss",
                  url: item().url,
                  title: item().name,
                  subtitle: item().subtitle,
                  description: item().description,
                };
                return (
                  <View
                    class={
                      isSel()
                        ? "flex-1 min-w-0 flex-row items-center justify-between gap-2.5 rounded-xl border border-sip-dot bg-accent px-3.5 py-2.5"
                        : "flex-1 min-w-0 flex-row items-center justify-between gap-2.5 rounded-xl border border-border bg-card px-3.5 py-2.5 hover:bg-accent"
                    }
                  >
                    <View
                      onPress={() => props.onPreviewTarget(previewTarget)}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class="flex-1 min-w-0 flex-col gap-0.5 overflow-hidden active:opacity-75"
                    >
                      <View class="flex-row items-center gap-1.5">
                        <Ico icon={Rss} size={13} class="text-muted-foreground" />
                        <Text class="line-clamp-1 text-[13.5px] font-semibold text-foreground flex-1">
                          {item().name}
                        </Text>
                      </View>
                      <Text class="line-clamp-1 text-[11.5px] text-muted-foreground">
                        {[item().subtitle, item().description].filter(Boolean).join(" · ")}
                      </Text>
                    </View>
                    <View class="flex-row items-center gap-1.5" style={{ flexShrink: 0 }}>
                      <SipButton
                        size="xs"
                        variant="secondary"
                        label="预览"
                        testID={`cmd-discover-preview-rss-${item().id}`}
                        onPress={() => props.onPreviewTarget(previewTarget)}
                      />
                      <SipButton
                        size="xs"
                        variant="primary"
                        icon={Plus}
                        label="订阅"
                        loading={() => props.subscribingKey() === key}
                        loadingLabel="订阅中…"
                        done={sub}
                        doneLabel="已订阅"
                        testID={`cmd-discover-sub-rss-${item().id}`}
                        onPress={() => {
                          if (sub()) {
                            props.onOpenSubscribedChannel({
                              kind: "rss",
                              url: item().url,
                              title: item().name,
                            });
                          } else {
                            props.onSubscribeSource({
                              key,
                              kind: "rss",
                              url: item().url,
                              label: item().name,
                              group: item().subtitle,
                            });
                          }
                        }}
                      />
                    </View>
                  </View>
                );
              }}
            </Each>
            <If when={row().length < 2}>
              <View class="flex-1" />
            </If>
          </View>
        )}
      </Each>
    </View>
  );
}

export function BooksGrid(props: {
  items: () => HackerBookEntry[];
  onOpenBookDiscover: (bookQuery: string) => void;
  selectedKey?: () => string | null;
}) {
  return (
    <View class="flex-col gap-2.5">
      <Each of={chunkRows(props.items(), 2)}>
        {(row) => (
          <View class="flex-row gap-3">
            <Each of={row()}>
              {(b) => {
                const title = b().tz ? `${b().tz} · ${b().t}` : b().t;
                const navKey = () => `book:${b().id}`;
                const isSel = () => props.selectedKey?.() === navKey();
                const meta = [(b().a || []).slice(0, 2).join(", "), b().y ? String(b().y) : ""]
                  .filter(Boolean)
                  .join(" · ");
                return (
                  <View
                    class={
                      isSel()
                        ? "flex-1 min-w-0 flex-row items-center justify-between gap-2.5 rounded-xl border border-sip-dot bg-accent px-3.5 py-2.5"
                        : "flex-1 min-w-0 flex-row items-center justify-between gap-2.5 rounded-xl border border-border bg-card px-3.5 py-2.5 hover:bg-accent"
                    }
                  >
                    <View
                      onPress={() => props.onOpenBookDiscover(b().tz || b().t)}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class="flex-1 min-w-0 flex-col gap-0.5 overflow-hidden active:opacity-75"
                    >
                      <Text class="line-clamp-1 text-[13.5px] font-semibold text-foreground">
                        {title}
                      </Text>
                      <If when={Boolean(meta)}>
                        <Text class="line-clamp-1 text-[11.5px] text-muted-foreground">
                          {meta}
                        </Text>
                      </If>
                    </View>
                    <SipButton
                      size="xs"
                      variant="secondary"
                      label="查看"
                      onPress={() => props.onOpenBookDiscover(b().tz || b().t)}
                    />
                  </View>
                );
              }}
            </Each>
            <If when={row().length < 2}>
              <View class="flex-1" />
            </If>
          </View>
        )}
      </Each>
    </View>
  );
}
