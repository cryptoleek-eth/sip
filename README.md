<p align="center">
  <img src="assets/sip-logo.png" width="88" alt="Sip 橙色折带标志">
</p>
<h1 align="center">Sip · 细品</h1>
<p align="center">
  <strong>把 RSS、播客、视频、社交动态与电子书，收进同一张书桌。</strong><br>
  像读书一样读播客与长文 · 原生双语精读 · 可溯源 AI 伴读 · 知识卡片与讲解视频
</p>
<p align="center">
  <sub>Read a podcast like a book. Native bilingual reading, source-cited AI companion, illustrated cards &amp; explainer videos — built with Rust and Native Shell.</sub>
</p>
<p align="center">
  <a href="https://sip.qiaomu.ai/"><strong>官网 · Website</strong></a>　·　
  <!-- sip:version --><a href="https://github.com/joeseesun/sip/releases/tag/v0.4.3">v0.4.3</a><!-- /sip:version -->　·　
  <a href="#features">核心能力</a>　·　
  <a href="#tour">功能导览</a>　·　
  <a href="#english">English</a>　·　
  <a href="#从源码运行">从源码运行</a>　·　
  <a href="https://github.com/joeseesun/sip/issues">反馈</a>
</p>
<p align="center">
  <strong>下载 · Download</strong>　
  <a href="https://github.com/joeseesun/sip/releases/download/v0.4.3/Sip-macos-arm64.dmg"><strong>macOS Apple Silicon ↓</strong></a>　·　
  <a href="https://github.com/joeseesun/sip/releases/download/v0.4.3/Sip-macos-x86_64.dmg"><strong>macOS Intel ↓</strong></a>　·　
  <a href="https://sip.qiaomu.ai/download/#windows"><strong>Windows x64 ↓</strong></a>　·　
  <a href="https://sip.qiaomu.ai/download/#linux"><strong>Linux x64 预览版 ↓</strong></a>　·　
  <a href="https://sip.qiaomu.ai/download/#homebrew"><strong>Homebrew</strong></a>
</p>

<p align="center">
  <img src="docs/images/hero-workspace.webp" width="100%" alt="Sip 三栏双语精读工作台：左侧多模态订阅，中间双语长文 The Organizational AI Gap，右侧 AI 对话内嵌可缩放思维导图 Artifact">
</p>

<!-- sip:notes -->

