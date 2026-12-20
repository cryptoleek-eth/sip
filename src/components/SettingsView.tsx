/**
 * [INPUT]: SIP_ACCENT 提供品牌橙。SipTooltip 提供侧栏按钮自定义悬停提示。depends on nsh primitives (computed, Scroll, signal, Text, View), Input from "nsh/base", appStore (navigateSettings, settingsSection, sidebarVisible), SettingsAppearanceSection, SettingsReadingSection, SettingsFeedsSection, SettingsObsidianSection, SettingsSocialPanel, SettingsBooksSection, SettingsAiPanel, SettingsVoicePanel, SettingsIntegrationsPanel, SettingsGeneralSection, SettingsAboutSection, Icons
 * [OUTPUT]: 搜索回车直达首项。exports SettingsView full-page settings center with 4-group 10-item navigation rail, instant settings search index, and unified sub-tab routing
 * [POS]: Full-width Studio View inside SipShell when activeChannel().mode === "settings"
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import {
  navigateSettings,
  returnFromSettings,
  settingsReturnTarget,
  settingsSection,
  sidebarVisible,
} from "../store/appStore";
import type { SettingsPrimarySectionId } from "../types";
import { SHOW_XHS_UI_ENTRY } from "../utils/socialMeta";
import { t } from "../utils/i18n";
import { SIP_ACCENT, SIP_LAYOUT } from "../utils/tokens";
import {
  ArrowLeft,
  BookOpen,
  Cpu,
  Folder,
  Globe,
  Ico,
  Info,
  Link2,
  MessageCircle,
  Mic,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  Rss,
  Search,
  SlidersHorizontal,
  X,
} from "./Icons";
import { SettingsAboutSection, SettingsGeneralSection } from "./SettingsAboutPanel";
import { SettingsAiPanel } from "./SettingsAiPanel";
import { SettingsAppearanceSection } from "./SettingsAppearancePanel";
import { SettingsBooksSection } from "./SettingsBooksPanel";
import { SettingsFeedsSection } from "./SettingsFeedsPanel";
import { SettingsIntegrationsPanel } from "./SettingsIntegrationsPanel";
import { SettingsObsidianSection } from "./SettingsObsidianPanel";
import { SettingsReadingSection } from "./SettingsReadingPanel";
import { SettingsSocialPanel } from "./SettingsSocialPanel";
import { SettingsVoicePanel } from "./SettingsVoicePanel";
import { SipTooltip } from "./SipTooltip";

interface NavItem {
  id: SettingsPrimarySectionId;
  label: () => string;
  icon: string;
  groupTitle?: () => string;
}

const NAV_ITEMS: NavItem[] = [
  { id: "appearance", label: () => t("settings.nav.appearance"), icon: Palette, groupTitle: () => t("settings.group.appearanceReading") },
  { id: "reading", label: () => t("settings.nav.reading"), icon: SlidersHorizontal },
  { id: "feeds", label: () => t("settings.nav.feeds"), icon: Rss, groupTitle: () => t("settings.group.contentLibrary") },
  { id: "folders", label: () => t("settings.nav.folders"), icon: Folder },
  { id: "social", label: () => t("settings.nav.social"), icon: MessageCircle },
  { id: "books", label: () => t("settings.nav.books"), icon: BookOpen },
  { id: "ai", label: () => t("settings.nav.ai"), icon: Cpu, groupTitle: () => t("settings.group.aiConnections") },
  { id: "voice", label: () => t("settings.nav.voice"), icon: Mic },
  { id: "integrations", label: () => t("settings.nav.integrations"), icon: Link2 },
  { id: "general", label: () => t("settings.nav.general"), icon: Globe, groupTitle: () => t("settings.group.system") },
  { id: "about", label: () => t("settings.nav.about"), icon: Info },
];

interface SearchEntry {
  section: SettingsPrimarySectionId;
  subTab?: string;
  title: string;
  desc: string;
  keywords: string;
}

const SETTINGS_SEARCH_INDEX: SearchEntry[] = [
  {
    section: "appearance",
    title: "外观与界面主题",
    desc: "5 套主题与浅色 / 深色 / 跟随系统",
    keywords: "theme dark light appearance 主题 浅色 深色 皮肤 霜银 素纸",
  },
  {
    section: "appearance",
    title: "界面语言 / Interface Language",
    desc: "切换应用界面语言，即时生效",
    keywords: "language locale i18n english chinese japanese 语言 界面语言 英文 英语 中文 简体 繁體 日语 日本語 跟随系统",
  },
  {
    section: "appearance",
    title: "侧栏功能模块显隐",
    desc: "金句、生词本、X 书签、学习统计、动态开关与列表密度",
    keywords: "sidebar modules highlights vocab stats social 侧栏 金句 生词 统计 缩略图 摘要 密度",
  },
  {
    section: "reading",
    title: "正文与字幕排版",
    desc: "中英文字体、字号、字幕与视频布局",
    keywords: "font size typography subtitle layout english 字体 英文字体 字号 偏移 排版 字幕 布局 霞鹜 本机字体 系统字体",
  },
  {
    section: "reading",
    title: "双语对照与划词翻译",
    desc: "外文默认模式、译文样式与划词翻译",
    keywords: "bilingual translate lookup google ai 双语 翻译 译文 划词 英文 字幕顺序",
  },
  {
    section: "reading",
    title: "选文工具栏",
    desc: "自定义划词工具栏常用/更多/隐藏按钮",
    keywords: "selection toolbar quote 选文 工具栏 划线 查词",
  },
  {
    section: "reading",
    title: "金句海报与卡片导出",
    desc: "海报比例、品牌标志与导出目录",
    keywords: "poster card export ratio 海报 卡片 导出 目录 比例 logo",
  },
  {
    section: "folders",
    title: "本地文件夹与网页剪藏位置",
    desc: "添加与编辑本地 Markdown 文件夹、设置网页剪藏位置与导出笔记",
    keywords: "obsidian markdown folder local clip 本地文件夹 笔记 导出 网页剪藏 抓取",
  },
  {
    section: "integrations",
    title: "乔木剪藏 Chrome 扩展（一键连接与安装）",
    desc: "自动发现本机 Sip，一键剪藏网页正文、划线与 X 书签",
    keywords: "clipper chrome 扩展 插件 乔木剪藏 网页剪藏 一键连接 商店 下载 安装",
  },
  {
    section: "feeds",
    title: "订阅分组与全类型清单",
    desc: "分组、批量整理、OPML 导入导出",
    keywords: "feeds rss opml group subscription batch bulk clean mute 订阅 分组 退订 导入 批量 清理 整理 静默 误导入",
  },
  {
    section: "feeds",
    title: "稍后阅读迁移与全库主权导出",
    desc: "自动识别 Pocket / Instapaper / Readwise / Omnivore / Matter / Raindrop / GoodLinks / Wallabag / Texthyper 导入，以及全库 ZIP 备份",
    keywords: "pocket instapaper readwise omnivore matter raindrop goodlinks wallabag texthyper kindle zip epub import export backup 迁移 备份 导入 导出 书签",
  },
  {
    section: "social",
    subTab: "x",
    title: "X 账号、书签与官方 API",
    desc: "登录 X、管理已订阅博主、X 书签同步与官方 X API 优先开关",
    keywords: "x twitter bookmarks oauth clipper json api 书签 推文 社交",
  },
  {
    section: "social",
    subTab: "weibo",
    title: "微博登录与关注管理",
    desc: "登录微博、一键导入关注与超话、管理已订阅微博博主",
    keywords: "weibo 微博 超话 关注 导入",
  },
  {
    section: "social",
    subTab: "jike",
    title: "即刻登录与圈子管理",
    desc: "扫码登录即刻、一键导入关注与圈子、管理已订阅即友",
    keywords: "jike okjike 即刻 圈子 即友 关注",
  },
  {
    section: "social",
    subTab: "zhihu",
    title: "知乎答主与专栏",
    desc: "扫码登录知乎、管理已订阅的答主与专栏长文",
    keywords: "zhihu 知乎 答主 专栏",
  },
  {
    section: "social",
    subTab: "youtube",
    title: "YouTube 账号与频道订阅",
    desc: "登录 YouTube、一键导入订阅频道与管理已订阅频道",
    keywords: "youtube yt 油管 频道 视频 订阅 登录",
  },
  {
    section: "social",
    subTab: "bilibili",
    title: "B 站账号与 UP 主订阅",
    desc: "扫码登录 B 站、一键导入关注列表与管理已订阅 UP 主",
    keywords: "bilibili b站 哔哩哔哩 up主 视频 关注 登录",
  },
  ...(SHOW_XHS_UI_ENTRY
    ? [
        {
          section: "social" as const,
          subTab: "xiaohongshu",
          title: "小红书笔记直读",
          desc: "扫码登录小红书、粘贴单篇笔记链接直读图文与视频",
          keywords: "xiaohongshu xhs 小红书 笔记",
        },
      ]
    : []),
  {
    section: "social",
    subTab: "reddit",
    title: "Reddit 社区订阅与一键登录",
    desc: "一键登录 Reddit 后直连订阅任意 r/LocalLLaMA 等社区与用户主页",
    keywords: "reddit subreddit localllama claudeai 社区 一键登录 cookie",
  },
  {
    section: "social",
    subTab: "more",
    title: "更多开放平台与扩展",
    desc: "Bluesky、GitHub 与 Hacker News 加速模式",
    keywords: "bluesky github hn hacker news bilibili 开放平台",
  },
  {
    section: "books",
    subTab: "library",
    title: "本地书库与全站多端云同步",
    desc: "跨端同步书库、订阅、笔记与阅读记忆",
    keywords:
      "webdav icloud nutstore onedrive dropbox watch calibre kindle koreader 书库 云同步 全站同步 多端同步 windows mac 坚果云 书籍 订阅 节目 已读 收藏 金句 划线 生词 阅读记忆 字体",
  },
  {
    section: "books",
    subTab: "weread",
    title: "微信读书同步",
    desc: "配置 API Key、同步书架笔记、单书暂停/隐藏与本地书关联",
    keywords: "weread 微信读书 书架 笔记 密钥",
  },
  {
    section: "ai",
    subTab: "engines",
    title: "本机 Agent 与云端模型",
    desc: "Claude Code / Codex / OpenCode / DeepSeek / OpenRouter / Ollama 与模型搜索",
    keywords: "ai llm agent claude codex opencode gemini deepseek openrouter ollama api key 模型 并发",
  },
  {
    section: "ai",
    subTab: "scenarios",
    title: "按场景分配模型",
    desc: "为问答、精读、导读、翻译等场景分别选模型",
    keywords: "scenario routing chat deep guide translate cards bilingual chapters 场景 路由 问答 精读 导读 卡片生成 双语对照翻译 字幕翻译 章节切分 讨论速读",
  },
  {
    section: "ai",
    subTab: "automation",
    title: "AI 自动生成与后台任务",
    desc: "自动生成卡片/精读/导读、外语字幕与标题自动翻译",
    keywords: "auto generate cards deep guide subtitle 自动 生成 后台 翻译",
  },
  {
    section: "voice",
    subTab: "asr",
    title: "语音识别（转写）",
    desc: "离线模型（Cohere / Whisper）与云端识别",
    keywords: "asr whisper cohere transcribe 转写 语音识别 离线 模型",
  },
  {
    section: "voice",
    subTab: "tts",
    title: "朗读与音色（TTS）",
    desc: "Edge / 豆包 / OpenAI 朗读引擎、音色选择、默认语速与在线试听",
    keywords: "tts voice edge doubao openai read aloud 朗读 音色 语速 试听",
  },
  {
    section: "integrations",
    title: "连接 AI 助手（MCP）",
    desc: "一键复制本机 Streamable HTTP MCP 安装说明与提问示例",
    keywords: "mcp claude codex antigravity assistant 连接 助手",
  },
  {
    section: "integrations",
    title: "同步生词到 Anki",
    desc: "配置 AnkiConnect 地址与牌组名，测试连接并批量推送生词",
    keywords: "anki ankiconnect vocab 生词 牌组 同步",
  },
  {
    section: "general",
    title: "网络与代理",
    desc: "HTTP 代理、乔木 RSS 服务地址与一键网络诊断测速",
    keywords: "network proxy diagnostic rss origin 网络 代理 诊断 测速",
  },
  {
    section: "general",
    title: "YouTube 账号（可选）",
    desc: "当代理节点触发 YouTube 机器人验证时，在本机登录 YouTube 用于播放与转写",
    keywords: "youtube login account cookie bot 油管 登录 账号 验证 机器人",
  },
  {
    section: "general",
    title: "快捷键与本地缓存",
    desc: "全局与播放快捷键、图片/微信读书缓存清理、数据目录在访达打开",
    keywords: "shortcut cache clear data dir finder 快捷键 缓存 清理 目录 访达",
  },
  {
    section: "about",
    title: "关于 Sip 与增量更新",
    desc: "检查增量更新、更新日志、使用指南、公众号与赞赏支持",
    keywords: "about update changelog onboarding guide qr 关于 更新 版本 日志 指南 公众号 赞赏",
  },
];

export function SettingsView() {
  const searchQuery = signal("");
  const currentMeta = () => NAV_ITEMS.find((n) => n.id === settingsSection()) ?? NAV_ITEMS[0];

  const searchHits = computed(() => {
    const q = searchQuery().trim().toLowerCase();
    if (!q) return [];
    const tokens = q.split(/\s+/).filter(Boolean);
    return SETTINGS_SEARCH_INDEX.filter((item) => {
      const hay = `${item.title} ${item.desc} ${item.keywords}`.toLowerCase();
      return tokens.every((t) => hay.includes(t));
    });
  });

  function jumpTo(entry: SearchEntry) {
    searchQuery.set("");
    navigateSettings(entry.section, entry.subTab);
  }

  return (
    <View class="flex-1 bg-background flex-col overflow-hidden">
      {/* Top Drag-Safe Page Header */}
      <View
        desktop={{ windowDrag: true }}
        class="flex-row items-center justify-between px-6 border-b border-border bg-background"
        style={{
          height: SIP_LAYOUT.TOP_BAR_H,
          paddingLeft: sidebarVisible() ? 24 : SIP_LAYOUT.TRAFFIC_LIGHT_SAFE_LEFT,
        }}
      >
        <View class="flex-row items-center gap-2.5">
          <View
            onPress={() => sidebarVisible.update((v) => !v)}
            role="button"
            accessibilityLabel={sidebarVisible() ? t("common.collapseSidebar") : t("common.expandSidebar")}
            tooltip={<SipTooltip label={() => (sidebarVisible() ? t("common.collapseSidebar") : t("common.expandSidebar"))} />}
            style={{ cursor: "pointer" }}
            class="p-1.5 rounded-md hover:bg-accent active:opacity-75"
          >
            <Ico
              icon={sidebarVisible() ? PanelLeftClose : PanelLeftOpen}
              size={15}
              class="text-muted-foreground"
            />
          </View>
          <Text class="text-[15px] font-semibold text-foreground">{t("settings.title")}</Text>
          <Text class="text-[12px] text-muted-foreground">· {currentMeta().label()}</Text>
        </View>
        <If when={() => Boolean(settingsReturnTarget())}>
          <View
            testID="settings-back-btn"
            role="button"
            onPress={() => void returnFromSettings()}
            tooltip={
              <SipTooltip
                label={() => {
                  const target = settingsReturnTarget();
                  const label = target?.preview?.title || target?.article?.title || target?.channel.label || t("common.originalPage");
                  return t("common.returnTo", { label });
                }}
              />
            }
            style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H }}
            class="flex-row items-center gap-1.5 rounded-lg border border-border bg-card hover:bg-accent active:opacity-75 px-2.5"
          >
            <Ico icon={ArrowLeft} size={13.5} class="text-foreground" />
            <Text class="text-[12px] font-medium text-foreground">{t("common.backToBrowse")}</Text>
          </View>
        </If>
      </View>

      {/* 2-Column Settings Body: Searchable 4-Group Rail + Clean White Canvas */}
      <View class="flex-1 flex-row overflow-hidden">
        {/* Left Category Rail */}
        <View
          class="border-r border-border bg-sidebar flex-col"
          style={{ width: 214, flexShrink: 0 }}
        >
          {/* Rail Search Box */}
          <View class="px-3 pt-3 pb-2">
            <View class="flex-row items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 py-1.5">
              <Ico icon={Search} size={12} class="text-muted-foreground" />
              <View class="flex-1 min-w-0">
                <Input
                  testID="settings-search-input"
                  value={searchQuery()}
                  placeholder={t("settings.searchPlaceholder")}
                  onChange={(e) => searchQuery.set(e.value)}
                  onSubmit={() => {
                    const first = searchHits()[0];
                    if (first) jumpTo(first);
                  }}
                  class="text-[12px] text-foreground"
                />
              </View>
              <If when={searchQuery().length > 0}>
                <View
                  onPress={() => searchQuery.set("")}
                  role="button"
                  accessibilityLabel={t("common.clearSearch")}
                  style={{ cursor: "pointer" }}
                  class="rounded p-0.5 hover:bg-accent active:opacity-75"
                >
                  <Ico icon={X} size={11} class="text-muted-foreground" />
                </View>
              </If>
            </View>
          </View>

          <Scroll class="flex-1" contentClass="px-3 pb-8 gap-0.5">
            <If
              when={searchQuery().trim().length === 0}
              else={
                <View class="gap-1 pt-1">
                  <If
                    when={searchHits().length > 0}
                    else={
                      <View class="px-2 py-6 items-center">
                        <Text class="text-[11.5px] text-muted-foreground text-center">
                          {t("settings.searchEmpty", { query: searchQuery() })}
                        </Text>
                      </View>
                    }
                  >
                    <Each of={searchHits()}>
                      {(hit, idx) => (
                        <View
                          testID={`settings-search-hit-${idx()}`}
                          onPress={() => jumpTo(hit())}
                          role="button"
                          style={{ cursor: "pointer" }}
                          class="rounded-lg border border-transparent hover:bg-accent px-2.5 py-2 gap-0.5 active:opacity-80"
                        >
                          <Text class="text-[12.5px] font-medium text-foreground line-clamp-1">
                            {hit().title}
                          </Text>
                          <Text class="text-[10.5px] text-muted-foreground line-clamp-2">
                            {hit().desc}
                          </Text>
                        </View>
                      )}
                    </Each>
                  </If>
                </View>
              }
            >
              <Each of={NAV_ITEMS}>
                {(item) => {
                  const active = () => settingsSection() === item().id;
                  return (
                    <View>
                      <If when={Boolean(item().groupTitle)}>
                        <Text
                          class="px-3 pb-1 text-[10.5px] font-semibold tracking-wider text-muted-foreground"
                          style={{ paddingTop: item().id === "appearance" ? 2 : 12 }}
                        >
                          {item().groupTitle?.()}
                        </Text>
                      </If>
                      <View
                        testID={`settings-nav-${item().id}`}
                        onPress={() => navigateSettings(item().id)}
                        role="button"
                        style={{ height: 34, cursor: "pointer" }}
                        class={
                          active()
                            ? "flex-row items-center gap-2.5 rounded-lg bg-card border border-border px-3 active:opacity-80"
                            : "flex-row items-center gap-2.5 rounded-lg border border-transparent px-3 hover:bg-accent active:opacity-80"
                        }
                      >
                        <Ico
                          icon={item().icon}
                          size={14}
                          class={active() ? SIP_ACCENT.text : "text-muted-foreground"}
                        />
                        <Text
                          class={
                            active()
                              ? "text-[13px] font-medium text-foreground"
                              : "text-[13px] font-medium text-muted-foreground"
                          }
                        >
                          {item().label()}
                        </Text>
                      </View>
                    </View>
                  );
                }}
              </Each>
            </If>
          </Scroll>
        </View>

        {/* Right Scrollable Settings Content */}
        <Scroll class="flex-1 bg-background" contentClass="px-8 py-6 items-center">
          <View class="w-full gap-5" style={{ maxWidth: 760 }}>
            <If when={settingsSection() === "appearance"}>
              <SettingsAppearanceSection />
            </If>
            <If when={settingsSection() === "reading"}>
              <SettingsReadingSection />
            </If>
            <If when={settingsSection() === "feeds"}>
              <SettingsFeedsSection />
            </If>
            <If when={settingsSection() === "folders"}>
              <SettingsObsidianSection />
            </If>
            <If when={settingsSection() === "social"}>
              <SettingsSocialPanel />
            </If>
            <If when={settingsSection() === "books"}>
              <SettingsBooksSection />
            </If>
            <If when={settingsSection() === "ai"}>
              <SettingsAiPanel />
            </If>
            <If when={settingsSection() === "voice"}>
              <SettingsVoicePanel />
            </If>
            <If when={settingsSection() === "integrations"}>
              <SettingsIntegrationsPanel />
            </If>
            <If when={settingsSection() === "general"}>
              <SettingsGeneralSection />
            </If>
            <If when={settingsSection() === "about"}>
              <SettingsAboutSection />
            </If>
          </View>
        </Scroll>
      </View>
    </View>
  );
}
