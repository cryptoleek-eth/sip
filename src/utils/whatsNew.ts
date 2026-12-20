/**
 * [INPUT]: depends on runningPackage and shellInfo from "nsh/updater", SIP_RELEASES_URL from "./updater"
 * [OUTPUT]: exports CHANGELOG_ITEMS, ChangelogEntry, RuntimeVersionInfo, PendingUpdateCache, UpdateNoticePayload, normalizeVersion, buildReleaseKey, parseReleaseNotes, findBundledChangelog, resolveCurrentRuntimeVersion, evaluatePostUpdateNotice, and buildCurrentVersionNotice
 * [POS]: Single source of truth for bundled release highlights and post-update What's New decision logic shared by appStore, UpdateWhatsNewCard, and SettingsAboutPanel
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { runningPackage, shellInfo } from "nsh/updater";
import { SIP_RELEASES_URL } from "./updater";

export interface ChangelogEntry {
  ver: string;
  date: string;
  notes: readonly string[];
}

export const CHANGELOG_ITEMS: readonly ChangelogEntry[] = [
  {
    ver: "v0.4.2",
    date: "2026-12-19",
    notes: [
      "用 J / K 连续翻篇更流畅。按 ⌘F 查找文章，快速换词时只显示最新结果。",
      "只把筛选结果标为已读。批量整理订阅时可单独重试失败项，退订后仍能查阅收藏和笔记原文。",
      "超过 48 段的长文也能双语对照，重试只补缺段。修复 B 站翻译的输出上限和段落错位问题。",
      "让讲解视频跟随旁白切镜，改善双语字幕和图片取景，单帧异常时优先重试当前镜头。",
      "在 macOS 上关闭窗口后，点击 Dock 图标即可回到原来的阅读界面。",
    ],
  },
  {
    ver: "v0.4.1",
    date: "2026-12-19",
    notes: [
      "连接乔木剪藏 1.20.0（需等待 Chrome 商店审核通过并更新扩展），把网页和划线送到 Sip。配对后，点 X 书签即可同步，随时可在扩展设置中关闭。",
      "将文章和每日简报制作成讲解视频，编辑分镜、素材与字幕，导出早报音频。",
      "在活动中心回看任务与 AI 作品，整理阅读记忆、笔记和标签。",
      "切换简体中文、繁体中文、英语或日语，使用新版引导和阅读工具。",
      "在设置中管理后台下载、退出安装和抢先体验更新。",
    ],
  },
  {
    ver: "v0.4.0",
    date: "2026-12-18",
    notes: [
      "零等待静默预热（Speculative Prefetch）：停留当前文章 800ms 后后台自动预取列表下 2 篇全文抽取与首屏双语译文，按 J 切换下一篇 0 毫秒秒开、双语秒出。",
      "全局快捷键静默剪藏（Jot 风格）：在微信、Chrome、X 或任意应用复制链接或段落，按下全局快捷键（默认 ⌥⇧S，可在设置页自定义）即后台静默抓取网页全文、收入音视频待听或保存随手闪念，不打断当前工作。",
      "今日早报语音全面升级：重构为播客化自然口播串讲稿，新增全局常驻迷你播控条支持切页不断播、声文同步高亮对应卡片，听到感兴趣的话题一键暂停并直达原文精读。",
      "主动记忆闪电（Active Recall）：阅读时命中跨模态历史笔记（播客、电子书、旧文、Obsidian），顶栏克制浮现记忆闪电胶囊；支持一键直达播客原声或原出处，以及带着旧摘录向 AI 发起「对照追问」。",
      "TED 演讲与本机/通用链接视听引擎：新增 TED 原生发现与双语字幕精读、本地音视频文件直拖转写、离线「初见细品」30 秒高光体验、智能正文完整性补抓以及多项界面与稳定性打磨。",
    ],
  },
  {
    ver: "v0.3.9",
    date: "2026-12-18",
    notes: [
      "PDF 精读与双语引擎全面升级：引入对象级深色/纸张配色（保留 RGB 图片原色）与透明组渲染提速补丁、24 页 LRU 缓存与零白屏缩放；新增「原文 · 对照 · 重排 · 译文」四视图、180ms 停稳对齐、文内引用悬停预览与返回原处、Option 框选图表批注、⌘Z 批注撤销，以及兼容 macOS 预览的无损批注 PDF 增量导出与按需 67MB 本地深度版面模型。",
      "可溯源 AI 伴读与推理过程折叠：支持 `[S1]` 原文编号实时点击回跳并脉冲高亮原文（严格防幻觉过滤），`<think>` 推理过程自动折叠展示，复制与存笔记更干净。",
      "微信公众号订阅与探索发现重构：集成 BestBlogs 精选公众号目录并修复公众号抓取与登录态同步，模块化重构探索发现资讯/书城/社交与订阅管理视图。",
      "智能信息流排序与杂志化每日简报：引入本地信息流排序引擎优化推荐相关度与时效平衡，每日简报升级为杂志化精读排版。",
      "云同步与日常交互打磨：新增分组删除/重命名墓碑防止多端同步复活空目录，后台自动同步改为静默无打扰；Cmd+K 空态精简为 6 条最高频入口，新增 AI 阅读记忆与更新特性弹窗。",
    ],
  },
  {
    ver: "v0.3.8",
    date: "2026-12-17",
    notes: [
      "全新「今日细品」每日 3+10 杂志简报：结合本机阅读画像每日编排 3 篇必精读 + 10 条事件聚类速览与旧知回温，支持往期合订本翻期与一键「听早报」连贯语音播报。",
      "全站多端云同步：同时支持免密码本机云盘文件夹（iCloud / OneDrive / 坚果云本地盘）与 WebDAV，覆盖电子书、订阅分组、音视频节目、已读收藏、跨模态金句、生词本与 AI 阅读记忆 7 大数据域并支持按需开关。",
      "AI 讲解视频引擎大幅升级：内置 6 套大师色板、Vox 原文真迹微距镜头、零依赖程序化转场音效与 4 套氛围 BGM 自动 Ducking 混音、亚秒级离屏体检自动热修补与 Hero Frame 封面精准截取。",
      "电子书精读体验升级：新增锚定式原地轻量词卡（双击英文单词/生词虚线秒查词、收生词、翻译与存双语划线）、EPUB/TXT 整章内联双语对照，以及 EPUB/CBZ 5 级内嵌封面自动提取。",
      "全新四季交互式使用指南与原生优先增量自动更新：支持播客双语试听、海外资讯试读、主题明暗实时对照，以及实时字节进度条、可取消下载与 GitHub 手动下载兜底。",
    ],
  },
  {
    ver: "v0.3.7",
    date: "2026-12-16",
    notes: [
      "新增 B 站原生视听引擎与一键登录：支持扫码登录 B 站、一键导入我的关注列表、WBI 搜索 UP 主与单视频、订阅 UP 主节目更新，以及原生高清视频播放、B 站官方/AI 字幕拉取与音频下载转写精读。",
      "完善 YouTube 账号与搜索闭环：支持一键导入我的 YouTube 订阅频道、频道与单条视频双模式搜索，并在代理触发校验时自动复用本机 WebKit 登录态。",
      "设置中心「社交平台」新增 YouTube 与 B 站一级标签页，Cmd+K 全局搜索与探索发现同步接入双平台实时检索并统一为「整行预览 + 一键订阅」交互。",
      "多项体验与稳定性打磨：AI 信息图卡片与问答体验增强、本地文件夹与书籍元数据导入优化、社交与音频流稳定性提升。",
    ],
  },
  {
    ver: "v0.3.6",
    date: "2026-12-15",
    notes: [
      "全新三层网页正文提取引擎：站点特化提取器（微信/GitHub/Substack/arXiv）+ 纯 Rust HTML5 DOM 解析（dom_smoothie）+ macOS 离屏 WKWebView 内嵌 Defuddle 兜底，彻底告别正文提取乱码与属性泄漏。",
      "文章外链右键新增「抓取」：一键将任意外部链接保存为本地图文 Markdown（自动下载配图），侧栏呼吸高亮 +1 动画标出落点并支持「立即查看」。",
      "设置拆分「订阅管理」与「本地文件夹」独立 Tab；支持浏览修改已有本地文件夹路径与自定义网页剪藏位置，本地剪藏在侧栏靠前展示。",
      "全新 4 步交互式欢迎引导（Onboarding）：支持实时试切 5 套主题与明暗模式、查看 AI 与离线转写就绪态及高频快捷键。",
      "英文精读支持难词高亮标注与长难句解析；新增 AntV Infographic 信息图卡片、对话生图与活动中心历史记录。",
    ],
  },
  {
    ver: "v0.3.5",
    date: "2026-12-15",
    notes: [
      "纯客户端 AI 讲解视频生成（HTML/SVG 自由舞台 + TTS 配音 + 双语字幕 + VideoToolbox 硬件封装 MP4）。",
      "对话内直接生图与 AI Artifact 交互卡片、Magpie 模型选择器、统一 TTS 朗读控制条与词光（Word Atlas）富媒体词典。",
    ],
  },
  {
    ver: "v0.3.4",
    date: "2026-12-14",
    notes: [
      "卡片工具栏与小红书知识卡片 AI 提炼引擎升级，支持流式容错解析与防盗链图片加载。",
      "优化本机字体检索、中英文字体分离与阅读排版细节。",
    ],
  },
  {
    ver: "v0.3.2",
    date: "2026-12",
    notes: [
      "全新「知识本」统一工作台：金句与海报、生词与闪卡、跨模态学习统计与 24 小时生物钟整合于一处。",
      "全应用 5 套主题色系深度校准、零悬停/选中抖动体验优化与 Cmd+K 跨模态即时搜索升级。",
      "支持 X / 微博 / 即刻 / 知乎原生登录与关注批量导入、Hacker News 双轨加速与 iCloud / 坚果云 / WebDAV 书库双向云同步。",
    ],
  },
  {
    ver: "v0.2.0",
    date: "2026-12",
    notes: [
      "随机漫步一次遇见一条书摘、文章、播客或生词。英文内容可切换原文和译文。",
      "本地书架和微信读书并排切换。拖动分栏看书摘，点击复制或制作金句海报。",
      "在「频道与播客」查看全部音视频。双击视频全屏，按频道记住倍速，精读支持朗读。",
      "在字幕区切换引擎重新识别。支持停止识别，Cohere 识别时还可暂停和继续。",
      "在「网络与通用」清理图片和微信读书缓存。",
    ],
  },
  {
    ver: "v0.1.0",
    date: "2026-12",
    notes: [
      "原生 NSH 0.9 + Rust 架构，整合乔木 RSS 精选、个人 RSS/OPML、1,342 独立博客、视频/播客精听与本地电子书（EPUB / PDF / MOBI / AZW3 / MD / TXT）阅读引擎。",
      "全量电子书能力：Foliate/PDF.js 离线引擎、12 套纸张主题、霞鹜文楷/思源/朱雀仿宋字体、AI 伴读 Markdown 流式问答、句级 TTS 高亮跟随、Finder 拖入导入、Calibre 与 Kindle 无线传书。",
      "原生 macOS 视觉打磨：NSVisualEffectView 毛玻璃侧栏与浮层、统一 48px 顶栏基准线、红绿灯安全区适配与极简三段式侧边栏。",
      "新增「为你推荐」纯本地隐私算法栏目（跨文章/视听/电子书 TF-IDF + MMR 多样性 + 15% 探索）及 GitHub Releases 双轨增量在线更新通道。",
    ],
  },
];

export interface RuntimeVersionInfo {
  version: string;
  build?: number;
  kind: "app" | "pkg";
  releaseKey: string;
}

export interface PendingUpdateCache {
  version: string;
  build?: number;
  kind: "app" | "pkg";
  notes?: string | null;
  url?: string | null;
  savedAt: number;
}

export interface UpdateNoticePayload {
  version: string;
  build?: number;
  releaseKey: string;
  date?: string;
  kind: "app" | "pkg";
  notes: string[];
  releaseUrl: string;
  source: "ota" | "bundled" | "manual";
}

export interface PostUpdateDecision {
  action: "init-silent" | "none" | "show-card" | "show-toast";
  nextSeenKey: string;
  payload?: UpdateNoticePayload;
  clearPending: boolean;
}

export function normalizeVersion(raw: string): string {
  return String(raw ?? "").trim().replace(/^[vV]+/, "");
}

export function buildReleaseKey(version: string, build?: number | null): string {
  const ver = normalizeVersion(version) || "0.0.0";
  if (typeof build === "number" && Number.isFinite(build) && build > 0) {
    return `${ver}#${Math.floor(build)}`;
  }
  return ver;
}

export function buildTagReleaseUrl(version: string, fallbackUrl?: string | null): string {
  const cleaned = String(fallbackUrl ?? "").trim();
  if (cleaned.startsWith("https://") || cleaned.startsWith("http://")) {
    return cleaned;
  }
  const ver = normalizeVersion(version);
  if (!ver) return SIP_RELEASES_URL;
  return `https://github.com/joeseesun/sip/releases/tag/v${ver}`;
}

export function parseReleaseNotes(raw?: string | null, maxItems = 5): string[] {
  if (!raw) return [];
  const lines = String(raw)
    .replace(/\r\n?/g, "\n")
    .split("\n");
  const out: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    // Skip markdown headings, horizontal rules, HTML comments, and diff/compare footers
    if (/^#{1,6}\s+/.test(trimmed)) continue;
    if (/^[-*_]{3,}$/.test(trimmed)) continue;
    if (/^<!--/.test(trimmed)) continue;
    if (/^Full Changelog:/i.test(trimmed)) continue;

    const cleaned = trimmed
      .replace(/^([-*•+]|\d+[.)、])\s+/, "")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .trim();

    if (cleaned.length < 2) continue;
    if (!out.includes(cleaned)) {
      out.push(cleaned);
    }
    if (out.length >= maxItems) break;
  }
  return out;
}

export function findBundledChangelog(version: string): ChangelogEntry | null {
  const target = normalizeVersion(version);
  if (!target) return null;
  for (const item of CHANGELOG_ITEMS) {
    if (normalizeVersion(item.ver) === target) {
      return item;
    }
  }
  return null;
}

export function resolveCurrentRuntimeVersion(): RuntimeVersionInfo {
  let pkg: { version: string; build: number } | null = null;
  let shell: { version: string; build?: number } = { version: "0.3.8", build: 18 };
  try {
    const p = runningPackage();
    if (p && p.version) {
      pkg = { version: p.version, build: p.build };
    }
  } catch {
    pkg = null;
  }
  try {
    const s = shellInfo();
    if (s && s.version) {
      shell = { version: s.version, build: s.build ?? undefined };
    }
  } catch {
    // Fallback to latest known bundled version in headless/test environments
  }

  if (pkg) {
    const ver = normalizeVersion(pkg.version);
    return {
      version: ver,
      build: pkg.build,
      kind: "pkg",
      releaseKey: buildReleaseKey(ver, pkg.build),
    };
  }
  const ver = normalizeVersion(shell.version);
  return {
    version: ver,
    build: shell.build,
    kind: "app",
    releaseKey: buildReleaseKey(ver, shell.build),
  };
}

function doesPendingMatchCurrent(
  pending: PendingUpdateCache | null,
  current: RuntimeVersionInfo,
): pending is PendingUpdateCache {
  if (!pending) return false;
  if (normalizeVersion(pending.version) !== normalizeVersion(current.version)) {
    return false;
  }
  if (
    typeof pending.build === "number" &&
    pending.build > 0 &&
    typeof current.build === "number" &&
    current.build > 0 &&
    pending.build !== current.build
  ) {
    return false;
  }
  return true;
}

export function evaluatePostUpdateNotice(input: {
  current: RuntimeVersionInfo;
  lastSeenKey: string | null;
  pending: PendingUpdateCache | null;
}): PostUpdateDecision {
  const { current, lastSeenKey, pending } = input;
  const nextSeenKey = current.releaseKey;

  // Fresh install: record baseline silently and never interrupt onboarding/first read.
  if (!lastSeenKey) {
    return {
      action: "init-silent",
      nextSeenKey,
      clearPending: Boolean(pending),
    };
  }

  if (lastSeenKey === nextSeenKey) {
    return {
      action: "none",
      nextSeenKey,
      clearPending: Boolean(pending && doesPendingMatchCurrent(pending, current)),
    };
  }

  const bundled = findBundledChangelog(current.version);

  // Prefer OTA cached notes when available and matching current version/build.
  if (doesPendingMatchCurrent(pending, current)) {
    const otaNotes = parseReleaseNotes(pending.notes, 5);
    if (otaNotes.length > 0) {
      return {
        action: "show-card",
        nextSeenKey,
        clearPending: true,
        payload: {
          version: current.version,
          build: current.build,
          releaseKey: current.releaseKey,
          date: bundled?.date,
          kind: pending.kind,
          notes: otaNotes,
          releaseUrl: buildTagReleaseUrl(current.version, pending.url),
          source: "ota",
        },
      };
    }
  }

  // Fallback to bundled changelog notes (works 100% offline & for DMG installs).
  if (bundled && bundled.notes.length > 0) {
    return {
      action: "show-card",
      nextSeenKey,
      clearPending: Boolean(pending),
      payload: {
        version: current.version,
        build: current.build,
        releaseKey: current.releaseKey,
        date: bundled.date,
        kind: current.kind,
        notes: [...bundled.notes.slice(0, 5)],
        releaseUrl: buildTagReleaseUrl(current.version),
        source: "bundled",
      },
    };
  }

  // Minor hotfix without highlights: degrade to a lightweight toast.
  return {
    action: "show-toast",
    nextSeenKey,
    clearPending: Boolean(pending),
  };
}

export function buildCurrentVersionNotice(
  current: RuntimeVersionInfo = resolveCurrentRuntimeVersion(),
): UpdateNoticePayload {
  const bundled = findBundledChangelog(current.version) ?? CHANGELOG_ITEMS[0];
  return {
    version: current.version,
    build: current.build,
    releaseKey: current.releaseKey,
    date: bundled?.date,
    kind: current.kind,
    notes: bundled ? [...bundled.notes.slice(0, 5)] : [],
    releaseUrl: buildTagReleaseUrl(current.version),
    source: "manual",
  };
}
