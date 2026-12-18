/**
 * [INPUT]: depends on nsh primitives (cleanup, effect, signal, Text, View, WebView, type WebViewRef), sipApi, appStore (notify), MAC_SAFARI_UA, Icons, SipButton, SipDialog
 * [OUTPUT]: exports YouTubeLoginDialog (WebView2 sign-in and channel selection on Windows, WKWebView on macOS), openYouTubeLogin, youtubeSignedIn, and refreshYouTubeAuthStatus
 * [POS]: Shared YouTube authentication dialog mounted in SipShell and invoked by SettingsGeneralSection and MediaWorkspace when YouTube bot-check requires login
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, effect, signal, Text, View, WebView, type WebViewRef } from "nsh";
import { platform } from "os";
import { channelChoices, youtubeChannelRows, youtubeProbe } from "../utils/youtubeWeb";
import { sipApi } from "../api/client";
import { notify } from "../store/appStore";
import { MAC_SAFARI_UA } from "../utils/socialMeta";
import { RefreshCw } from "./Icons";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";

const YT_SIGN_IN_URL =
  "https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2F";

export const youtubeSignedIn = signal<boolean | null>(null);

export const windowsYouTube = platform() === "windows";
const mode = signal<"login" | "channels" | "logout">("login");
let generation = 0;
let onChannels: ((items: ReturnType<typeof channelChoices>) => void) | null = null;
const loginOpen = signal(false);
let onSuccessCallback: (() => void | Promise<void>) | null = null;

export async function refreshYouTubeAuthStatus(): Promise<boolean> {
  // WebView2 retains its own session. Only report a login verified in this run.
  if (windowsYouTube) return youtubeSignedIn() === true;
  try {
    const res = await sipApi.youtubeAuthStatus();
    youtubeSignedIn.set(Boolean(res.signedIn));
    return Boolean(res.signedIn);
  } catch {
    youtubeSignedIn.set(false);
    return false;
  }
}

export function openYouTubeLogin(onSuccess?: () => void | Promise<void>) {
  generation++;
  mode.set("login");
  onSuccessCallback = onSuccess ?? null;
  loginOpen.set(true);
}

export function openWindowsChannels(done: NonNullable<typeof onChannels>) {
  generation++;
  onChannels = done;
  mode.set("channels");
  loginOpen.set(true);
}

export function openWindowsYouTubeLogout() {
  generation++;
  mode.set("logout");
  loginOpen.set(true);
}

export function closeYouTubeLogin() {
  generation++;
  onChannels = null;
  loginOpen.set(false);
  onSuccessCallback = null;
}

export function YouTubeLoginDialog() {
  const checking = signal(false);
  const statusText = signal("登录完成后会自动检测并关闭窗口");
  const loadError = signal<string | null>(null);
  let webViewRef: WebViewRef | null = null;
  let capturedOnce = false;

  async function checkLogin(manual: boolean) {
    if (!loginOpen() || capturedOnce || checking()) return;
    const current = generation;
    const view = webViewRef;
    if (windowsYouTube && (!view || (!manual && mode() !== "login"))) return;
    checking.set(true);
    if (manual) {
      statusText.set("正在检查 YouTube 登录状态…");
    }
    try {
      if (windowsYouTube && view) {
        const result = await view.evaluate(youtubeProbe, { timeout: 3000 });
        if (generation !== current) return;
        const page = result?.value as { state?: string; path?: string } | undefined;
        if (mode() === "logout") {
          if (page?.state === "out" && manual) {
            youtubeSignedIn.set(false);
            closeYouTubeLogin();
            notify("YouTube 已退出");
          } else if (manual) statusText.set("请在 YouTube 头像菜单退出，再返回首页确认");
          return;
        }
        if (page?.state !== "in") {
          if (page?.state === "out") youtubeSignedIn.set(false);
          if (manual || page?.state === "out") statusText.set(page?.state === "out"
            ? "请点击网页右上角登录，再返回 YouTube"
            : "请等待 YouTube 首页加载完成后再检测");
          return;
        }
        youtubeSignedIn.set(true);
        if (mode() === "channels") {
          if (page.path !== "/feed/channels") {
            statusText.set("请在 YouTube 打开订阅 → 管理，再读取频道");
            return;
          }
          const rows = await view.evaluate(youtubeChannelRows, { timeout: 5000 });
          if (generation !== current) return;
          const items = channelChoices(rows?.value);
          if (!items.length) {
            statusText.set("未读到频道，请确认订阅列表已加载后重试");
            return;
          }
          const done = onChannels;
          closeYouTubeLogin();
          done?.(items);
          return;
        }
        capturedOnce = true;
        const cb = onSuccessCallback;
        closeYouTubeLogin();
        notify("已确认 YouTube 网页登录，可点击「导入订阅」选择频道");
        if (cb) void cb();
        return;
      }
      const res = await sipApi.youtubeAuthRefresh();
      if (generation !== current) return;
      if (res.signedIn) {
        capturedOnce = true;
        youtubeSignedIn.set(true);
        const cb = onSuccessCallback;
        closeYouTubeLogin();
        notify("已登录 YouTube，视频播放与转写将自动复用此会话");
        if (cb) void cb();
        return;
      }
      if (manual) {
        statusText.set("暂未检测到 YouTube 登录态，请先完成 Google 登录并进入 youtube.com");
      }
    } catch (e) {
      if (generation === current && (manual || windowsYouTube && statusText() === "正在确认登录状态…")) {
        statusText.set(windowsYouTube ? "页面正在切换或暂时无法读取，请稍后重试" : `检测失败：${String(e)}`);
      }
    } finally {
      if (generation === current) checking.set(false);
    }
  }

  effect(() => {
    const open = loginOpen();
    checking.set(false);
    if (!open) {
      webViewRef = null;
      capturedOnce = false;
      loadError.set(null);
      statusText.set("登录完成后会自动检测并关闭窗口");
      return;
    }
    capturedOnce = false;
    loadError.set(null);
    statusText.set("登录完成后会自动检测并关闭窗口");
    if (windowsYouTube && mode() !== "login") {
      statusText.set(mode() === "channels" ? "向下滚动加载更多频道，再读取" : "请从网页头像菜单退出登录");
      return;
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
          testID="youtube-login-dialog"
          width={560}
          height={680}
          onClose={closeYouTubeLogin}
          title={mode() === "channels" ? "读取 YouTube 订阅" : mode() === "logout" ? "退出 YouTube" : "登录 YouTube"}
          subtitle={windowsYouTube
            ? mode() === "channels" ? "只读取页面已加载的频道。下一步可选择要导入的频道。" : "登录保存在本机 WebView2 中。Sip 只检测网页登录状态。"
            : "登录态仅保存在本机 WebKit 沙盒内，仅在代理节点触发 YouTube 机器人验证时自动提供给播放与转写引擎。"}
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
                  statusText.set("正在刷新页面…");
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
                onPress={closeYouTubeLogin}
              />
              <SipButton
                testID="youtube-login-check-btn"
                size="sm"
                variant="primary"
                label={mode() === "channels" ? "读取已加载频道" : mode() === "logout" ? "确认已退出" : "我已登录，立即检测"}
                loadingLabel="检测中…"
                loading={checking}
                onPress={() => void checkLogin(true)}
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
            <WebView
              ref={(el) => {
                webViewRef = el;
              }}
              src={windowsYouTube ? (mode() === "channels" ? "https://www.youtube.com/feed/channels" : "https://www.youtube.com/") : YT_SIGN_IN_URL}
              userAgent={windowsYouTube ? undefined : MAC_SAFARI_UA}
              class="flex-1 w-full h-full"
              onLoad={() => {
                loadError.set(null);
                if (windowsYouTube) statusText.set(mode() === "channels" ? "向下滚动加载更多频道，再读取" :
                  mode() === "logout" ? "请从网页头像菜单退出登录" : "正在确认登录状态…");
                void checkLogin(false);
              }}
              onNavigationStateChange={() => {
                void checkLogin(false);
              }}
              onError={(e) => {
                loadError.set(e.message || "网络错误");
              }}
            />
          </View>
        </SipDialog>
      )}
    </If>
  );
}
