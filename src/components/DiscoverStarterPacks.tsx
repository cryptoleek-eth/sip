/**
 * [INPUT]: depends on nsh primitives (signal, Text, View), StarterPack, SocialSearchPerson, SocialConfigStatus, DiscoverPrimitives, SipButton, Icons, platformBadgeMeta
 * [OUTPUT]: exports DiscoverStarterPacks (cross-platform curated one-click subscription bundles) and ConnectedPlatformsStrip (single-row non-wrapping follow-import prompt for connected platforms)
 * [POS]: Mounted in DiscoverView overview tab to improve cold-start subscription conversion and surface one-click follow imports without wrapping or overflow
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { signal, Text, View } from "nsh";
import type { SocialConfigStatus, SocialSearchPerson, StarterPack } from "../types";
import { platformBadgeMeta } from "../utils/socialMeta";
import { SIP_ACCENT } from "../utils/tokens";
import { chunkRows, DiscoverSectionHeader } from "./DiscoverPrimitives";
import type { DiscoverSearchScope } from "./DiscoverScopeBar";
import { Check, ChevronDown, ChevronUp, Ico, Layers, Plus, Settings } from "./Icons";
import { SipButton } from "./SipButton";

export interface ConnectedPlatformEntry {
  id: DiscoverSearchScope;
  label: string;
  canImportFollows: boolean;
}

export function ConnectedPlatformsStrip(props: {
  socialConfig: () => SocialConfigStatus | null;
  youtubeSignedIn: () => boolean;
  bilibiliSignedIn: () => boolean;
  tedSignedIn?: () => boolean;
  onImportFollows: (id: DiscoverSearchScope) => void;
  onOpenSettings: () => void;
}) {
  const summary = () => {
    const c = props.socialConfig();
    let connectedCount = 0;
    const importable: ConnectedPlatformEntry[] = [];
    if (c?.xCookieConfigured || c?.xOfficialApiConnected || c?.twitterApiConfigured) {
      connectedCount += 1;
    }
    if (c?.zhihuCookieConfigured) {
      connectedCount += 1;
      importable.push({ id: "zhihu", label: "知乎", canImportFollows: true });
    }
    if (c?.jikeCookieConfigured) {
      connectedCount += 1;
      importable.push({ id: "jike", label: "即刻", canImportFollows: true });
    }
    if (c?.weiboCookieConfigured) {
      connectedCount += 1;
      importable.push({ id: "weibo", label: "微博", canImportFollows: true });
    }
    if (c?.wechatMpConfigured || c?.wechatDajialaConfigured || c?.wechatBridgeBaseUrl) {
      connectedCount += 1;
    }
    if (props.bilibiliSignedIn()) {
      connectedCount += 1;
    }
    if (props.youtubeSignedIn()) {
      connectedCount += 1;
    }
    if (props.tedSignedIn && props.tedSignedIn()) {
      connectedCount += 1;
      importable.push({ id: "ted", label: "TED 片单", canImportFollows: true });
    }
    if (c?.redditCookieConfigured) {
      connectedCount += 1;
    }
    return { connectedCount, importable };
  };

  return (
    <If when={summary().importable.length > 0}>
      <View
        testID="discover-connected-platforms-strip"
        class="rounded-xl border border-border bg-card px-4 py-2.5 flex-row items-center justify-between gap-3 min-w-0"
      >
        <View class="flex-1 min-w-0 flex-row items-center gap-2 overflow-hidden">
          <View class="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />
          <Text class="text-[12px] text-muted-foreground shrink-0">
            {`已连接 ${summary().connectedCount} 个平台 · 一键导入关注：`}
          </Text>
          <Each of={summary().importable}>
            {(item) => (
              <View
                testID={`discover-import-follows-${item().id}`}
                onPress={() => props.onImportFollows(item().id)}
                role="button"
                style={{ cursor: "pointer" }}
                class="shrink-0 rounded-full border border-border bg-background hover:bg-accent px-2.5 py-0.5 active:opacity-75"
              >
                <Text class="text-[11.5px] font-medium text-foreground">
                  {item().label}
                </Text>
              </View>
            )}
          </Each>
        </View>
        <View class="shrink-0">
          <SipButton
            testID="discover-manage-platforms-btn"
            size="xs"
            variant="ghost"
            icon={Settings}
            label="管理连接"
            onPress={props.onOpenSettings}
          />
        </View>
      </View>
    </If>
  );
}

export function isStarterPlatformReady(
  platform: string,
  c: SocialConfigStatus | null,
): boolean {
  switch (platform) {
    case "x":
      return Boolean(c?.xCookieConfigured || c?.xOfficialApiConnected || c?.twitterApiConfigured);
    case "weibo":
      return Boolean(c?.weiboCookieConfigured);
    case "jike":
      return Boolean(c?.jikeCookieConfigured);
    case "zhihu":
      return Boolean(c?.zhihuCookieConfigured);
    default:
      return true;
  }
}

export function DiscoverStarterPacks(props: {
  packs: () => StarterPack[];
  socialConfig: () => SocialConfigStatus | null;
  isItemSubscribed: (item: SocialSearchPerson) => boolean;
  onSubscribeOne: (item: SocialSearchPerson) => Promise<void>;
  onSubscribePack: (pack: StarterPack) => Promise<void>;
  onPreviewItem: (item: SocialSearchPerson) => void;
  onOpenSettings: () => void;
}) {
  const expandedPackId = signal<string | null>(null);
  const busyPackId = signal<string | null>(null);

  async function handleSubscribeAll(pack: StarterPack) {
    if (busyPackId()) return;
    busyPackId.set(pack.id);
    try {
      await props.onSubscribePack(pack);
    } finally {
      if (busyPackId() === pack.id) busyPackId.set(null);
    }
  }

  return (
    <If when={props.packs().length > 0}>
      <View testID="discover-starter-packs" class="flex-col gap-3">
        <DiscoverSectionHeader
          title="主题订阅包"
          subtitle="前 4 组免登录即订，后 2 组需先连接对应平台"
        />

        <View class="flex-col gap-2.5">
          <Each of={chunkRows(props.packs(), 2)}>
            {(row) => (
              <View class="flex-row gap-3 items-start">
                <Each of={row()}>
                  {(pack) => {
                    const isExpanded = () => expandedPackId() === pack().id;
                    const isBusy = () => busyPackId() === pack().id;
                    const reqPlatforms = () => pack().requiredPlatforms ?? [];
                    const needsConnection = () =>
                      reqPlatforms().length > 0 &&
                      reqPlatforms().every((p) => !isStarterPlatformReady(p, props.socialConfig()));
                    const readyItems = () =>
                      pack().items.filter((it) =>
                        isStarterPlatformReady(it.platform, props.socialConfig()),
                      );
                    const unsubCount = () =>
                      readyItems().filter((it) => !props.isItemSubscribed(it)).length;
                    const allSub = () => readyItems().length > 0 && unsubCount() === 0;
                    const connectLabel = () =>
                      reqPlatforms().length === 1 && reqPlatforms()[0] === "x"
                        ? "连接 X 后订阅"
                        : "连接后订阅";

                    return (
                      <View
                        testID={`discover-pack-${pack().id}`}
                        class="flex-1 min-w-0 rounded-xl border border-border bg-card p-3.5 flex-col gap-2.5"
                      >
                        <View class="flex-row items-start justify-between gap-2">
                          <View class="flex-1 min-w-0 flex-col gap-0.5">
                            <View class="flex-row items-center gap-2">
                              <View
                                class="items-center justify-center rounded-lg bg-sip-dot/10"
                                style={{ width: 24, height: 24 }}
                              >
                                <Ico icon={Layers} size={13} class={SIP_ACCENT.text} />
                              </View>
                              <Text class="text-[13.5px] font-semibold text-foreground line-clamp-1">
                                {pack().title}
                              </Text>
                              <View
                                class={
                                  needsConnection()
                                    ? "rounded-full bg-amber-500/12 px-2 py-0.5 shrink-0"
                                    : "rounded-full bg-muted px-2 py-0.5 shrink-0"
                                }
                              >
                                <Text
                                  class={
                                    needsConnection()
                                      ? "text-[10px] font-medium text-amber-700 dark:text-amber-300"
                                      : "text-[10px] text-muted-foreground"
                                  }
                                >
                                  {pack().tag}
                                </Text>
                              </View>
                            </View>
                            <Text class="text-[11.5px] text-muted-foreground line-clamp-2 pt-0.5">
                              {pack().subtitle}
                            </Text>
                          </View>

                          <If
                            when={needsConnection()}
                            else={
                              <SipButton
                                testID={`discover-pack-sub-${pack().id}`}
                                size="xs"
                                variant={allSub() ? "success" : "primary"}
                                icon={allSub() ? Check : Plus}
                                loading={isBusy}
                                loadingLabel="订阅中…"
                                disabled={allSub}
                                label={
                                  allSub()
                                    ? "已全部订阅"
                                    : `一键订阅 (${unsubCount()})`
                                }
                                onPress={() => void handleSubscribeAll(pack())}
                              />
                            }
                          >
                            <SipButton
                              testID={`discover-pack-connect-${pack().id}`}
                              size="xs"
                              variant="secondary"
                              icon={Settings}
                              label={connectLabel()}
                              onPress={props.onOpenSettings}
                            />
                          </If>
                        </View>

                        {/* Compact Member Preview Chips */}
                        <View class="flex-row flex-wrap items-center gap-1.5">
                          <Each of={pack().items.slice(0, isExpanded() ? pack().items.length : 4)}>
                            {(member) => {
                              const badge = platformBadgeMeta(member().platform);
                              const sub = () => props.isItemSubscribed(member());
                              return (
                                <View
                                  onPress={() => props.onPreviewItem(member())}
                                  role="button"
                                  style={{ cursor: "pointer" }}
                                  class="flex-row items-center gap-1 rounded-md border border-border bg-background hover:bg-accent px-2 py-0.5 active:opacity-75"
                                >
                                  <Text class="text-[10px] font-medium text-muted-foreground">
                                    {badge.label}
                                  </Text>
                                  <Text class="text-[11px] text-foreground">{member().name}</Text>
                                  <If when={sub()}>
                                    <Ico icon={Check} size={10} class="text-emerald-600 dark:text-emerald-400" />
                                  </If>
                                </View>
                              );
                            }}
                          </Each>
                          <If when={pack().items.length > 4}>
                            <View
                              onPress={() =>
                                expandedPackId.set(isExpanded() ? null : pack().id)
                              }
                              role="button"
                              style={{ cursor: "pointer" }}
                              class="flex-row items-center gap-0.5 rounded-md bg-muted hover:bg-accent px-2 py-0.5 active:opacity-75"
                            >
                              <Text class="text-[10.5px] text-muted-foreground">
                                {isExpanded() ? "收起" : `展开全部 ${pack().items.length} 个`}
                              </Text>
                              <Ico
                                icon={isExpanded() ? ChevronUp : ChevronDown}
                                size={11}
                                class="text-muted-foreground"
                              />
                            </View>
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
      </View>
    </If>
  );
}
