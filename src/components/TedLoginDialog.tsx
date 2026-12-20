/**
 * [INPUT]: depends on nsh primitives (cleanup, effect, signal, Text, View), sipApi, appStore (notify), Icons, SipButton, SipSpinner, SipDialog
 * [OUTPUT]: exports TedLoginDialog (native popup-capable OAuth WKWebView sign-in modal supporting Google/Apple/Email), openTedLogin, closeTedLogin, tedAuth, and refreshTedAuthStatus
 * [POS]: Shared TED.com authentication dialog mounted in SipShell and invoked by VideoPlatformHub, SocialVideoTab, PreviewDrawer, and MediaWorkspace
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, effect, signal, Text, View } from "nsh";
import { sipApi } from "../api/client";
import { mediaShows, notify } from "../store/appStore";
import { RefreshCw } from "./Icons";
import { SipSpinner } from "./SipArt";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";

export const TED_SIGN_IN_URL =
  "https://auth.ted.com/session/new?referrer=https%3A%2F%2Fwww.ted.com%2F";

export interface TedAuthState {
  signedIn: boolean;
  supported?: boolean;
  userId?: string | null;
}

export const tedAuth = signal<TedAuthState | null>(null);

const loginOpen = signal(false);
let onSuccessCallback: (() => void | Promise<void>) | null = null;
let autoSeededThisSession = false;

export async function ensureTedLatestSynced(silent = true): Promise<boolean> {
  if (autoSeededThisSession) return false;
  autoSeededThisSession = true;
  try {
    const res = await sipApi.tedEnsureLatest(false);
    if (res.shows && res.shows.length > 0) {
      mediaShows.set(res.shows);
    }
    if (res.seeded) {
      if (!silent) {
        notify(`已自动同步「TED 最新演讲」最近 ${res.episodesCount ?? 8} 条双语视频到视听库`);
      }
      return true;
    }
  } catch {
    autoSeededThisSession = false;
  }
  return false;
}

export async function refreshTedAuthStatus(): Promise<TedAuthState> {
  try {
    const res = await sipApi.tedAuthStatus();
    const next: TedAuthState = {
      signedIn: Boolean(res.signedIn),
      supported: res.supported ?? true,
      userId: res.userId ?? null,
    };
    tedAuth.set(next);
    if (next.signedIn) {
      void ensureTedLatestSynced(true);
    }
    return next;
  } catch {
    const fallback: TedAuthState = { signedIn: false, supported: true };
    tedAuth.set(fallback);
    return fallback;
  }
}

export function openTedLogin(onSuccess?: () => void | Promise<void>) {
  onSuccessCallback = onSuccess ?? null;
  loginOpen.set(true);
}

export function closeTedLogin() {
  loginOpen.set(false);
  onSuccessCallback = null;
  void sipApi.closeNativeSocialLogin().catch(() => {});
}

export function TedLoginDialog() {
  const checking = signal(false);
  const nativeWindowActive = signal(false);
  const unsupported = signal(false);
  const statusText = signal("正在打开 TED 独立登录窗口（支持 Google / Apple / 邮箱登录）…");
  let capturedOnce = false;
  let pollingStopped = false;
  let consecutiveOk = 0;

  async function launchNativeWindow() {
    pollingStopped = false;
    consecutiveOk = 0;
    try {
      const res = await sipApi.openNativeSocialLogin(
        TED_SIGN_IN_URL,
        "登录 TED 账号（支持 Google / Apple 登录）"
      );
      if (res.ok) {
        nativeWindowActive.set(true);
        unsupported.set(false);
        statusText.set("已在独立窗口打开 TED 登录页，完成 Google 或账号登录后会自动检测并关闭");
        return true;
      }
    } catch {
      // Non-macOS or native window unavailable.
    }
    nativeWindowActive.set(false);
    unsupported.set(true);
    statusText.set("当前平台暂不支持内嵌原生登录窗口；公开 TED 搜索、浏览与双语字幕精听仍可直接使用。");
    return false;
  }

  async function checkLogin(manual: boolean) {
    if (!loginOpen() || capturedOnce || checking()) return;
    if (!manual && pollingStopped) return;
    checking.set(true);
    if (manual) {
      statusText.set("正在核验 TED 登录状态…");
    }
    try {
      const res = await sipApi.tedAuthRefresh();
      if (res.supported === false) {
        unsupported.set(true);
        pollingStopped = true;
        statusText.set("当前平台暂不支持内嵌原生登录窗口；公开 TED 搜索、浏览与双语字幕精听仍可直接使用。");
        return;
      }
      if (res.signedIn) {
        consecutiveOk += 1;
        // On auto-poll, confirm cleanly (or immediately on manual click) before closing window.
        if (manual || consecutiveOk >= 1) {
          capturedOnce = true;
          tedAuth.set({
            signedIn: true,
            supported: true,
            userId: res.userId ?? null,
          });
          const cb = onSuccessCallback;
          closeTedLogin();
          notify("已登录 TED，正在自动同步最新双语演讲到视听库…");
          void ensureTedLatestSynced(false);
          if (cb) void cb();
          return;
        }
      } else {
        consecutiveOk = 0;
        if (!manual && nativeWindowActive() && res.windowOpen === false) {
          nativeWindowActive.set(false);
          pollingStopped = true;
          statusText.set("登录窗口已关闭。如需继续，请点击下方「重新打开登录窗」或「我已完成登录」。");
          return;
        }
        if (manual) {
          statusText.set("暂未检测到 TED 有效登录态，请先在独立窗口完成 Google 或账号登录");
        }
      }
    } catch (e) {
      if (manual) {
        statusText.set(`检测失败：${String(e)}`);
      }
    } finally {
      checking.set(false);
    }
  }

  effect(() => {
    const open = loginOpen();
    if (!open) {
      capturedOnce = false;
      pollingStopped = false;
      consecutiveOk = 0;
      nativeWindowActive.set(false);
      unsupported.set(false);
      return;
    }
    capturedOnce = false;
    pollingStopped = false;
    consecutiveOk = 0;
    void launchNativeWindow();
    const timer = setInterval(() => {
      void checkLogin(false);
    }, 2000);
    cleanup(() => clearInterval(timer));
  });

  return (
    <If when={loginOpen()}>
      {() => (
        <SipDialog
          testID="ted-login-dialog"
          title="登录 TED 账号"
          subtitle="支持 Google / Apple 或邮箱登录，凭证仅存本机。"
          width={560}
          onClose={closeTedLogin}
          footerLeft={
            <View class="flex-row items-center gap-2">
              <If when={checking() || nativeWindowActive()}>
                <SipSpinner size={12} />
              </If>
              <Text class="text-[11px] text-muted-foreground">{statusText()}</Text>
            </View>
          }
          footerRight={
            <View class="flex-row items-center gap-2">
              <SipButton variant="ghost" size="sm" label="取消" onPress={closeTedLogin} />
              <If when={!unsupported()}>
                <SipButton
                  variant="secondary"
                  size="sm"
                  icon={RefreshCw}
                  label="重新打开登录窗"
                  onPress={() => void launchNativeWindow()}
                />
              </If>
              <If when={!unsupported()}>
                <SipButton
                  testID="ted-login-check-btn"
                  variant="primary"
                  size="sm"
                  label="我已完成登录"
                  disabled={checking}
                  onPress={() => void checkLogin(true)}
                />
              </If>
            </View>
          }
        >
          <View class="px-5 py-5 gap-3">
            <View class="rounded-xl bg-muted/40 border border-border/60 px-4 py-3.5 gap-2">
              <Text class="text-[13px] font-medium text-foreground">
                {unsupported() ? "公开内容免登录可用" : "独立窗口支持 Google 弹窗授权"}
              </Text>
              <Text class="text-[12px] text-muted-foreground leading-[18px]">
                {unsupported()
                  ? "Windows 端暂不支持读取原生 WebKit Cookie，但你可以直接搜索、浏览 TED 演讲，或粘贴 ted.com/talks/... 链接享受官方双语字幕精听。"
                  : "请在弹出的独立登录窗口中点击「Continue with Google」或使用邮箱登录。若你此前在 Sip 中登录过 YouTube，将共享本机 Google 会话，授权更快捷；退出 TED 时不会清除 Google / YouTube 登录态。"}
              </Text>
            </View>
          </View>
        </SipDialog>
      )}
    </If>
  );
}
