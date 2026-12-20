/**
 * [INPUT]: depends on nsh primitives (signal, Text, View), nsh/base (Input), nsh/desktop (Menu), sipApi, SocialConfigStatus, PlatformIcon, SipButton, SocialPlatformSubsCard, and Icons
 * [OUTPUT]: exports SocialPlatformTab unified per-platform workspace for Weibo, Jike, Zhihu, Xiaohongshu, and Reddit (friendly account status, one-click login, follow import, inline subscription list, and collapsed manual credential drawer)
 * [POS]: Platform tab component mounted inside SettingsSocialPanel for Weibo / Jike / Zhihu / Xiaohongshu / Reddit
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { Menu } from "nsh/desktop";
import { sipApi } from "../api/client";
import type { SocialConfigStatus } from "../types";
import { ChevronDown, ChevronRight, Ellipsis, Ico } from "./Icons";
import { PlatformIcon } from "./PlatformIcon";
import { SipButton } from "./SipButton";
import { SocialPlatformSubsCard } from "./SocialPlatformSubsCard";

export type ManagedSocialPlatform = "weibo" | "jike" | "zhihu" | "xiaohongshu" | "reddit";

interface PlatformSpecCopy {
  name: string;
  desc: string;
  loginLabel: string;
  disconnectedBadge: string;
  supportsImport: boolean;
  importLabel?: string;
  importBtnTestId?: string;
  subsTitle: string;
  addPlaceholder: string;
  addHint?: string;
  emptyTitle: string;
  emptyHint: string;
  manualLabel: string;
  manualPlaceholder: string;
  patchKey: "weiboCookie" | "jikeCookie" | "zhihuCookie" | "xhsCookie" | "redditCookie";
}

const PLATFORM_COPY: Record<ManagedSocialPlatform, PlatformSpecCopy> = {
  weibo: {
    name: "微博",
    desc: "订阅博主主页与超话，登录后可全站搜博主并一键导入你的关注列表。",
    loginLabel: "登录微博",
    disconnectedBadge: "免登录可用",
    supportsImport: true,
    importBtnTestId: "social-weibo-import-btn",
    subsTitle: "已订阅的微博与超话",
    addPlaceholder: "粘贴微博主页或超话链接，如 https://weibo.com/u/...",
    emptyTitle: "还没有订阅微博博主",
    emptyHint: "登录后点击上方「导入关注」，或直接粘贴微博主页/超话链接即可追更。",
    manualLabel: "手动填入微博登录凭证",
    manualPlaceholder: "粘贴微博 Cookie（含 SUB=...）",
    patchKey: "weiboCookie",
  },
  jike: {
    name: "即刻",
    desc: "订阅即友主页与圈子，扫码登录后可搜索即友并一键导入你的关注与圈子。",
    loginLabel: "扫码登录即刻",
    disconnectedBadge: "支持公开主页",
    supportsImport: true,
    importBtnTestId: "social-jike-import-btn",
    subsTitle: "已订阅的即友与圈子",
    addPlaceholder: "粘贴即刻用户主页或圈子链接",
    emptyTitle: "还没有订阅即友或圈子",
    emptyHint: "扫码登录后点击「导入关注」，就能把常用的即友与圈子一键收进 Sip。",
    manualLabel: "手动填入即刻登录凭证",
    manualPlaceholder: "粘贴即刻凭证（x-jike-access-token）",
    patchKey: "jikeCookie",
  },
  zhihu: {
    name: "知乎",
    desc: "订阅知乎答主回答、文章、想法与专栏长文，扫码登录后支持全站搜答主并一键导入关注。",
    loginLabel: "扫码登录知乎",
    disconnectedBadge: "未登录",
    supportsImport: true,
    importBtnTestId: "social-zhihu-import-btn",
    subsTitle: "已订阅的答主与专栏",
    addPlaceholder: "粘贴知乎答主主页或专栏链接，如 https://www.zhihu.com/people/...",
    emptyTitle: "还没有订阅知乎答主或专栏",
    emptyHint: "扫码登录后点击上方「导入关注」，或粘贴任意知乎答主主页/专栏链接即可追更。",
    manualLabel: "手动填入知乎登录凭证",
    manualPlaceholder: "粘贴知乎 Cookie（含 z_c0=...）",
    patchKey: "zhihuCookie",
  },
  xiaohongshu: {
    name: "小红书",
    desc: "扫码登录后，复制任意小红书单篇笔记链接粘贴到 Sip，即可直接精读图文与视频。",
    loginLabel: "扫码登录小红书",
    disconnectedBadge: "未登录",
    supportsImport: false,
    subsTitle: "已订阅的小红书主页",
    addPlaceholder: "粘贴小红书主页或单篇笔记链接",
    addHint: "提示：如需直接在首页阅读单篇笔记，也可按 Cmd+K 粘贴笔记链接一键精读。",
    emptyTitle: "还没有订阅小红书主页",
    emptyHint: "当前最顺手的用法是复制单篇小红书笔记链接到 Sip 直接精读图文与视频。",
    manualLabel: "手动填入小红书登录凭证",
    manualPlaceholder: "粘贴小红书 Cookie（含 web_session=...）",
    patchKey: "xhsCookie",
  },
  reddit: {
    name: "Reddit",
    desc: "一键登录后可导入已加入社区，或粘贴链接双语精读。",
    loginLabel: "登录 Reddit",
    disconnectedBadge: "未登录",
    supportsImport: true,
    importLabel: "导入已加入社区",
    importBtnTestId: "social-reddit-import-btn",
    subsTitle: "已订阅的 Reddit 社区与用户",
    addPlaceholder: "粘贴 Reddit 社区或用户链接，如 https://www.reddit.com/r/LocalLLaMA 或 r/ClaudeAI",
    emptyTitle: "还没有订阅 Reddit 社区",
    emptyHint: "登录后点击上方「导入已加入社区」即可同步你在 Reddit 已订阅的论坛板块，或直接粘贴 r/LocalLLaMA 等社区链接。",
    manualLabel: "手动填入 Reddit 登录凭证",
    manualPlaceholder: "粘贴 Reddit Cookie（含 reddit_session=... 或 token_v2=...）",
    patchKey: "redditCookie",
  },
};

export function SocialPlatformTab(props: {
  platform: ManagedSocialPlatform;
  cfg: () => SocialConfigStatus | null;
  saving: () => boolean;
  loggingOut: () => string;
  testingPlatform: () => string;
  testResults: () => Record<string, { ok: boolean; text: string }>;
  onOpenLogin: () => void;
  onLogout: () => Promise<void>;
  onRunTest: () => Promise<void>;
  onOpenImport?: () => void;
  onSavePatch: (patch: Parameters<typeof sipApi.saveSocialConfig>[0], label: string) => Promise<void>;
}) {
  const advancedOpen = signal(false);
  const manualCookie = signal("");

  const spec = () => PLATFORM_COPY[props.platform];

  const isConnected = () => {
    const c = props.cfg();
    if (!c) return false;
    switch (props.platform) {
      case "weibo":
        return Boolean(c.weiboCookieConfigured);
      case "jike":
        return Boolean(c.jikeCookieConfigured);
      case "zhihu":
        return Boolean(c.zhihuCookieConfigured);
      case "xiaohongshu":
        return Boolean(c.xhsCookieConfigured);
      case "reddit":
        return Boolean(c.redditCookieConfigured);
    }
  };

  function openAccountMenu() {
    void Menu.popup([
      {
        label: props.testingPlatform() === props.platform ? "正在测试连接…" : "测试连接",
        onSelect: () => void props.onRunTest(),
      },
      {
        label: "重新登录",
        onSelect: () => props.onOpenLogin(),
      },
      {
        label: "退出当前账号",
        onSelect: () => void props.onLogout(),
      },
    ]);
  }

  return (
    <View testID={`social-tab-${props.platform}`} class="gap-4">
      {/* 1. Clean Hero Account Card */}
      <View class="rounded-2xl border border-border bg-card p-5 gap-3">
        <View class="flex-row items-center justify-between gap-3">
          <View class="flex-row items-center gap-3 flex-1 min-w-0">
            <PlatformIcon platform={props.platform} size={30} variant="badge" />
            <View class="flex-1 min-w-0 gap-0.5">
              <View class="flex-row items-center gap-2">
                <Text class="text-[14px] font-semibold text-foreground">{spec().name}</Text>
                <If
                  when={isConnected()}
                  else={
                    <View class="rounded-full bg-secondary px-2 py-0.5">
                      <Text class="text-[10.5px] font-medium text-muted-foreground">
                        {spec().disconnectedBadge}
                      </Text>
                    </View>
                  }
                >
                  <View class="flex-row items-center gap-1.5 rounded-full bg-emerald-50 dark:bg-emerald-950/40 px-2 py-0.5">
                    <View class="rounded-full bg-emerald-500" style={{ width: 6, height: 6 }} />
                    <Text class="text-[10.5px] font-medium text-emerald-700 dark:text-emerald-300">
                      已连接
                    </Text>
                  </View>
                </If>
              </View>
              <Text class="text-[12px] text-muted-foreground">{spec().desc}</Text>
            </View>
          </View>

          <View class="flex-row items-center gap-1.5" style={{ flexShrink: 0 }}>
            <If
              when={isConnected()}
              else={
                <>
                  <SipButton
                    testID={`social-${props.platform}-login-btn`}
                    size="sm"
                    variant="primary"
                    label={spec().loginLabel}
                    onPress={() => props.onOpenLogin()}
                  />
                  <SipButton
                    size="sm"
                    variant="secondary"
                    label="测试"
                    loadingLabel="测试中…"
                    loading={() => props.testingPlatform() === props.platform}
                    onPress={() => void props.onRunTest()}
                  />
                </>
              }
            >
              <If
                when={spec().supportsImport && Boolean(props.onOpenImport)}
                else={
                  <SipButton
                    size="sm"
                    variant="secondary"
                    label="测试连接"
                    loadingLabel="测试中…"
                    loading={() => props.testingPlatform() === props.platform}
                    onPress={() => void props.onRunTest()}
                  />
                }
              >
                <SipButton
                  testID={spec().importBtnTestId}
                  size="sm"
                  variant="primary"
                  label={spec().importLabel ?? "导入关注"}
                  onPress={() => props.onOpenImport?.()}
                />
              </If>
              <SipButton
                size="sm"
                variant="ghost"
                icon={Ellipsis}
                label="更多"
                loading={() =>
                  props.loggingOut() === props.platform ||
                  props.testingPlatform() === props.platform
                }
                onPress={openAccountMenu}
              />
            </If>
          </View>
        </View>

        <If when={Boolean(props.testResults()[props.platform])}>
          <Text
            class={
              props.testResults()[props.platform]?.ok
                ? "text-[11.5px] text-emerald-700 dark:text-emerald-400"
                : "text-[11.5px] text-rose-600 dark:text-rose-400"
            }
          >
            {props.testResults()[props.platform]?.text}
          </Text>
        </If>
      </View>

      {/* 2. Per-Platform Subscriptions */}
      <SocialPlatformSubsCard
        platforms={[props.platform]}
        title={spec().subsTitle}
        addPlaceholder={spec().addPlaceholder}
        addHint={spec().addHint}
        emptyTitle={spec().emptyTitle}
        emptyHint={spec().emptyHint}
        importAction={
          spec().supportsImport && isConnected() && props.onOpenImport
            ? { label: spec().importLabel ?? "导入关注", onPress: props.onOpenImport }
            : undefined
        }
        managerPlatformFilter={props.platform}
      />

      {/* 3. Collapsed Manual Credential Drawer */}
      <View class="rounded-2xl border border-border bg-card p-5 gap-3">
        <View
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
            <Text class="text-[13px] font-medium text-foreground">连接方式与高级选项</Text>
          </View>
          <Text class="text-[11px] text-muted-foreground">
            {advancedOpen() ? "收起" : "展开"}
          </Text>
        </View>

        <If when={advancedOpen()}>
          <View class="gap-2 pt-2 border-t border-border">
            <Text class="text-[11.5px] font-medium text-muted-foreground">
              {spec().manualLabel}
            </Text>
            <View class="flex-row items-center gap-2">
              <Input
                class="flex-1 h-8 px-2.5 rounded-lg border border-border bg-sidebar text-[12px] text-foreground"
                masked
                value={manualCookie()}
                placeholder={spec().manualPlaceholder}
                onChange={(e) => manualCookie.set(e.value)}
                onSubmit={() => {
                  const val = manualCookie().trim();
                  if (!val) return;
                  void props
                    .onSavePatch({ [spec().patchKey]: val }, `${spec().name}登录凭证`)
                    .then(() => manualCookie.set(""));
                }}
              />
              <SipButton
                size="xs"
                label="保存"
                loading={props.saving}
                disabled={() => !manualCookie().trim()}
                onPress={() => {
                  const val = manualCookie().trim();
                  if (!val) return;
                  void props
                    .onSavePatch({ [spec().patchKey]: val }, `${spec().name}登录凭证`)
                    .then(() => manualCookie.set(""));
                }}
              />
            </View>
          </View>
        </If>
      </View>
    </View>
  );
}
