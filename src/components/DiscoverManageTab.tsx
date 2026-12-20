/**
 * [INPUT]: depends on nsh primitives (computed, Image, signal, Text, View), appStore (obsidianSources, personalFeeds, mediaShows, selectChannel, deletePersonalFeedById, deleteMediaShowById, openSettingsPage), SettingsObsidianSection, DiscoverPrimitives, Icons, and SipButton
 * [OUTPUT]: exports DiscoverManageTab rendering a clean, grouped, searchable subscription overview (local folders, RSS & social feeds, and video/podcast shows) with readable domains and discreet unsubscribe actions
 * [POS]: Mounted inside DiscoverView when activeTab === "manage"
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, Image, signal, Text, View } from "nsh";
import {
  deleteMediaShowById,
  deletePersonalFeedById,
  mediaShows,
  obsidianSources,
  openSettingsPage,
  personalFeeds,
  selectChannel,
} from "../store/appStore";
import { Headphones, Trash2, Tv } from "./Icons";
import {
  DiscoverFilterInput,
  DiscoverMonogram,
  DiscoverSectionHeader,
  formatCleanHost,
} from "./DiscoverPrimitives";
import { SettingsObsidianSection } from "./SettingsObsidianPanel";
import { SipButton } from "./SipButton";

export function DiscoverManageTab() {
  const filterQuery = signal("");
  const kindFilter = signal<"all" | "rss" | "media">("all");

  const trimmed = computed(() => filterQuery().trim().toLowerCase());

  const filteredFeeds = computed(() => {
    const q = trimmed();
    const list = personalFeeds();
    if (!q) return list;
    return list.filter(
      (f) =>
        f.title.toLowerCase().includes(q) ||
        f.url.toLowerCase().includes(q) ||
        (f.groupName ?? "").toLowerCase().includes(q),
    );
  });

  const filteredShows = computed(() => {
    const q = trimmed();
    const list = mediaShows().filter((s) => s.id !== "single");
    if (!q) return list;
    return list.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        (s.author ?? "").toLowerCase().includes(q) ||
        s.feedUrl.toLowerCase().includes(q),
    );
  });

  const totalRss = computed(() => personalFeeds().length);
  const totalMedia = computed(() => mediaShows().filter((s) => s.id !== "single").length);

  return (
    <View class="flex-col gap-5">
      {/* Compact Filter Toolbar */}
      <View class="flex-row flex-wrap items-center justify-between gap-2.5">
        <View class="flex-row items-center gap-1.5">
          {(
            [
              ["all", `全部 (${totalRss() + totalMedia()})`],
              ["rss", `文章与动态 (${totalRss()})`],
              ["media", `视频与播客 (${totalMedia()})`],
            ] as const
          ).map(([id, label]) => {
            const on = () => kindFilter() === id;
            return (
              <View
                onPress={() => kindFilter.set(id)}
                role="button"
                style={{ cursor: "pointer" }}
                class={
                  on()
                    ? "rounded-full border border-transparent bg-primary px-3 py-1 items-center justify-center"
                    : "rounded-full border border-border bg-card hover:bg-accent px-3 py-1 items-center justify-center active:opacity-75"
                }
              >
                <Text
                  class={
                    on()
                      ? "text-[12px] font-medium text-primary-foreground"
                      : "text-[12px] text-muted-foreground"
                  }
                >
                  {label}
                </Text>
              </View>
            );
          })}
        </View>

        <View class="flex-row items-center gap-2">
          <DiscoverFilterInput
            value={filterQuery}
            onChange={(v) => filterQuery.set(v)}
            placeholder="筛选已订阅名称或域名…"
            width={240}
          />
          <SipButton
            size="sm"
            variant="ghost"
            label="批量整理"
            onPress={() => openSettingsPage("feeds")}
          />
        </View>
      </View>

      {/* Local Folders */}
      <If when={obsidianSources().length > 0 && kindFilter() === "all"}>
        <SettingsObsidianSection compact />
      </If>

      {/* RSS & Social Subscriptions */}
      <If when={kindFilter() === "all" || kindFilter() === "rss"}>
        <View class="flex-col gap-2.5">
          <DiscoverSectionHeader
            title={`个人 RSS 与社交订阅（${filteredFeeds().length}）`}
          />
          <If
            when={filteredFeeds().length > 0}
            else={
              <View class="rounded-xl border border-border bg-card px-4 py-6 items-center">
                <Text class="text-[12.5px] text-muted-foreground">
                  {trimmed() ? `未找到包含「${filterQuery().trim()}」的订阅` : "暂无个人 RSS 订阅，可在精选推荐中浏览添加。"}
                </Text>
              </View>
            }
          >
            <View class="rounded-2xl border border-border bg-card overflow-hidden">
              <Each of={filteredFeeds()}>
                {(feed, idx) => (
                  <View
                    class={`flex-row items-center justify-between gap-3 px-4 py-2.5 hover:bg-accent ${
                      idx() > 0 ? "border-t border-border" : ""
                    }`}
                  >
                    <View
                      onPress={() =>
                        void selectChannel({
                          mode: feed().feedKind === "social" ? "social" : "personal",
                          feedId: feed().id,
                          label: feed().title,
                        })
                      }
                      role="button"
                      style={{ cursor: "pointer" }}
                      class="flex-1 min-w-0 flex-row items-center gap-3 overflow-hidden active:opacity-75"
                    >
                      <DiscoverMonogram
                        name={feed().title}
                        size={32}
                        tone={feed().platform === "wechat" ? "wechat" : "auto"}
                      />
                      <View class="flex-1 min-w-0 flex-col gap-0.5 overflow-hidden">
                        <View class="flex-row items-center gap-1.5 min-w-0">
                          <Text class="line-clamp-1 text-[13.5px] font-medium text-foreground shrink">
                            {feed().title}
                          </Text>
                          <If when={Boolean(feed().groupName)}>
                            <View class="rounded-md bg-muted px-1.5 py-0.5" style={{ flexShrink: 0 }}>
                              <Text class="text-[10px] text-muted-foreground">{feed().groupName}</Text>
                            </View>
                          </If>
                        </View>
                        <Text class="line-clamp-1 text-[11.5px] text-muted-foreground">
                          {formatCleanHost(feed().url)}
                        </Text>
                      </View>
                    </View>
                    <SipButton
                      size="xs"
                      variant="ghost"
                      icon={Trash2}
                      label="退订"
                      onPress={() => void deletePersonalFeedById(feed().id)}
                    />
                  </View>
                )}
              </Each>
            </View>
          </If>
        </View>
      </If>

      {/* Media Shows */}
      <If when={kindFilter() === "all" || kindFilter() === "media"}>
        <View class="flex-col gap-2.5">
          <DiscoverSectionHeader
            title={`视频与播客节目（${filteredShows().length}）`}
          />
          <If
            when={filteredShows().length > 0}
            else={
              <View class="rounded-xl border border-border bg-card px-4 py-6 items-center">
                <Text class="text-[12.5px] text-muted-foreground">
                  {trimmed() ? `未找到包含「${filterQuery().trim()}」的音视频节目` : "暂无视频或播客订阅。"}
                </Text>
              </View>
            }
          >
            <View class="rounded-2xl border border-border bg-card overflow-hidden">
              <Each of={filteredShows()}>
                {(show, idx) => (
                  <View
                    class={`flex-row items-center justify-between gap-3 px-4 py-2.5 hover:bg-accent ${
                      idx() > 0 ? "border-t border-border" : ""
                    }`}
                  >
                    <View
                      onPress={() =>
                        void selectChannel({
                          mode: "media",
                          showId: show().id,
                          label: show().title,
                        })
                      }
                      role="button"
                      style={{ cursor: "pointer" }}
                      class="flex-1 min-w-0 flex-row items-center gap-3 overflow-hidden active:opacity-75"
                    >
                      <If
                        when={Boolean(show().cover)}
                        else={
                          <DiscoverMonogram
                            name={show().title}
                            icon={
                              show().kind === "youtube" || show().kind === "bilibili"
                                ? Tv
                                : Headphones
                            }
                            size={32}
                            tone="neutral"
                          />
                        }
                      >
                        <Image
                          src={show().cover!}
                          class="rounded-lg bg-muted object-cover border border-border/60"
                          style={{ width: 32, height: 32, flexShrink: 0 }}
                        />
                      </If>
                      <View class="flex-1 min-w-0 flex-col gap-0.5 overflow-hidden">
                        <Text class="line-clamp-1 text-[13.5px] font-medium text-foreground">
                          {show().title}
                        </Text>
                        <Text class="line-clamp-1 text-[11.5px] text-muted-foreground">
                          {[show().author, formatCleanHost(show().feedUrl)].filter(Boolean).join(" · ")}
                        </Text>
                      </View>
                    </View>
                    <SipButton
                      size="xs"
                      variant="ghost"
                      icon={Trash2}
                      label="移除"
                      onPress={() => void deleteMediaShowById(show().id)}
                    />
                  </View>
                )}
              </Each>
            </View>
          </If>
        </View>
      </If>
    </View>
  );
}
