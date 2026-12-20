# components/
> L2 | Parent: ../AGENTS.md

Icons.tsx: 提供静音、上下排序、侧栏排序（`ArrowUpDown`/`ChevronsDownUp`/`GripVertical`）与导图/图解（`GitBranch`/`Code2`/`Minus`）图标。 Lucide vector icon wrappers plus official SipLogo (orange ribbon S PNG, zero sparkles icons).
AiArtifactCard.tsx: AI 对话内联交互卡片（`mindmap`/`svg`/`html`）与 `AiArtifactMessage` 统一渲染器，内置 `repairStreamingMarkdown` 流式不闪源码、窄栏可折叠树状预览+播客时间戳跳转、一键放大。
AiArtifactModal.tsx: 全局全屏 WKWebView AI Artifact 交互画布（离线 MindMap 缩放/拖拽/折叠/展开且默认收起末级、SVG 缩放、HTML 沙盒交互、跟随全局正文字体与主题自适应、高清 PNG/复制图片/独立 HTML 及 `~/OpenArtifacts` 导出）。
SipArt.tsx: 提供品牌标志、播放指示、进度转圈和加载骨架。空状态独立绘制。
PixelFriends.ts: 按场景保存 18 个图集区域。两组闭眼帧另存眼部坐标。
SipPixelFriend.tsx: NSH Canvas 按原比例显示图集局部。评分成功后可触发一次眨眼。
SipEmptyState.tsx: 组合像素书友、业务标题、说明、标准化直达补齐主次动作（`primaryAction`/`secondaryAction`）和自定义操作。窄栏图案宽 64 pt。
ActivityCenterDialog.tsx: 统一后台任务与待处理中心弹窗（`⌘⇧A`），分「当前进行中与待处理」（常驻完整显示）与「近期完成」（SQLite 持久保存，默认展示最近 3 条并支持展开查看全部历史与相对时间），支持停止运行中任务、清理、重试、打开产出目录与扫描找回本地历史产出，已完成产出物主按钮直达 Finder 产出文件夹。
AiMemoryDialog.tsx: 透明可编辑的 AI 阅读记忆（`MEMORY.md`）弹窗编辑器，支持模板填充、复制与持久化保存。
FeatureTipBanner.tsx: 克制、可永久关闭的语境式轻提示横幅，替代阻断式新手弹窗。
SipAiCraftStage.tsx: Shared 60fps AI crafting theater (bespoke Canvas animations, 4-step live pipeline checklist, queue-state banner, task cancellation, asymptotic progress bar, and clickable rotating reading aphorisms) for Cards, Deep Read, and Guide processing.
SipButton.tsx: Shared 5-state interactive button primitive enforcing pointer cursor, hover/active press feedback, 60fps SipSpinner loading lock with 4s slow-network tabular-nums elapsed cue and 45s safety-timeout unlock, danger variant, inline confirmation state, and optional custom SipTooltip with zero layout jitter.
SipTooltip.tsx: Custom Sip-styled floating tooltip primitive powered by nsh/base `<Tooltip>` with optional monospaced keyboard shortcut keycap, reactive label/disabled getters, and zero hover jitter.
SipDialog.tsx: 统一弹窗容器。导出 SipDialog、SipDialogCloseButton、SipDialogFooter、SipDialogSize、openSipDialogCount 与 dismissTopSipDialog；内置遮罩点击关闭、Esc 分层退出、进行态关闭锁定、顶部图标关闭和底栏左辅右主动作层级。
Splitter.tsx: Reusable PanResponder-driven vertical column splitter supporting reactive max bounds, col-resize cursor, and double-click width reset.
Sidebar.tsx: 左栏导航壳，包含每日阅读与发现入口、3 项聚合书房（电子书架/收藏/知识本）、带自定义 `SipTooltip` 的折叠态图标栏、底栏设置/明暗切换，并将「订阅」区委托给 `SidebarSubscriptions`。
SidebarSubscriptions.tsx: 侧栏「订阅」核心区块，极简 2 按钮顶栏（`+` 添加订阅 / `···` 排序与管理）、跨形态「全部订阅」总流入口、任意订阅源/乔木精选分类栏目/HN 的星标置顶一级区、可选自定义分组（默认折叠、跨模态拖拽重排/移入）、「乔木精选」折叠合集与未分组多模态订阅源统一平铺列表，严格零左竖线与零悬停抖动。
KnowledgeHub.tsx: 「知识本」统一工作台壳，顶部单行分段 Tab 栏切换金句（`HighlightsView`）、生词本（`VocabView`）与学习统计（`StatsView`），仅开启单项时自动隐藏 Tab 栏。
StreamList.tsx: 非当前单集支持加入或移出待播队列。 文章/动态/收藏/X书签与音视频列表均采用原生虚拟 `<List>` 按视口渲染，滚到底部无感加载下一页（`loadOlderArticles` / `loadOlderEpisodes`）。 菜单由 Popup 绘制，顶栏与 HN 图标按钮统一接入自定义 `SipTooltip`。在「收藏」模式下顶部提供「站内收藏 | X 书签」分段 Tab 切换（关闭 X 书签开关时自动隐藏）。仅在聚合「全部动态」呈现轻量化发现博主 `+` 按钮；动态模式下按已订阅平台动态呈现带未读数筛选芯片、支持「仅原创」过滤、HN 频道内嵌热度/评论排序、`SocialAvatar`/`PlatformIcon` 头像与矢量品牌角标、去重短博摘要、论坛/视觉/短博体裁自适应与 6 级缩略图兜底。文章与节目列表、筛选和搜索。本地文件夹可筛选有划线的文章。
ArticleReader.tsx: 等信息流加载完再显示选文提示。顶栏与伴读栏图标按钮统一接入自定义 `SipTooltip`；动态头卡自动隐藏 `uid:...`/UUID 等内部技术 ID 并去除重复平台小徽标。显示 RSS、本地 Markdown 与全平台社交动态（Hacker News 条目路由至 `HnReaderPane` 原文×速读×评论双核阅读，其余平台保持短博 / 论坛标题优先 / 小红书视觉图集置顶三体裁自适应、`SocialAvatar` 头卡、微博截断长文与引用按需「展开完整微博」/「展开完整引用」及登录重拉闭环、非中文按行 AI 语境自动双语对照与 `双语 | 中文 | 原文` + 强制重译/`T` 快捷键 + 失败/空返回行内重试与 AI 设置恢复横幅、`BilingualArticleBody` 4 套排印样式、`SocialVideoPlayer` 内嵌视频、多图灯箱、外链卡+`抓全文阅读`、无左竖线完整包边自动折叠引用卡及完整 Aa/TTS/划线/AI 能力）。右键菜单和浮条共享工具设置。选文记录原文链接、版本与位置。漫步返回按钮内嵌顶栏，右侧伴读栏最小宽 310pt 并保护右内边距。
HnReaderPane.tsx: Hacker News 精简双核精读组件（顶栏零冗余灰框，标题直跳 HN 原讨论、标题下紧凑展示 Lucide 点赞与评论计数），默认自动抓取「原文正文」（保留双语/Aa/划线/查词），平级切换「讨论速读」（导语/要点/分歧/可定位评论观点/本机 AI 总结）与「评论区」（进入双语/中文模式自动批量翻译评论、最佳/全部筛选、收金句与做海报）。
SelectionTools.tsx: SelectionBar 渲染常用工具（含英文长句自动浮现的「析句」）、更多菜单、颜色和笔记。SelectionSettings 编辑位置。SelectionTranslation 使用 SipDialog 呈现分段引擎/语种切换（默认引擎自动跟随「双语对照与划词翻译」场景配置）、所在段落语境消歧、译文复制与收藏。
SentenceAnalysisDialog.tsx: 全局挂载于 SipShell 的长难句语法剖析弹窗，提供「只看主干」与「意群断句 /」即时切换、核心主干与结构抓手卡、倒装/省略/插入等阅读难点与语序还原、意群结构拆解及一键收进金句笔记。
WordCard.tsx: 使用 SipDialog。限定候选词范围。保留完整原句。词典发音与原声共用一个播放器槽。原声支持循环。PronounceButton 支持词光英美/例句真人音频、macOS TTS 兜底与加载态反馈，切换时停止。fetchWordAtlasCached 提供会话级词光缓存。LookupSentence 把例句中的英文词映射到原文位置，支持自定义字号、行高、字重、颜色、对齐、阴影与选区开关，供字幕、视频叠加字幕与随机漫步共用。接收选词与出处，查询 SubCast 词典并异步水合词光插画、搭配、例句与辨析提示，支持一键「已认识」（不再标为难词）与按需「AI 语境记忆技巧（词根/辨析/CEFR）」。确认后保存到同一生词本。书籍可直接发送到 Anki。
BookshelfView.tsx: 顶栏以书源标签区分双书架、本地导入与拖放。书架内的发现页保留原书架，支持返回和 Esc。
LocalShelfPanel.tsx: 本地续读与筛选。空状态通过宿主打开书架内的发现页。在虚拟网格和列表间切换。
ShelfGrid.tsx: NSH List 按列复用书格。ShelfCover 解析封面和缺图版式。
shelfLayout.ts: 从可用宽度计算列数、书格高度和分栏边界。
ShelfNotes.tsx: 按选中书籍读取个人划线与章节热门榜。保存宽度和书摘排版。
ShelfQuote.tsx: 漫步页按独立版式显示出处和划线人数。区分原文和想法。提供原文复制、带出处复制、海报与收藏。
WeReadDetails.tsx: 点击封面后获取简介、出版资料和全书热门划线数。个人划线数来自书架快照。优先用阅读器链接打开书籍。
Popup.tsx: 允许指定对齐边缘并维护 openPopupCount / closeTopPopup 栈状态供全局快捷键与 Esc 分层收起复用。通过原生锚点把菜单放在滚动区域外。拦截底层点击。点空白或按 Esc 收起。
ReadingType.tsx: 使用 Popup 与 FontChipStrip/EnglishFontChipStrip/EnglishSizeOffsetControl。书摘和文章共用的 Aa 面板（含明暗与五套界面主题快捷切换、内置/本机中英字体搭配与英文字号偏移、双语排印顺序与 4 套译文样式预设）。由调用方传入各自的排版偏好。
FontPicker.tsx: 导出共用中文字体芯片条（`FontChipStrip`）、英文字体折叠/展开芯片条（`EnglishFontChipStrip`）、英文字号偏移步进器（`EnglishSizeOffsetControl`）与全局本机字体选择弹窗（`SystemFontModal`，支持中英文检索与样文预览、用户已装/中文/全部筛选、常用置顶与字体文件导入/移除）。
WeReadShelfPanel.tsx: 微信读书筛选、同步与逐书菜单。封面打开详情，书名打开书摘。
BookReaderWorkspace.tsx: 仅在前台激活态累计阅读秒数，切书、失活与退出时强制落盘未满防抖周期的页码/CFI 与末尾秒数后再调度 WebDAV 同步。支持双击英文单词与点击书页生词细虚线原地弹出 `BookSelectionPopover`（离线词典秒查、一键收生词、原地翻译与一键存为双语划线）、选区单键快捷键（`T/D/S/H/A/N`）、PDF 跨行连字符断词清洗及 EPUB/TXT 整章内联双语对照（顶栏 `双语` 开关与 `T` 快捷键）。在画布就绪后加载目标位置。将书页选区换算成窗口坐标。向共用浮条提供章节、定位和朗读。
BookSelectionPopover.tsx: 电子书阅读器锚定式原地轻量浮卡（查词 / 翻译双模式切换，零全屏弹窗打断阅读心流，支持离线词典秒查、一键收藏单词、深度词卡展开；翻译模式下选英文单词/短词组自动切换为「收藏生词」，长句/段落则「存为双语划线」）。
BookReadAlongBar.tsx: Modular Read-Along synchronization bar supporting native EPUB3 Media Overlays (SMIL word/sentence highlight, prev/next, speed) and local audiobook attachment with SRT/VTT/LRC cue preview and proportional page sync.
BookMetaScraperModal.tsx: 使用统一 SipDialog。Multi-source metadata enrichment modal querying Douban, Google Books, and Open Library concurrently to apply high-res covers, author, publisher, ISBN, description, and tags.
BookReaderInspector.tsx: Resizable 4-tab book reading companion (AI 伴读 with full Markdown TextView rendering + live streaming caret + 20 custom quick prompts + `/` slash menu + per-book chats/drafts & save-as-note | 目录·书签·全书搜索 | 本书笔记 with Markdown TextView + Obsidian MD 导出 | 读书知识卡片).
WalkView.tsx: 收藏词、例句以及文章/播客的英文标题与摘要均支持英文单词直点查词与加生词本，全部中英文段落支持划词弹出 SelectionBar（翻译/查词/析句/收金句/复制）。查词保留自测状态。单条漫步、分类、双向历史游标与原文查词；底栏区分「下一条」与「换一条」并提示 `← → / J K / 空格 切换`。WalkTab 统一选项尺寸。WalkReturn 内嵌阅读器顶栏。英文标题和摘要支持原文、中文和对照。
ForYouView.tsx: 「今日细品」主视图，默认展示每日 3+10 简报（DailyBriefingPanel），顶栏支持一键切换回「更多推荐」跨模态推荐流（RSS/播客/视频/电子书），并提供「阅读记忆」与「重新编排 / 换一批」控制。
DailyBriefingPanel.tsx: 「今日细品」精致杂志风每日简报面板：左对齐双线报头（含往期合订本 `<` / `>` 翻期、一键「听早报」`sipTts` 连贯语音播报、2px 实时暖橙进度丝线与 3 颗精读圆点）、1+2 非对称精致圆角卡片头版（全出血 244px 封面 / 无图排印封面块、整卡点击直达细品、去框化幽灵操作）、委托 `BriefingQuickSection` 渲染双栏杂志短波卡片，以及底部「03 旧知新读」个人书架/划线回温卡片。
BriefingQuickSection.tsx: 每日简报 Section 02「速览摘要」独立模块：罗马数字分节头、精致圆角 2 列杂志短波卡片（整卡可点 + 100×72 配图）与极简目录微图模式一键切换。
hackerBooks.ts: 共享离线书目请求和首屏排序。搜索、主题和清单按窗口筛选。
DiscoverBooksPanel.tsx: 本地封面由 bookServer 提供。书目下展开详情，支持 `pendingDiscoverBookQuery` 外部带词直达 Hacker Books 检索。 Three-source book discovery panel shared by BookshelfView and DiscoverView uniting Hacker Books (rankings, local recommendations, want/read lists, HN reviews), Project Gutenberg OPDS search/download + external catalogs, and opt-in Qiaomu Ebook Library (ebook-mcp.qiaomu.ai).
CalibreKindleModals.tsx: 导入和推送统一使用 SipDialog。Global desktop power-tool modals for native Rust Calibre `metadata.db` import and Kindle/KOReader wireless delivery + bidirectional progress & annotation sync (SSH `.sdr`, USB, and `My Clippings.txt`).
SettingsBooksPanel.tsx: Standalone Settings › 书库与同步 panel with segmented sub-tabs (本地书库与云同步 / 微信读书), WebDAV cloud sync, WatchFolders auto-ingestion, copy/link storage mode, custom library folder, starter books restore, custom fonts, Calibre, and Kindle/KOReader sync.
TranscriptionControls.tsx: 首次和重新识别共用引擎与语言选择。按任务阶段提供暂停、继续和停止。
MediaTranscriptBody.tsx: 整句与选段共用浮条。保存校准前后的时间。原生列表按可见区加载。字幕高亮保持固定行高/边距/边框几何尺寸零抖动，播放跟随去重并平滑滚动。字幕时间码跳转，正文点词或选段。手动翻阅暂停跟随。 有快照时允许交换两版字幕。接入首次识别与重新识别。已有字幕保留到任务成功。每期可单独选择已安装的本机模型或已配置的服务。 显示选段。改用整句时恢复原译文。保留时间。挂载 `ShadowingBar`（云端+本机跟读打分/定时停顿）、直播/首映未开播专用提示卡（`isUpcomingOrLiveError`）及顶栏一键复制字幕。
ShadowingBar.tsx: 行内跟读教练条，自动探测本地或云端（DeepSeek/豆包/OpenAI）ASR，提供 120ms 实时声纹音量条、停顿自动识别逐词亮绿评分与智能/定时停顿倒计时。
SubtitleStyleEditor.tsx: 播放器浮层与设置页共用的双语视频字幕实时预览舞台，提供 3 套观影场景预设、中/原文 6 色独立配色、黑底胶囊/描边无底切换、语序与字号调节。
MediaCompanionPanel.tsx: 选文标明精读、导读或问答。精读、导读和回答中的时间先查字幕，再换算到播放时间（支持 `T` 快捷键显隐正文时间戳）。 精读生成完成后可进入 DeepReader。 SubCast-style .ep-right companion panel with 5 clean underline tabs (字幕 / 精读 / 卡片 / 导读 / 问答), per-tab context-aware Aa typography popover, 2px top reading progress bars, native A4 PDF export buttons (精读/导读/问答), inline proximity stage progress bars, clickable AI ConnectCard, and magazine-grade Chinese typography.
MediaCardDeckPanel.tsx: Unified full-width Joka-style multi-ratio (`3:4`/`4:5`/`1:1`/`16:9`/`9:16`) multi-slide workspace for both Media Episodes and RSS Articles honoring `cardsProvider`/`defaultProvider` scenario routing, configurable footer brand (`auto`/`custom`/`hidden`), W3C CLReq CJK-Latin typography, clean model-free header, live CLI queue/progress & cancellation, anti-fallback session LRU memory cache, keyboard ←/→ paging, full-screen Lightbox dialog, 4 bundled CJK fonts, and batch PNG export with Finder reveal.
MediaWorkspace.tsx: 优先播放已下载音频；等待 `episodeLoading()` 结束后再按规范 ID 自动拉取共享或官方字幕，避免乐观 stub 竞态。将进度交给 listeningSession。按校准时间定位。字幕变化时构建当前句索引。原生画面单击播放，双击全屏。切换原声和精读时停止另一方。默认优先使用基于 `BookAssetServer` `localhost /yt-embed` 的无边框 `YT.Player` 官方播放器（含 6 秒预热、20 秒起播/缓冲看门狗与 `yt-shield` 点击/双击/快捷键桥接），受限或代理场景自动无缝切换原生视频流三级容灾（`native-hls` → `proxy-hls` → `mp4`，含 14 秒起播超时、2 秒轮询播中卡顿自愈与过期前 15 分钟续期）。视频画面内叠加双语字幕（`InVideoSubtitleOverlay`）仿 SubCast 支持英文单词直点查词与加生词本、打开词卡时自动冻结当前字幕句并暂停播放、关闭后 300ms 防抖续播，外层 `box-none` 保持画面空白处单击播放/双击全屏。SubCast-authentic video/podcast stage with 3-state play/loading/pause SipSpinner machine, zero-jitter fixed-height audio card, bilingual titles, clickable in-video overlaid bilingual subtitles, zero-reload native fullscreen cinema mode, draggable Splitter, and MediaCompanionPanel.
HighlightsView.tsx: 支持从 Cmd+K 精准定位任意深层金句并置顶高亮（`pendingHighlightFocus`）；按当前字幕校准回到节目，书摘按保存位置返回原书。单行整合工具栏+导出 Popup+40 条分页展开，统一语义色卡。Unified Knowledge Studio notebook for RSS, Obsidian, WeRead, Book, and SubCast media highlights with Markdown export, and Poster Studio.
JokaCanvas.tsx: 按需启动本机海报页面。按请求编号接收 PNG 并透传离线字体回退霞鹜文楷标识（`fallbackFont`）。失败允许重试。
JokaThemes.ts: 构建脚本生成的 48 款模板目录和实际样张。
PosterModal.tsx: 四组样张共用 JokaCanvas，断网未缓存可选字体时就近提示已暂用霞鹜文楷出图。可选字体、比例和标志。复制图片与保存分开。自动保存默认关闭。
VocabView.tsx: 三段式生词学习工作台（闪卡复习 / 拼写练习 / 全部生词图鉴列表）；批量水合词光右侧缩略插画与英美发音、状态筛选胶囊、点击任意生词行弹出 VocabDetailDialog 学习卡、Anki/CSV 导出 Popup；最后一张评分成功后通知书友眨眼。
VocabDetailDialog.tsx: 沉浸式单词详情学习卡（SipDialog 540px），展示 124px 高清词光插画、掌握度徽标、英美真人发音、中英文双语释义、常用搭配、词族、辨析提示、收藏原句与词光双轨例句朗读，支持上一词/下一词连翻与一键跳转拼写练习。
VocabSpellingStage.tsx: 吸收 SubCast 拼写节奏并融合词光多模态的拼写练习台，提供插画与中文提示、语境挖空句、逐字母实时反馈格、提示字母/看答案、词光按键与连胜音效开关、以及按拼写表现自动推荐的 FSRS 四档评分闭环。
commandCatalog.ts: 从 CommandModal 拆出的静态命令（含订阅整理台）、外观主题及已订阅频道快速跳转目录构建器（`buildCommandCatalog`）。
CommandSearchCards.tsx: 从 `CommandSearchCanvas` 拆出的纯卡片网格渲染器（链接直达、站内知识命中、播客/视频、社交博主含精选/认证/搬运微标、乔木精选、RSS 与 Hacker Books），支持零布局抖动的 `selectedKey` 键盘选中高亮环。
CommandSearchCanvas.tsx: 形态 2 宽屏 Cmd+K 的探索发现式搜索画布，提供吸顶范围胶囊（全部 / 博主账号 / 播客与视频 / 站内已有 / RSS 与精选 / 图书）、博主二级平台筛选（X / 微博 / 即刻 / Bluesky）、人物意图优先排序、两级渐进展开（总览 `4–6 → 10`，单分类 `10 → 20 → 搜索更多结果`）与扁平有序键盘导航投影（`CommandNavItem`）。
CommandModal.tsx: 形态 2 宽屏 Spotlight 搜索浮层与命令面板（空输入/> 为紧凑命令面板；输入关键词自动展开为 920×680 探索发现式搜索画布，采用四路独立流式返回与按需深搜追加结果，支持 `↑`/`↓`/`Enter` 全键盘流式锚定选择并直达深层金句定位，未按方向键回车原地搜索不误跳，点击预览在浮层内切入 `PreviewDrawer` 并支持返回搜索结果，订阅原地生效不关窗）。
PreviewDrawer.tsx: Full-height editorial preview canvas for SubCast Media shows (with playable episodes and auto-bilingual titles before subscribing), Social feeds (incl. Readwise X accounts, Mastodon/Substack/GitHub/HN/V2EX/Reddit, with RSSHub & open-in-browser error recovery), Qiaomu curated columns (with subscribe/unsubscribe toggle and open stream), and RSS/Blog/WeChat feeds; supports embedded mode inside `CommandModal`.
DiscoverView.tsx: 从指南直达博客、音视频或图书。书店式探索发现工作台，点击分类与精选源在探索发现页内钻取、预览并一键订阅，按来源展示上下文返回标签（如 `返回 Readwise 热藏榜`）且从单篇阅读返回时还原原标签页与 Readwise 筛选/分页状态；集成 Readwise X 高被引长推/单推热藏榜、首排置顶 `Hacker News` 入口（含免订阅直达 HN 速读）、X / 微博 / 即刻 / 知乎登录引导横幅、微博/即刻/知乎关注批量导入入口、音视频与独立博客发现。
AdaptiveMediaGrid.tsx: 自适应自然比例图片画廊组件（`onLayout` 测量容器宽并赋予显式像素高度避免 NSH flex 塌陷，自动代理兜底、按 `onLoad` 真实宽高比动态适配单图完整展示、长图标签、2/3/4/9 宫格排版与轻量比例缓存），供 `ArticleReader` 与 `SocialStreamView` 共用。
BrandIcon.tsx: 集中化 AI 厂商/本机 Agent/模型家族彩色品牌图标组件（31 枚 3x 透明 PNG 源自 yetone/magpie MIT & @lobehub/icons MIT，支持按模型 ID 自动推断厂商图标 `inferBrandId`）、Magpie 同款 4 格递增推理强度柱状图 `EffortBars` 及通用推理档解析 `resolveProviderEfforts`（保障 Codex CLI 等原生支持推理档的模型始终可配置）。
KubaiIcon.tsx: 基于 `kubai087/kubai-icons`（MIT）Duotone 数据的 NSH 原生 60fps Canvas 动态双色图标组件（联动 5 套四字主题强调色与明暗模式，hover/选中触发语义微动效且零布局抖动），用于侧栏核心主导航。
MagpieModelPicker.tsx: 吸收 yetone/magpie 设计的通用双栏模型选择器（顶部搜索与自定义模型 ID 直选、左侧 40px 全部/收藏/厂商图标纵栏 Rail、右侧按厂商分组列表、FREE 徽章与收藏星标持久化）及同行紧凑推理档下拉胶囊 `MagpieEffortPicker`（支持 `above` / `compact`）。
QuickPromptsPopover.tsx: 对话输入框闪电图标（`Zap`）快捷指令弹层，支持分类筛选、关键词搜索、一键发送/填入编辑、弹层内快速新建及跳转设置页完整管理。
SettingsQuickPrompts.tsx: 后台设置 › AI 模型与路由「快捷指令」子标签完整 CRUD 管理页（12 条精选内置高价值阅读/思辨/转化/生图 Prompt、搜索、分类筛选、新增、编辑、排序、内联二次确认删除与一键恢复默认）。
ChatModelPicker.tsx: 基于 `MagpieModelPickerPanel` 与 `BrandIcon` 的对话模型/本机 Agent 双栏切换器（带彩色品牌图标胶囊、左侧图标纵栏、收藏与实时搜索），嵌入文章、音视频与电子书问答框。
AiChatEmptyIntro.tsx: 问答空状态显示章鱼和提示词列表。流式光标只用于回答。
AiChatPrimitives.tsx: 跨模态问答共享组件（内置步骤状态分类 `classifyRhythmStep` 与折叠步骤的 `AiThinkingPill`、多轮对话顶部快速跳转轨 `AiQuestionNavRail`、来源引用折叠胶囊 `AiSourceStack`、统一回答动作条 `AiAnswerActionBar` 含带比例下拉选择的一键画图解与复制反馈、问答输入框 `AiUnifiedComposer` 含行首 `/` 实时模糊斜杠指令面板〔创作模式+快捷指令、`↑↓/Enter/Tab/Esc` 全键盘闭环〕、自然语言生图实时意图感知条/5 档微缩线框比例选择与风格预设、问答/画图模式与比例切换条 `AiComposerModeBar`、追问建议芯片 `AiFollowUpChips`、`/画图` 指令解析及自然语言生图/图文并茂意图识别 `detectImageIntent`）。
AiImageArtifactCard.tsx: AI 问答内联生图结果卡片（支持点击放大灯箱预览、卡片底部 5 档微缩线框一键换比例重画、Finder 定位、路径复制与延续构图比例一键转讲解视频），以及后台非阻塞生图进度条 `ImageGenProgressBar` 与失败重试卡 `ImageGenErrorCard`。
SettingsImageGenCard.tsx: 对话生图与视觉图解引擎配置卡片（带彩色品牌图标，支持火山方舟 Seedream、自定义 OpenAI 兼容/即梦 API、本机 Codex CLI、Google Gemini、OpenAI、硅基流动，支持拉取远端生图模型与默认比例配置），挂载于 `SettingsAiPanel` 与 `SettingsAiScenarios`。
SettingsVideoGenCard.tsx: AI 讲解视频生成（纯客户端 MP4）全局后台设置卡片（支持模型路由、画幅比例 `9:16`/`3:4`/`16:9`/`1:1`、时长档位、720p/1080p 与 24/30fps、TTS 配音与双语字幕开关、创意防重复策略），挂载于 `SettingsAiPanel` 与 `SettingsAiScenarios`。
AiVideoArtifactCard.tsx: AI 问答内联视频卡片与全屏 Lightbox 播放器组件（封面点击原地播放、Lightbox 大窗沉浸播放、一键导出 MP4 到下载、在 Finder 显示便于转发小红书/微信、换个创意重做）。
VideoGenPopover.tsx: 问答输入框上方轻量视频配置浮层（临时覆写画幅/时长/配音/双语字幕/创意想法）及实时渲染进度条 `VideoGenProgressBar`。
ProviderModelCatalog.tsx: Inline saved-model chip manager (collapses >8 saved chips with inline filter), Gemini model ID normalization (`normalizeModelId`), and remote model catalog fetcher (OpenRouter / OpenAI-compatible / Anthropic / Ollama) with real-time search, vendor/free quick filters, one-click pin/remove, and instant selection.
SettingsPrimitives.tsx: Shared zero-jitter SettingsSegmentedTabs, SettingsSwitchRow, SettingsSecretField (masked saved-key state + replace toggle), and splitModelId namespace/short-name formatter for Settings panels.
AgentModelSelector.tsx: 基于 `MagpieModelPickerPanel` 与 `MagpieEffortPicker` 的本机 CLI Agent 紧凑双胶囊模型与推理档选择器（带品牌图标、左侧厂商纵栏、收藏、搜索与自定义模型 ID 直选）。
SettingsAiAgents.tsx: Local CLI Agent discovery with brand icons, concurrency cap (1..6), live pool status & connection reset, deduplicated model + native `modelEfforts` fetching, and Magpie-style AgentModelSelector integration inside SettingsAiPanel.
SettingsAiScenarios.tsx: Per-scenario Provider, Model & conditional native reasoning-effort routing card covering all 9 AI workflows (including configurable List Title Translation defaulting to free Google Translate) plus `SettingsImageGenCard` and `SettingsVideoGenCard`.
SettingsAiPanel.tsx: Standalone Settings › AI 模型与路由 panel with compact default dialogue + image-gen overview bar (with brand icons), 1-click DeepSeek shortcut, clean account-only OAuth login UX for ChatGPT (SIWC) plus TokenDance / OpenRouter, Magpie-style effort pill, embedded `SettingsImageGenCard`, and 3 segmented sub-tabs (模型与 Agent / 按场景分配 / 自动生成).
SettingsAppearancePanel.tsx: Standalone Settings › 外观与界面 panel managing 5 four-character themes, Light/Dark/System mode, 书房与侧栏栏目开关（收藏内 X 书签 Tab、知识本金句/生词本/学习统计 Tab 与动态开关）, and stream list density/thumbnail/summary options.
SettingsReadingPanel.tsx: Standalone Settings › 阅读、双语与输出 panel unifying typography (with `FontChipStrip` / `EnglishFontChipStrip` / `EnglishSizeOffsetControl` local/custom font pairing) & media layout, bilingual display & selection translation defaults (moved from Books), selection toolbar settings, and poster/card export settings (default card aspect ratio `3:4`/`4:5`/`1:1`/`16:9`/`9:16`, footer brand `auto`/`custom`/`hidden`, and export directories).
SettingsVoicePanel.tsx: Standalone Settings › 语音与朗读 panel with segmented sub-tabs for ASR (mutually exclusive local/cloud mode tabs + saved-key masking) and TTS (hydrated engine/voice/rate read-aloud settings with click-to-preview voice chips, sequence-token cancellation, and auto-save on ready engines).
SettingsSocialPanel.tsx: Standalone Settings › 社交平台 workspace ([X] [微博] [即刻] [知乎] [更多平台], with feature-flagged [小红书] via `SHOW_XHS_UI_ENTRY`) uniting account connection, inline per-platform subscriptions, X Bookmarks, and collapsed advanced options.
SocialXTab.tsx: Unified [X] tab in SettingsSocialPanel combining X account login, inline X creator subscriptions, X Bookmarks sync & rules, and progressively disclosed Official X API v2 (default-preferred with toggle) + legacy compat options.
SocialPlatformTab.tsx: Unified per-platform tab in SettingsSocialPanel for Weibo, Jike, Zhihu, and Xiaohongshu with clean connection status, follow batch import, inline subscriptions, and collapsed manual credentials.
SocialVideoTab.tsx: Unified per-platform tab in SettingsSocialPanel for YouTube and Bilibili with account connection status, one-click subscription/following import modal, and inline subscribed channels/uploaders management (quick add, filter, refresh, unsubscribe).
SocialMorePlatformsTab.tsx: [更多平台] tab in SettingsSocialPanel covering zero-config open platforms (Bluesky/GitHub/HN/Substack/Mastodon/V2EX), inline subscriptions, and collapsed HN dual-track & RSSHub options.
SocialPlatformSubsCard.tsx: Shared inline per-platform subscription manager with instant link/@handle add, live search, clean `formatDisplaySocialHandle` display, group switching, mute toggle, unsubscribe, and jump to SubscriptionManager.
SettingsAnkiCard.tsx: AnkiConnect URL/deck configuration, connection test, and vocabulary batch sync card mounted inside SettingsIntegrationsPanel.
SettingsIntegrationsPanel.tsx: Standalone Settings › 外部连接 panel uniting SettingsBrainMcpSection (MCP) and SettingsAnkiCard (AnkiConnect).
SettingsFeedsPanel.tsx: 复用 FeedGroups 与 SubscriptionManager，提供 860×620 订阅整理台与分组管理双标签弹窗（`FeedGroupDialog`）及设置页全类型订阅清单与 OPML 导入导出。 Settings › Subscriptions & Folders CRUD panel.
SubscriptionManager.tsx: 跨模态订阅整理台组件（搜索、模态与平台筛选、24h新增/高频未读/已静默/异常沉寂智能筛选、多维排序、整行勾选、全选/反选、就近结果反馈、批量移组/新建分组/标已读/静默/确认退订与一键撤销恢复）。
SubscriptionManagerParts.tsx: SubscriptionManager 的单行视图（`SubscriptionRow`）、筛选项（`FilterChip`）与底部批量操作坞/撤销条（`SubscriptionBatchDock`）。
subscriptionManagerModel.ts: SubscriptionManager 的纯数据建模、健康分桶与多维排序模块。
SettingsObsidianPanel.tsx: 发现、侧栏「本地文件夹」和设置共用本地文件夹弹窗，支持连续添加多个 Obsidian 仓库或 Markdown 目录，选择后确认并按来源编辑别名和写入偏好。
WeReadSettings.tsx: 书架弹窗与设置复用同步配置。列出暂停和隐藏的书并提供恢复。
SettingsBrainMcpPanel.tsx: 复制连接指引与各工具示例。手动配置和测试默认收起。
SettingsAboutPanel.tsx: 显示图片与书籍资料占用。分开清理。区分阅读和音视频快捷键。支持连点应用图标 5 次解锁「实验功能（Labs）」开关卡片。Standalone Settings › 网络与通用 (proxy, RSS origin, live network diagnostics, optional YouTube WKWebView sign-in/sign-out card, shortcuts incl. T/⌘V/⌘F, cache, data paths with Finder links) and About (native-first dual-track auto-updater with live byte progress bar, disabled 45s stall timeout, AbortController cancel, GitHub fallback, changelog, 使用指南, WeChat & Coffee Reward QR cards).
OnboardingArt.tsx: 原生画布叠加热气、水光、银杏叶和窗外雪。WGSL 绘制翻页。
OnboardingPodcast.tsx: AudioPlayer 播放本地英文示例。字幕点按定位。离页释放。
OnboardingOverlay.tsx: 关于页手动打开四季指南。提供播客试听、海外资讯双语试读、AI 伴读与主题对照。仅点击下载时获取离线模型。
SettingsView.tsx: 4 组 10 项全屏设置中心（外观与阅读 / 内容与书库 / AI 与连接 / 系统），顶部内置全局设置搜索索引与一键跳转。
SipShell.tsx: 节目页用 ⌘F 搜索字幕，非编辑态支持 ⌘V 一键直读/预览剪贴板链接，并在窗口回到前台时展示无感剪贴板智能胶囊。全局挂载统一图片 `MediaLightbox`（Esc 最优先退出，支持 `←`/`→`/`H`/`L`/`Home`/`End` 翻页、`=`/`-`/`0` 缩放、`O` 在浏览器打开）。弹窗与全屏灯箱优先于播放器/列表快捷键。`T` 键在阅读与动态页循环切换双语对照模式。漫步视频进入全屏时保留原视图。提示不加装饰圆点。 直接进入阅读，测试窗口可注入海报渲染器。挂载词卡、工具设置、译文、分组管理与统一重命名移组弹窗（`SubscriptionActionDialog`）以及按需触发的全局 `SocialLoginDialog`。弹窗关闭后漫步页响应 `←`/`→`、`J`/`K` 与空格双向切换，阅读器可返回。提示避开翻阅按钮。Borderless desktop workspace shell.

