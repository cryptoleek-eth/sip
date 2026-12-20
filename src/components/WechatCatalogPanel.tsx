/**
 * [INPUT]: depends on nsh primitives (computed, Image, signal, Text, View), nsh/base (Input), sipApi, appStore (notify, personalFeeds, selectChannel, openSettings), DiscoveryItem, WechatSearchAccount, SipButton, and Icons
 * [OUTPUT]: exports WechatCatalogPanel for Discover › 微信公众号 tab (instant local filter over 375+ free BestBlogs & curated feeds, plus on-demand Dajiala one-step subscribe / search only when configured)
 * [POS]: Mounted inside DiscoverView when activeTab === "wechat"
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, Image, signal, Text, View } from "nsh";
import { sipApi } from "../api/client";
import {
  notify,
  openSettingsPage,
  openSingleUrlInReader,
  personalFeeds,
  selectChannel,
} from "../store/appStore";
import type { DiscoveryItem, WechatSearchAccount, WechatSearchArticle } from "../types";
import { chunkRows, DiscoverFilterInput } from "./DiscoverPrimitives";
import { Check, MessageCircle, Plus, Search } from "./Icons";
import { SipButton } from "./SipButton";

export function WechatCatalogPanel(props: {
  items: () => DiscoveryItem[];
  dajialaConfigured: () => boolean;
  mpConfigured?: () => boolean;
  renderFreeCard: (item: DiscoveryItem) => any;
}) {
  const canSearchAccounts = () => Boolean(props.mpConfigured?.()) || props.dajialaConfigured();
  const freeAccountSearch = () => Boolean(props.mpConfigured?.());
  const mode = signal<"accounts" | "articles">("accounts");
  const localQuery = signal("");
  const visibleLimit = signal(40);
  const searchingRemote = signal(false);
  const remoteResults = signal<WechatSearchAccount[]>([]);
  const remoteSearchedFor = signal("");
  const searchingArticles = signal(false);
  const articleResults = signal<WechatSearchArticle[]>([]);
  const articleSearchedFor = signal("");
  const busySubKey = signal<string | null>(null);

  const trimmed = computed(() => localQuery().trim());

  const filteredLocal = computed(() => {
    const q = trimmed().toLowerCase();
    const list = props.items();
    if (!q) return list;
    return list.filter(
      (it) =>
        it.name.toLowerCase().includes(q) ||
        it.description.toLowerCase().includes(q) ||
        it.subtitle.toLowerCase().includes(q),
    );
  });

  const shownLocal = computed(() => filteredLocal().slice(0, visibleLimit()));

  function isBizSubscribed(biz: string, name: string): boolean {
    const targetUrl = `wechat-mp://${biz}`.toLowerCase();
    const normName = name.trim().toLowerCase();
    return personalFeeds().some(
      (f) =>
        f.url.toLowerCase() === targetUrl ||
        (f.platform === "wechat" && f.title.trim().toLowerCase() === normName),
    );
  }

  async function handleDirectSubscribe(opts: {
    key: string;
    name: string;
    biz?: string;
    ghid?: string;
    avatar?: string | null;
  }) {
    if (busySubKey()) return;
    busySubKey.set(opts.key);
    try {
      const res = await sipApi.subscribeWechatByName({
        name: opts.name,
        biz: opts.biz,
        ghid: opts.ghid,
        avatar: opts.avatar,
        group: "微信公众号",
      });
      personalFeeds.set(res.personalFeeds);
      notify(`已订阅公众号：${res.feed.title}（拉取 ${res.count} 篇）`);
    } catch (e) {
      notify(`订阅失败：${String(e)}`, "error");
    } finally {
      busySubKey.set(null);
    }
  }

  async function handleRemoteSearch() {
    const q = trimmed();
    if (!q || searchingRemote()) return;
    searchingRemote.set(true);
    try {
      const res = await sipApi.searchWechatAccounts(q, 5);
      remoteResults.set(res.accounts);
      remoteSearchedFor.set(q);
      if (res.accounts.length === 0) {
        notify(`未在全网找到与「${q}」匹配的公众号`, "error");
      } else if (!res.cached && res.source === "mp") {
        notify(`已通过微信公众平台免费找到 ${res.accounts.length} 个候选公众号`);
      } else if (!res.cached && typeof res.remainMoney === "number") {
        notify(`找到 ${res.accounts.length} 个候选公众号（极致了余额 ¥${res.remainMoney.toFixed(2)}）`);
      }
    } catch (e) {
      notify(`全网搜索失败：${String(e)}`, "error");
    } finally {
      searchingRemote.set(false);
    }
  }

  async function handleArticleSearch() {
    const q = trimmed();
    if (!q || searchingArticles()) return;
    searchingArticles.set(true);
    try {
      const res = await sipApi.searchWechatArticles(q);
      articleResults.set(res.articles);
      articleSearchedFor.set(q);
      if (res.articles.length === 0) {
        notify(`近 30 天未检索到与「${q}」相关的微信文章`, "error");
      } else if (!res.cached && typeof res.remainMoney === "number") {
        notify(`找到 ${res.articles.length} 篇微信文章（极致了余额 ¥${res.remainMoney.toFixed(2)}）`);
      }
    } catch (e) {
      notify(`全网文章搜索失败：${String(e)}`, "error");
    } finally {
      searchingArticles.set(false);
    }
  }

  return (
    <View class="flex-col gap-4">
      {/* Compact Unified Toolbar (Mode Switch + Bordered Filter Input + On-Demand Actions) */}
      <View class="flex-col gap-2">
        <View class="flex-row flex-wrap items-center gap-2">
          <If when={props.dajialaConfigured()}>
            <View class="flex-row items-center rounded-xl bg-muted p-0.5" style={{ flexShrink: 0 }}>
              <View
                onPress={() => mode.set("accounts")}
                role="button"
                style={{ cursor: "pointer" }}
                class={
                  mode() === "accounts"
                    ? "rounded-lg bg-card px-2.5 py-1 border border-border/60"
                    : "rounded-lg px-2.5 py-1 hover:bg-accent active:opacity-75"
                }
              >
                <Text
                  class={
                    mode() === "accounts"
                      ? "text-[12px] font-medium text-foreground"
                      : "text-[12px] text-muted-foreground"
                  }
                >
                  找公众号
                </Text>
              </View>
              <View
                onPress={() => mode.set("articles")}
                role="button"
                style={{ cursor: "pointer" }}
                class={
                  mode() === "articles"
                    ? "rounded-lg bg-card px-2.5 py-1 border border-border/60"
                    : "rounded-lg px-2.5 py-1 hover:bg-accent active:opacity-75"
                }
              >
                <Text
                  class={
                    mode() === "articles"
                      ? "text-[12px] font-medium text-foreground"
                      : "text-[12px] text-muted-foreground"
                  }
                >
                  搜全网文章
                </Text>
              </View>
            </View>
          </If>

          <DiscoverFilterInput
            testID="discover-wechat-filter-input"
            value={localQuery}
            onChange={(v) => {
              localQuery.set(v);
              visibleLimit.set(40);
            }}
            onSubmit={() => {
              if (props.dajialaConfigured() && mode() === "articles" && trimmed().length >= 2) {
                void handleArticleSearch();
              } else if (canSearchAccounts() && mode() === "accounts" && trimmed().length >= 2) {
                void handleRemoteSearch();
              }
            }}
            placeholder={() =>
              mode() === "articles" && props.dajialaConfigured()
                ? "输入关键词回车搜微信文章…"
                : `筛选 ${props.items().length} 个精选公众号，或搜候选…`
            }
          />

          <If when={canSearchAccounts() && mode() === "accounts" && trimmed().length >= 2}>
            <SipButton
              testID="discover-wechat-remote-search-btn"
              size="sm"
              variant="primary"
              icon={Search}
              label={() =>
                freeAccountSearch()
                  ? `搜「${trimmed()}」候选（免费）`
                  : `搜前 5 个候选（≤¥1）`
              }
              loadingLabel="搜索中…"
              loading={() => searchingRemote()}
              onPress={() => void handleRemoteSearch()}
            />
          </If>
          <If when={props.dajialaConfigured() && mode() === "articles" && trimmed().length >= 2}>
            <SipButton
              testID="discover-wechat-article-search-btn"
              size="sm"
              variant="primary"
              icon={Search}
              label="搜索文章（约¥0.02/条）"
              loadingLabel="搜索中…"
              loading={() => searchingArticles()}
              onPress={() => void handleArticleSearch()}
            />
          </If>
        </View>

        <Text class="text-[11.5px] text-muted-foreground px-0.5">
          {mode() === "articles" && props.dajialaConfigured()
            ? "按需搜索全网微信文章（10 分钟缓存），点开即读。"
            : freeAccountSearch()
              ? `收录 ${props.items().length} 个精选公众号；未收录时回车可免费搜前 5 候选。`
              : props.dajialaConfigured()
                ? `收录 ${props.items().length} 个精选公众号；「搜前 5 个候选」最多 ¥1，登录订阅号后台可免费。`
                : `收录 ${props.items().length} 个免费精选公众号，免登录试读与订阅。`}
        </Text>
      </View>

      {/* On-Demand Remote Article Search Results */}
      <If when={mode() === "articles" && articleResults().length > 0}>
        <View class="flex-col gap-2">
          <View class="flex-row items-center justify-between">
            <Text class="text-[12.5px] font-semibold text-foreground">
              {`全网微信文章 · 「${articleSearchedFor()}」（${articleResults().length}）`}
            </Text>
            <SipButton
              size="xs"
              variant="secondary"
              label="清空结果"
              onPress={() => articleResults.set([])}
            />
          </View>
          <View class="flex-col gap-2">
            <Each of={articleResults()} key={(a) => a.url}>
              {(art) => (
                <View class="flex-row items-center justify-between gap-3 rounded-xl border border-border bg-card px-3.5 py-2.5">
                  <View
                    class="flex-col flex-1 min-w-0 gap-0.5"
                    role="button"
                    style={{ cursor: "pointer" }}
                    onPress={() => void openSingleUrlInReader(art().url)}
                  >
                    <Text class="text-[13px] font-medium text-foreground line-clamp-1">
                      {art().title}
                    </Text>
                    <Text class="text-[11.5px] text-muted-foreground line-clamp-1">
                      {[
                        art().wxName,
                        art().readCount > 0 ? `阅读 ${art().readCount}` : "",
                        art().summary,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </Text>
                  </View>
                  <If when={Boolean(art().wxName)}>
                    <SipButton
                      size="xs"
                      variant="secondary"
                      icon={Plus}
                      label="订阅号"
                      loadingLabel="订阅中…"
                      loading={() => busySubKey() === `art:${art().url}`}
                      onPress={() =>
                        void handleDirectSubscribe({
                          key: `art:${art().url}`,
                          name: art().wxName,
                          ghid: art().ghid || undefined,
                        })
                      }
                    />
                  </If>
                </View>
              )}
            </Each>
          </View>
        </View>
      </If>

      {/* On-Demand Remote Search Results (only shown after explicit click) */}
      <If when={remoteResults().length > 0}>
        <View class="flex-col gap-2">
          <View class="flex-row items-center justify-between">
            <Text class="text-[12.5px] font-semibold text-foreground">
              {`全网公众号结果 · 「${remoteSearchedFor()}」（${remoteResults().length}）`}
            </Text>
            <SipButton
              size="xs"
              variant="secondary"
              label="收起结果"
              onPress={() => remoteResults.set([])}
            />
          </View>
          <View class="flex-col gap-2">
            <Each of={remoteResults()} key={(a) => a.biz}>
              {(acc) => {
                const subbed = () => isBizSubscribed(acc().biz, acc().name);
                const key = () => `biz:${acc().biz}`;
                return (
                  <View class="flex-row items-center justify-between gap-3 rounded-xl border border-border bg-card px-3.5 py-2.5">
                    <View class="flex-row items-center gap-3 flex-1 min-w-0">
                      <If
                        when={Boolean(acc().avatar)}
                        else={
                          <View
                            class="items-center justify-center rounded-full bg-emerald-500/12"
                            style={{ width: 40, height: 40, flexShrink: 0 }}
                          >
                            <MessageCircle size={17} class="text-emerald-600 dark:text-emerald-400" />
                          </View>
                        }
                      >
                        <Image
                          src={acc().avatar!}
                          class="rounded-full object-cover"
                          style={{ width: 40, height: 40, flexShrink: 0 }}
                        />
                      </If>
                      <View class="flex-col flex-1 min-w-0 gap-0.5">
                        <View class="flex-row items-center gap-2 min-w-0">
                          <Text class="text-[13.5px] font-medium text-foreground line-clamp-1">
                            {acc().name}
                          </Text>
                          <If when={Boolean(acc().wxid)}>
                            <Text class="text-[11px] text-muted-foreground line-clamp-1">
                              {acc().wxid}
                            </Text>
                          </If>
                        </View>
                        <If when={Boolean(acc().intro)}>
                          <Text class="text-[12px] leading-[17px] text-muted-foreground line-clamp-2">
                            {acc().intro}
                          </Text>
                        </If>
                        <Text class="text-[11px] text-muted-foreground/80 line-clamp-1">
                          {[
                            acc().ownerName || "",
                            acc().weekArticles > 0 ? `周更 ${acc().weekArticles} 篇` : "",
                            acc().fans > 0 ? `${acc().fans} 粉` : "",
                            acc().source === "mp" ? "微信官方检索" : "",
                          ]
                            .filter(Boolean)
                            .join(" · ") || acc().ghid || acc().biz}
                        </Text>
                      </View>
                    </View>
                    <If
                      when={subbed()}
                      else={
                        <SipButton
                          size="xs"
                          variant="primary"
                          icon={Plus}
                          label="订阅"
                          loadingLabel="订阅中…"
                          loading={() => busySubKey() === key()}
                          onPress={() =>
                            void handleDirectSubscribe({
                              key: key(),
                              name: acc().name,
                              biz: acc().biz,
                              ghid: acc().ghid,
                              avatar: acc().avatar,
                            })
                          }
                        />
                      }
                    >
                      <SipButton
                        size="xs"
                        variant="secondary"
                        icon={Check}
                        label="已订阅"
                        onPress={() => {
                          const found = personalFeeds().find(
                            (f) =>
                              f.url.toLowerCase() === `wechat-mp://${acc().biz}`.toLowerCase() ||
                              f.title.trim().toLowerCase() === acc().name.trim().toLowerCase(),
                          );
                          if (found) {
                            void selectChannel({
                              mode: "personal",
                              feedId: found.id,
                              label: found.title,
                            });
                          }
                        }}
                      />
                    </If>
                  </View>
                );
              }}
            </Each>
          </View>
        </View>
      </If>

      {/* Free Curated + BestBlogs Grid */}
      <If
        when={shownLocal().length > 0}
        else={
          <View class="flex-col items-center gap-2.5 rounded-xl border border-border bg-card px-5 py-8">
            <Text class="text-[13px] font-medium text-foreground">
              {`免费精选库中暂未收录「${trimmed()}」`}
            </Text>
            <Text class="text-[12px] text-muted-foreground text-center">
              {freeAccountSearch()
                ? "可点上方免费搜候选，或粘贴该公众号文章链接订阅。"
                : props.dajialaConfigured()
                  ? "可点上方搜前 5 候选（≤¥1），或粘贴该公众号文章链接。"
                  : "可粘贴文章链接订阅，或去设置登录订阅号后台免费搜索。"}
            </Text>
            <If when={!canSearchAccounts()}>
              <SipButton
                size="xs"
                variant="secondary"
                label="前往公众号设置"
                onPress={() => openSettingsPage("social", "wechat")}
              />
            </If>
          </View>
        }
      >
        <View class="flex-col gap-2.5">
          <Each of={chunkRows(shownLocal(), 2)}>
            {(row) => (
              <View class="flex-row gap-3">
                <Each of={row()}>
                  {(item) => props.renderFreeCard(item())}
                </Each>
                <If when={row().length < 2}>
                  <View class="flex-1" />
                </If>
              </View>
            )}
          </Each>
          <If when={filteredLocal().length > visibleLimit()}>
            <View class="items-center pt-1">
              <SipButton
                size="xs"
                variant="secondary"
                label={`加载更多免费公众号（已显示 ${shownLocal().length} / ${filteredLocal().length}）`}
                onPress={() => visibleLimit.set(visibleLimit() + 40)}
              />
            </View>
          </If>
        </View>
      </If>
    </View>
  );
}
