/**
 * [INPUT]: SIP_ACCENT、nsh 原语（Clipboard、openUrl）、Input、ArtToggle、SipButton、Icons 与 bookStore 的书籍云同步状态与接口。
 * [OUTPUT]: WebDavSettings 供「设置 → 书籍与同步」与书架弹窗复用；useWebDavSync 在桌面运行期间静默自动同步。
 * [POS]: 书籍云同步配置卡片与后台调度钩子，支持「云盘文件夹（iCloud / 坚果云本地盘，免密码一键开启）」与「WebDAV（坚果云直达授权页 + 剪贴板填密 / NAS / Alist）」，已配置后默认收起表单。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, Clipboard, effect, openUrl, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { sipApi } from "../api/client";
import { notify } from "../store/appStore";
import {
  reloadWebDavStatus,
  syncWebDavNow,
  webDavBrowserOpen,
  webDavModalOpen,
  webDavStatus,
  webDavSyncing,
} from "../store/bookStore";
import type { AppSyncScopes, BookSyncMode, DetectedCloudFolder, WebDavPresetId } from "../types";
import { SIP_ACCENT } from "../utils/tokens";
import { ArtToggle } from "./ArtControls";
import { Check, Cloud, ExternalLink, FolderOpen, Ico, RefreshCw } from "./Icons";
import { SipButton } from "./SipButton";

const NUTSTORE_DAV_URL = "https://dav.jianguoyun.com/dav/";
const NUTSTORE_SAFETY_URL = "https://www.jianguoyun.com/#/safety";

const PRESETS: readonly {
  id: WebDavPresetId;
  label: string;
  url: string;
  placeholder: string;
  userLabel: string;
  userPlaceholder: string;
  passLabel: string;
  passPlaceholder: string;
  hint: string;
}[] = [
  {
    id: "nutstore",
    label: "坚果云",
    url: NUTSTORE_DAV_URL,
    placeholder: NUTSTORE_DAV_URL,
    userLabel: "坚果云邮箱",
    userPlaceholder: "name@example.com",
    passLabel: "应用密码",
    passPlaceholder: "粘贴坚果云生成的应用密码",
    hint: "点上方按钮直达坚果云安全页，在「第三方应用管理」新建名为 Sip 的应用密码，复制回来粘贴即可。",
  },
  {
    id: "nextcloud",
    label: "Nextcloud",
    url: "",
    placeholder: "https://你的域名/remote.php/dav/files/用户名/",
    userLabel: "用户名",
    userPlaceholder: "Nextcloud 登录用户名",
    passLabel: "应用密码",
    passPlaceholder: "建议在安全设置中生成应用密码",
    hint: "支持 Nextcloud 与 ownCloud，填写 WebDAV 地址与账号即可。",
  },
  {
    id: "synology",
    label: "群晖 NAS",
    url: "",
    placeholder: "https://nas.example.com:5006",
    userLabel: "NAS 账号",
    userPlaceholder: "群晖用户名",
    passLabel: "密码",
    passPlaceholder: "群晖登录密码",
    hint: "需在群晖套件中心开启 WebDAV Server（默认 HTTPS 端口 5006）。",
  },
  {
    id: "alist",
    label: "Alist / OpenList",
    url: "",
    placeholder: "https://你的域名/dav",
    userLabel: "账号",
    userPlaceholder: "Alist 用户名",
    passLabel: "密码",
    passPlaceholder: "Alist 密码",
    hint: "可直接指向网盘里已有的电子书文件夹，Sip 会自动识别并按需下载阅读。",
  },
  {
    id: "custom",
    label: "其他",
    url: "",
    placeholder: "https://example.com/dav/",
    userLabel: "账号",
    userPlaceholder: "WebDAV 用户名",
    passLabel: "密码",
    passPlaceholder: "WebDAV 密码",
    hint: "支持任意标准 WebDAV 网盘或自建服务。",
  },
];

const fieldCls =
  "h-9 rounded-lg border border-border bg-sidebar px-3 text-[12.5px] text-foreground";

function presetLabel(id: string): string {
  return PRESETS.find((p) => p.id === id)?.label ?? "WebDAV";
}

function shortenPath(p: string): string {
  return p
    .replace(/^\/Users\/[^/]+\/Library\/Mobile Documents\/com~apple~CloudDocs/, "iCloud 云盘")
    .replace(/^\/Users\/[^/]+/, "~");
}

function formatSyncTime(ts: number): string {
  if (!ts) return "尚未同步";
  const diff = Date.now() - ts;
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(
    d.getMinutes()
  ).padStart(2, "0")}`;
}

export function useWebDavSync() {
  const first = setTimeout(() => {
    void reloadWebDavStatus().then((st) => {
      if (st?.configured && st.config.enabled && st.config.autoSync) {
        void syncWebDavNow(false);
      }
    });
  }, 8000);
  const interval = setInterval(() => {
    const st = webDavStatus();
    if (st?.configured && st.config.enabled && st.config.autoSync) {
      void syncWebDavNow(false);
    }
  }, 180_000);
  cleanup(() => {
    clearTimeout(first);
    clearInterval(interval);
  });
}

export function WebDavSettings(props: { inDialog?: boolean }) {
  if (!webDavStatus()) void reloadWebDavStatus();

  const mode = signal<BookSyncMode>("folder");
  const localFolder = signal("");
  const localFolderLabel = signal("");
  const preset = signal<string>("nutstore");
  const url = signal(NUTSTORE_DAV_URL);
  const showNutstoreUrl = signal(false);
  const remoteDir = signal("/SipBooks");
  const username = signal("");
  const password = signal("");
  const enabled = signal(true);
  const autoSync = signal(true);
  const onDemandDownload = signal(true);
  const scanSubfolders = signal(false);
  const scopes = signal<AppSyncScopes>({
    books: true,
    subscriptions: true,
    mediaShows: true,
    readingState: true,
    highlights: true,
    vocab: true,
    memory: true,
    settings: true,
  });

  const hydrated = signal(false);
  const editing = signal(false);
  const confirmDisconnect = signal(false);
  const testing = signal(false);
  const saving = signal(false);
  const disconnecting = signal(false);
  const feedback = signal<{ ok: boolean; text: string } | null>(null);

  function hydrateFromStatus(st = webDavStatus()) {
    if (!st) return;
    const detected = st.detectedFolders ?? [];
    const nextMode: BookSyncMode = st.configured
      ? st.config.mode === "folder"
        ? "folder"
        : "webdav"
      : detected.length > 0
        ? "folder"
        : "webdav";
    mode.set(nextMode);
    if (st.config.localFolder) {
      localFolder.set(st.config.localFolder);
      localFolderLabel.set(st.config.localFolderLabel || "自定义文件夹");
    } else if (detected.length > 0) {
      localFolder.set(detected[0].path);
      localFolderLabel.set(detected[0].label);
    } else {
      localFolder.set("");
      localFolderLabel.set("");
    }
    const nextPreset = st.config.preset || "nutstore";
    preset.set(nextPreset);
    url.set(st.config.url || (nextPreset === "nutstore" ? NUTSTORE_DAV_URL : ""));
    showNutstoreUrl.set(Boolean(st.config.url && st.config.url !== NUTSTORE_DAV_URL));
    remoteDir.set(st.config.remoteDir || "/SipBooks");
    username.set(st.config.username || "");
    password.set("");
    enabled.set(st.configured ? st.config.enabled : true);
    autoSync.set(st.config.autoSync !== false);
    onDemandDownload.set(st.config.onDemandDownload !== false);
    scanSubfolders.set(Boolean(st.config.scanSubfolders));
    const sc = st.config.scopes;
    scopes.set({
      books: sc?.books !== false,
      subscriptions: sc?.subscriptions !== false,
      mediaShows: sc?.mediaShows !== false,
      readingState: sc?.readingState !== false,
      highlights: sc?.highlights !== false,
      vocab: sc?.vocab !== false,
      memory: sc?.memory !== false,
      settings: sc?.settings !== false,
    });
  }

  effect(() => {
    const st = webDavStatus();
    if (!st || hydrated()) return;
    hydrated.set(true);
    hydrateFromStatus(st);
  });

  const activePreset = () => PRESETS.find((p) => p.id === preset()) ?? PRESETS[0];
  const configured = () => Boolean(webDavStatus()?.configured);
  const detectedFolders = () => webDavStatus()?.detectedFolders ?? [];
  const showForm = () => !configured() || editing();
  const busy = () => testing() || saving() || disconnecting() || webDavSyncing();

  function selectPreset(id: WebDavPresetId) {
    preset.set(id);
    const p = PRESETS.find((x) => x.id === id);
    if (p && p.url) {
      url.set(p.url);
      showNutstoreUrl.set(false);
    } else if (url() === NUTSTORE_DAV_URL) {
      url.set("");
    }
    feedback.set(null);
  }

  function selectDetectedFolder(f: DetectedCloudFolder) {
    localFolder.set(f.path);
    localFolderLabel.set(f.label);
    feedback.set(null);
  }

  async function pickCustomSyncFolder() {
    try {
      const { path } = await sipApi.pickLocalFolder("选择云盘同步文件夹（如坚果云或 iCloud 目录）");
      if (!path) return;
      localFolder.set(path);
      localFolderLabel.set("自定义文件夹");
      feedback.set(null);
    } catch (e) {
      notify(String(e), "error");
    }
  }

  async function pastePasswordFromClipboard() {
    try {
      const raw = (await Clipboard.readText()).trim().replace(/^["']|["']$/g, "");
      if (!raw) {
        feedback.set({ ok: false, text: "剪贴板为空，请先在坚果云网页复制应用密码" });
        return;
      }
      if (/^https?:\/\//i.test(raw) || raw.includes("\n")) {
        feedback.set({ ok: false, text: "剪贴板里看起来不是应用密码，请确认已复制密码后再试" });
        return;
      }
      password.set(raw);
      feedback.set({ ok: true, text: "✓ 已从剪贴板填入密码，点击「测试连接」或「保存并同步」即可" });
    } catch (e) {
      feedback.set({ ok: false, text: `读取剪贴板失败：${String(e)}` });
    }
  }

  async function handleTest() {
    if (busy()) return;
    testing.set(true);
    feedback.set(null);
    try {
      const res =
        mode() === "folder"
          ? await sipApi.testWebDav({ mode: "folder", localFolder: localFolder().trim() })
          : await sipApi.testWebDav({
              mode: "webdav",
              url: url().trim(),
              remoteDir: remoteDir().trim() || "/SipBooks",
              username: username().trim(),
              password: password() || undefined,
            });
      feedback.set({ ok: true, text: res.message });
    } catch (e) {
      feedback.set({ ok: false, text: `连接失败：${String(e)}` });
    } finally {
      testing.set(false);
    }
  }

  async function handleSave(andSync = false) {
    if (busy()) return;
    saving.set(true);
    feedback.set(null);
    confirmDisconnect.set(false);
    try {
      const payload =
        mode() === "folder"
          ? {
              enabled: true,
              mode: "folder" as const,
              localFolder: localFolder().trim(),
              localFolderLabel: localFolderLabel().trim() || "本地云盘文件夹",
              autoSync: autoSync(),
              onDemandDownload: onDemandDownload(),
              scanSubfolders: scanSubfolders(),
              scopes: scopes(),
            }
          : {
              enabled: true,
              mode: "webdav" as const,
              preset: preset(),
              url: url().trim(),
              remoteDir: remoteDir().trim() || "/SipBooks",
              scopes: scopes(),
              username: username().trim(),
              password: password() || undefined,
              autoSync: autoSync(),
              onDemandDownload: onDemandDownload(),
              scanSubfolders: scanSubfolders(),
            };
      const st = await sipApi.saveWebDavConfig(payload);
      webDavStatus.set(st);
      enabled.set(st.config.enabled);
      password.set("");
      editing.set(false);
      feedback.set({ ok: true, text: "✓ 已保存云同步配置" });
      notify("已保存云同步配置");
      if (andSync && st.configured && st.config.enabled) {
        saving.set(false);
        const report = await syncWebDavNow(true);
        if (report) {
          feedback.set({ ok: true, text: `✓ 同步完成：${report.summary}` });
        }
        return;
      }
    } catch (e) {
      feedback.set({ ok: false, text: `保存失败：${String(e)}` });
      notify(`保存失败：${String(e)}`, "error");
    } finally {
      saving.set(false);
    }
  }

  async function handleSync() {
    if (busy()) return;
    feedback.set(null);
    const report = await syncWebDavNow(true);
    if (report) {
      feedback.set({ ok: true, text: `✓ 同步完成：${report.summary}` });
    } else if (webDavStatus()?.config.lastSyncError) {
      feedback.set({ ok: false, text: webDavStatus()!.config.lastSyncError });
    }
  }

  async function handleDisconnect() {
    if (busy()) return;
    disconnecting.set(true);
    feedback.set(null);
    try {
      const st = await sipApi.disconnectWebDav();
      webDavStatus.set(st);
      hydrateFromStatus(st);
      editing.set(false);
      confirmDisconnect.set(false);
      notify("已断开云同步，本地书籍与笔记已完整保留");
    } catch (e) {
      feedback.set({ ok: false, text: `断开失败：${String(e)}` });
    } finally {
      disconnecting.set(false);
    }
  }

  async function toggleEnabled(next: boolean) {
    enabled.set(next);
    if (configured()) {
      try {
        const st = await sipApi.saveWebDavConfig({ enabled: next });
        webDavStatus.set(st);
      } catch (e) {
        notify(String(e), "error");
      }
    }
  }

  async function toggleAutoSync(next: boolean) {
    autoSync.set(next);
    if (configured()) {
      try {
        const st = await sipApi.saveWebDavConfig({ autoSync: next });
        webDavStatus.set(st);
      } catch (e) {
        notify(String(e), "error");
      }
    }
  }

  async function toggleOnDemand(next: boolean) {
    onDemandDownload.set(next);
    if (configured()) {
      try {
        const st = await sipApi.saveWebDavConfig({ onDemandDownload: next });
        webDavStatus.set(st);
      } catch (e) {
        notify(String(e), "error");
      }
    }
  }

  async function toggleScanSubfolders(next: boolean) {
    scanSubfolders.set(next);
    if (configured()) {
      try {
        const st = await sipApi.saveWebDavConfig({ scanSubfolders: next });
        webDavStatus.set(st);
      } catch (e) {
        notify(String(e), "error");
      }
    }
  }

  async function toggleScope(key: keyof AppSyncScopes, next: boolean) {
    const updated: AppSyncScopes = { ...scopes(), [key]: next };
    scopes.set(updated);
    if (configured()) {
      try {
        const st = await sipApi.saveWebDavConfig({ scopes: updated });
        webDavStatus.set(st);
      } catch (e) {
        notify(String(e), "error");
      }
    }
  }

  const canSave = () => {
    if (testing() || disconnecting() || webDavSyncing()) return false;
    if (mode() === "folder") return Boolean(localFolder().trim());
    return (
      Boolean(url().trim()) &&
      Boolean(username().trim()) &&
      (Boolean(webDavStatus()?.hasPassword) || Boolean(password()))
    );
  };

  const statusHeadline = () => {
    const st = webDavStatus();
    if (!st) return "";
    const synced = `已同步 ${st.syncedCount} 本${
      st.cloudOnlyCount > 0 ? `（${st.cloudOnlyCount} 本按需下载）` : ""
    }`;
    if (st.config.mode === "folder") {
      const name = st.config.localFolderLabel || "云盘文件夹";
      return `${name} · ${synced}`;
    }
    return `${presetLabel(st.config.preset)} · ${st.config.remoteDir || "/SipBooks"} · ${synced}`;
  };

  const wrapperCls = props.inDialog
    ? "gap-4"
    : "rounded-2xl border border-border bg-card p-5 gap-4";

  return (
    <View testID="webdav-settings" class={wrapperCls}>
      {/* Header */}
      <View class="flex-row items-center justify-between gap-3">
        <View class="flex-1 gap-1">
          <View class="flex-row items-center gap-2">
            <Ico icon={Cloud} size={14} class={SIP_ACCENT.icon} />
            <Text class="text-[14px] font-semibold text-foreground">
              多端云同步
            </Text>
          </View>
          <Text class="text-[12px] leading-[18px] text-[#756F69] dark:text-[#BCB6AC]">
            跨设备同步书库、订阅与笔记，云盘文件夹与 WebDAV 互通。
          </Text>
        </View>
        <If when={configured() && !editing()}>
          <SipButton
            testID="webdav-sync-now"
            label="立即同步"
            loadingLabel="同步中…"
            icon={RefreshCw}
            size="sm"
            variant="primary"
            loading={webDavSyncing}
            disabled={() => !enabled() || testing() || saving()}
            onPress={() => void handleSync()}
          />
        </If>
      </View>

      {/* Compact Status Card when already configured */}
      <If when={configured()}>
        <View class="rounded-xl bg-[#F6F5F1] dark:bg-[#23221E] px-3.5 py-2.5 flex-row items-center justify-between gap-3">
          <View class="flex-1 min-w-0 gap-0.5">
            <Text class="line-clamp-1 text-[12.5px] font-medium text-[#26231D] dark:text-[#F3F1EB]">
              {statusHeadline()}
            </Text>
            <Text class="line-clamp-1 text-[11.5px] text-[#756F69] dark:text-[#A9A39A]">
              {enabled()
                ? `上次同步：${formatSyncTime(webDavStatus()?.config.lastSyncAt ?? 0)}${
                    webDavStatus()?.config.lastSyncSummary
                      ? ` · ${webDavStatus()?.config.lastSyncSummary}`
                      : ""
                  }`
                : "已暂停同步（本机书籍与笔记不受影响）"}
            </Text>
          </View>
          <View class="flex-row items-center gap-2">
            <SipButton
              testID="webdav-browse-btn"
              label="浏览目录"
              size="xs"
              variant="ghost"
              disabled={busy}
              onPress={() => {
                if (props.inDialog) webDavModalOpen.set(false);
                webDavBrowserOpen.set(true);
              }}
            />
            <SipButton
              testID="webdav-edit-toggle"
              label={editing() ? "收起" : "修改配置"}
              size="xs"
              variant="ghost"
              disabled={busy}
              onPress={() => {
                if (editing()) {
                  hydrateFromStatus();
                  confirmDisconnect.set(false);
                }
                editing.update((v) => !v);
                feedback.set(null);
              }}
            />
            <ArtToggle
              id="webdav-enabled"
              label="启用"
              value={() => enabled()}
              change={(v) => void toggleEnabled(v)}
            />
          </View>
        </View>
      </If>

      {/* Setup / Edit Form */}
      <If when={showForm()}>
        <View class="gap-3.5">
          {/* 2-Way Mode Switcher: Zero-Config Cloud Folder vs WebDAV */}
          <View class="flex-row gap-2">
            {(
              [
                ["folder", "云盘文件夹（免密码）", "一键同步到 iCloud / 坚果云本地盘，不限流"],
                ["webdav", "WebDAV 网盘", "连接坚果云、群晖 NAS 或 Alist"],
              ] as const
            ).map(([m, title, desc]) => (
              <View
                testID={`webdav-mode-${m}`}
                role="button"
                style={{ cursor: "pointer" }}
                onPress={() => {
                  mode.set(m);
                  feedback.set(null);
                }}
                class={
                  mode() === m
                    ? "flex-1 rounded-xl border-2 border-sip-dot bg-muted px-3.5 py-2.5 gap-0.5 active:opacity-80"
                    : "flex-1 rounded-xl border-2 border-border bg-[#FAF9F7]/60 dark:bg-[#141311] px-3.5 py-2.5 gap-0.5 hover:bg-accent active:opacity-80"
                }
              >
                <Text class="text-[12.5px] font-semibold text-foreground">
                  {title}
                </Text>
                <Text class="text-[11px] leading-[16px] text-muted-foreground">
                  {desc}
                </Text>
              </View>
            ))}
          </View>

          {/* Mode 1: Zero-Config Cloud Folder */}
          <If when={mode() === "folder"}>
            <View class="gap-2.5">
              <If when={detectedFolders().length > 0}>
                <View class="gap-1.5">
                  <Text class="text-[11.5px] font-medium text-muted-foreground">
                    已检测到本机云盘（点选即用）
                  </Text>
                  <View class="flex-row flex-wrap gap-2">
                    <Each of={detectedFolders()}>
                      {(f) => {
                        const selected = () => localFolder() === f().path;
                        return (
                          <View
                            testID={`webdav-detected-${f().id}`}
                            role="button"
                            style={{ cursor: "pointer" }}
                            onPress={() => selectDetectedFolder(f())}
                            class={
                              selected()
                                ? "flex-row items-center gap-1.5 rounded-lg border border-[#E96F1A]/60 bg-[#E96F1A]/10 px-3 py-1.5 active:opacity-80"
                                : "flex-row items-center gap-1.5 rounded-lg border border-border bg-sidebar px-3 py-1.5 hover:bg-accent active:opacity-80"
                            }
                          >
                            <If when={selected()}>
                              <Ico icon={Check} size={12} class={SIP_ACCENT.icon} />
                            </If>
                            <Text
                              class={
                                selected()
                                  ? `text-[12px] font-medium ${SIP_ACCENT.text}`
                                  : "text-[12px] text-[#35322D] dark:text-[#E5E2DC]"
                              }
                            >
                              {f().label}
                            </Text>
                            <If when={f().bookCount > 0}>
                              <Text class="text-[11px] text-muted-foreground">· {f().bookCount} 本</Text>
                            </If>
                          </View>
                        );
                      }}
                    </Each>
                  </View>
                </View>
              </If>

              <View class="flex-row items-center gap-2">
                <View class="flex-1 rounded-lg border border-border bg-sidebar px-3 h-9 justify-center">
                  <Text class="line-clamp-1 text-[12px] text-[#49453F] dark:text-[#D5D1CA]">
                    {localFolder() ? shortenPath(localFolder()) : "请选择一个云盘同步文件夹"}
                  </Text>
                </View>
                <SipButton
                  testID="webdav-pick-folder"
                  label="选择其他文件夹…"
                  icon={FolderOpen}
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  onPress={() => void pickCustomSyncFolder()}
                />
              </View>
              <Text class="text-[11px] leading-[16px] text-muted-foreground">
                与 WebDAV 共用同一套目录格式：A 电脑用坚果云本地盘、B 电脑用 WebDAV 连同一文件夹可无缝互通。
              </Text>
            </View>
          </If>

          {/* Mode 2: WebDAV */}
          <If when={mode() === "webdav"}>
            <View class="gap-3">
              {/* Provider Presets */}
              <View class="gap-1.5">
                <View class="flex-row flex-wrap items-center gap-1.5">
                  {PRESETS.map((p) => (
                    <View
                      testID={`webdav-preset-${p.id}`}
                      role="button"
                      style={{ cursor: "pointer" }}
                      onPress={() => selectPreset(p.id)}
                      class={
                        preset() === p.id
                          ? "rounded-lg bg-[#E96F1A]/12 border border-sip-dot/50 px-2.5 py-1 active:opacity-80"
                          : "rounded-lg border border-border bg-sidebar px-2.5 py-1 hover:bg-accent active:opacity-80"
                      }
                    >
                      <Text
                        class={
                          preset() === p.id
                            ? `text-[11.5px] font-medium ${SIP_ACCENT.text}`
                            : "text-[11.5px] text-muted-foreground"
                        }
                      >
                        {p.label}
                      </Text>
                    </View>
                  ))}
                </View>

                {/* Nutstore 1-Click Direct Jump + Clipboard Assist */}
                <If when={preset() === "nutstore"}>
                  <View class="flex-row flex-wrap items-center gap-2 pt-0.5">
                    <SipButton
                      testID="webdav-nutstore-open"
                      label="打开坚果云生成应用密码"
                      icon={ExternalLink}
                      size="xs"
                      variant="secondary"
                      onPress={() => void openUrl(NUTSTORE_SAFETY_URL)}
                    />
                    <SipButton
                      testID="webdav-paste-pass"
                      label="粘贴剪贴板密码"
                      size="xs"
                      variant="ghost"
                      onPress={() => void pastePasswordFromClipboard()}
                    />
                    <View class="flex-1" />
                    <SipButton
                      label={showNutstoreUrl() ? "隐藏地址" : "查看地址"}
                      size="xs"
                      variant="ghost"
                      onPress={() => showNutstoreUrl.update((v) => !v)}
                    />
                  </View>
                </If>

                <Text class="text-[11.5px] leading-[17px] text-[#807970] dark:text-[#9E988F]">
                  {activePreset().hint}
                </Text>
              </View>

              {/* Fields (Nutstore hides fixed URL by default so user only fills email + password) */}
              <View class="gap-2.5">
                <If when={preset() !== "nutstore" || showNutstoreUrl()}>
                  <View class="flex-row gap-2">
                    <View class="flex-[2] gap-1">
                      <Text class="text-[11.5px] font-medium text-muted-foreground">
                        网盘地址
                      </Text>
                      <Input
                        testID="webdav-url-input"
                        value={url()}
                        onChange={(e) => url.set(e.value)}
                        placeholder={activePreset().placeholder}
                        class={fieldCls}
                      />
                    </View>
                    <View class="flex-1 gap-1">
                      <Text class="text-[11.5px] font-medium text-muted-foreground">
                        同步文件夹
                      </Text>
                      <Input
                        testID="webdav-dir-input"
                        value={remoteDir()}
                        onChange={(e) => remoteDir.set(e.value)}
                        placeholder="/SipBooks"
                        class={fieldCls}
                      />
                    </View>
                  </View>
                </If>

                <View class="flex-row gap-2">
                  <View class="flex-1 gap-1">
                    <Text class="text-[11.5px] font-medium text-muted-foreground">
                      {activePreset().userLabel}
                    </Text>
                    <Input
                      testID="webdav-user-input"
                      value={username()}
                      onChange={(e) => username.set(e.value)}
                      placeholder={activePreset().userPlaceholder}
                      class={fieldCls}
                    />
                  </View>
                  <View class="flex-1 gap-1">
                    <Text class="text-[11.5px] font-medium text-muted-foreground">
                      {activePreset().passLabel}
                    </Text>
                    <Input
                      testID="webdav-pass-input"
                      value={password()}
                      masked
                      onChange={(e) => password.set(e.value)}
                      placeholder={
                        webDavStatus()?.hasPassword
                          ? "已保存（留空保持不变）"
                          : activePreset().passPlaceholder
                      }
                      class={fieldCls}
                    />
                  </View>
                  <If when={preset() === "nutstore" && !showNutstoreUrl()}>
                    <View style={{ width: 132 }} class="gap-1">
                      <Text class="text-[11.5px] font-medium text-muted-foreground">
                        同步文件夹
                      </Text>
                      <Input
                        testID="webdav-dir-input"
                        value={remoteDir()}
                        onChange={(e) => remoteDir.set(e.value)}
                        placeholder="/SipBooks"
                        class={fieldCls}
                      />
                    </View>
                  </If>
                </View>

                <Text class="text-[11px] text-muted-foreground">
                  同步文件夹可直接填网盘里已有的电子书目录，Sip 会自动发现里面的新书。
                </Text>
              </View>
            </View>
          </If>

          {/* Form Action Row */}
          <View class="flex-row items-center justify-between gap-2 pt-0.5">
            <View class="flex-row items-center gap-2">
              <If when={mode() === "webdav"}>
                <SipButton
                  testID="webdav-test-btn"
                  label="测试连接"
                  loadingLabel="连接中…"
                  size="sm"
                  variant="secondary"
                  loading={testing}
                  disabled={() => saving() || disconnecting() || webDavSyncing()}
                  onPress={() => void handleTest()}
                />
              </If>
              <SipButton
                testID="webdav-save-btn"
                label={
                  configured()
                    ? "保存修改"
                    : mode() === "folder"
                      ? "开启同步"
                      : "保存并同步"
                }
                loadingLabel="保存中…"
                size="sm"
                variant="primary"
                loading={saving}
                disabled={() => !canSave()}
                onPress={() => void handleSave(!configured())}
              />
            </View>

            <If when={configured()}>
              <If
                when={confirmDisconnect()}
                else={
                  <SipButton
                    testID="webdav-disconnect-btn"
                    label="断开同步"
                    size="xs"
                    variant="ghost"
                    disabled={busy}
                    onPress={() => confirmDisconnect.set(true)}
                  />
                }
              >
                <View class="flex-row items-center gap-1.5">
                  <SipButton
                    label="取消"
                    size="xs"
                    variant="ghost"
                    disabled={disconnecting}
                    onPress={() => confirmDisconnect.set(false)}
                  />
                  <SipButton
                    testID="webdav-disconnect-confirm"
                    label="确认断开（保留本地书）"
                    loadingLabel="断开中…"
                    size="xs"
                    variant="accent"
                    loading={disconnecting}
                    onPress={() => void handleDisconnect()}
                  />
                </View>
              </If>
            </If>
          </View>

          {/* Proximity Inline Feedback Right Next to Action Buttons */}
          <If when={Boolean(feedback()) || Boolean(webDavStatus()?.config.lastSyncError)}>
            <Text
              testID="webdav-feedback"
              class={
                feedback()?.ok
                  ? "text-[12px] text-[#2F7D4E] dark:text-[#6BCB8B]"
                  : "text-[12px] text-[#C44234] dark:text-[#F08074]"
              }
            >
              {feedback()?.text || `上次同步失败：${webDavStatus()?.config.lastSyncError}`}
            </Text>
          </If>
        </View>
      </If>

      {/* Proximity Inline Feedback When Configured Card Is Shown */}
      <If when={!showForm() && (Boolean(feedback()) || Boolean(webDavStatus()?.config.lastSyncError))}>
        <Text
          testID="webdav-feedback"
          class={
            feedback()?.ok
              ? "text-[12px] text-[#2F7D4E] dark:text-[#6BCB8B]"
              : "text-[12px] text-[#C44234] dark:text-[#F08074]"
          }
        >
          {feedback()?.text || `上次同步失败：${webDavStatus()?.config.lastSyncError}`}
        </Text>
      </If>

      {/* Sync Scopes Selection */}
      <View class="gap-2 pt-1 border-t border-border">
        <View class="flex-row items-center justify-between">
          <Text class="text-[12px] font-medium text-foreground">同步内容</Text>
          <Text class="text-[11px] text-muted-foreground">
            不含 API Key 与账号 Cookie，各域独立增量合并
          </Text>
        </View>
        <View class="flex-row flex-wrap gap-1.5">
          {(
            [
              ["books", "电子书与进度"],
              ["subscriptions", "订阅源与分组"],
              ["mediaShows", "播客与视频节目"],
              ["readingState", "已读与收藏"],
              ["highlights", "跨模态金句"],
              ["vocab", "生词本与已认识词"],
              ["memory", "AI 阅读记忆"],
              ["settings", "阅读与界面设置"],
            ] as const
          ).map(([key, label]) => {
            const active = () => scopes()[key];
            return (
              <SipButton
                testID={`webdav-scope-${key}`}
                label={label}
                icon={active() ? Check : undefined}
                size="xs"
                variant={active() ? "accent" : "secondary"}
                onPress={() => void toggleScope(key, !active())}
              />
            );
          })}
        </View>
      </View>

      {/* Plain-Language Preference Toggles */}
      <View class="gap-2 pt-1 border-t border-border">
        <View class="gap-0.5">
          <ArtToggle
            id="webdav-auto-sync"
            label="自动同步"
            value={() => autoSync()}
            change={(v) => void toggleAutoSync(v)}
          />
          <Text class="text-[11px] text-muted-foreground">
            打开应用或读完合上书时自动同步，无需手动点击。
          </Text>
        </View>
        <View class="gap-0.5">
          <ArtToggle
            id="webdav-on-demand"
            label="按需下载（省空间）"
            value={() => onDemandDownload()}
            change={(v) => void toggleOnDemand(v)}
          />
          <Text class="text-[11px] text-muted-foreground">
            云端新书先只显示封面和进度，点开阅读时再下载原件。
          </Text>
        </View>
        <View class="gap-0.5">
          <ArtToggle
            id="webdav-scan-subfolders"
            label="自动扫描子文件夹"
            value={() => scanSubfolders()}
            change={(v) => void toggleScanSubfolders(v)}
          />
          <Text class="text-[11px] text-muted-foreground">
            同步时递归发现子文件夹里的书；如果网盘藏书很多，建议关闭并改用「浏览目录」按需挑书。
          </Text>
        </View>
      </View>
    </View>
  );
}