WatchFolders.tsx: 浏览并选择多个目录（支持递归扫描子文件夹）。仅在手动检查时扫描并去重，启动和添加文件夹时不扫描。
WebDavSettings.tsx: 全站多端云同步配置卡片与后台静默同步钩子（useWebDavSync），在设置与书架弹窗复用，支持「云盘文件夹（iCloud / OneDrive / 坚果云本地盘，免密码一键开启）」与「WebDAV（坚果云安全页直达 + 剪贴板填密）」，提供 7 项同步内容范围开关（电子书/订阅分组/播客视频节目/已读收藏/跨模态金句/生词本/AI 阅读记忆）、子文件夹扫描开关与浏览目录入口，已配置时默认收起表单只呈摘要。
WebDavBrowserModal.tsx: 全局云端目录挑书弹窗，支持多级子文件夹钻取、本页筛选、单本「加入并阅读」与多选批量加入书架，兼容 WebDAV 与本机云盘文件夹。
ArtControls.tsx: 卡片与海报共用字体、比例等控件。设置复用开关。

FeedGroups.tsx: 导出 `resolveSiteFaviconUrl`（为 Newsletter/乔木精选/个人 RSS 解析站点 favicon）与 `SubscriptionMark`（首字彩色占位并在原生头像加载完成后无缝覆盖）、`openSubscriptionManager` 与预设状态；侧栏弹窗和设置页共用分组编辑器与全类型重命名/新建分组移入弹窗（`SubscriptionActionDialog`）。

