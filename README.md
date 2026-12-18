<p align="center">
  <img src="assets/sip-logo.png" width="84" alt="Sip 橙色折带标志">
</p>
<h1 align="center">Sip · 细品</h1>
<p align="center">
  <strong>像读书一样读播客。选中一句字幕，听原声，做笔记。</strong><br>
  Read a podcast like a book. Click a line to hear it again, or save it beside your reading notes.
</p>
<p align="center">
  <a href="https://sip.qiaomu.ai/"><strong>官网 · Website</strong></a>　·　
  <!-- sip:version --><a href="https://github.com/joeseesun/sip/releases/tag/v0.3.8">v0.3.8</a><!-- /sip:version -->　·　
  <a href="#english">English</a>　·　
  <a href="#从源码运行">从源码运行 · Build</a>　·　
  <a href="https://github.com/joeseesun/sip/issues">反馈 · Issues</a>
</p>
<p align="center">
  <strong>下载 · Download for Mac</strong>　
  <a href="https://github.com/joeseesun/sip/releases/download/v0.3.8/Sip-macos-arm64.dmg"><strong>Apple Silicon ↓</strong></a>　·　
  <a href="https://github.com/joeseesun/sip/releases/download/v0.3.8/Sip-macos-x86_64.dmg"><strong>Intel ↓</strong></a>
</p>

![Sip 三栏阅读界面，左侧选择订阅，中间浏览文章，右侧阅读《我们为什么会重读一本书》](docs/images/workspace.webp)

## 一篇长文，留下哪几句？

读完一篇访谈，点「卡片」。Sip 把要点和原话放在一起。逐页看一遍，挑出你想分享的那几张。

<p align="center">
  <img src="docs/images/cards-progress.webp" width="46%" alt="生成进度 52%，正在打磨每页标题、要点与犀利金句">
  <img src="docs/images/card-sample.webp" width="39%" alt="图文卡片示例，第 12 页「三家该怎么选」">
</p>

为知识卡片、双语对照和章节切分分别选择模型。可以直接用 Mac 上已配置的 Codex、Claude Code 或 Kimi。

<!-- sip:notes -->

