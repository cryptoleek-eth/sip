/**
 * [INPUT]: depends on nsh primitives (cleanup, effect, signal, Text, View, WebView, type WebViewRef), sipApi, appStore (notify), socialMeta (MAC_SAFARI_UA, isMacPlatform, isWindowsPlatform, isBenignWebViewError, formatLoginLoadError), Icons, SipSpinner, SipButton, SipDialog
 * [OUTPUT]: exports BilibiliLoginDialog (shared in-app WKWebView on macOS / WebView2 native window on Windows Bilibili sign-in modal), openBilibiliLogin, closeBilibiliLogin, bilibiliAuth, and refreshBilibiliAuthStatus
 * [POS]: Shared Bilibili authentication dialog mounted in SipShell and invoked by VideoPlatformHub and SettingsAboutPanel
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, effect, signal, Text, View, WebView, type WebViewRef } from "nsh";
import { sipApi } from "../api/client";
import { notify } from "../store/appStore";
import {
  formatLoginLoadError,
  isBenignWebViewError,
  isMacPlatform,
  isWindowsPlatform,
  MAC_SAFARI_UA,
} from "../utils/socialMeta";
import { RefreshCw } from "./Icons";
import { SipSpinner } from "./SipArt";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";

const BILI_SIGN_IN_URL = "https://passport.bilibili.com/login";

export interface BilibiliAuthState {
  signedIn: boolean;
  mid?: string | null;
  uname?: string | null;
  face?: string | null;
}

export const bilibiliAuth = signal<BilibiliAuthState | null>(null);

const loginOpen = signal(false);
let onSuccessCallback: (() => void | Promise<void>) | null = null;

export async function refreshBilibiliAuthStatus(): Promise<BilibiliAuthState> {
  try {
    const res = await sipApi.bilibiliAuthStatus();
    const next: BilibiliAuthState = {
      signedIn: Boolean(res.signedIn),
      mid: res.mid ?? null,
      uname: res.uname ?? null,
      face: res.face ?? null,
    };
    bilibiliAuth.set(next);
    return next;
  } catch {
    const fallback: BilibiliAuthState = { signedIn: false };
    bilibiliAuth.set(fallback);
    return fallback;
  }
}

export function openBilibiliLogin(onSuccess?: () => void | Promise<void>) {
  onSuccessCallback = onSuccess ?? null;
  loginOpen.set(true);
}

export function closeBilibiliLogin() {
  loginOpen.set(false);
  onSuccessCallback = null;
  if (isWindowsPlatform()) {
    void sipApi.closeNativeSocialLogin().catch(() => {});
  }
}

export function BilibiliLoginDialog() {
  const isMac = isMacPlatform();
  const isWindows = isWindowsPlatform();
  const checking = signal(false);
  const nativeWindowActive = signal(false);
  const statusText = signal("登录完成后会自动检测并关闭窗口");
  const loadError = signal<string | null>(null);
  const webViewUserAgent = isMac ? MAC_SAFARI_UA : undefined;
  let webViewRef: WebViewRef | null = null;
  let capturedOnce = false;

  async function launchNativeWindow() {
    loadError.set(null);
    try {
      const res = await sipApi.openNativeSocialLogin(BILI_SIGN_IN_URL, "登录 B 站账号");
      if (res.ok) {
        nativeWindowActive.set(true);
        statusText.set("已在独立窗口打开 B 站登录页，完成后自动检测并关闭");
        return;
      }
    } catch {
      // Fallback handled below
    }
    nativeWindowActive.set(false);
    loadError.set("未检测到可用的 WebView2 运行时");
  }

  async function checkLogin(manual: boolean) {
    if (!loginOpen() || capturedOnce || checking()) return;
    checking.set(true);
    if (manual) {
      statusText.set("正在检查 B 站登录状态…");
    }
    try {
      const res = await sipApi.bilibiliAuthRefresh();
      if (res.signedIn) {
        capturedOnce = true;
        bilibiliAuth.set({
          signedIn: true,
          mid: res.mid ?? null,
          uname: res.uname ?? null,
          face: res.face ?? null,
        });
        const cb = onSuccessCallback;
        closeBilibiliLogin();
        notify(
          res.uname
            ? `已登录 B 站（${res.uname}），高清播放、字幕拉取与关注导入已就绪`
            : "已登录 B 站，高清播放、字幕拉取与关注导入已就绪"
        );
        if (cb) void cb();
        return;
      }
      if (manual) {
        statusText.set("暂未检测到 B 站登录态，请先扫码或账号登录并进入 B 站主页");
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
      nativeWindowActive.set(false);
      loadError.set(null);
      statusText.set("登录完成后会自动检测并关闭窗口");
      return;
    }
    capturedOnce = false;
    loadError.set(null);
    statusText.set("登录完成后会自动检测并关闭窗口");
    if (isWindows) {
      void launchNativeWindow();
    }
    const timer = setInterval(() => {
      void checkLogin(false);
    }, 2000);
    cleanup(() => clearInterval(timer));
  });

  return (
    <If when={loginOpen()}>
      {() => (
        <SipDialog
          open={true}
          testID="bilibili-login-dialog"
          width={560}
          height={680}
          onClose={closeBilibiliLogin}
          title="登录 B 站"
          subtitle="登录态仅存本机，用于导入关注、高清播放与字幕拉取。"
          bodyClass="flex-1 flex-col overflow-hidden bg-white dark:bg-[#141311]"
          footerLeft={
            <View class="flex-row items-center gap-2">
              <SipButton
                size="xs"
                variant="secondary"
                icon={RefreshCw}
                label={isWindows ? "重新打开窗口" : "刷新"}
                onPress={() => {
                  loadError.set(null);
                  if (isWindows) {
                    void launchNativeWindow();
                  } else {
                    webViewRef?.reload();
                  }
                }}
              />
              <Text class="text-[11.5px] text-muted-foreground truncate">
                {statusText()}
              </Text>
            </View>
          }
          footerRight={
            <View class="flex-row items-center gap-2">
              <SipButton
                size="xs"
                variant="secondary"
                label="取消"
                onPress={closeBilibiliLogin}
              />
              <SipButton
                size="xs"
                variant="primary"
                label="我已登录"
                loadingLabel="检测中…"
                loading={checking}
                onPress={() => void checkLogin(true)}
              />
            </View>
          }
        >
          <If when={loadError()}>
            {(err) => (
              <View class="px-4 py-2 bg-[#FEF2F2] dark:bg-[#2A1515] border-b border-[#FECACA] dark:border-[#7F1D1D]">
                <Text class="text-[11.5px] text-[#B91C1C] dark:text-[#FCA5A5]">
                  {formatLoginLoadError(err(), "B 站")}
                </Text>
              </View>
            )}
          </If>
          <View class="flex-1 min-h-0">
            <If
              when={!isWindows}
              else={
                <View class="flex-1 items-center justify-center px-10 gap-4">
                  <If when={nativeWindowActive()}>
                    <SipSpinner size={22} />
                  </If>
                  <Text class="text-[15px] font-semibold text-foreground text-center">
                    已在独立窗口打开 B 站登录页
                  </Text>
                  <Text class="text-[12.5px] text-muted-foreground text-center leading-relaxed">
                    请在弹出的独立登录窗口中扫码或账号密码登录 B 站。完成后 Sip 会自动检测登录态并解锁高清播放、字幕与关注导入。
                  </Text>
                  <View class="flex-row items-center gap-2.5 pt-1">
                    <SipButton
                      size="sm"
                      variant="secondary"
                      label="重新唤起登录窗口"
                      onPress={() => void launchNativeWindow()}
                    />
                    <SipButton
                      size="sm"
                      variant="primary"
                      label="我已登录"
                      loadingLabel="检测中…"
                      loading={checking}
                      onPress={() => void checkLogin(true)}
                    />
                  </View>
                </View>
              }
            >
              <WebView
                ref={(el: WebViewRef) => {
                  webViewRef = el;
                }}
                src={BILI_SIGN_IN_URL}
                userAgent={webViewUserAgent}
                onLoadStart={() => {
                  loadError.set(null);
                }}
                onLoad={() => {
                  loadError.set(null);
                  void checkLogin(false);
                }}
                onError={(e) => {
                  if (isBenignWebViewError(e.message, e.code)) return;
                  loadError.set(e.message || "网络异常");
                }}
                class="flex-1"
              />
            </If>
          </View>
        </SipDialog>
      )}
    </If>
  );
}
