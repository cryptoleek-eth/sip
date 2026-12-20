# src/
> L2 | Parent: ../AGENTS.md

Member list
types.ts: 定义 `SidebarSortMode` 与 `sidebarExpandedFolders`、本机字体条目（`SystemFontEntry`）、可扩展社交平台连接器（`SocialPlatformSpec`）、Hacker News 双轨结构（`HnMeta`、`HnDiscussionBundle`、`HnTopicId`、`hnOrigin`/`hnSourceMode`）、视频与外链卡片（`SocialVideoMeta`、`SocialLinkCard`）、双语排印模式/顺序/样式（`BilingualDisplayMode`、`BilingualOrder`、`BilingualStyle`、`autoBilingual`）、跨模态学习统计与开关偏好、`PersonalFeed` 入库时间与内容活跃度字段。EpisodeDetail 引用 study 的章节、校准和离线音频路径。 单集详情携带上一版标识。定义 Sip 独立的转写偏好、节目倍速与朗读语速。 定义阅读、媒体、文件夹、书架、学习和设置的 IPC 数据结构。
api/client.ts: 封装 SipEngine 请求。提供 `reorderFolders`/`saveSubscriptionOrder` 侧栏分组与订阅手动排序接口、本机字体扫描（`listSystemFonts`）与自定义字体导入/移除接口（`importBookFont`、`deleteBookFont`）、动态搜索/预览/订阅（含即刻、Bluesky 连接测试与小红书单篇按需水合 `hydrateXhsArticle`）、批量恢复（`restorePersonalFeeds`）与批量标已读（`batchMarkSourcesRead`）、Hacker News 双轨接口（`fetchHnStories`/`fetchHnDiscussion`/`generateHnDiscussion`/`translateHnComments`）、全文抓取、段落批量双语对照翻译（`translateBilingualParagraphs`，附带文章标题与作者语境）、学习心跳与跨模态统计、本地订阅、选文翻译、查词、生词收藏、逐书同步和海报预览与保存。
utils/format.ts: 识别 X/微博/Bluesky/即刻/知乎/Reddit 与小宇宙/播客 RSS 链接。Human-friendly date/time, media duration, timestamp parsing, and URL helpers.
utils/discoverSearch.ts: 归一化并去重发现候选（乔木精选/RSS/博客/视听/Hacker Books/远程播客与社交博主），提供链接直达分类与已订阅判断，供 `CommandModal` 与发现流程复用。
socialMeta.ts: 统一可扩展平台注册表（`SOCIAL_PLATFORM_REGISTRY` 含图标字标与深浅自适应品牌色）与小红书 UI 开关（`SHOW_XHS_UI_ENTRY`）、跨平台识别（`isMacPlatform`/`isWindowsPlatform`）、WebView 登录错误过滤与代理诊断（`isBenignWebViewError`/`formatLoginLoadError`）、6 级列表缩略图提取（`extractSocialThumbnail` / `extractArticleThumbnail` 含正文 HTML 首图兜底）、多媒体角标提取（`extractArticleMediaFlags`）、`social_meta_json` 解析、代理地址重签/解包（`unwrapSocialProxyUrl`）、清理 `<img>` 占位（`stripHtmlImages`）与历史引用污染并去重短长动态/X书签正文。
utils/articleImages.ts: 纯 `TextViewDocument` AST 图片归一化与灯箱桥接工具（`prepareDocumentImages` / `openDocumentImageLightbox` / `openMarkdownImageLightbox`），解析相对/防盗链图片 URL、解包独立图片链接与微信/富文本被 `<span>`/`&nbsp;`/`\u200b` 包裹的配图、拆分图文混排及多图段落为独立响应式块级图片并移除易引发超宽裁切/拉伸的固定 `width`/`height`、过滤像素追踪/徽标，并采集整篇画廊顺序与图注。
utils/articlePrefetch.ts: 停留 800ms 后预取后两篇正文与首屏译文。切篇时取消调度。预取不改已读状态。
utils/globalClipper.ts: Jot 风格系统全局快捷键静默剪藏引擎（基于 `nsh/desktop` `GlobalShortcut`，默认 `⌥⇧S`，不抢前台焦点，按剪贴板类型自动分流网页全文剪藏、音视频待听入库与纯文本随手闪念）。
utils/bilingual.ts: translateArticleBatches 每次最多请求 48 段。切文后丢弃迟到结果并停止后续批次。导出 `bilingualToggleTick` 快捷键信号、`isPredominantlyForeignArticle` 全篇语种判定与标签感知的逐行/逐段非中文自然语言切分（严禁切破跨行 HTML 标签或混入 CSS/属性碎片），并提供降级双语 HTML 合成，供 `BilingualArticleBody`、`ArticleReader` 与 `SipShell` 共用。
utils/fonts.ts: 统一管理 5 套中文字体（含按需缓存）、英文字体搭配与字号偏移（`ENGLISH_FONT_OPTIONS`/`resolveEnglishFontFamily`/`resolveEnglishFontSize`/`resolveEffectiveBookEnglishFont`/`clampEnglishSizeOffset`）、本机已安装字体扫描缓存（`systemFonts`/`loadSystemFonts`）、导入字体原生注册（`registerCustomFontNative`/`syncCustomFontsToNative`）以及原生与 WKWebView 双端中英字体解析（`resolveFontFamily`/`resolveBookWebFont`/`resolveBookEnglishWebFont`）。
utils/tokens.ts: 导出五套四字界面主题 `SIP_THEMES`（默认「霜银琥珀」）、`applySipAppearance`（动态切换主题与浅色/深色/跟随系统）、响应式 `SIP_ACCENT` 与 `activeThemePalette`。Unified macOS layout geometry tokens (`TITLEBAR_SAFE_H: 36`, `TOP_BAR_H: 48`, `TRAFFIC_LIGHT_SAFE_LEFT: 84`, `COLLAPSED_RAIL_W: 80`, `TOOLBAR_BTN_H: 28`) and `NSVisualEffectView` vibrancy presets (`SIP_BACKDROP`).
utils/i18n.ts: 基于 NSH 原生 `nsh/i18n`（`locales/{zh-CN,en,zh-TW,ja}.json` 编译期类型安全词典）的多语言界面管理模块，提供 `SipUiLanguage`/`ResolvedUiLocale`、`SIP_UI_LANGUAGE_OPTIONS`（含原生自称 autonym）、macOS/Windows BCP 47 系统语种匹配（`matchBcp47ToSupported`/`resolveSystemUiLocale`）、响应式 `currentUiLanguage`/`resolvedUiLocale`、`applySipUiLanguage` 与类型安全 `t`。
utils/sidebarOrder.ts: 纯排序与侧栏拖拽命中计算模块，提供四维排序（`manual`/`unread`/`name`/`recent`）、分组与跨模态订阅成员桶排序、以及同组重排/跨组移入/移出分组的 `resolveSidebarDrop` 解析。
utils/textHighlights.ts: Pure TextViewDocument AST injector that paints saved user highlights directly inside article paragraphs with 4 palette colors and strips raw color tags for note cards.
utils/difficultWords.ts: 100% 离线难词与生词本回显 AST 注入器（`applyDifficultWordsToDocument`）及 8 级英文水平配置（`ENGLISH_LEVEL_OPTIONS`）与 `knownWordsTick` 刷新信号，始终在用户手动划线之后注入以避免覆盖。
utils/subtitleText.ts: 中文词边界（`Intl.Segmenter`）均衡折行与字幕标点清理（`tidyLine`、`splitCjk`、`pairBySentence`）。
utils/subtitlePieces.ts: 词级时间推进（`segmentProgress`）、字幕分片（`pieceAt`）、中文双行均衡折行（`wrapCjkLines`）、并发云转写空洞检测（`isLiveGap`）及直播/首映未开播识别（`isUpcomingOrLiveError`）。
utils/subtitleColors.ts: 视频双语字幕颜色色板、三套观影场景预设（经典白/学英语/影院黄）与对比度校验。
utils/shadowing.ts: 跟读模式词级比对（`compareShadowWords`）、通过阈值与智能停顿时长计算。
utils/labs.ts: 基于 NSH `Storage` 持久化的实验功能开关（`labsUnlocked`、`isLabEnabled`、`setLabEnabled`，含同步写入后端 KV 的 `bypassBlueskyFilter` 测试开关）。
utils/exportPdfHtml.ts: 无脚本、无左竖线的 A4 PDF 编辑级排版 HTML 构建器（覆盖文章、精读、导读、双语字幕与 AI 问答）。
utils/youtubePlayer.ts: YouTube 内嵌播放器 URL/HTML 生成器（`strict-origin-when-cross-origin` + `youtube-nocookie.com` 自动回退 + `YT.Player` 双向控制与进度消息解析）及原生流分步容灾与机器人校验识别工具，供 `MediaWorkspace` 复用。
utils/streamingMarkdown.ts: 流式 Markdown 实时自愈纯函数（自动闭合未完成代码块、行内代码、粗体/斜体/删除线、残缺链接/图片与块级公式），供 `AiArtifactMessage` 全端流式问答复用。
utils/scrollFollowIntent.ts: 程序滚动保护窗与垂直滚轮/拖拽意图判定工具，防止字幕跟随与流式问答抢占用户手动滚动。
utils/auxiliaryModelHealth.ts: 后台轻量 AI 任务健康监控与熔断冷却器（区分配置错误立即熔断与运行时滑窗 3 次提醒/5 次 60s 冷却/单次成功清零，并提供 `resolveLightestEffort` 轻量思考档降级）。
utils/videoSource.ts: 提取文章正文、节目字幕、书籍选文和当前章。超长文跨段采样。剔除来源链接的查询令牌。
utils/videoArtifacts.ts: 新建默认自由定制与自动匹配。按显示顺序提供材质、镜头与叙事风格。预设原文同时用作标识和可编辑提示。单次重绘不覆盖偏好。按次授权联网和配图。解析历史作品与发布素材。
utils/useChatVideoGen.ts: 按内容隔离后台视频与首镜预览。取消后忽略迟到响应。重试使用原任务配置。
utils/imageArtifacts.ts: AI 问答生图围栏代码块（`sip-image`）序列化/解析、5 档画幅比例（`1:1`/`3:4`/`4:3`/`16:9`/`9:16` 含平台语义与微缩框尺寸）、自然语言比例与风格自动识别（`extractImageRatioFromText`/`extractImageStyleFromText`）、视觉风格预设及跨三端持久化偏好。
utils/useChatImageGen.ts: 文章、音视频与电子书三端共用的后台非阻塞 AI 生图调度 Hook（按 `targetKey` 隔离任务、同步 Activity Center、自动应用自然语言识别出的比例/风格、失败内联重试且不锁对话输入）。
utils/updater.ts: 统一更新决策、Beta 频道解析（`defaultBetaChannel`/`resolveUpdateChannel`）、传输速度/ETA 平滑测速器、版本跳过键、相对检查时间与分类错误诊断工具（原生内核更新优先于 TSX 增量热更、不吞网络/签名异常、实时字节/速率/ETA 进度、AbortError 识别与 GitHub Releases 兜底链接）。
utils/appMenu.ts: macOS 原生顶部菜单栏（`Menu.setApplicationMenu`），响应式联动 `updaterState()` 与界面语言提供「检查更新… / 下载进度 / 立即重启更新」，同时完整保留系统标准编辑与窗口角色快捷键。
utils/whatsNew.ts: 收录 0.4.2 的长文双语、B 站翻译、搜索、视频与窗口更新。保留 0.4.1 的扩展版本要求。内置更新日志（`CHANGELOG_ITEMS`）与更新完成后右下角浮窗决策纯函数（首次安装静默基线、`version#build` 双轨判定、OTA Release Notes 缓存优先与内置日志兜底、无说明降级 Toast）。
store/walk.ts: 随机漫步抽取四类内容。书摘先选书再选句。保留会话历史与双向游标。
store/appStore.ts: Reactive Solid-signal state store coordinating Readwise triage, filter-aware keyboard navigation with automatic next-page prefetch, paginated RSS/Social/Bookmarks streams (`loadOlderArticles`), live sidebar unread badge synchronization (`adjustSourceUnread`), universal channel/lifecycle reading heartbeats (`handleAppLifecycleChange`), batch subscription cleanup (`restorePersonalFeedsBatch`/`batchMuteSocialFeeds`/`batchMarkSourcesRead`), SubCast Media (deep-read/guide/chat), auto-draining bilingual title translation queue, `patchArticleContentHtml` cache sync, actionable AI setup toasts, Highlights (incl. `openHighlightFromCommand` deep-quote jump), Posters, Vocab, and Settings (with 4-pillar `resolveSettingsRoute` / `navigateSettings` deep-link & sub-tab routing).
store/bookStore.ts: 增加 `trackBookProgressSave` 退出/切书进度落盘串行门禁、WebDAV 状态、手动/防抖自动同步、按需下载与释放缓存。importLocalBookFolder 供书架和设置批量导入本地文件并按书名匹配划线。Dedicated ebook domain store managing local Bookshelf items, 12 reading themes, BookReader state, Picker & Finder drag-and-drop (`importDroppedBookUris`) & custom-font importers, `sip://book/` deep-link navigation, Calibre/Kindle modals, and 20 custom AI prompts.
components/: 原生界面、空状态与动效。文件职责见 [组件地图](components/AGENTS.md)。

store/walkTranslation.ts: 提供查词原文。切换原文、译文或对照。按需补齐标题和摘要。

store/firstTouch.ts: 初见细品零配置体验状态与动作（全新用户离线零网络内置张小珺《商业访谈录》完整精读/导读/章节时间锚点/示范问答，一键直达精读、Lex Fridman 双语字幕与 48 款金句海报工坊，并持久化体验进度与目标伴读 Tab 切换信号）。
store/xBookmarks.ts: X 书签响应式状态、文件夹/忽略列表、双选删除目标与本机同步心跳监听。
store/briefingAudio.ts: 全局常驻「今日早报」播客化口播稿编排与跨页续播状态（去机械报数、绑定每段原文 `articleId`、支持离页不中断播报与声文同步定位）。
store/updater.ts: 全局单例自动更新状态机（后台不中断下载、每 6 小时静默检查、`installOnQuit` 退出自动安装、速度/ETA、跳过此版本与单并发防重入）。

[PROTOCOL]: Update this header on change, then check AGENTS.md