[更新记录 · Release notes · v0.3.8](https://github.com/joeseesun/sip/releases/tag/v0.3.8) · [安装包校验 · SHA-256](https://github.com/joeseesun/sip/releases/tag/v0.3.8)

<!-- /sip:notes -->

<a id="tour"></a>

## 在 Sip 里读一篇文章 · A visual tour

### 从一条推荐开始 · Discover

导入 OPML，订阅 RSS、社交动态或本地 Markdown 文件夹。打开「为你推荐」，按文章、音视频或电子书筛选。点「更多类似」或「不感兴趣」，告诉 Sip 下次想看什么。

![为你推荐的文章列表，每条推荐下方都有推荐理由和反馈按钮](docs/images/for-you.webp)

### 对照原文追问 · Ask alongside the text

选中一段话，在旁边问「这句话在全文里起什么作用？」。回答和原文并排显示，方便回到上下文核对。

<p align="center">
  <img src="docs/images/ai-companion.webp" width="76%" alt="左侧阅读 The Structure of Technological Search，右侧 AI 对话解释开篇判断的作用">
</p>

### 留下一句话 · Save a quote

把划线收进「金句」，从 48 款海报里挑一种排版，复制图片或保存为 PNG。

<p align="center">
  <img src="docs/images/verse.jpg" width="23%" alt="山水竖笺">
  <img src="docs/images/vermilion.jpg" width="23%" alt="朱砂漆红">
  <img src="docs/images/ticket.jpg" width="23%" alt="文艺票根">
  <img src="docs/images/forest.jpg" width="23%" alt="墨绿书房">
</p>

### 再听一句，再读一页 · Revisit

| 场景 | 试试看 |
| --- | --- |
| 播客与视频 | 搜索双语字幕，点一句回听原声。查词时连同例句和出处一起保存，也可以发送到 Anki。 |
| EPUB 与 PDF | 拖入书架，用 **Aa** 调整排版。可关联微信读书划线，或用 WebDAV 同步阅读进度。 |
| 找回旧收藏 | 记得关键词就按 `⌘K` 搜文章、笔记和书库。没想好读什么，就打开「随机漫步」重温一条书摘、一期节目或一个生词。 |

## 第一次打开 Sip

在「关于本机」查看芯片或处理器。M 系列（macOS 14+）选 [Apple Silicon](https://github.com/joeseesun/sip/releases/download/v0.3.8/Sip-macos-arm64.dmg)，Intel 处理器选 [Intel](https://github.com/joeseesun/sip/releases/download/v0.3.8/Sip-macos-x86_64.dmg)。打开 DMG，把 Sip 拖进「应用程序」。

打开「电子书架」，选《道德经》或 *Alice in Wonderland*。**随附的 6 本书可以离线读，无需配置 AI。** 使用本机转写前需下载模型。本机 Agent 也可能调用付费云服务。

<details>
<summary>核对安装包与版本</summary>

在下载目录运行对应命令，与[对应版本](https://github.com/joeseesun/sip/releases)中同架构 DMG 的 SHA-256 对照。已安装的用户可在「设置 → 关于」检查更新。

```sh
shasum -a 256 Sip-macos-arm64.dmg   # Apple Silicon
shasum -a 256 Sip-macos-x86_64.dmg  # Intel
```

</details>

## 数据和隐私

- 阅读进度、订阅、划线和笔记保存在 Mac 上的 SQLite 数据库。音视频订阅、字幕和模型默认与同机 SubCast 共用。订阅刷新、在线书源、微信读书同步和模型下载需要联网。
- **本开发分支默认关闭社区上传，已有设置保留。** Sip 会查询 SubCast 社区缓存。符合条件的字幕、导读、精读和 AI 图文卡片可能上传到共享服务。处理私密材料前，请避开这些功能。详见[共享逻辑](ext/sip-native/src/cards.rs)和[数据说明](SECURITY.md)。
- 使用在线翻译、云端转写或 AI 伴读时，所选内容、音频或上下文会发送给相应服务。只把本机 MCP 的访问令牌交给你信任的客户端。

## 从源码运行

在 Apple 芯片 Mac 上准备好 Xcode 命令行工具、CMake、Python 3、Rust 和 [Native Shell](https://nsh.dev/)。本次使用 NSH 0.9.0 和 Rust 1.99.1。请在空的父目录中开始。

```sh
git clone https://github.com/joeseesun/sip.git
cd sip
bash scripts/prepare.sh
export RUSTUP_TOOLCHAIN=1.99.1
nsh check
SIP_DATA_DIR="$(mktemp -d)" SUBCAST_DATA_DIR="$(mktemp -d)" nsh test
bash scripts/dev.sh
```

看到三栏阅读窗口后，打开「电子书架」检查示例书。开发运行默认使用日常数据目录，需要隔离时先设置 `SIP_DATA_DIR` 和 `SUBCAST_DATA_DIR`。部分集成测试需要联网。

### Windows 源码构建与桌面端说明

Sip 已支持 Windows x86_64 桌面端（感谢 [@power3000](https://github.com/power3000) 贡献 Windows 适配与多引擎翻译增强），可直接下载 [GitHub Releases](https://github.com/joeseesun/sip/releases) 中的 `Sip-*-windows-x86_64.zip` 解压运行，也可按以下步骤本地源码构建：

1. **环境要求**：Visual Studio MSVC C++ 构建工具、CMake、Python 3、Rust、`LLVM 18`（设置 `LIBCLANG_PATH` 指向 LLVM 18 `bin` 目录以兼容 `bindgen 0.71.1`），以及 Native Shell（`nsh 0.9.0`：`irm https://nsh.dev/install.ps1 | iex`）。
2. **准备资源与构建**：
   ```powershell
   python scripts/pack-hackerbooks.py --sample
   $env:LIBCLANG_PATH = "C:\Users\$env:USERNAME\AppData\Local\llvm18\bin"
   nsh check
   nsh package --target windows
   ```
   产物位于 `.nsh\out\Sip\`（含 `Sip.exe`）与 `.nsh\out\Sip-<version>-windows-x86_64.zip`。
3. **Windows 适配与多引擎翻译**：
   - **窗口标题栏与更新保护**：Windows 下自动使用系统原生标题栏，避免右上角窗口控制按钮遮挡工具栏；并屏蔽 macOS `.nshpkg` 增量热更新覆盖。
   - **高速多引擎免费翻译**：支持 **智能切换 / 微软翻译 (Edge) / Google / Google2 / Yandex / DeepL 免费** 引擎，支持原生数组批量翻译、8 路并发与 5 分钟失败端点熔断冷却。
   - **文章与漫步双语顺序**：在「设置 › 阅读、双语与输出」提供「文章与漫步双语顺序」（`原文在上` / `中文在上`），并支持实时效果预览。

**源码版与安装包的区别**　音视频、转写与词典底层核心 `subcast-core`（含词典资源）已直接内嵌在 Sip 仓库（`ext/subcast-core/`）中，无需额外克隆 `../subcast`；准备脚本仅校验内嵌核心并生成 6 条 Hacker Books 示例书目。完整榜单的第三方封面和书评没有随源码分发。它与书架里的 6 本完整 EPUB 是两套独立数据。

<details>
<summary>代码地图和离线阅读引擎</summary>

| 入口 | 职责 |
| --- | --- |
| [App.tsx](App.tsx) · [src](src) | Native Shell 窗口、TSX 阅读界面、播放器和状态 |
| [ext/sip-native](ext/sip-native) | Rust 订阅与转写、SQLite、搜索、书籍服务和本机 MCP |
| [book-engine](book-engine) | WKWebView 离线阅读、Kindle 转换与 Joka 海报渲染 |
| [tests](tests) · [App.test.tsx](App.test.tsx) | 合成数据回归测试和客户端集成测试 |

普通构建直接使用仓库里的离线资源。需要重建时，参阅[开发指南](CONTRIBUTING.md)和[第三方声明](NOTICE.md)。

</details>

## 参与项目

[报告问题或提建议](https://github.com/joeseesun/sip/issues) · [贡献指南](CONTRIBUTING.md) · [安全反馈](SECURITY.md) · [行为准则](CODE_OF_CONDUCT.md) · [官网源码](https://github.com/joeseesun/sip-website)

Sip 自有代码使用 [AGPL-3.0-only](LICENSE)。第三方组件、字体、书籍和封面保留各自的许可，见 [NOTICE](NOTICE.md)。

---

## English

**Sip brings RSS, social feeds, Markdown folders, ebooks and podcasts into one native Mac app.** [Visit the website](https://sip.qiaomu.ai/) or download the DMG for [Apple Silicon](https://github.com/joeseesun/sip/releases/download/v0.3.8/Sip-macos-arm64.dmg) (macOS 14+) or [Intel](https://github.com/joeseesun/sip/releases/download/v0.3.8/Sip-macos-x86_64.dmg). Drag Sip to Applications. All six included books work offline without an AI key.

**Keep a few lines from a long read.** Turn an article or a podcast into illustrated cards. Review the quotes alongside the key points and export the cards you want to share.

**[Take the visual tour](#tour)**

- Import OPML, browse recommendations and ask questions beside the original text.
- Search bilingual transcripts and click a line to replay it. Save words with their context or send them to Anki.
- Drop an EPUB or PDF onto the bookshelf. Turn a highlight into a poster, search with `⌘K` or let Random Walk bring back a forgotten passage.

**Privacy and costs.** Reading history and notes are stored locally. Sip shares media data with the local SubCast installation by default. In this development branch, community uploads default to off. Existing settings still apply and community lookups remain enabled. Eligible transcripts, guides, deep reads and AI card decks may be uploaded to SubCast. Avoid those features for confidential material. Translation and AI providers may receive the selected text and context. Cloud transcription sends audio. Local CLI agents may still use paid cloud services. Local transcription requires a model download.

**Build from source.** Follow the [commands above](#从源码运行) with NSH 0.9.0, Rust 1.99.1, CMake, Python 3 and Xcode Command Line Tools. `subcast-core` and its offline dictionary are bundled directly inside the Sip repository (`ext/subcast-core/`), requiring no sibling checkout. The setup script verifies bundled assets and creates a six-entry sample catalog without third-party reviews or covers. Some tests use the network. See the [build notes](CONTRIBUTING.md), [security policy](SECURITY.md) and [third-party notices](NOTICE.md). Sip’s own code is licensed under [AGPL-3.0-only](LICENSE).

---

<p align="center">
  <strong>向阳乔木 · Joe</strong>　微信公众号「向阳乔木推荐看」<br>
  <a href="https://qiaomu.ai/">个人主页</a> · <a href="https://blog.qiaomu.ai/">博客</a> · <a href="https://tuijian.qiaomu.ai/">乔木推荐</a> · <a href="https://x.com/vista8">X @vista8</a> · <a href="https://github.com/joeseesun">GitHub @joeseesun</a>
</p>