[更新记录 · Release notes · v0.4.3](https://github.com/joeseesun/sip/releases/tag/v0.4.3) · [安装包校验 · SHA-256](https://github.com/joeseesun/sip/releases/tag/v0.4.3)

<!-- /sip:notes -->

### 用乔木剪藏保存网页和 X 书签

1. 在同一台电脑上打开 Sip 0.4.1 或更高版本，安装或更新 [乔木剪藏](https://chromewebstore.google.com/detail/jniolfihillilkoajpnonlbkhfkiicoo) 至 1.20.0 或更高版本。若商店仍显示旧版，请等待新版上线。
2. 在扩展设置中找到「Sip · 细品」，确认已配对，开启 X 书签同步。
3. 在 X 点击收藏，看到保存提示后，在 Sip 中查看书签。也可以把网页和划线送入 Sip。关闭同步可停止后续自动保存。

<a id="features"></a>

## 核心能力全景

Sip 是一款基于 **Native Shell（NSH 0.10）+ Rust** 的原生桌面 AI 信息学习客户端，把碎片化的资讯、音视频、社交动态、长文与大部头电子书统一为可精读、可回溯、可沉淀的长期知识库。

| 板块 | 核心能力 |
| --- | --- |
| **今日细品与探索发现** | 每日 3+10 杂志简报（3 篇必精读 + 10 条事件聚类速览 + 旧知回温）、往期合订本、播客化自然口播早报与常驻迷你播控条；书店式探索发现内置 201 个精选栏目、375+ 免费公众号、894 独立博客、15,362 本 Hacker Books 与主题订阅包。 |
| **全模态订阅与剪藏** | RSS / Atom / OPML、14+ 社交连接器（X 含书签与长文 / 微博 / 即刻 / 知乎 / Bluesky / Reddit / GitHub / Substack / Mastodon / V2EX / Threads / B 站 / YouTube）、Hacker News 双核精读、Obsidian 本地 Markdown 仓库、三层网页正文抽取与 Jot 风格 `⌥⇧S` 全局静默剪藏。 |
| **播客与视频精听** | Apple Podcasts / YouTube / B 站 / TED / 本地音视频直拖转写；本机离线（Qwen3-ASR / Cohere，可暂停续转）+ 云端转写 + 社区共享字幕；画面内可点词双语字幕、行内跟读教练条（Shadowing 声纹逐词评分）、五栏伴读与原生 A4 PDF 导出。 |
| **电子书与 PDF 精读** | 支持 EPUB / PDF / MOBI / AZW3 / CBZ / TXT / MD；内置 6 本公版书离线可读；PDF「原文 · 对照 · 重排 · 译文」四视图、对象级深色配色（保留原色图片）、无损批注 PDF 增量导出与本地版面模型；EPUB 整章内联双语、声文同步、微信读书、Calibre 与 Kindle / KOReader 无线双向同步。 |
| **双语阅读与英语精进** | 6 引擎免费翻译（智能切换 / Edge / Google / Google2 / Yandex / DeepL）+ 语境 AI 翻译；8 级难词高亮、长难句语法剖析、词光（Word Atlas）512px 插画词典与英美真人发音、FSRS 闪卡 + 拼写练习 + AnkiConnect。 |
| **AI 创作、云同步与 MCP** | `[S1]` 原文溯源伴读、思维导图 / SVG / HTML / 信息图交互 Artifact、对话生图、5 种比例小红书风知识卡片、纯客户端 1080p AI 讲解视频；9 大 AI 场景独立路由（支持复用本机 Claude / Codex / Kimi / Qwen / Antigravity CLI Agent）；48 款 Joka 金句海报；云盘文件夹与 WebDAV 互通 7 大数据域云同步；内嵌本机 MCP Server。 |

<a id="tour"></a>

## 功能深度导览

### 今日细品 · 每日 3+10 杂志简报与播客早报

每天打开 Sip，不用在数百个红点里焦虑。「今日细品」会结合你的本机阅读画像与信息流排序引擎，编排 **3 篇必精读 + 10 条事件聚类速览** 与旧知回温，并支持翻阅往期合订本。

- **听早报 · 播客化口播**：一键把当天简报合成为自然口播串讲稿；全局常驻迷你播控条支持切页不断播、声文同步高亮卡片、实时画报模式与一键下载完整早报音频。
- **视频早报制片**：可把当日早报进一步生成带配音、封面与章节导览的短视频早报。
- **零等待静默预热**：在阅读某篇文章停留 800ms 后，后台自动预取列表下 2 篇全文与首屏双语译文，按 `J` 切篇秒开、双语秒出。

<p align="center">
  <img src="docs/images/daily-briefing.webp" width="100%" alt="今日细品每日 3+10 杂志简报界面：含往期翻期、听早报胶囊、精读进度与 1+2 非对称头版卡片">
</p>

### 播客与视频精听 · 像读书一样读音视频

选中任意一句双语字幕即可回听原声，遇到生词原地查词并连同原句与时间戳一起收藏。

- **多平台与本地视听**：原生接入 Apple Podcasts、YouTube（官方无边框播放器 + 三级流容灾）、B 站（扫码登录、关注导入、官方/AI 字幕与原声转写）、TED（官方英中双语字幕直取与片单导入），以及直接拖入本地音视频文件托管转写。
- **离线与云端双轨转写**：默认集成 Qwen3-ASR，支持 Apple Silicon 按需启用 Cohere 离线转写（可暂停与继续）、云端转写及社区共享字幕，字幕覆盖前自动保留上一版快照。
- **画面内字幕与跟读教练**：视频画面内叠加可点词双语字幕（3 套场景预设、中/英 6 色独立配色），点词查词自动冻结当前句并暂停播放；内置行内跟读教练条（Shadowing），结合本地或云端 ASR 实时声纹与逐词评分。
- **五栏精读伴读**：右侧统一提供「字幕 / 精读 / 卡片 / 导读 / 问答」五栏，支持 `T` 键显隐时间戳、进入沉浸精读视图、句级 TTS 朗读跟随以及原生 A4 PDF 导出。

<p align="center">
  <img src="docs/images/media-studio.webp" width="100%" alt="Lex Fridman Podcast 视频精听工作台：画面内叠加双语字幕，右侧同步高亮带时间戳的双语逐字稿">
</p>

### 全模态信息源、社交动态与全局剪藏

把分散在网页、社群、博客、播客和本地笔记库的信息，汇总到同一套可检索、可分组的订阅整理台。

- **书店式探索发现**：内置 **201 个乔木精选栏目**、**375+ BestBlogs 免费公众号目录**、**894 个中文独立博客**、**TED 最新演讲**、**15,362 本 Hacker Books 书目**（离线目录 + 封面详情按需缓存）、**Project Gutenberg** 与 **主题一键订阅包**。
- **14+ 社交连接器与双视图**：支持 X（Cookie 直连 + 官方 API v2、X Article 长文、书签同步与外链归档）、微博、即刻、知乎、Bluesky、Reddit、GitHub、Substack、Mastodon、V2EX、Threads 等；提供三栏精读与纸感卡片流双视图切换，以及防盗链图片/Range 视频代理。
- **Hacker News 双核精读**：默认自动抽取原文正文，平级切换「讨论速读」（要点/分歧/观点与本机 AI 总结）和「评论区」（进入双语/中文模式自动批量翻译评论）。
- **三层网页正文抽取 & 全局剪藏**：站点特化提取（微信/GitHub/Substack/arXiv）+ 纯 Rust `dom_smoothie` + macOS 离屏 WKWebView 内嵌 Defuddle 兜底；文章外链右键一键抓取为图文 Markdown（配图本地化）；在任意应用复制链接或段落后按全局快捷键（默认 `⌥⇧S`，可自定义），后台静默剪藏不打断手头工作。
- **Obsidian 本地文件夹 & 订阅整理台**：支持订阅多个 Obsidian 仓库或 Markdown 目录（默认只读、按需写回），并在跨模态订阅整理台中按 24h 新增/高频未读/异常沉寂批量筛查、移组、静默与撤销退订。

<p align="center">
  <img src="docs/images/discover.webp" width="100%" alt="书店式探索发现界面：顶部统一搜索与范围选择器，展示 TED 最新演讲、乔木精选栏目与跨平台主题订阅包">
</p>

### 电子书与 PDF 出版级精读

拖入电子书或文件夹即可阅读，随附 **6 本公版书（含《道德经》与 *Alice in Wonderland*）零配置离线可读**。

- **PDF 深度精读引擎**：支持「原文 · 对照 · 重排 · 译文」四视图、对象级深色/纸张配色（保留 RGB 图片原色）、24 页 LRU 缓存与零白屏缩放、文内引用悬停预览与返回原处、`Option` 框选图表批注、`⌘Z` 撤销，以及兼容 macOS 预览的无损批注 PDF 增量导出；支持按需下载 67MB 本地 `PP-DocLayoutV3` 版面分析模型。
- **EPUB / TXT 整章内联双语与原地词卡**：顶栏一键切换「双语」（快捷键 `T`），双击英文单词或虚线生词原地弹出轻词卡（离线词典秒查、收生词、翻译、一键存双语划线），不打断阅读心流。
- **生态与硬件打通**：支持 EPUB3 Media Overlays 与本地有声书声文同步（Read-Along）、豆瓣 / Google Books / Open Library 多源元数据刮削、微信读书逐书同步与热门划线、Calibre `metadata.db` 导入，以及 Kindle / KOReader 无线传书与进度/划线双向同步。

<p align="center">
  <img src="docs/images/ebook-reader.webp" width="100%" alt="Jekyll and Hyde EPUB 内联双语阅读器，右侧 AI 伴读栏提供提炼要点、生成思维导图、交互图解与讲解视频入口">
</p>

### AI 伴读、图文卡片与 1080p 讲解视频

从「读懂」到「表达」，全部在同一张桌子上闭环完成。

- **可溯源 AI 伴读与交互 Artifact**：回答内置 `[S1]` 原文编号点击回跳脉冲高亮、`<think>` 推理过程自动折叠、行首 `/` 斜杠快捷指令、20 条自定义 Prompt；内联生成可全屏缩放拖拽的 **离线思维导图、SVG、HTML 沙盒、AntV 信息图** 与对话生图。
- **多比例图文知识卡片**：把长文、社交动态、电子书或播客一键提炼为 **3:4 / 4:5 / 1:1 / 16:9 / 9:16** 多页小红书风知识卡片，支持多款版式、自定义页脚品牌、全屏灯箱预览与批量 PNG 导出。
- **纯客户端 AI 讲解视频**：内置 6 套大师色板、Vox 原文真迹微距镜头、TTS 配音与程序化转场音效、4 套氛围 BGM 自动 Ducking 混音，以及 macOS 原生分镜 / WebKit 自由舞台 + VideoToolbox 硬件编码 1080p MP4 与配套发布素材包。
- **灵活模型路由与 AI 阅读记忆**：支持 9 大 AI 场景独立分配服务商、模型与推理档位；可直接复用本机已配置的 **Claude Code / Codex / Kimi / Qwen / Antigravity CLI Agent**，或连接 ChatGPT OAuth、DeepSeek、OpenRouter、Gemini、火山方舟、硅基流动与 Ollama。内置双模式 `MEMORY.md` 可视化阅读记忆编辑器，让推荐和伴读越用越懂你。

<p align="center">
  <img src="docs/images/ai-cards.webp" width="100%" alt="Lex Fridman Podcast 双语标题与 8 页远山墨韵图文知识卡片预览，支持换风格、全屏预览与批量导出 PNG">
</p>

### 双语精进、知识本与 48 款金句海报

「知识本」把散落在文章、播客、视频、电子书与微信读书里的 **笔记金句、生词本与学习统计** 收拢为一处，并配合「随机漫步」与「主动记忆闪电」反复激活旧知。

- **高速多引擎翻译与长难句**：支持 **智能切换 / 微软 Edge / Google / Google2 / Yandex / DeepL 免费** 引擎（批量并发与 5 分钟端点熔断冷却）及语境 AI 翻译；可设双语顺序（`原文在上` / `中文在上`）与 4 套排印样式。英文精读自动标注 8 级难词并支持一键长难句语法剖析（主干 / 意群 / 从句 / 难点）。
- **词光（Word Atlas）与 FSRS 复习**：内嵌预编译 SQLite 只读词典实现亚毫秒离线查词，联动词光 512px 插画、英美真人音频、搭配与词族辨析；支持 FSRS 闪卡复习、合一式字母方框拼写练习，以及一键同步 AnkiConnect。
- **主动记忆闪电与宽屏 `⌘K`**：阅读新内容时若命中跨模态历史笔记，顶栏轻柔浮现「记忆闪电」胶囊，可一键跳回播客原声或带着旧摘录向 AI 发起「对照追问」；按 `⌘K` 打开四路流式宽屏搜索，毫秒级跨文章、笔记、书库、播客与全网检索。

<p align="center">
  <img src="docs/images/vocab-atlas.webp" width="100%" alt="知识本生词本 FSRS 闪卡界面，展示词光插画、英美真人发音、B2 职场标签与语境原句">
</p>

- **48 款 Joka 金句海报工坊**：精选 / 纸张 / 光影 / 创意四组共 48 款离线渲染排版，内嵌霞鹜文楷并支持按需缓存思源宋体、思源黑体、朱雀仿宋与得意黑，一键复制图片或导出高清 PNG。

<p align="center">
  <img src="docs/images/poster-verse.webp" width="23.5%" alt="山水竖笺 · 朱雀仿宋竖排金句海报">
  <img src="docs/images/poster-vermilion.webp" width="23.5%" alt="朱砂漆红 · 思源宋体金句海报">
  <img src="docs/images/poster-ticket.webp" width="23.5%" alt="文艺票根 · 双语播客金句海报">
  <img src="docs/images/poster-forest.webp" width="23.5%" alt="墨绿书房 · 道德经金句海报">
</p>

### 跨模态学习统计、五套主题、全站云同步与本机 MCP

- **知识食谱与学习生物钟**：自动把播客视频、电子书、文章博客、社交动态与生词复习汇成一份学习时间账本，展示沉浸时长、高频内容源、24 小时学习生物钟与 AI 学习画像。
- **原生质感与多语言**：内置 **霜银琥珀 / 素纸纯墨 / 云石深靛 / 骨瓷朱印 / 雨霁天青** 5 套四字明暗主题（严格零左竖线与零悬停抖动），支持 **简体中文 / English / 繁體中文 / 日本語** 界面即时切换。
- **全站多端云同步**：同时支持免密码本机云盘文件夹（iCloud / OneDrive / 坚果云本地盘）与 RFC 4918 WebDAV（格式 100% 互通），覆盖电子书、订阅分组、音视频节目、已读收藏、跨模态金句、生词本与 AI 阅读记忆 7 大数据域并支持按需开关。
- **内嵌本机 MCP Server**：监听 `127.0.0.1:41937/mcp`（Streamable HTTP JSON-RPC 2.0，读写 Bearer 令牌分离），方便 Claude Code / Codex / Cursor 等工具直接检索与整理你的个人阅读资产。

<p align="center">
  <img src="docs/images/learning-stats.webp" width="100%" alt="跨模态学习统计界面：展示沉浸总时长、知识食谱多模态配比、时间投入排行与 24 小时学习生物钟">
</p>

## 安装与第一次打开

**Homebrew 安装（macOS 14+）**　终端运行以下命令，自动选择 Apple Silicon 或 Intel 安装包。已从 DMG 安装的用户可直接在 Sip 内更新。

```sh
brew install --cask joeseesun/tap/sip
```

- **macOS（推荐，macOS 14+）**：在「关于本机」查看芯片类型，M 系列选 [Apple Silicon](https://github.com/joeseesun/sip/releases/download/v0.4.3/Sip-macos-arm64.dmg)，Intel 处理器选 [Intel](https://github.com/joeseesun/sip/releases/download/v0.4.3/Sip-macos-x86_64.dmg)。打开 DMG，把 Sip 拖进「应用程序」。安装包已完成 Developer ID 签名与 Apple 公证。
- **Windows（x86_64）**：前往 [Windows 下载页](https://sip.qiaomu.ai/download/#windows) 核对 SHA-256 并下载 `Sip-*-windows-x86_64.zip`，解压后运行 `Sip.exe`。
- **Linux x64 预览版**　[下载 tar.gz 并核对 SHA-256](https://sip.qiaomu.ai/download/#linux)。在 Ubuntu 24.04 x64 上验证了启动和剪藏接口。需要 GTK 4 和 WebKitGTK 6.0。解压后进入 `Sip` 目录执行 `./Sip`。Windows 和 Linux 用户请手动下载新版本。macOS 专属的讲解视频渲染等功能在其他系统上不可用。
- **零配置上手**：首次打开即可在「今日细品」体验离线 **「初见细品」** 30 秒高光示例，或在「电子书架」离线阅读随附的 **6 本公版书**（无需配置 AI Key）。需要离线语音转写时再按需下载模型。

<details>
<summary>核对安装包 SHA-256 与自动更新</summary>

在下载目录运行对应命令，与 [GitHub Releases](https://github.com/joeseesun/sip/releases) 中同架构安装包的校验值对照。已安装 macOS 版的用户可在「设置 → 关于与更新」使用双轨增量自动更新（支持实时字节进度、取消下载与更新亮点提示）。

```sh
shasum -a 256 Sip-macos-arm64.dmg   # Apple Silicon
shasum -a 256 Sip-macos-x86_64.dmg  # Intel
```

</details>

## 数据和隐私

- 阅读进度、订阅、划线、笔记与本机密钥保存在设备上的 SQLite 与受限权限文件中。音视频订阅、字幕和模型默认与同机 SubCast 共用。订阅刷新、在线书源、微信读书同步和模型下载需要联网。
- **社区共享默认开启。** Sip 会查询 SubCast 社区缓存。符合条件的字幕、导读、精读和 AI 图文卡片可能上传到共享服务。处理私密材料前，请避开这些功能。详见 [共享逻辑](ext/sip-native/src/cards.rs) 和 [安全与数据说明](SECURITY.md)。
- 使用在线翻译、云端转写或 AI 伴读时，所选内容、音频或上下文会发送给相应服务。本机 CLI Agent 也可能调用付费云服务。只把本机 MCP 的访问令牌交给你信任的客户端。
- **本开发分支默认关闭社区上传，已有设置保留。** Sip 会查询 SubCast 社区缓存。符合条件的字幕、导读、精读和 AI 图文卡片可能上传到共享服务。处理私密材料前，请避开这些功能。详见[共享逻辑](ext/sip-native/src/cards.rs)和[数据说明](SECURITY.md)。

## 从源码运行

### macOS（Apple Silicon）

准备好 Xcode 命令行工具、CMake、Python 3、Rust（`1.99.1`，见 [rust-toolchain.toml](rust-toolchain.toml)）与 [Native Shell](https://nsh.dev/)（当前使用 `nsh 0.10.x`）。请在空的父目录中开始：

```sh
git clone https://github.com/joeseesun/sip.git
cd sip
bash scripts/prepare.sh
export RUSTUP_TOOLCHAIN=1.99.1
nsh check
SIP_DATA_DIR="$(mktemp -d)" SUBCAST_DATA_DIR="$(mktemp -d)" nsh test
bash scripts/dev.sh
```

看到阅读窗口后，打开「电子书架」检查示例书。开发运行默认使用日常数据目录，需要隔离时先设置 `SIP_DATA_DIR` 和 `SUBCAST_DATA_DIR`。部分集成测试需要联网。

### Linux x64 预览版（Ubuntu 24.04）

在下载目录中保留压缩包及同名 `.sha256` 文件。每次只验证和解压一个版本。校验通过后，运行以下命令中的启动步骤。

```sh
sudo apt install libgtk-4-1 libwebkitgtk-6.0-4 gstreamer1.0-plugins-base gstreamer1.0-plugins-good
sha256sum -c Sip-*-linux-x86_64.tar.gz.sha256 &&
  tar -xzf Sip-*-linux-x86_64.tar.gz &&
  cd Sip && ./Sip
```

如需从源码构建，参考 [Linux 构建流程](.github/workflows/build-linux.yml)。全局快捷键依赖桌面环境提供的 Portal 服务。

### Windows（x86_64）

感谢 [@power3000](https://github.com/power3000) 贡献 Windows 适配与多引擎翻译增强。除直接下载 [GitHub Releases](https://github.com/joeseesun/sip/releases/latest) 中的 `Sip-*-windows-x86_64.zip` 外，也可本地源码构建：

1. **环境要求**：Visual Studio MSVC C++ 构建工具、CMake、Python 3、Rust、`LLVM 18`（设置 `LIBCLANG_PATH` 指向 LLVM 18 `bin` 目录以兼容 `bindgen 0.71.1`），以及 Native Shell（`irm https://nsh.dev/install.ps1 | iex`）。
2. **准备资源与构建**：
   ```powershell
   python scripts/pack-hackerbooks.py --sample
   $env:LIBCLANG_PATH = "C:\Users\$env:USERNAME\AppData\Local\llvm18\bin"
   nsh check
   nsh package --target windows
   ```
   产物位于 `.nsh\out\Sip\`（含 `Sip.exe`）与 `.nsh\out\Sip-<version>-windows-x86_64.zip`。Windows 端自动启用系统原生标题栏以避让窗口控制按钮，并屏蔽 macOS `.nshpkg` 热更新覆盖。

**源码版与安装包的区别**　音视频、转写与词典底层核心 `subcast-core` 及压缩词典已直接内嵌在 Sip 仓库（`ext/subcast-core/` 与 `ext/sip-native/assets/dict/en.sqlite.gz`）中，无需额外克隆 `../subcast`；准备脚本仅校验内嵌核心并生成 6 条 Hacker Books 示例书目。完整榜单的第三方封面和书评不随源码分发，它与书架里的 6 本完整 EPUB 是两套独立数据。

<details>
<summary>代码地图与离线阅读引擎</summary>

| 入口 | 职责 |
| --- | --- |
| [App.tsx](App.tsx) · [src](src) | Native Shell 窗口、TSX 阅读界面、多模态工作台、播放器与状态管理 |
| [ext/sip-native](ext/sip-native) | Rust 订阅/社交/转写、SQLite FTS5、云同步、讲解视频、卡片绘制与本机 MCP |
| [ext/subcast-core](ext/subcast-core) | 内嵌音视频、YouTube/播客提取、ASR/TTS、跟读与多引擎翻译核心库 |
| [book-engine](book-engine) | WKWebView 离线阅读器（Foliate / PDF.js / Defuddle）、Kindle 转换与 Joka 海报引擎 |
| [tests](tests) · [App.test.tsx](App.test.tsx) | 合成数据回归测试与客户端集成测试 |

普通构建直接使用仓库内提交的离线资源。如需重建离线引擎或海报样张，请参阅 [CONTRIBUTING.md](CONTRIBUTING.md) 和 [NOTICE.md](NOTICE.md)。

</details>

## 参与项目

[报告问题或提建议](https://github.com/joeseesun/sip/issues) · [贡献指南](CONTRIBUTING.md) · [安全反馈](SECURITY.md) · [行为准则](CODE_OF_CONDUCT.md) · [官网源码](https://github.com/joeseesun/sip-website)

Sip 自有代码使用 [AGPL-3.0-only](LICENSE)。第三方组件、字体、书籍和封面保留各自的许可，详见 [NOTICE.md](NOTICE.md)。

---

## English

**Sip brings RSS, podcasts, videos, social feeds, local Markdown folders, and ebooks onto one native desktop reading desk.** [Visit the website](https://sip.qiaomu.ai/) or download the notarized macOS DMG for [Apple Silicon](https://github.com/joeseesun/sip/releases/download/v0.4.3/Sip-macos-arm64.dmg) (macOS 14+) or [Intel](https://github.com/joeseesun/sip/releases/download/v0.4.3/Sip-macos-x86_64.dmg), or grab the latest **Windows x86_64** build from [GitHub Releases](https://github.com/joeseesun/sip/releases/latest). Drag Sip to Applications on Mac. All six bundled starter books work offline with no AI key required.

**Install.** On macOS 14+, run `brew install --cask joeseesun/tap/sip`. For [Windows x64](https://sip.qiaomu.ai/en/download/#windows) and [Ubuntu 24.04 x64 preview](https://sip.qiaomu.ai/en/download/#linux), verify SHA-256 and extract the archive. Run `Sip.exe` or `./Sip`. Download updates manually on these platforms.

**Clip from Chrome.** Open Sip 0.4.1 or later and pair [Qiaomu Clipper](https://chromewebstore.google.com/detail/jniolfihillilkoajpnonlbkhfkiicoo) 1.20.0 or later in extension settings. Enable X bookmark sync to save new bookmarks locally. If the store lists an earlier version, wait for the update.

**[Jump to the visual tour](#tour)**

- **Daily Briefing & Speculative Prefetch.** Wake up to a 3+10 magazine briefing with past issues, a podcast-style spoken audio briefing with a persistent mini-player, real-time pictorial playback, optional video briefing export, and 800ms background prefetch so pressing `J` opens the next article and its bilingual preview instantaneously.
- **Podcast & Video Studio.** Import Apple Podcasts, YouTube, Bilibili, TED (official bilingual subtitles), or local media files. Transcribe locally (Qwen3-ASR / Cohere with pause & resume) or in the cloud, click overlaid in-video bilingual subtitles to replay or look up words, practice with an inline Shadowing coach bar, and work across five companion tabs (Transcript / Deep Read / Cards / Guide / Q&A) with native A4 PDF export.
- **Omnichannel Feeds, Social & Clipper.** Discover 201 curated columns, 375+ free WeChat MP feeds, 894 independent blogs, 15,362 Hacker Books, and one-click starter packs. Connect 14+ social platforms (X with bookmarks & Articles, Weibo, Jike, Zhihu, Bluesky, Reddit, GitHub, Substack, Mastodon, V2EX, Threads), dual-track Hacker News reading (original article + AI discussion digest + translated comments), Obsidian vaults, 3-layer readability extraction (`dom_smoothie` + offscreen Defuddle), and a Jot-style global silent clipboard clipper (`⌥⇧S`).
- **Ebooks & Academic PDFs.** Read EPUB, PDF, MOBI, AZW3, CBZ, TXT, and Markdown offline. PDFs offer four views (Original / Side-by-Side / Reflow / Translated), object-level dark mode preserving RGB images, hover citation previews, lossless annotated PDF export, and an optional 67MB local layout model. EPUBs add chapter-level inline bilingual reading, anchored lookup popovers, Read-Along audio sync, WeRead highlights, Calibre import, and bidirectional Kindle / KOReader sync.
- **Source-Cited AI, Cards & Explainer Videos.** Chat alongside the text with `[S1]` clickable citations, collapsible `<think>` traces, interactive mindmap / SVG / HTML / Infographic artifacts, inline image generation, multi-ratio illustrated card decks, and pure-client 1080p AI explainer videos (6 palettes, TTS + ambient BGM ducking, VideoToolbox MP4 export). Route 9 AI workflows independently across local CLI agents (Claude Code, Codex, Kimi, Qwen, Antigravity) or cloud/local APIs (ChatGPT OAuth, DeepSeek, OpenRouter, Gemini, Ollama).
- **Bilingual Mastery, Knowledge Hub & Posters.** Fast 6-engine free translation (Edge, Google, Google2, Yandex, DeepL Free) plus context-aware AI translation, 8-level difficult-word highlights, sentence grammar analysis, Word Atlas illustrated flashcards & spelling drills with AnkiConnect export, Active Recall pills, widescreen `⌘K` 4-way streaming search, and 48 offline Joka quote posters.
- **Native Craft, Cloud Sync & Local MCP.** Five light/dark editorial themes, 4 UI languages (Simplified/Traditional Chinese, English, Japanese), cross-modal learning stats with a 24-hour clock, 7-domain sync over either local cloud-drive folders (iCloud / OneDrive / Nutstore) or WebDAV, and an embedded local MCP server (`127.0.0.1:41937/mcp`) with separated read/write Bearer tokens.
**Privacy and costs.** Reading history and notes are stored locally. Sip shares media data with the local SubCast installation by default. In this development branch, community uploads default to off. Existing settings still apply and community lookups remain enabled. Eligible transcripts, guides, deep reads and AI card decks may be uploaded to SubCast. Avoid those features for confidential material. Translation and AI providers may receive the selected text and context. Cloud transcription sends audio. Local CLI agents may still use paid cloud services. Local transcription requires a model download.

**Privacy and costs.** Reading history, notes, and local keys stay on your device. Sip shares media data with the local SubCast installation by default. Community cache sharing is on by default: eligible transcripts, guides, deep reads, and AI card decks may be uploaded to SubCast. Avoid those features for confidential material. Online translation, cloud transcription, and AI providers receive the selected text, audio, or context. Local CLI agents may still invoke paid cloud services. Local transcription requires downloading a model first. See [SECURITY.md](SECURITY.md) and [ext/sip-native/src/cards.rs](ext/sip-native/src/cards.rs).

**Build from source.** Follow the [commands above](#从源码运行) with **NSH 0.10**, **Rust 1.99.1**, CMake, Python 3, and Xcode Command Line Tools (or MSVC + LLVM 18 on Windows). `subcast-core` and the compressed offline dictionary are bundled directly inside `ext/subcast-core/` and `ext/sip-native/assets/dict/en.sqlite.gz`. See [CONTRIBUTING.md](CONTRIBUTING.md) and [NOTICE.md](NOTICE.md). Sip’s own code is licensed under [AGPL-3.0-only](LICENSE).

---

<p align="center">
  <strong>向阳乔木 · Joe</strong>　微信公众号「向阳乔木推荐看」<br>
  <a href="https://qiaomu.ai/">个人主页</a> · <a href="https://blog.qiaomu.ai/">博客</a> · <a href="https://tuijian.qiaomu.ai/">乔木推荐</a> · <a href="https://x.com/vista8">X @vista8</a> · <a href="https://github.com/joeseesun">GitHub @joeseesun</a>
</p>
