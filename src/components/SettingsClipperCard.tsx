/**
 * [INPUT]: depends on nsh primitives (openUrl, signal, Text, View), sipApi.getMcpStatus, notify, Clipboard, Icons, SipButton, and SIP_ACCENT
 * [OUTPUT]: exports QIAOMU_CLIPPER_STORE_URL and SettingsClipperCard presenting the mutual value of Qiaomu Clipper Chrome extension with 1-click Chrome Web Store install and fallback pairing code copy
 * [POS]: Top card in Settings › 外部连接 enabling effortless discovery, install, and pairing between Sip and Qiaomu Clipper
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Clipboard, openUrl, signal, Text, View } from "nsh";
import { sipApi } from "../api/client";
import { notify } from "../store/appStore";
import { SIP_ACCENT } from "../utils/tokens";
import { Bookmark, BookOpen, Check, Copy, ExternalLink, FileText, Highlighter, Ico } from "./Icons";
import { SipButton } from "./SipButton";

export const QIAOMU_CLIPPER_STORE_URL =
  "https://chromewebstore.google.com/detail/jniolfihillilkoajpnonlbkhfkiicoo";

const VALUE_ITEMS = [
  {
    icon: FileText,
    title: "登录墙与付费长文直达",
    desc: "公众号、知乎、Substack、X 长文直接提取已渲染正文，图片自动本地化防失效。",
  },
  {
    icon: Highlighter,
    title: "网页划线同步金句本",
    desc: "在 Chrome 划出的重点随文章自动导入 Sip，支持双语精读、查词与金句海报。",
  },
  {
    icon: Bookmark,
    title: "X 书签实时自动同步",
    desc: "安装后自动发现并连接本机 Sip，刷 X 点收藏自动归档，零配置上手。",
  },
] as const;

export function SettingsClipperCard() {
  const copying = signal(false);
  const copied = signal(false);

  async function copyFallbackCode() {
    if (copying()) return;
    copying.set(true);
    try {
      const st = await sipApi.getMcpStatus();
      if (!st.running || !st.port || !st.token) {
        notify("本地连接服务未就绪，请稍后重试", "error");
        return;
      }
      const bridgeUrl = `http://127.0.0.1:${st.port}`;
      const code = `sip://connect?url=${encodeURIComponent(bridgeUrl)}&token=${encodeURIComponent(st.token)}`;
      await Clipboard.write({ text: code });
      copied.set(true);
      notify("已复制连接码，打开 Chrome 乔木剪藏「设置 → Sip · 细品」粘贴即可");
      setTimeout(() => copied.set(false), 2200);
    } catch (e) {
      notify(`复制连接码失败：${String(e)}`, "error");
    } finally {
      copying.set(false);
    }
  }

  return (
    <View
      testID="settings-clipper-card"
      class="rounded-2xl border border-border bg-card p-5 gap-4"
    >
      <View class="flex-row flex-wrap items-start justify-between gap-3">
        <View class="flex-1 min-w-[240px] gap-1">
          <View class="flex-row flex-wrap items-center gap-2">
            <Ico icon={BookOpen} size={15} class={SIP_ACCENT.icon} />
            <Text class="text-[15px] font-semibold text-foreground">
              乔木剪藏 · Chrome 扩展
            </Text>
            <View class="rounded-full border border-border bg-sidebar px-2.5 py-0.5">
              <Text class="text-[11px] font-medium text-muted-foreground">
                自动发现 · 零配置连接
              </Text>
            </View>
          </View>
          <Text class="text-[12.5px] leading-relaxed text-muted-foreground">
            在浏览器里遇到好文章、登录墙长文或 X 书签，一键送进 Sip 沉浸精读，免复制粘贴、不经云端。
          </Text>
        </View>
      </View>

      <View class="rounded-xl border border-border bg-sidebar p-3.5 gap-2.5">
        {VALUE_ITEMS.map((item) => (
          <View class="flex-row items-start gap-2.5">
            <View class="pt-0.5" style={{ flexShrink: 0 }}>
              <Ico icon={item.icon} size={13} class={SIP_ACCENT.icon} />
            </View>
            <View class="flex-1 min-w-0 gap-0.5">
              <Text class="text-[12.5px] font-medium text-foreground">{item.title}</Text>
              <Text class="text-[11.5px] leading-relaxed text-muted-foreground">{item.desc}</Text>
            </View>
          </View>
        ))}
      </View>

      <View class="flex-row flex-wrap items-center justify-between gap-3">
        <Text class="text-[11.5px] text-muted-foreground">
          仅通过本机回环（127.0.0.1）直连，官方扩展安装后无需手动配对。
        </Text>
        <View class="flex-row flex-wrap items-center gap-2">
          <SipButton
            testID="clipper-card-copy-code"
            label={() => (copied() ? "已复制连接码" : "复制连接码（备用）")}
            loadingLabel="读取中…"
            loading={copying}
            size="sm"
            variant={() => (copied() ? "success" : "secondary")}
            icon={copied() ? Check : Copy}
            onPress={() => void copyFallbackCode()}
          />
          <SipButton
            testID="clipper-open-store"
            label="前往 Chrome 商店安装"
            size="sm"
            variant="accent"
            icon={ExternalLink}
            onPress={() => void openUrl(QIAOMU_CLIPPER_STORE_URL)}
          />
        </View>
      </View>
    </View>
  );
}