PlaybackControls.tsx: 拖动预览进度，松开定位。节目和朗读共用倍速浮层，分别保存选择。

DeepReader.tsx: 接入共享 `sipTts` 与 `TtsTransportBar`，支持按句拖动跳句、暂停态安全跳转、可搜索音色弹窗、最近 8 组历史、指纹持久化续播与自动跟随开关。
TtsTransportBar.tsx: 零抖动统一朗读控制条，提供可搜索音色触发器、按句 `PanResponder` 进度滑块（拖动预览、松手跳转且保持暂停态）、常驻跟随/定位回读按钮与实时倍速切换，供电子书、文章与精读面板共用。
TtsVoicePopover.tsx: 统一可搜索音色选择器弹窗，支持全引擎芯片切换、最近实际播放的 8 组「引擎+模型+音色」历史（不含密钥、可清空）、macOS 本机音色加载、无损试听（自动挂起并恢复原朗读）及全局持久化保存。

StudyDialog.tsx: 章节、字幕轨、补译、校准、校订、导出、下载和队列共用一个弹窗。修改带上字幕版本。
SocialStreamView.tsx: 640 pt 居中纸感动态卡片速览视图。仅在聚合「全部动态」保留轻量「找博主」按钮，自动隐藏 `uid:...`/UUID 内部 ID 并修复时间戳隔点；支持按已订阅平台筛选、`SocialAvatar` 头像角标、长文 5 行收起、长引用 2 行收起、微博截断正文与引用按需点击拉取完整长文（`/social/weibo-hydrate`）、顶栏 `双语 | 中文 | 原文` 模式切换与 4 套排印样式、内嵌 `SocialVideoPlayer`、多外链展示、`MediaLightbox` 全屏多图灯箱、收金句、做海报、自定义 `SipTooltip` 与一键切回三栏精读。
SocialAvatar.tsx: 统一社交作者圆形头像与右下角 11px `PlatformIcon` 矢量平台品牌微角标组件，无头像时降级首字圆标。
PlatformIcon.tsx: 从各平台官网抓取并本地打包的 15 个官方 favicon PNG（X、微博、Bluesky、即刻、知乎、Reddit、GitHub、Hacker News、Mastodon、Substack、V2EX、小红书、Threads、B 站、RSSHub）离线渲染组件，自动为透明底图标补齐浅色衬底。
BilingualArticleBody.tsx: 出版级逐行/逐段双语对照正文渲染组件，纯排/批注/微底及仅中文/仅原文模式合并输出单一原生可拖选 `<TextView>`（同时支持中文译文自由选中、跨段跨语种连续拖选与双语划线高亮），遮罩模式展开后亦使用可拖选 `<TextView>`。
SocialVideoPlayer.tsx: 统一行内社交视频/GIF 播放器，展示视频封面与时长角标，支持即刻 `/social/mediaMeta` 与微博 `/social/weibo-video` 按需解析与过期地址自动续签、行内 NSH `<Video controls>` 播放、右上角呼起 `MediaLightbox` 全屏放大，以及解码受限时自动无缝切换 Safari UA `WKWebView` 内嵌播放或浏览器打开。
MediaLightbox.tsx: 基于 NSH `<Dialog>` 的统一全屏图片画廊翻页（`object-contain` + `pointerEvents: "none"` 穿透空白点关 + `←`/`→`/`Esc`/页码条）与视频全屏播放（含自动 Safari `WKWebView` 降级）灯箱组件。
SocialLoginDialog.tsx: 基于 SipDialog（640px 桌面视口）与 Safari UA `WKWebView` 的应用内 X/微博/即刻/知乎/小红书一键登录弹窗（支持自定义引导副标题 `reason`）。登录成功后自动通过原生 `WKHTTPCookieStore` 或即刻 `localStorage`（`JK_ACCESS_TOKEN` 等）抓取登录凭证、关闭弹窗并续传原订阅/预览动作。
YouTubeLoginDialog.tsx: 基于 SipDialog 与 Safari UA `WKWebView` 的应用内 YouTube 可选登录弹窗（共享 `WKWebsiteDataStore`，供 `SettingsAboutPanel` 与 `MediaWorkspace` 机器人校验兜底一键调用，登录成功后自动刷新 `subcast-core` Cookie 提示并续播）。
BilibiliLoginDialog.tsx: 基于 SipDialog 与 Safari UA `WKWebView` 的应用内 B 站一键登录弹窗（`passport.bilibili.com`），供 `VideoPlatformHub`、`SettingsAboutPanel` 与 `MediaWorkspace` 调用，登录成功后自动检测 `SESSDATA` 并解锁高清流、字幕与关注导入。
VideoPlatformHub.tsx: 挂载于 `DiscoverView`「视频与播客」Tab 顶部的 YouTube 与 B 站统一入口面板，提供双平台登录态展示、一键导入我的订阅/关注弹窗，以及频道/UP 主与单视频双模式搜索直达 `MediaWorkspace`。
JikeFollowsDialog.tsx: 共享 `SocialFollowsDialog` 实现的即刻、微博与知乎关注导入弹窗（`JikeFollowsDialog` / `WeiboFollowsDialog` / `ZhihuFollowsDialog`），支持切换「关注的即友/博主/答主」与「加入的圈子 / 关注的超话/专栏」Tab、本地实时筛选、单条预览、多选勾选与节流顺序批量订阅。
StatsView.tsx: 跨模态学习统计工作台（全语义配色、880px 统一栏宽、嵌入单行时段栏）。整合播客视频、图书、文章、动态、金句与生词；提供 24 小时 Canvas 生物钟、多模态配比、耳朵/词汇成长、可点回放年热力图与 AI 学习画像。

XBookmarkDeleteDialog.tsx: 基于 SipDialog 的自定义双选删除弹窗（仅从 Sip 移除并记墓碑 vs 同步取消 X 端书签）。

[PROTOCOL]: Update this header on change, then check AGENTS.md
