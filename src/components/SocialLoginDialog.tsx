/**
 * [INPUT]: depends on nsh primitives (cleanup, effect, signal, Text, View, WebView, WebViewRef), SipDialog, SipButton, sipApi, appStore (notify), Icons
 * [OUTPUT]: exports SocialLoginDialog in-app WKWebView login modal for X (sub-account), Weibo, Zhihu, Xiaohongshu, and Jike (640px desktop viewport + automatic cookie / localStorage token capture)
 * [POS]: Shared one-click social login modal invoked by SettingsSocialPanel and PreviewDrawer
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { platform } from "os";
import { cleanup, effect, signal, Text, View, WebView, type WebViewRef } from "nsh";
import { sipApi } from "../api/client";
import { notify } from "../store/appStore";
import type { SocialConfigStatus } from "../types";
import { MAC_SAFARI_UA } from "../utils/socialMeta";
import { RefreshCw } from "./Icons";
import { SipButton } from "./SipButton";
import { SipSpinner } from "./SipArt";
import { SipDialog } from "./SipDialog";

const windowsLogin = platform() === "windows";
const LOGIN_URL: Record<"x" | "weibo" | "jike" | "zhihu" | "xiaohongshu", string> = {
  x: "https://x.com/i/flow/login",
  weibo:
    "https://passport.weibo.com/sso/signin?entry=miniblog&source=miniblog&url=https%3A%2F%2Fweibo.com%2F",
  jike: "https://web.okjike.com",
  zhihu: "https://www.zhihu.com/signin",
  xiaohongshu: "https://www.xiaohongshu.com/explore",
};

export function SocialLoginDialog(props: {
  platform: () => "x" | "weibo" | "jike" | "zhihu" | "xiaohongshu" | null;
  reason?: () => string | null;
  onClose: () => void;
  onSuccess: (config: SocialConfigStatus) => void;
}) {
  const checking = signal(false);
  const webviewReady = signal(false);
  const statusText = signal("等待登录完成，成功后将自动读取并关闭");
  const loadError = signal<string | null>(null);
  let webViewRef: WebViewRef | null = null;
  let capturedOnce = false;

  async function tryCapture(manual: boolean) {
    const p = props.platform();
    if (windowsLogin && !manual) return;
    if (!p || !webviewReady() || capturedOnce || checking()) return;
    checking.set(true);
    if (manual) {
      statusText.set("正在读取登录凭证…");
    }
    try {
      if (p === "jike" && webViewRef) {
        try {
          const raw = await webViewRef.evaluate(
            `(() => {
              try {
                if (location.origin !== "https://web.okjike.com") return null;
                return {
                  accessToken: (localStorage.getItem("JK_ACCESS_TOKEN") || "").trim(),
                  refreshToken: (localStorage.getItem("JK_REFRESH_TOKEN") || "").trim(),
                  deviceId: (localStorage.getItem("JK_DEVICE_ID") || "").trim(),
                };
              } catch {
                return { accessToken: "", refreshToken: "", deviceId: "" };
              }
            })()`,
            { timeout: 2500 }
          );
          const val = raw?.value;
          if (val && typeof val === "object" && !Array.isArray(val)) {
            const rec = val as Record<string, unknown>;
            const accessToken = typeof rec.accessToken === "string" ? rec.accessToken.trim() : "";
            const refreshToken = typeof rec.refreshToken === "string" ? rec.refreshToken.trim() : "";
            const deviceId = typeof rec.deviceId === "string" ? rec.deviceId.trim() : "";
            if (accessToken.length >= 12) {
              const parts = [`x-jike-access-token=${accessToken}`];
              if (refreshToken) parts.push(`x-jike-refresh-token=${refreshToken}`);
              if (deviceId) parts.push(`x-jike-device-id=${deviceId}`);
              const config = await sipApi.saveSocialConfig({ jikeCookie: parts.join("; ") });
              capturedOnce = true;
              notify("已登录即刻，动态直连已就绪");
              props.onSuccess(config);
              props.onClose();
              return;
            }
          }
        } catch {
          // Page may be navigating or evaluate unavailable; fall back to cookie store check.
        }
      }
      if (p === "xiaohongshu" && webViewRef) {
        try {
          const authCheck = await webViewRef.evaluate(
            `(() => {
              try {
                const unwrap = (v) => (v && typeof v === "object" ? (v._value ?? v.value ?? v._rawValue ?? v) : v);
                const st = window.__INITIAL_STATE__ || {};
                const u = st.user || {};
                const info = unwrap(u.userInfo) || {};
                const hasUid = typeof info.userId === "string" && info.userId.trim().length > 0 && !info.guest;
                const hasSidebarProfile = Boolean(document.querySelector('.user.side-bar-component a[href*="/user/profile/"]'));
                const hasLoginWall = Boolean(document.querySelector('.login-container, .login-modal'));
                return { loggedIn: unwrap(u.loggedIn) === true || (hasUid && !hasLoginWall) || (hasSidebarProfile && !hasLoginWall) };
              } catch {
                return { loggedIn: false };
              }
            })()`,
            { timeout: 2500 }
          );
          const v = authCheck?.value;
          const loggedIn =
            Boolean(v && typeof v === "object" && !Array.isArray(v) && (v as Record<string, unknown>).loggedIn);
          if (!loggedIn) {
            if (manual) {
              statusText.set("当前仍为小红书访客态，请先使用小红书 App 扫码完成登录");
            }
            return;
          }
        } catch {
          if (manual) {
            statusText.set("正在等待小红书页面加载完成，请稍后重试");
          }
          return;
        }
      }
      if (p === "weibo" && !manual && webViewRef) {
        try {
          const loc = await webViewRef.evaluate(
            `(() => ({ host: location.hostname || "", path: location.pathname || "" }))()`,
            { timeout: 2000 }
          );
          const v = loc?.value;
          if (v && typeof v === "object" && !Array.isArray(v)) {
            const rec = v as Record<string, unknown>;
            const host = typeof rec.host === "string" ? rec.host.toLowerCase() : "";
            const path = typeof rec.path === "string" ? rec.path.toLowerCase() : "";
            if (
              host.includes("passport.weibo.com") ||
              host.includes("login.sina.com.cn") ||
              path.startsWith("/newlogin") ||
              path.startsWith("/login") ||
              path.startsWith("/visitor")
            ) {
              return;
            }
          }
        } catch {
          // Navigating between passport and weibo.com; wait for next poll.
          return;
        }
      }
      const res = await sipApi.captureSocialCookie(p);
      if (res.captured) {
        capturedOnce = true;
        notify(
          p === "x"
            ? "已登录 X 小号，实时时间线已就绪"
            : p === "jike"
              ? "已登录即刻，动态直连已就绪"
              : p === "zhihu"
                ? "已登录知乎，答主与专栏直连已就绪"
                : p === "xiaohongshu"
                  ? "已登录小红书，笔记直连已就绪"
                  : "已登录微博，实时直连已就绪"
        );
        props.onSuccess(res.config);
        props.onClose();
        return;
      }
      if (manual) {
        statusText.set("尚未检测到登录状态，请先在上方完成登录后重试");
      }
    } catch (e) {
      if (manual) {
        statusText.set(`读取失败：${String(e)}`);
      }
    } finally {
      checking.set(false);
    }
  }

  effect(() => {
    const p = props.platform();
    capturedOnce = false;
    loadError.set(null);
    webviewReady.set(false);
    statusText.set(
      p === "x"
        ? "等待登录完成，成功后将自动读取并关闭（建议用账号密码登录小号）"
        : "等待登录完成，成功后将自动读取并关闭"
    );
    if (!p) return;
    if (windowsLogin) {
      statusText.set("登录后请点击右侧按钮确认连接");
      webviewReady.set(true);
      return;
    }
    void sipApi
      .clearSocialWebview(p)
      .catch(() => {})
      .finally(() => {
        if (props.platform() === p) {
          webviewReady.set(true);
        }
      });
    const timer = setInterval(() => {
      void tryCapture(false);
    }, 1800);
    cleanup(() => clearInterval(timer));
  });

  return (
    <If when={props.platform()}>
      {(plat) => (
        <SipDialog
          open={true}
          testID="social-login-dialog"
          width={640}
          height={660}
          onClose={props.onClose}
          title={() =>
            plat() === "x"
              ? "登录 X（建议使用只读小号）"
              : plat() === "jike"
                ? "登录即刻账号"
                : plat() === "zhihu"
                  ? "登录知乎账号"
                  : plat() === "xiaohongshu"
                    ? "登录小红书账号"
                    : "登录微博"
          }
          subtitle={() => {
            if (windowsLogin) return "独立登录窗口。点击确认后，细品将登录凭证保存在本机，用于读取订阅。";
            const custom = props.reason?.();
            if (custom) return custom;
            return plat() === "x"
              ? "凭证仅保存在本机，与浏览器主号隔离；登录成功后自动关闭。"
              : plat() === "jike"
                ? "使用即刻 App 扫码登录，凭证仅保存在本机，成功后自动读取关闭。"
                : plat() === "zhihu"
                  ? "使用知乎 App 扫码登录，凭证仅保存在本机，成功后自动读取关闭。"
                  : plat() === "xiaohongshu"
                    ? "使用小红书 App 扫码登录，凭证仅保存在本机，成功后自动读取关闭。"
                    : "支持微博 App 扫码或密码登录，凭证仅保存在本机。";
          }}
          bodyClass="flex-1 flex-col overflow-hidden bg-white dark:bg-[#141311]"
          footerLeft={
            <View class="flex-row items-center gap-2">
              <SipButton
                size="xs"
                variant="secondary"
                icon={RefreshCw}
                label="刷新"
                onPress={() => {
                  loadError.set(null);
                  webViewRef?.reload();
                }}
              />
              <Text class="text-[11.5px] text-muted-foreground line-clamp-1">
                {statusText()}
              </Text>
            </View>
          }
          footerRight={
            <>
              <SipButton
                size="sm"
                variant="secondary"
                label="取消"
                onPress={props.onClose}
              />
              <SipButton
                testID="social-login-capture-btn"
                size="sm"
                variant="primary"
                label="我已登录，立即读取"
                loadingLabel="读取中…"
                loading={checking}
                onPress={() => void tryCapture(true)}
              />
            </>
          }
        >
          <If when={Boolean(loadError())}>
            <View class="px-4 py-2.5 bg-rose-50 dark:bg-rose-950/30 border-b border-rose-200/70 dark:border-rose-800/50">
              <Text class="text-[12px] text-rose-700 dark:text-rose-300">
                {`页面加载受阻（${loadError()}），请检查网络或代理后点击左下角「刷新」。`}
              </Text>
            </View>
          </If>
          <View class="flex-1 w-full bg-white dark:bg-[#141311]">
            <If
              when={webviewReady()}
              else={
                <View class="flex-1 items-center justify-center gap-2">
                  <SipSpinner size={20} />
                  <Text class="text-[12px] text-muted-foreground">正在准备干净的登录环境…</Text>
                </View>
              }
            >
              <WebView
                ref={(el) => {
                  webViewRef = el;
                }}
                src={LOGIN_URL[plat()]}
                incognito={windowsLogin}
                userAgent={windowsLogin ? undefined : MAC_SAFARI_UA}
                class="flex-1 w-full h-full"
                onLoad={() => {
                  loadError.set(null);
                  void tryCapture(false);
                }}
                onNavigationStateChange={() => {
                  void tryCapture(false);
                }}
                onError={(e) => {
                  loadError.set(e.message || "网络错误");
                }}
              />
            </If>
          </View>
        </SipDialog>
      )}
    </If>
  );
}
