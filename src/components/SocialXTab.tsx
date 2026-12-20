/**
 * [INPUT]: depends on nsh primitives (Clipboard, effect, openUrl, Picker, signal, Text, View), nsh/base (Input), nsh/desktop (Menu), sipApi, appStore (notify, selectChannel), xBookmarks store, SettingsPrimitives (SettingsSwitchRow), SocialPlatformSubsCard, PlatformIcon, SipButton, and Icons
 * [OUTPUT]: exports SocialXTab unifying X account login, inline X creator subscriptions, X Bookmarks sync & rules, and progressively disclosed Official X API v2 (default-preferred with toggle) + legacy compat options
 * [POS]: Primary [ X ] platform tab inside SettingsSocialPanel
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, Clipboard, effect, openUrl, Picker, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { Menu } from "nsh/desktop";
import { sipApi } from "../api/client";
import { notify, selectChannel } from "../store/appStore";
import {
  loadXTombstones,
  refreshXStatus,
  xStatus,
  xSyncing,
  xTombstones,
} from "../store/xBookmarks";
import type { SocialConfigStatus } from "../types";
import { formatRelativeTime } from "../utils/format";
import {
  Bookmark,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Ellipsis,
  ExternalLink,
  Folder,
  Ico,
  RefreshCw,
  RotateCcw,
  Trash2,
  Upload,
} from "./Icons";
import { PlatformIcon } from "./PlatformIcon";
import { SettingsSwitchRow } from "./SettingsPrimitives";
import { SipButton } from "./SipButton";
import { SocialPlatformSubsCard } from "./SocialPlatformSubsCard";

const TWITTERAPI_URL = "https://twitterapi.io/?ref=c4uusqqn";
const field =
  "flex-1 h-8 px-2.5 rounded-lg border border-border bg-card text-[12px] text-foreground";

export function SocialXTab(props: {
  cfg: () => SocialConfigStatus | null;
  saving: () => boolean;
  loggingOut: () => string;
  resettingCircuit: () => boolean;
  testingPlatform: () => string;
  testResults: () => Record<string, { ok: boolean; text: string }>;
  onOpenLogin: () => void;
  onLogout: () => Promise<void>;
  onResetCircuit: () => Promise<void>;
  onRunTest: () => Promise<void>;
  onReloadConfig: () => void;
  onSavePatch: (patch: Parameters<typeof sipApi.saveSocialConfig>[0], label: string) => Promise<void>;
}) {
  const syncingNative = signal(false);
  const nativeFeedback = signal<string | null>(null);
  const moreSyncOpen = signal(false);
  const copiedCode = signal(false);
  const importingJson = signal(false);
  const jsonFeedback = signal<string | null>(null);
  const tombstonesOpen = signal(false);

  const advancedOpen = signal(false);
  const compatOpen = signal(false);

  const clientIdDraft = signal("");
  const copiedRedirect = signal(false);
  const oauthStarting = signal(false);
  const oauthPolling = signal(false);
  const syncingApi = signal(false);
  const apiFeedback = signal<string | null>(null);

  const twitterApiKey = signal("");
  const xAuthToken = signal("");
  const xCt0 = signal("");

  let initialized = false;
  let oauthPollTimer: ReturnType<typeof setInterval> | null = null;

  cleanup(() => {
    if (oauthPollTimer) {
      clearInterval(oauthPollTimer);
      oauthPollTimer = null;
    }
  });

  effect(() => {
    if (!initialized) {
      initialized = true;
      void refreshXStatus(false).then((st) => {
        if (st?.settings.apiClientId) {
          clientIdDraft.set(st.settings.apiClientId);
        }
      });
    }
  });

  const cookieLoggedIn = () => Boolean(props.cfg()?.xCookieConfigured);
  const officialConnected = () =>
    Boolean(xStatus()?.apiConnected || props.cfg()?.xOfficialApiConnected);
  const preferOfficial = () => props.cfg()?.xTimelinePreferOfficialApi !== false;

  const accountDisplayHandle = () => {
    const raw = xStatus()?.accounts?.find((a) => a.accountHandle && a.accountHandle !== "default")?.accountHandle;
    if (raw) return `@${raw.replace(/^@+/, "")}`;
    const apiUser = props.cfg()?.xOfficialApiUsername || xStatus()?.settings.apiUsername;
    if (officialConnected() && apiUser) return `@${apiUser.replace(/^@+/, "")}`;
    return "";
  };

  async function runNativeSync(maxPages: number) {
    if (syncingNative()) return;
    syncingNative.set(true);
    xSyncing.set(true);
    nativeFeedback.set(null);
    const t0 = Date.now();
    try {
      const res = await sipApi.syncXViaNative(maxPages);
      const ms = Date.now() - t0;
      await refreshXStatus(false);
      const msg = `✓ 书签已同步 · 新增 ${res.imported} 条，更新 ${res.updated} 条（共 ${res.total} 条 · ${ms}ms）`;
      nativeFeedback.set(msg);
      notify(msg);
    } catch (e) {
      const err = String(e);
      nativeFeedback.set(`同步失败：${err}`);
      await refreshXStatus(false);
      notify(err, "error");
    } finally {
      syncingNative.set(false);
      xSyncing.set(false);
    }
  }

  function copyConnectionCode() {
    const bridge = xStatus()?.localBridge;
    if (!bridge || !bridge.url || !bridge.token) {
      notify("本地连接服务未就绪，请稍后重试", "error");
      return;
    }
    const code = `sip://connect?url=${encodeURIComponent(bridge.url)}&token=${encodeURIComponent(bridge.token)}`;
    void Clipboard.write({ text: code });
    copiedCode.set(true);
    notify("已复制连接码，去 Chrome「乔木剪藏 → 设置」粘贴即可");
    setTimeout(() => copiedCode.set(false), 2200);
  }

  async function toggleBookmarkSetting(key: "autoArchiveLinks" | "allowRemoteUnbookmark" | "apiAutoSync") {
    const cur = xStatus()?.settings;
    if (!cur) return;
    const nextVal = !cur[key];
    try {
      await sipApi.saveXSettings({ [key]: nextVal });
      await refreshXStatus(false);
    } catch (e) {
      notify(`保存失败：${String(e)}`, "error");
    }
  }

  async function runImportJson() {
    if (importingJson()) return;
    const picked = await Picker.pickFiles({
      multiple: false,
      maxSize: 50 * 1024 * 1024,
      filters: [{ name: "JSON 书签文件", extensions: ["json"] }],
    }).catch(() => []);
    const first = picked[0];
    if (!first || first.status !== "read" || !first.file) return;

    importingJson.set(true);
    jsonFeedback.set(null);
    try {
      const jsonText = await first.file.text();
      const res = await sipApi.importXJson({ jsonText });
      await refreshXStatus(false);
      const msg = `✓ 已导入 ${res.imported} 条新书签（解析 ${res.parsed} 条，更新 ${res.updated} 条）`;
      jsonFeedback.set(msg);
      notify(msg);
    } catch (e) {
      const err = String(e);
      jsonFeedback.set(`导入失败：${err}`);
      notify(err, "error");
    } finally {
      importingJson.set(false);
    }
  }

  async function startOAuth() {
    const cid = clientIdDraft().trim();
    if (!cid) {
      apiFeedback.set("请先填写你的 X App Client ID");
      return;
    }
    oauthStarting.set(true);
    apiFeedback.set(null);
    try {
      const res = await sipApi.startXOauth(cid);
      openUrl(res.authUrl);
      apiFeedback.set("已在浏览器打开授权页，完成后会自动回到 Sip…");
      oauthPolling.set(true);
      if (oauthPollTimer) clearInterval(oauthPollTimer);
      oauthPollTimer = setInterval(() => {
        void (async () => {
          const st = await sipApi.getXOauthStatus().catch(() => null);
          if (!st) return;
          if (st.status === "done") {
            if (oauthPollTimer) clearInterval(oauthPollTimer);
            oauthPollTimer = null;
            oauthPolling.set(false);
            apiFeedback.set(`✓ 已授权连接 @${st.username}`);
            await refreshXStatus(false);
            await props.onSavePatch({ xTimelinePreferOfficialApi: true }, "官方 X API 优先");
            props.onReloadConfig();
            notify(`已连接官方 X API（@${st.username}）`);
          } else if (st.status === "error") {
            if (oauthPollTimer) clearInterval(oauthPollTimer);
            oauthPollTimer = null;
            oauthPolling.set(false);
            apiFeedback.set(st.message || "授权未完成");
          }
        })();
      }, 1500);
    } catch (e) {
      apiFeedback.set(`启动授权失败：${String(e)}`);
    } finally {
      oauthStarting.set(false);
    }
  }

  async function runApiSync(maxPages: number) {
    if (syncingApi()) return;
    syncingApi.set(true);
    xSyncing.set(true);
    apiFeedback.set(null);
    const t0 = Date.now();
    try {
      const res = await sipApi.syncXViaApi(maxPages);
      const ms = Date.now() - t0;
      await refreshXStatus(false);
      const msg = `✓ 官方 API 同步完成 · 新增 ${res.imported} 条，更新 ${res.updated} 条（共 ${res.total} 条 · ${ms}ms）`;
      apiFeedback.set(msg);
      notify(msg);
    } catch (e) {
      const err = String(e);
      apiFeedback.set(`同步失败：${err}`);
      notify(err, "error");
    } finally {
      syncingApi.set(false);
      xSyncing.set(false);
    }
  }

  const disconnectingApi = signal(false);

  async function disconnectApi() {
    if (disconnectingApi()) return;
    disconnectingApi.set(true);
    try {
      await sipApi.disconnectXOauth();
      await refreshXStatus(false);
      props.onReloadConfig();
      apiFeedback.set("已断开官方 X API 授权");
      notify("已断开官方 X API 授权");
    } catch (e) {
      const err = `断开授权失败：${String(e)}`;
      apiFeedback.set(err);
      notify(err, "error");
    } finally {
      disconnectingApi.set(false);
    }
  }

  function buildXCookiePayload(): string {
    const raw = xAuthToken().trim();
    const ct0 = xCt0().trim();
    if (!raw) return "";
    if (raw.includes("=")) {
      if (ct0 && !raw.toLowerCase().includes("ct0=")) {
        return `${raw.replace(/;+\s*$/, "")}; ct0=${ct0}`;
      }
      return raw;
    }
    return ct0 ? `auth_token=${raw}; ct0=${ct0}` : raw;
  }

  function openAccountMenu() {
    void Menu.popup([
      {
        label: props.testingPlatform() === "x" ? "正在测试连接…" : "测试连接",
        onSelect: () => void props.onRunTest(),
      },
      {
        label: "切换 X 账号",
        onSelect: () => props.onOpenLogin(),
      },
      {
        label: "同步最近 5 页书签",
        onSelect: () => void runNativeSync(5),
      },
      {
        label: "退出当前账号",
        onSelect: () => void props.onLogout().then(() => refreshXStatus(false)),
      },
    ]);
  }

  return (
    <View testID="social-settings-card" class="gap-4">
      {/* 1. X Account Hero Card */}
      <View
        testID="social-x-cookie-box"
        class="rounded-2xl border border-border bg-card p-5 gap-3"
      >
        <View class="flex-row items-center justify-between gap-3">
          <View class="flex-row items-center gap-3 flex-1 min-w-0">
            <PlatformIcon platform="x" size={30} variant="badge" />
            <View class="flex-1 min-w-0 gap-0.5">
              <View class="flex-row items-center gap-2 flex-wrap">
                <Text class="text-[14px] font-semibold text-foreground">X 账号</Text>
                <If
                  when={cookieLoggedIn() || officialConnected()}
                  else={
                    <View class="rounded-full bg-secondary px-2 py-0.5">
                      <Text class="text-[10.5px] font-medium text-muted-foreground">未连接</Text>
                    </View>
                  }
                >
                  <View class="flex-row items-center gap-1.5 rounded-full bg-emerald-50 dark:bg-emerald-950/40 px-2 py-0.5">
                    <View class="rounded-full bg-emerald-500" style={{ width: 6, height: 6 }} />
                    <Text class="text-[10.5px] font-medium text-emerald-700 dark:text-emerald-300">
                      {officialConnected() && preferOfficial()
                        ? `官方 API 已连接${accountDisplayHandle() ? ` · ${accountDisplayHandle()}` : ""}`
                        : `已连接${accountDisplayHandle() ? ` · ${accountDisplayHandle()}` : ""}`}
                    </Text>
                  </View>
                </If>
              </View>
              <Text class="text-[12px] text-muted-foreground">
                登录后即可实时读取关注博主动态并同步 X 书签。建议使用副号或小号，凭证仅保存在本机。
              </Text>
            </View>
          </View>

          <View class="flex-row items-center gap-1.5" style={{ flexShrink: 0 }}>
            <If
              when={cookieLoggedIn()}
              else={
                <>
                  <SipButton
                    testID="social-x-login-btn"
                    size="sm"
                    variant="primary"
                    label="登录 X"
                    onPress={() => props.onOpenLogin()}
                  />
                  <SipButton
                    testID="social-x-test-btn"
                    size="sm"
                    variant="secondary"
                    label="测试"
                    loadingLabel="测试中…"
                    loading={() => props.testingPlatform() === "x"}
                    onPress={() => void props.onRunTest()}
                  />
                </>
              }
            >
              <SipButton
                testID="x-bookmarks-native-sync-btn"
                size="sm"
                variant="secondary"
                icon={RefreshCw}
                label="同步书签"
                loadingLabel="同步中…"
                loading={syncingNative}
                onPress={() => void runNativeSync(2)}
              />
              <SipButton
                testID="social-x-more-btn"
                size="sm"
                variant="ghost"
                icon={Ellipsis}
                label="更多"
                loading={() => props.loggingOut() === "x" || props.testingPlatform() === "x"}
                onPress={openAccountMenu}
              />
            </If>
          </View>
        </View>

        <If when={Boolean(props.cfg()?.xCircuitOpen)}>
          <View
            testID="social-x-circuit-banner"
            class="flex-row items-center justify-between gap-2 rounded-xl bg-rose-50/85 dark:bg-rose-950/30 border border-rose-200/80 dark:border-rose-800/50 px-3.5 py-2.5"
          >
            <Text class="flex-1 text-[11.5px] text-rose-800 dark:text-rose-200">
              {`当前触发了频率保护，暂停拉取约 ${Math.max(1, Math.ceil((props.cfg()?.xCircuitRemainingSecs ?? 0) / 60))} 分钟。可稍后再试或重置冷却。`}
            </Text>
            <SipButton
              testID="social-x-circuit-reset"
              size="xs"
              variant="secondary"
              label="重置冷却"
              loadingLabel="重置中…"
              loading={props.resettingCircuit}
              onPress={() => void props.onResetCircuit()}
            />
          </View>
        </If>

        <If when={Boolean(props.testResults().x)}>
          <Text
            class={
              props.testResults().x?.ok
                ? "text-[11.5px] text-emerald-700 dark:text-emerald-400"
                : "text-[11.5px] text-rose-600 dark:text-rose-400"
            }
          >
            {props.testResults().x?.text}
          </Text>
        </If>

        <If when={Boolean(nativeFeedback())}>
          <Text class="text-[11.5px] font-medium text-sip-accent">{nativeFeedback()}</Text>
        </If>
      </View>

      {/* 2. Inline X Subscriptions Management */}
      <SocialPlatformSubsCard
        platforms={["x"]}
        title="已订阅的 X 博主"
        addPlaceholder="粘贴 X 主页链接或 @用户名，例如 @paulg"
        emptyTitle="还没有订阅 X 博主"
        emptyHint="粘贴任意 X 主页链接或 @用户名，即可在「动态」时间线安静追更。"
        managerPlatformFilter="x"
      />

      {/* 3. X Bookmarks Section */}
      <View
        testID="x-bookmarks-settings"
        class="rounded-2xl border border-border bg-card p-5 gap-3.5"
      >
        <View class="flex-row items-center justify-between gap-3">
          <View class="flex-1 min-w-0 gap-0.5">
            <View class="flex-row items-center gap-2">
              <Text class="text-[14px] font-semibold text-foreground">X 书签</Text>
              <Text class="text-[11.5px] text-muted-foreground">
                已同步 {xStatus()?.total ?? 0} 条 · {xStatus()?.folders.length ?? 0} 个文件夹
              </Text>
            </View>
            <Text class="text-[12px] text-muted-foreground">
              把在 X 收藏的内容自动整理进 Sip，支持全文搜索、离线保存外链与双向取消收藏。
            </Text>
          </View>
          <SipButton
            label="查看 X 书签"
            icon={Bookmark}
            variant="accent"
            size="sm"
            onPress={() => void selectChannel({ mode: "x_bookmarks", label: "X 书签" })}
          />
        </View>

        <View class="rounded-xl border border-border bg-sidebar overflow-hidden">
          <SettingsSwitchRow
            title="同步时自动保存推文里的外链文章"
            desc="遇到带文章链接的书签，自动存原文与图片到本机"
            checked={() => Boolean(xStatus()?.settings.autoArchiveLinks)}
            onToggle={() => void toggleBookmarkSetting("autoArchiveLinks")}
          />
          <SettingsSwitchRow
            borderedTop
            title="在 Sip 删除时同步取消 X 收藏"
            desc="关闭后，仅从 Sip 移除，不影响 X 收藏"
            checked={() => xStatus()?.settings.allowRemoteUnbookmark !== false}
            onToggle={() => void toggleBookmarkSetting("allowRemoteUnbookmark")}
          />
        </View>

        {/* Other Bookmark Sync Methods (Clipper + JSON) */}
        <View class="pt-1 gap-2.5">
          <View
            onPress={() => moreSyncOpen.update((v) => !v)}
            role="button"
            style={{ cursor: "pointer" }}
            class="flex-row items-center justify-between py-0.5 active:opacity-75"
          >
            <View class="flex-row items-center gap-1.5">
              <Ico
                icon={moreSyncOpen() ? ChevronDown : ChevronRight}
                size={12}
                class="text-muted-foreground"
              />
              <Text class="text-[12px] font-medium text-muted-foreground">
                其他书签同步方式（乔木剪藏扩展 · JSON 导入）
              </Text>
            </View>
            <Text class="text-[11px] text-muted-foreground">
              {moreSyncOpen() ? "收起" : "展开"}
            </Text>
          </View>

          <If when={moreSyncOpen()}>
            <View class="gap-2.5 rounded-xl border border-border bg-sidebar p-3.5">
              <View class="flex-row items-center justify-between gap-3">
                <View class="flex-1 gap-0.5">
                  <Text class="text-[12.5px] font-medium text-foreground">
                    乔木剪藏 Chrome 扩展自动同步
                  </Text>
                  <Text class="text-[11px] text-muted-foreground">
                    安装乔木剪藏扩展后自动连接本机 Sip，刷 X 点收藏自动入库。
                  </Text>
                </View>
                <SipButton
                  label={copiedCode() ? "已复制连接码" : "复制连接码"}
                  icon={copiedCode() ? Check : Copy}
                  variant={copiedCode() ? "success" : "secondary"}
                  size="xs"
                  onPress={copyConnectionCode}
                />
              </View>

              <View class="flex-row items-center justify-between gap-3 pt-2.5 border-t border-border">
                <View class="flex-1 gap-0.5">
                  <Text class="text-[12.5px] font-medium text-foreground">
                    从 JSON 文件导入书签备份
                  </Text>
                  <Text class="text-[11px] text-muted-foreground">
                    支持乔木剪藏、twitter-web-exporter 或 xarchive 导出的 JSON 文件。
                  </Text>
                </View>
                <SipButton
                  testID="x-import-json-btn"
                  label="导入 JSON…"
                  icon={Upload}
                  variant="secondary"
                  size="xs"
                  loading={importingJson}
                  loadingLabel="导入中…"
                  onPress={() => void runImportJson()}
                />
              </View>
              <If when={Boolean(jsonFeedback())}>
                <Text class="text-[11.5px] font-medium text-sip-accent">{jsonFeedback()}</Text>
              </If>
            </View>
          </If>
        </View>

        {/* Pending Remote Unbookmarks (only shown if any queued) */}
        <If when={(xStatus()?.pendingUnbookmarks.length ?? 0) > 0}>
          <View class="rounded-xl border border-border bg-sidebar p-3.5 gap-2">
            <Text class="text-[12px] font-medium text-foreground">
              等待在 X 上取消的收藏（{xStatus()?.pendingUnbookmarks.length ?? 0}）
            </Text>
            <Each of={xStatus()?.pendingUnbookmarks ?? []}>
              {(p) => (
                <View class="flex-row items-center justify-between gap-2 rounded-lg bg-card border border-border px-3 py-1.5">
                  <View class="flex-1 min-w-0">
                    <Text class="text-[12px] text-foreground line-clamp-1">
                      {p().titlePreview || `#${p().tweetId}`}
                    </Text>
                    <Text class="text-[10.5px] text-muted-foreground">
                      @{p().authorHandle || "X"} · {formatRelativeTime(p().queuedAt)}
                    </Text>
                  </View>
                  <SipButton
                    label="撤回"
                    icon={RotateCcw}
                    variant="ghost"
                    size="xs"
                    onPress={() => {
                      void sipApi.cancelXPendingUnbookmark(p().tweetId).then(() => {
                        void refreshXStatus(false);
                        notify("已撤回取消 X 收藏任务");
                      });
                    }}
                  />
                </View>
              )}
            </Each>
          </View>
        </If>

        {/* Removed/Ignored Bookmarks Recovery (only shown if > 0) */}
        <If when={(xStatus()?.tombstoneCount ?? 0) > 0}>
          <View class="pt-1 gap-2">
            <View class="flex-row items-center justify-between">
              <Text class="text-[11.5px] text-muted-foreground">
                已从 Sip 移除的书签（{xStatus()?.tombstoneCount ?? 0} 条不会重复同步）
              </Text>
              <SipButton
                label={tombstonesOpen() ? "收起" : "查看与恢复"}
                icon={Folder}
                variant="ghost"
                size="xs"
                onPress={() => {
                  const next = !tombstonesOpen();
                  tombstonesOpen.set(next);
                  if (next) void loadXTombstones();
                }}
              />
            </View>
            <If when={tombstonesOpen()}>
              <View class="gap-1.5 rounded-xl border border-border bg-sidebar p-3">
                <Each of={xTombstones()}>
                  {(tb) => (
                    <View class="flex-row items-center justify-between gap-2 rounded-lg bg-card border border-border px-3 py-1.5">
                      <View class="flex-1 min-w-0">
                        <Text class="text-[12px] text-foreground line-clamp-1">
                          {tb().titlePreview}
                        </Text>
                        <Text class="text-[10.5px] text-muted-foreground">
                          @{tb().authorHandle || "X"} · 移除于 {formatRelativeTime(tb().deletedAt)}
                        </Text>
                      </View>
                      <SipButton
                        label="恢复同步"
                        icon={RotateCcw}
                        variant="secondary"
                        size="xs"
                        onPress={() => {
                          void sipApi.restoreXTombstone(tb().tweetId).then(async () => {
                            await refreshXStatus(true);
                            notify("已恢复，下次同步将重新导入");
                          });
                        }}
                      />
                    </View>
                  )}
                </Each>
              </View>
            </If>
          </View>
        </If>
      </View>

      {/* 4. Collapsible Connection Methods & Advanced Options */}
      <View class="rounded-2xl border border-border bg-card p-5 gap-3">
        <View
          testID="social-advanced-toggle"
          onPress={() => advancedOpen.update((v) => !v)}
          role="button"
          style={{ cursor: "pointer" }}
          class="flex-row items-center justify-between gap-2 active:opacity-75"
        >
          <View class="flex-row items-center gap-2">
            <Ico
              icon={advancedOpen() ? ChevronDown : ChevronRight}
              size={13}
              class="text-muted-foreground"
            />
            <Text class="text-[13px] font-medium text-foreground">
              连接方式与高级选项（官方 X API）
            </Text>
            <If when={officialConnected()}>
              <View class="rounded-full bg-emerald-50 dark:bg-emerald-950/40 px-2 py-0.5">
                <Text class="text-[10.5px] font-medium text-emerald-700 dark:text-emerald-300">
                  已授权
                </Text>
              </View>
            </If>
          </View>
          <Text class="text-[11px] text-muted-foreground">
            {advancedOpen() ? "收起" : "展开"}
          </Text>
        </View>

        <If when={advancedOpen()}>
          <View class="gap-3.5 pt-2 border-t border-border">
            {/* Official X API v2 */}
            <View class="rounded-xl border border-border bg-sidebar p-4 gap-3">
              <View class="flex-row items-center justify-between gap-2">
                <View class="gap-0.5 flex-1">
                  <Text class="text-[13px] font-semibold text-foreground">
                    官方 X API（OAuth 2.0 · 推荐进阶）
                  </Text>
                  <Text class="text-[11.5px] text-muted-foreground">
                    使用你的 X 开发者应用授权，零风控风险；一次授权可同时驱动博主时间线与书签同步。
                  </Text>
                </View>
                <If when={officialConnected()}>
                  <View class="rounded-full bg-emerald-50 dark:bg-emerald-950/40 px-2.5 py-0.5">
                    <Text class="text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                      已连接 @{props.cfg()?.xOfficialApiUsername || xStatus()?.settings.apiUsername || "X"}
                    </Text>
                  </View>
                </If>
              </View>

              <View class="flex-row items-center gap-2">
                <Text class="text-[11.5px] text-muted-foreground">回调地址：</Text>
                <Text class="text-[11.5px] font-mono text-foreground flex-1">
                  {xStatus()?.oauthRedirectUri || "http://127.0.0.1:41938/x-callback"}
                </Text>
                <SipButton
                  label={copiedRedirect() ? "已复制" : "复制"}
                  icon={copiedRedirect() ? Check : Copy}
                  variant="ghost"
                  size="xs"
                  onPress={() => {
                    void Clipboard.write({
                      text: xStatus()?.oauthRedirectUri || "http://127.0.0.1:41938/x-callback",
                    });
                    copiedRedirect.set(true);
                    setTimeout(() => copiedRedirect.set(false), 1800);
                  }}
                />
              </View>

              <View class="flex-row items-center gap-2">
                <Input
                  value={clientIdDraft()}
                  onChange={(e) => clientIdDraft.set(e.value)}
                  placeholder="填写你的 X App Client ID"
                  class={field}
                />
                <SipButton
                  label={officialConnected() ? "重新授权" : "去浏览器授权"}
                  icon={ExternalLink}
                  variant={officialConnected() ? "secondary" : "primary"}
                  size="xs"
                  loading={() => oauthStarting() || oauthPolling()}
                  loadingLabel={oauthPolling() ? "等待授权完成…" : "启动中…"}
                  onPress={() => void startOAuth()}
                />
              </View>

              <If when={officialConnected()}>
                <View class="gap-2.5 pt-1">
                  <View class="flex-row flex-wrap items-center gap-2">
                    <SipButton
                      label="同步书签"
                      icon={RefreshCw}
                      variant="primary"
                      size="xs"
                      loading={syncingApi}
                      loadingLabel="同步中…"
                      onPress={() => void runApiSync(2)}
                    />
                    <SipButton
                      label="同步最近 800 条"
                      variant="secondary"
                      size="xs"
                      loading={syncingApi}
                      loadingLabel="拉取中…"
                      onPress={() => void runApiSync(8)}
                    />
                    <SipButton
                      label="测试时间线"
                      variant="secondary"
                      size="xs"
                      loading={() => props.testingPlatform() === "x"}
                      loadingLabel="测试中…"
                      onPress={() => void props.onRunTest()}
                    />
                    <SipButton
                      label="断开授权"
                      loadingLabel="断开中…"
                      loading={disconnectingApi}
                      icon={Trash2}
                      variant="ghost"
                      size="xs"
                      onPress={() => void disconnectApi()}
                    />
                  </View>

                  <View class="rounded-xl border border-border bg-card overflow-hidden">
                    <SettingsSwitchRow
                      testID="social-x-prefer-official-toggle"
                      title="时间线优先使用官方 X API"
                      desc="开启后优先用官方 X API 拉取动态；关闭则用登录态"
                      checked={preferOfficial}
                      onToggle={() =>
                        void props.onSavePatch(
                          { xTimelinePreferOfficialApi: !preferOfficial() },
                          "X 时间线通道偏好"
                        )
                      }
                    />
                    <SettingsSwitchRow
                      borderedTop
                      title="每 30 分钟后台自动同步书签"
                      desc="打开时自动增量检查新收藏，节省 API 用量"
                      checked={() => Boolean(xStatus()?.settings.apiAutoSync)}
                      onToggle={() => void toggleBookmarkSetting("apiAutoSync")}
                    />
                  </View>
                </View>
              </If>

              <If when={Boolean(apiFeedback())}>
                <Text class="text-[11.5px] font-medium text-sip-accent">{apiFeedback()}</Text>
              </If>
            </View>

            {/* Hidden Compatibility Options (Third-party API + Manual Cookie) */}
            <View class="gap-2">
              <View
                testID="social-x-compat-toggle"
                onPress={() => compatOpen.update((v) => !v)}
                role="button"
                style={{ cursor: "pointer" }}
                class="flex-row items-center justify-between py-0.5 active:opacity-75"
              >
                <View class="flex-row items-center gap-1.5">
                  <Ico
                    icon={compatOpen() ? ChevronDown : ChevronRight}
                    size={12}
                    class="text-muted-foreground"
                  />
                  <Text class="text-[12px] font-medium text-muted-foreground">
                    更多兼容方式（第三方 API · 手动凭证）
                  </Text>
                  <If when={Boolean(props.cfg()?.twitterApiConfigured)}>
                    <View class="rounded bg-amber-50 dark:bg-amber-950/40 px-1.5 py-0.5">
                      <Text class="text-[10px] font-medium text-amber-700 dark:text-amber-300">
                        已配置第三方 API
                      </Text>
                    </View>
                  </If>
                </View>
                <Text class="text-[11px] text-muted-foreground">
                  {compatOpen() ? "收起" : "展开"}
                </Text>
              </View>

              <If when={compatOpen()}>
                <View class="gap-3 rounded-xl border border-border bg-sidebar p-3.5">
                  {/* Legacy TwitterAPI.io */}
                  <View class="gap-1.5">
                    <View class="flex-row items-center justify-between gap-2">
                      <Text class="text-[12px] font-medium text-foreground">
                        TwitterAPI.io（第三方备用通道）
                      </Text>
                      <View class="flex-row items-center gap-2">
                        <If when={Boolean(props.cfg()?.twitterApiConfigured)}>
                          <SipButton
                            size="xs"
                            variant="ghost"
                            label="清除"
                            onPress={() =>
                              void props.onSavePatch({ twitterApiKey: "" }, "清除第三方 API Key")
                            }
                          />
                        </If>
                        <View
                          testID="social-twitterapi-link"
                          onPress={() => void openUrl(TWITTERAPI_URL)}
                          role="button"
                          style={{ cursor: "pointer" }}
                          class="flex-row items-center gap-1 rounded-md px-2 py-0.5 bg-sip-dot/10 hover:opacity-85 active:opacity-70"
                        >
                          <Text class="text-[11px] font-medium text-sip-accent">获取 API Key</Text>
                          <Ico icon={ExternalLink} size={10} class="text-sip-accent" />
                        </View>
                      </View>
                    </View>
                    <View class="flex-row items-center gap-2">
                      <Input
                        class={field}
                        masked
                        value={twitterApiKey()}
                        placeholder="粘贴 TwitterAPI.io Key"
                        onChange={(e) => twitterApiKey.set(e.value)}
                        onSubmit={() =>
                          void props
                            .onSavePatch({ twitterApiKey: twitterApiKey() }, "TwitterAPI.io Key")
                            .then(() => twitterApiKey.set(""))
                        }
                      />
                      <SipButton
                        size="xs"
                        label="保存"
                        loading={props.saving}
                        disabled={() => !twitterApiKey().trim()}
                        onPress={() =>
                          void props
                            .onSavePatch({ twitterApiKey: twitterApiKey() }, "TwitterAPI.io Key")
                            .then(() => twitterApiKey.set(""))
                        }
                      />
                    </View>
                  </View>

                  {/* Manual X Cookie */}
                  <View class="gap-1.5 pt-2 border-t border-border">
                    <Text class="text-[11.5px] font-medium text-muted-foreground">
                      手动填入 X 登录凭证（auth_token）
                    </Text>
                    <View class="flex-row items-center gap-2">
                      <Input
                        testID="social-x-auth-input"
                        class={field}
                        masked
                        value={xAuthToken()}
                        placeholder="auth_token 或完整 Cookie"
                        onChange={(e) => xAuthToken.set(e.value)}
                        onSubmit={() => {
                          const val = buildXCookiePayload();
                          if (val) {
                            void props.onSavePatch({ xCookie: val }, "X 登录凭证").then(() => {
                              xAuthToken.set("");
                              xCt0.set("");
                            });
                          }
                        }}
                      />
                      <Input
                        testID="social-x-ct0-input"
                        class="w-32 h-8 px-2.5 rounded-lg border border-border bg-card text-[12px] text-foreground"
                        masked
                        value={xCt0()}
                        placeholder="ct0（可选）"
                        onChange={(e) => xCt0.set(e.value)}
                      />
                      <SipButton
                        testID="social-x-cookie-save"
                        size="xs"
                        label="保存"
                        loading={props.saving}
                        disabled={() => !xAuthToken().trim()}
                        onPress={() => {
                          const val = buildXCookiePayload();
                          if (val) {
                            void props.onSavePatch({ xCookie: val }, "X 登录凭证").then(() => {
                              xAuthToken.set("");
                              xCt0.set("");
                            });
                          }
                        }}
                      />
                    </View>
                  </View>
                </View>
              </If>
            </View>
          </View>
        </If>
      </View>
    </View>
  );
}
