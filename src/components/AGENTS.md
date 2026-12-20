# components/
> L2 | Parent: ../AGENTS.md

Icons.tsx: 提供静音、上下排序、侧栏排序（`ArrowUpDown`/`ChevronsDownUp`/`GripVertical`）与导图/图解（`GitBranch`/`Code2`/`Minus`）图标。 Lucide vector icon wrappers plus official SipLogo (orange ribbon S PNG, zero sparkles icons).
AiArtifactCard.tsx: 将视频编辑请求转给当前伴读栏。AI 对话内联交互卡片（`mindmap`/`svg`/`html`）与 `AiArtifactMessage` 统一渲染器，内置 `repairStreamingMarkdown` 流式不闪源码、窄栏可折叠树状预览+播客时间戳跳转、一键放大。
AiArtifactModal.tsx: 全局全屏 WKWebView AI Artifact 交互画布（离线 MindMap 缩放/拖拽/折叠/展开且默认收起末级、SVG 缩放、HTML 沙盒交互、跟随全局正文字体与主题自适应、高清 PNG/复制图片/独立 HTML 及 `~/OpenArtifacts` 导出）。
SipArt.tsx: 提供品牌标志、播放指示、进度转圈和加载骨架。空状态独立绘制。
PixelFriends.ts: 按场景保存 18 个图集区域。两组闭眼帧另存眼部坐标。
SipPixelFriend.tsx: NSH Canvas 按原比例显示图集局部。评分成功后可触发一次眨眼。
SipEmptyState.tsx: 组合像素书友、业务标题、说明、标准化直达补齐主次动作（`primaryAction`/`secondaryAction`）和自定义操作。窄栏图案宽 64 pt。
ActivityCenterDialog.tsx: 双 Tab「生成产出 / 后台任务」中心弹窗（`⌘⇧A`）；「生成产出」带视频封面/图片缩略图、时长/比例/大小元数据、一键另存为 MP4/保存图片到下载目录（含就近已保存反馈与打开链接）、资料包与 Finder 定位；「后台任务」清洗原始 CLI 报错、给 WebDAV 同步报错直达设置页、每条报错支持 `×` 单条忽略，并以 `Trash2` 图标 + 自定义 `SipDialog` 二次确认仅清空后台任务记录而不影响产出与本地文件。
AiMemoryDialog.tsx: 双模式 AI 阅读记忆（`MEMORY.md`）弹窗编辑器，支持「快捷引导（点选关注话题/伴读风格/降权方向/术语偏好 + 可选结合本机阅读足迹由 AI 优化生成 + 一键撤销）」与「Markdown 源码」自由编辑双向同步。
FeatureTipBanner.tsx: 克制、可永久关闭的语境式轻提示横幅，替代阻断式新手弹窗。
FirstTouchShowcase.tsx: 「初见细品」零配置 30 秒高光体验卡片带（挂于今日细品，含离线内置张小珺完整精读/导读、Lex Fridman 英文视频点词、听早报、48 款金句海报工坊与 ⌘K 粘贴任意链接提示）及默认精选阅读区单行直达条 `FirstTouchQuickBar`，均支持一键收起并在设置中重置。
SipAiCraftStage.tsx: Shared 60fps AI crafting theater (bespoke Canvas animations, 4-step live pipeline checklist, queue-state banner, task cancellation, asymptotic progress bar, and clickable rotating reading aphorisms) for Cards, Deep Read, and Guide processing.
SipButton.tsx: 无文字按钮收紧图标间距。加载结束才重置计时。Shared 5-state interactive button primitive enforcing pointer cursor, hover/active press feedback, 60fps SipSpinner loading lock with 4s slow-network tabular-nums elapsed cue and 45s safety-timeout unlock, danger variant, inline confirmation state, distinct disabled/loading opacity, and optional custom SipTooltip with zero layout jitter.
SipChrome.tsx: Shared chrome primitives (`SipPageHeader` locking TOP_BAR_H: 48, `SipSegmentedControl` with fixed font-medium anti-jitter, and `SipIconButton` with uniform 28/24pt sizing and custom SipTooltip).
SipTooltip.tsx: isMacPlatform 按运行平台选择快捷键标记。Custom Sip-styled floating tooltip primitive powered by nsh/base `<Tooltip>` with optional monospaced keyboard shortcut keycap, reactive label/disabled getters, and zero hover jitter.
SipDialog.tsx: SipToastLayer 在最上层弹窗显示反馈与撤销入口。activeDialogToastSlot 连接 SipShell。统一弹窗容器。导出 SipDialog、SipDialogCloseButton、SipDialogFooter、SipDialogSize、openSipDialogCount 与 dismissTopSipDialog；内置遮罩点击关闭、Esc 分层退出、进行态关闭锁定、顶部图标关闭和底栏左辅右主动作层级。
Splitter.tsx: Reusable PanResponder-driven vertical column splitter supporting reactive max bounds, col-resize cursor, and double-click width reset.
Sidebar.tsx: 左栏导航壳，包含每日阅读与发现入口、3 项聚合书房（电子书架/收藏/知识本）、带自定义 `SipTooltip` 的折叠态图标栏、底栏设置/明暗切换，并将「订阅」区委托给 `SidebarSubscriptions`。
SidebarSubscriptions.tsx: 侧栏「订阅」核心区块，极简 2 按钮顶栏（`+` 添加订阅 / `···` 排序与管理）、跨形态「全部订阅」总流入口、任意订阅源/乔木精选分类栏目/HN 的星标置顶一级区、可选自定义分组（默认折叠、跨模态拖拽重排/移入）、「乔木精选」折叠合集与未分组多模态订阅源统一平铺列表，严格零左竖线与零悬停抖动。
KnowledgeHub.tsx: 「知识本」统一工作台壳，顶部单行分段 Tab 栏切换金句（`HighlightsView`）、生词本（`VocabView`）与学习统计（`StatsView`），仅开启单项时自动隐藏 Tab 栏。
StreamList.tsx: 只滚动到未充分可见的条目。搜索可直接回车和清除。菜单仅标记当前列表。非当前单集通过右键菜单加入或移出待播队列（列表行不常驻待播按钮）。全频道文章流支持默认「最新」与本地个性化「推荐」排序切换、换一批重排、曝光批量上报、推荐理由微标及右键「多看这类 / 少看这类」即时反馈。二级工具栏全模态极简收口为排序分段（`最新 | 推荐` 或 HN `默认 | 高分 | 热议`）、条数与筛选漏斗 Popover（收口全部/仅未读/已收藏/有划线/有字幕/仅原创及一键重置，启用任意筛选时亮起角标）。「链接导入 / 本地文件」将轻量 `+ 导入` 入口收口至顶栏，链接平台筛选条与动态/书签统一为低干扰卡片芯片，音视频单集封面按视/音比例自适应并走防盗链代理与图标兜底。文章/动态/收藏/X书签与音视频列表均采用原生虚拟 `<List>` 按视口渲染，滚到底部无感加载下一页（`loadOlderArticles` / `loadOlderEpisodes`）。 菜单由 Popup 绘制，顶栏与 HN 图标按钮统一接入自定义 `SipTooltip`。在「收藏」模式下顶部提供「站内收藏 | X 书签」分段 Tab 切换（关闭 X 书签开关时自动隐藏）。仅在聚合「全部动态」呈现轻量化发现博主 `+` 按钮；动态模式下按已订阅平台动态呈现带未读数筛选芯片、`SocialAvatar`/`PlatformIcon` 头像与矢量品牌角标、去重短博摘要、论坛/视觉/短博体裁自适应与 6 级缩略图兜底。文章与节目列表、筛选和搜索。
ArticleReader.tsx: 长文逐批显示并缓存译文。重试只补缺段。切回原文后停止排队。按文章 ID 区分问答忙碌状态。保存划线和导出 PDF 时阻止重复提交。视频使用文章原文和来源。等信息流加载完再显示选文提示。顶栏与伴读栏图标按钮统一接入自定义 `SipTooltip`；动态头卡自动隐藏 `uid:...`/UUID 等内部技术 ID 并去除重复平台小徽标。显示 RSS、本地 Markdown 与全平台社交动态（Hacker News 条目路由至 `HnReaderPane` 原文×速读×评论双核阅读，其余平台保持短博 / 论坛标题优先 / 小红书视觉图集置顶三体裁自适应、`SocialAvatar` 头卡、微博截断长文与引用按需「展开完整微博」/「展开完整引用」及登录重拉闭环、非中文按行 AI 语境自动双语对照与 `双语 | 中文 | 原文` + 强制重译/`T` 快捷键 + 失败/空返回行内重试与 AI 设置恢复横幅、`BilingualArticleBody` 4 套排印样式、`SocialVideoPlayer` 内嵌视频、多图灯箱、外链卡+`抓全文阅读`、无左竖线完整包边自动折叠引用卡及完整 Aa/TTS/划线/AI 能力）。右键菜单和浮条共享工具设置。选文记录原文链接、版本与位置。漫步返回按钮内嵌顶栏，右侧伴读栏最小宽 310pt 并保护右内边距。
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
Popup.tsx: 允许指定对齐边缘并维护 openPopupCount / closeTopPopup 栈状态供全局快捷键与 Esc 分层收起复用；同时导出 `SipPopoverCard` 提供统一毛玻璃浮层容器（`macos={SIP_BACKDROP.popover}`）。通过原生锚点把菜单放在滚动区域外。拦截底层点击。点空白或按 Esc 收起。
ReadingType.tsx: 使用 Popup 与 FontChipStrip/EnglishFontChipStrip/EnglishSizeOffsetControl。书摘和文章共用的 Aa 面板（含明暗与五套界面主题快捷切换、内置/本机中英字体搭配与英文字号偏移、双语排印顺序与 4 套译文样式预设）。由调用方传入各自的排版偏好。
FontPicker.tsx: 导出共用中文字体芯片条（`FontChipStrip`）、英文字体折叠/展开芯片条（`EnglishFontChipStrip`）、英文字号偏移步进器（`EnglishSizeOffsetControl`）与全局本机字体选择弹窗（`SystemFontModal`，支持中英文检索与样文预览、用户已装/中文/全部筛选、常用置顶与字体文件导入/移除）。
WeReadShelfPanel.tsx: 微信读书筛选、同步与逐书菜单。封面打开详情，书名打开书摘。
BookReaderWorkspace.tsx: 流式书显示章节与百分比。固定版式显示页码。按书籍与请求 ID 返回视频专用章节文本。仅在前台激活态累计阅读秒数，切书、失活与退出时强制落盘未满防抖周期的页码/CFI 与末尾秒数后再调度 WebDAV 同步。支持双击英文单词与点击书页生词细虚线原地弹出 `BookSelectionPopover`（离线词典秒查、一键收生词、原地翻译与一键存为双语划线）、选区单键快捷键（`T/D/S/H/A/N`）、PDF 跨行连字符断词清洗及 EPUB/TXT 整章内联双语对照（顶栏 `双语` 开关与 `T` 快捷键）。在画布就绪后加载目标位置。将书页选区换算成窗口坐标。向共用浮条提供章节、定位和朗读。
BookSelectionPopover.tsx: 电子书阅读器锚定式原地轻量浮卡（查词 / 翻译双模式切换，零全屏弹窗打断阅读心流，支持离线词典秒查、一键收藏单词、深度词卡展开；翻译模式下选英文单词/短词组自动切换为「收藏生词」，长句/段落则「存为双语划线」）。
BookReadAlongBar.tsx: Modular Read-Along synchronization bar supporting native EPUB3 Media Overlays (SMIL word/sentence highlight, prev/next, speed) and local audiobook attachment with SRT/VTT/LRC cue preview and proportional page sync.
BookMetaScraperModal.tsx: 使用统一 SipDialog。Multi-source metadata enrichment modal querying Douban, Google Books, and Open Library concurrently to apply high-res covers, author, publisher, ISBN, description, and tags.
BookReaderInspector.tsx: 区分尚未搜索与搜索无结果。视频优先使用选文、已附 PDF 或当前章。Resizable 4-tab book reading companion (AI 伴读 with full Markdown TextView rendering + live streaming caret + 20 custom quick prompts + `/` slash menu + per-book chats/drafts & save-as-note | 目录·书签·全书搜索 | 本书笔记 with Markdown TextView + Obsidian MD 导出 | 读书知识卡片).
WalkView.tsx: 页签保留固定点击区域与字重。收藏词、例句以及文章/播客的英文标题与摘要均支持英文单词直点查词与加生词本，全部中英文段落支持划词弹出 SelectionBar（翻译/查词/析句/收金句/复制）。查词保留自测状态。单条漫步、分类、双向历史游标与原文查词；底栏区分「下一条」与「换一条」并提示 `← → / J K / 空格 切换`。WalkTab 统一选项尺寸。WalkReturn 内嵌阅读器顶栏。英文标题和摘要支持原文、中文和对照。
ForYouView.tsx: 「今日细品」主视图，默认展示每日 3+10 简报（DailyBriefingPanel），顶栏支持一键切换回「更多推荐」跨模态推荐流（RSS/播客/视频/电子书），并提供「阅读记忆」与「重新编排 / 换一批」控制。
DailyBriefingPanel.tsx: 「今日细品」精致杂志风每日简报面板：左对齐双线报头（含往期合订本 `<` / `>` 翻期、一键「听早报」播客化自然口播与离页不断播、一键「下载完整早报音频」、视频早报制片/进度/放映室胶囊、声文同步卡片高亮、2px 实时暖橙进度丝线与 3 颗精读圆点）、1+2 非对称精致圆角卡片头版（全出血 244px 封面 / 无图排印封面块、整卡点击直达细品、单篇制作短视频入口、去框化幽灵操作）、委托 `BriefingQuickSection` 渲染双栏杂志短波卡片、24 小时热点列表，以及全阅毕收尾横幅。
BriefingVideoSetupDialog.tsx: 今日细品视频制片弹窗（SipDialog 680px），提供 3 种成片形态与画幅选择、L1 预热原图/AI 补画逐条开关、导演风格/音色/主理人片尾名片/L2 每日自动预制折叠区及后台制片实时进度与首镜样片预览。
BriefingVideoStudioDialog.tsx: 今日细品放映室弹窗（SipDialog 940px），左侧自适应播放器、新闻章节导航条与「跳进原文细品」联动，右侧双栏切换「分镜与微调」（单镜重做/一键转横竖屏/换风格重绘）与「转发与发布」（导出 MP4/封面图/配套目录、5 平台文案与本期提及原文清单一键复制）。
BriefingPictorialDialog.tsx: 零等待实时声画早报弹窗（SipDialog 840px），从悬浮播控条唤起，随早报 TTS 同步展示 L1 高清图/排版舞台、来源标、霞鹜文楷标题与柔底口播词，支持一键跳原文及导出高清视频。
BriefingMiniPlayer.tsx: 极简固定左封面的全局单球胶囊播控条（零悬停抖动、不随锚边翻转、展开/收起共享等高/等内边距/等描边、临界阻尼弹簧平滑形变、`overflow: hidden` 仅作用于抽屉裁切容器避免裁切投影），支持任意位置自由拖拽记忆、60fps Canvas 进度环圆球、可拖拽段落进度条、实时画报模式入口、切上下条、读原文、一键下载完整早报音频（含进行态与点击取消）、显式展开/收起与停止。
AmbientRecallCards.tsx: 主动记忆闪电（`AmbientRecallPill` 顶栏克制胶囊含防裁切右对齐 Tooltip + `AmbientRecallEndSection` 文末主展示区 + `AmbientRecallSection` 右侧栏卡片），支持剪藏/收藏/真实已读/划线/播客/电子书/库内延伸身份区分、AI 一句话连接点（柔和圆角底色无左竖线）、手动重新挖掘与永久忽略。
BriefingQuickSection.tsx: 每日简报 Section 02「速览摘要」独立模块：罗马数字分节头、精致圆角 2 列杂志短波卡片（整卡可点 + 100×72 配图）与极简目录微图模式一键切换。
hackerBooks.ts: 书架和命令面板共享书目、质量排序与书名作者索引。搜索可命中无评分图书。
BookSearchState.tsx: 每个在线书源独立记录检索版本。按等待、空结果、失败显示下一步。
DiscoverBooksPanel.tsx: 切词使旧请求失效。清单为空时可返回榜单。本地封面由 bookServer 提供。书目下展开详情，支持 `pendingDiscoverBookQuery` 外部带词直达 Hacker Books 检索。 Three-source book discovery panel shared by BookshelfView and DiscoverView uniting Hacker Books (rankings, local recommendations, want/read lists, HN reviews), Project Gutenberg OPDS search/download + external catalogs, and opt-in Qiaomu Ebook Library (ebook-mcp.qiaomu.ai).
CalibreKindleModals.tsx: 导入和推送统一使用 SipDialog。Global desktop power-tool modals for native Rust Calibre `metadata.db` import and Kindle/KOReader wireless delivery + bidirectional progress & annotation sync (SSH `.sdr`, USB, and `My Clippings.txt`).
SettingsBooksPanel.tsx: Standalone Settings › 书库与同步 panel with segmented sub-tabs (本地书库与云同步 / 微信读书), WebDAV cloud sync, WatchFolders auto-ingestion, copy/link storage mode, custom library folder, starter books restore, custom fonts, Calibre, and Kindle/KOReader sync.
TranscriptionControls.tsx: 首次和重新识别共用引擎与语言选择。按任务阶段提供暂停、继续和停止。
MediaTranscriptBody.tsx: 区分转写和翻译失败。长节目按小时显示时间。整句与选段共用浮条。保存校准前后的时间。原生列表按可见区加载。字幕高亮保持固定行高/边距/边框几何尺寸零抖动，播放跟随去重并平滑滚动。字幕时间码跳转，正文点词或选段。手动翻阅暂停跟随。顶栏精简为「搜索 / 章节 / 跟读 / 条件补译 / ⋯ 更多」，并将句数元信息、复制全部、导出、来源音轨、时间校准、重转与恢复收纳至自定义 `Popup` 下拉菜单避免窄栏截断。接入首次识别与重新识别，已有字幕保留到任务成功。挂载 `ShadowingBar`（云端+本机跟读打分/定时停顿）及直播/首映未开播专用提示卡（`isUpcomingOrLiveError`）。
ShadowingBar.tsx: 行内跟读教练条，自动探测本地或云端（DeepSeek/豆包/OpenAI）ASR，提供 120ms 实时声纹音量条、停顿自动识别逐词亮绿评分与智能/定时停顿倒计时。
SubtitleStyleEditor.tsx: 播放器浮层与设置页共用的双语视频字幕实时预览舞台，提供 3 套观影场景预设、中/原文 6 色独立配色、黑底胶囊/描边无底切换、语序与字号调节。
MediaCompanionPanel.tsx: 视频优先采用整期字幕。选文标明精读、导读或问答。精读、导读和回答中的时间先查字幕，再换算到播放时间（支持 `T` 快捷键显隐正文时间戳）。 精读生成完成后可进入 DeepReader。 SubCast-style .ep-right companion panel with 5 clean underline tabs (字幕 / 精读 / 卡片 / 导读 / 问答), per-tab context-aware Aa typography popover, 2px top reading progress bars, native A4 PDF export buttons (精读/导读/问答), inline proximity stage progress bars, clickable AI ConnectCard, and magazine-grade Chinese typography.
MediaCardDeckPanel.tsx: Unified full-width Joka-style multi-ratio (`3:4`/`4:5`/`1:1`/`16:9`/`9:16`) multi-slide workspace for both Media Episodes and RSS Articles honoring `cardsProvider`/`defaultProvider` scenario routing, configurable target card count (`不限` or `3–20` per-deck override with cache isolation), configurable footer brand (`auto`/`custom`/`hidden`), W3C CLReq CJK-Latin typography, clean model-free header, live CLI queue/progress & cancellation, anti-fallback session LRU memory cache, keyboard ←/→ paging, full-screen Lightbox dialog, 4 bundled CJK fonts, and batch PNG export with Finder reveal.
MediaWorkspace.tsx: 分别显示音频与原生视频错误。优先播放已下载音频；等待 `episodeLoading()` 结束后再按规范 ID 自动拉取共享或官方字幕，避免乐观 stub 竞态。将进度交给 listeningSession。按校准时间定位。字幕变化时构建当前句索引。原生画面单击播放，双击全屏。切换原声和精读时停止另一方。默认优先使用基于 `BookAssetServer` `localhost /yt-embed` 的无边框 `YT.Player` 官方播放器（含 6 秒预热、20 秒起播/缓冲看门狗与 `yt-shield` 点击/双击/快捷键桥接），受限或代理场景自动无缝切换原生视频流三级容灾（`native-hls` → `proxy-hls` → `mp4`，含 14 秒起播超时、2 秒轮询播中卡顿自愈与过期前 15 分钟续期）。视频画面内叠加双语字幕（`InVideoSubtitleOverlay`）仿 SubCast 支持英文单词直点查词与加生词本、打开词卡时自动冻结当前字幕句并暂停播放、关闭后 300ms 防抖续播，外层 `box-none` 保持画面空白处单击播放/双击全屏。SubCast-authentic video/podcast stage with 3-state play/loading/pause SipSpinner machine, zero-jitter fixed-height audio card, bilingual titles, clickable in-video overlaid bilingual subtitles, zero-reload native fullscreen cinema mode, draggable Splitter, and MediaCompanionPanel.
HighlightsView.tsx: 支持从 Cmd+K 精准定位任意深层金句并置顶高亮（`pendingHighlightFocus`）；按当前字幕校准回到节目，书摘按保存位置返回原书。单行整合工具栏+导出 Popup+40 条分页展开，统一语义色卡。Unified Knowledge Studio notebook for RSS, Obsidian, WeRead, Book, and SubCast media highlights with Markdown export, and Poster Studio.
JokaCanvas.tsx: 按需启动本机海报页面。按请求编号接收 PNG 并透传离线字体回退霞鹜文楷标识（`fallbackFont`）。失败允许重试。
JokaThemes.ts: 构建脚本生成的 48 款模板目录和实际样张。
PosterModal.tsx: 四组样张共用 JokaCanvas，断网未缓存可选字体时就近提示已暂用霞鹜文楷出图。可选字体、比例和标志。复制图片与保存分开。自动保存默认关闭。
VocabView.tsx: 三段式生词学习工作台（闪卡复习 / 拼写练习 / 全部生词图鉴列表）；批量水合词光右侧缩略插画与英美发音、状态筛选胶囊、点击任意生词行弹出 VocabDetailDialog 学习卡、Anki/CSV 导出 Popup；最后一张评分成功后通知书友眨眼。
VocabDetailDialog.tsx: 沉浸式单词详情学习卡（SipDialog 540px），展示 124px 高清词光插画、掌握度徽标、英美真人发音、中英文双语释义、常用搭配、词族、辨析提示、收藏原句与词光双轨例句朗读，支持上一词/下一词连翻与一键跳转拼写练习。
VocabSpellingStage.tsx: 吸收 SubCast 拼写节奏并融合词光多模态的拼写练习台，采用合一式字母方框直输（透明原生 Input 覆盖方框区、诚实聚焦态边框、点完发音/提示/音效/换词自动回焦），提供插画与中文提示、语境挖空句、逐字母实时反馈格、提示字母/看答案、词光按键与连胜音效开关、以及按拼写表现自动推荐的 FSRS 四档评分闭环。
commandCatalog.ts: 从 CommandModal 拆出的静态命令（含订阅整理台）、外观主题及已订阅频道快速跳转目录构建器（`buildCommandCatalog`）。
CommandSearchCards.tsx: 从 `CommandSearchCanvas` 拆出的纯卡片网格渲染器（链接直达、站内知识命中、播客/视频、社交博主含精选/认证/搬运微标、乔木精选、RSS 与 Hacker Books），支持零布局抖动的 `selectedKey` 键盘选中高亮环。
CommandSearchCanvas.tsx: 形态 2 宽屏 Cmd+K 的探索发现式搜索画布，提供吸顶范围胶囊（全部 / 博主账号 / 播客与视频 / 站内已有 / RSS 与精选 / 图书）、博主二级平台筛选（X / 微博 / 即刻 / Bluesky）、人物意图优先排序、两级渐进展开（总览 `4–6 → 10`，单分类 `10 → 20 → 搜索更多结果`）与扁平有序键盘导航投影（`CommandNavItem`）。
CommandModal.tsx: 输入立即作废旧结果。同词并发请求只提交一次。形态 2 宽屏 Spotlight 搜索浮层与命令面板（按需挂载 + `animation="none"` 瞬时唤起 + 紧凑态固定 `620×520` 消除首帧下拉闪动与 `NSVisualEffectView` 闪烁；空输入/> 为紧凑命令面板；输入关键词自动展开为 920×680 探索发现式搜索画布，采用四路独立流式返回与按需深搜追加结果，支持 `↑`/`↓`/`Enter` 全键盘流式锚定选择并直达深层金句定位，未按方向键回车原地搜索不误跳，点击预览在浮层内切入 `PreviewDrawer` 并支持返回搜索结果，订阅原地生效不关窗）。
PreviewDrawer.tsx: Full-height editorial preview canvas for SubCast Media shows (with playable episodes and auto-bilingual titles before subscribing), Social feeds (incl. Readwise X accounts, Mastodon/Substack/GitHub/HN/V2EX/Reddit, with native login & open-in-browser error recovery), Qiaomu curated columns (with subscribe/unsubscribe toggle and open stream), and RSS/Blog/WeChat feeds; supports embedded mode inside `CommandModal`.
DiscoverPrimitives.tsx: 探索发现统一书店策展设计原语（`DiscoverSectionHeader` / `DiscoverFilterInput` / `DiscoverMonogram` / `DiscoverSourceCard` 含最多两行简介排版 / `DiscoverNoticeBar` / `cleanTemplateDescription` / `formatCleanHost` / `chunkRows`），负责消除重复模板文案、提供首字/图标视觉锚点、统一零抖动 `SipButton` 与紧凑筛选栏。
DiscoverSocialTab.tsx: 探索发现「社交动态」独立 Tab，整合紧凑单行搜索栏、多平台筛选胶囊、X/即刻/微博/知乎/HN 语境式登录与导入提示条及 Readwise 热藏榜。
DiscoverManageTab.tsx: 探索发现「已订阅」独立 Tab，提供模态筛选、实时检索、分组圆角清单、干净域名显示与克制退订操作。
DiscoverScopeBar.tsx: 搜索框左侧前置范围下拉选择器（`Popup` + `SipPopoverCard`），按「已连接 / 免登录公开」两列分组展示平台范围、快捷前缀提示与「管理平台连接与登录」入口，纯限定搜索范围且零换行抖动。
DiscoverStarterPacks.tsx: 发现页首屏「单行一键导入关注提示条」（`ConnectedPlatformsStrip`，仅展示可导入关注的已连接平台且永不换行溢出）与「主题订阅包」（`DiscoverStarterPacks`）批量订阅卡片。
DiscoverContentResults.tsx: 切换平台账号和内容。显示可阅读或可关注的结果。失败提示由 DiscoverView 提供。
DiscoverView.tsx: 搜索按范围失效。失败时保留原词并提供重试。从指南直达博客、音视频或图书。书店式探索发现工作台，收紧公共顶栏（标题旁轻量返回精选胶囊 + 统一搜索栏内置前置范围下拉 + 8 个分段 Tab）、统一 2 列策展来源卡与 4 列无边框音视频封面墙，补齐独立博客实时检索与分页展开，按来源展示上下文返回标签并还原原标签页状态。
AdaptiveMediaGrid.tsx: 自适应自然比例图片画廊组件（`onLayout` 测量容器宽并赋予显式像素高度避免 NSH flex 塌陷，自动代理兜底、按 `onLoad` 真实宽高比动态适配单图完整展示、长图标签、2/3/4/9 宫格排版与轻量比例缓存），供 `ArticleReader` 与 `SocialStreamView` 共用。
BrandIcon.tsx: 集中化 AI 厂商/本机 Agent/模型家族彩色品牌图标组件（31 枚 3x 透明 PNG 源自 yetone/magpie MIT & @lobehub/icons MIT，支持按模型 ID 自动推断厂商图标 `inferBrandId`）、Magpie 同款 4 格递增推理强度柱状图 `EffortBars` 及通用推理档解析 `resolveProviderEfforts`（保障 Codex CLI 等原生支持推理档的模型始终可配置）。
KubaiIcon.tsx: 基于 `kubai087/kubai-icons`（MIT）Duotone 数据的 NSH 原生 60fps Canvas 动态双色图标组件（联动 5 套四字主题强调色与明暗模式，hover/选中触发语义微动效且零布局抖动），用于侧栏核心主导航。
MagpieModelPicker.tsx: 吸收 yetone/magpie 设计的通用双栏模型选择器（顶部搜索与自定义模型 ID 直选、左侧 40px 全部/收藏/厂商图标纵栏 Rail、右侧按厂商分组列表、FREE 徽章与收藏星标持久化）及同行紧凑推理档下拉胶囊 `MagpieEffortPicker`（支持 `above` / `compact`）。
QuickPromptsPopover.tsx: 对话输入框闪电图标（`Zap`）快捷指令弹层，支持分类筛选、关键词搜索、一键发送/填入编辑、弹层内快速新建及跳转设置页完整管理。
SettingsQuickPrompts.tsx: 后台设置 › AI 模型与路由「快捷指令」子标签完整 CRUD 管理页（12 条精选内置高价值阅读/思辨/转化/生图 Prompt、搜索、分类筛选、新增、编辑、排序、内联二次确认删除与一键恢复默认）。
ChatModelPicker.tsx: 基于 `MagpieModelPickerPanel` 与 `BrandIcon` 的对话模型/本机 Agent 双栏切换器（带彩色品牌图标胶囊、左侧图标纵栏、收藏与实时搜索），嵌入文章、音视频与电子书问答框。
AiChatEmptyIntro.tsx: 跨文章/音视频/电子书三端共享的问答空状态（严格 4 颗精选药丸：核心观点/思维导图/交互图解/讲解视频 + 底部「↻ 换一批」切至费曼/红队/3 题自测/分享短文）与流式光标 `AiStreamCaret`。
AiChatPrimitives.tsx: 视频模式可打开语言、联网和画面设置。跨模态问答共享组件（内置步骤状态分类 `classifyRhythmStep` 与折叠步骤的 `AiThinkingPill`、多轮对话顶部快速跳转轨 `AiQuestionNavRail`、自动滚底控制器 `createChatAutoScroll`、来源引用折叠胶囊 `AiSourceStack`、统一回答动作条 `AiAnswerActionBar` 含带比例下拉选择的一键画图解与复制反馈、问答输入框 `AiUnifiedComposer` 含行首 `/` 实时模糊斜杠指令面板〔创作模式+快捷指令、`↑↓/Enter/Tab/Esc` 全键盘闭环〕、自然语言生图实时意图感知条/5 档微缩线框比例选择与风格预设、问答/画图模式与比例切换条 `AiComposerModeBar`、追问建议芯片 `AiFollowUpChips`、`/画图` 指令解析及自然语言生图/图文并茂意图识别 `detectImageIntent`）。
AiUserMessageBubble.tsx: 窄侧边栏 AI 问答统一用户气泡与全量短标题映射器（柔和中性底色 `bg-secondary`、自动将所有内置/历史/自定义快捷模板折叠为图标+短标题并支持「提示词 ▾」展开、普通超长提问自动 4 行折叠），供音视频/文章/电子书三端问答共用。
AsrQuickPickerPill.tsx: 音视频问答无逐字稿时的单行状态胶囊与内联语音模型切换弹层（一键切换已装本机模型/已配云端语音或直达语音设置）。
AiImageArtifactCard.tsx: AI 问答内联生图结果卡片（支持点击放大灯箱预览、卡片底部 5 档微缩线框一键换比例重画、Finder 定位、路径复制与延续构图比例一键转讲解视频），以及后台非阻塞生图进度条 `ImageGenProgressBar` 与失败重试卡 `ImageGenErrorCard`。
SettingsImageGenCard.tsx: 对话生图与视觉图解引擎配置卡片（带彩色品牌图标，支持火山方舟 Seedream、自定义 OpenAI 兼容/即梦 API、本机 Codex CLI、Google Gemini、OpenAI、硅基流动，支持拉取远端生图模型与默认比例配置），挂载于 `SettingsAiPanel` 与 `SettingsAiScenarios`。
SettingsVideoGenCard.tsx: 保存默认风格、制作模式、画幅、语言、配音与模型。未指定时采用自由定制和 1080p。
AiVideoArtifactCard.tsx: 展示视频、分段耗时与发布包。回传本次重绘的风格、精修、单镜重做、分镜稿、画幅与转高清请求。
VideoChoices.tsx: 设置、伴读和作品卡共享风格菜单和可改写的提示全文。联动主副语言并防止重复。
VideoGenPopover.tsx: 三类伴读栏共享视频进度条与重试卡片（及窄栏配置弹层）。复用风格选择器。按次授权检索与原文配图。支持首镜预览、取消和重试。
VideoGenSetupDialog.tsx: 居中讲解视频制片弹窗（对齐早报制片弹窗视觉），支持零修改默认直出、按共用顺序展示前七种风格、展开预设与手写提示、画幅/时长/制作档位持久化、可选单次讲解侧重点及折叠高级抽屉（语言/字幕/配音/清晰度/帧率/单次联网与配图授权）。
ProviderModelCatalog.tsx: Inline saved-model chip manager (collapses >8 saved chips with inline filter), Gemini model ID normalization (`normalizeModelId`), and remote model catalog fetcher (OpenRouter / OpenAI-compatible / Anthropic / Ollama) with real-time search, vendor/free quick filters, one-click pin/remove, and instant selection.
SettingsPrimitives.tsx: Shared zero-jitter SettingsSegmentedTabs, SettingsSwitchRow, SettingsSecretField (masked saved-key state + replace toggle), and splitModelId namespace/short-name formatter for Settings panels.
AgentModelSelector.tsx: 基于 `MagpieModelPickerPanel` 与 `MagpieEffortPicker` 的本机 CLI Agent 紧凑双胶囊模型与推理档选择器（带品牌图标、左侧厂商纵栏、收藏、搜索与自定义模型 ID 直选）。
SettingsAiAgents.tsx: Local CLI Agent discovery with brand icons, concurrency cap (1..6), live pool status & connection reset, deduplicated model + native `modelEfforts` fetching, and Magpie-style AgentModelSelector integration inside SettingsAiPanel.
SettingsAiScenarios.tsx: Per-scenario Provider, Model & conditional native reasoning-effort routing card covering all 9 AI workflows (including configurable List Title Translation defaulting to free Google Translate) plus `SettingsImageGenCard` and `SettingsVideoGenCard`.
SettingsAiPanel.tsx: Standalone Settings › AI 模型与路由 panel with compact default dialogue + image-gen overview bar (with brand icons), 1-click DeepSeek shortcut, clean account-only OAuth login UX for ChatGPT (SIWC) plus TokenDance / OpenRouter, Magpie-style effort pill, embedded `SettingsImageGenCard`, and 3 segmented sub-tabs (模型与 Agent / 按场景分配 / 自动生成).
SettingsAppearancePanel.tsx: Standalone Settings › 外观与界面 panel managing 5 four-character themes (5-column mini-window gallery with hover/active inspector strip), Light/Dark/System mode, 界面语言即时切换（跟随系统 / 简体中文 / English / 繁體中文 / 日本語，原生自称防迷路）, 书房与侧栏栏目开关（收藏内 X 书签 Tab、知识本金句/生词本/学习统计 Tab 与动态开关）, and stream list density/thumbnail/summary options.
SettingsReadingPanel.tsx: Standalone Settings › 阅读、双语与输出 panel unifying typography (with `FontChipStrip` / `EnglishFontChipStrip` / `EnglishSizeOffsetControl` local/custom font pairing) & media layout, bilingual display & selection translation defaults (moved from Books), selection toolbar settings, and poster/card export settings (default card aspect ratio `3:4`/`4:5`/`1:1`/`16:9`/`9:16`, footer brand `auto`/`custom`/`hidden`, and export directories).
SettingsVoicePanel.tsx: Standalone Settings › 语音与朗读 panel with segmented sub-tabs for ASR (mutually exclusive local/cloud mode tabs + saved-key masking) and TTS (hydrated engine/voice/rate read-aloud settings with click-to-preview voice chips, sequence-token cancellation, and auto-save on ready engines).
SettingsSocialPanel.tsx: Standalone Settings › 社交平台 workspace ([X] [微博] [即刻] [知乎] [公众号] [YouTube] [B 站] [更多平台], with feature-flagged [小红书] via `SHOW_XHS_UI_ENTRY`) uniting account connection, inline per-platform subscriptions, X Bookmarks, WeChat MP dual-track setup, and collapsed advanced options.
SocialWechatTab.tsx: [公众号] tab in SettingsSocialPanel managing Dajiala API fallback key & free balance check, native `mp.weixin.qq.com` personal official account WKWebView QR login, connection testing, rate-limit cooldown reset, and optional custom `we-mp-rss`/`wewe-rss` bridge URL.
WechatCatalogPanel.tsx: Discover › 微信公众号 panel offering instant 0-cost local filtering over 375+ BestBlogs & curated free WeChat feeds, with explicit on-demand Dajiala direct-subscribe (~¥0.14) and account search (~¥4, 10m cache) shown only when configured.
SocialXTab.tsx: Unified [X] tab in SettingsSocialPanel combining X account login, inline X creator subscriptions, X Bookmarks sync & rules, and progressively disclosed Official X API v2 (default-preferred with toggle) + legacy compat options.
SocialPlatformTab.tsx: Unified per-platform tab in SettingsSocialPanel for Weibo, Jike, Zhihu, and Xiaohongshu with clean connection status, follow batch import, inline subscriptions, and collapsed manual credentials.
SocialVideoTab.tsx: Unified per-platform tab in SettingsSocialPanel for YouTube and Bilibili with account connection status, one-click subscription/following import modal, and inline subscribed channels/uploaders management (quick add, filter, refresh, unsubscribe).
SocialMorePlatformsTab.tsx: [更多平台] tab in SettingsSocialPanel covering zero-config open platforms (Bluesky/GitHub/HN), inline subscriptions, and collapsed HN dual-track options.
SocialPlatformSubsCard.tsx: Shared inline per-platform subscription manager with instant link/@handle add, live search, clean `formatDisplaySocialHandle` display, group switching, mute toggle, unsubscribe, and jump to SubscriptionManager.
SettingsAnkiCard.tsx: AnkiConnect URL/deck configuration, connection test, and vocabulary batch sync card mounted inside SettingsIntegrationsPanel.
SettingsIntegrationsPanel.tsx: Standalone Settings › 外部连接 panel uniting SettingsBrainMcpSection (MCP) and SettingsAnkiCard (AnkiConnect).
SettingsFeedsPanel.tsx: 复用 FeedGroups 与 SubscriptionManager，提供 860×620 订阅整理台与分组管理双标签弹窗（`FeedGroupDialog`）及设置页全类型订阅清单与 OPML 导入导出。 Settings › Subscriptions & Folders CRUD panel.
SubscriptionManager.tsx: 更换筛选取消确认。失败项保持选中。仅成功且可恢复的项目进入撤销。跨模态订阅整理台组件（搜索、模态与平台筛选、24h新增/高频未读/已静默/异常沉寂智能筛选、多维排序、整行勾选、全选/反选、就近结果反馈、批量移组/新建分组/标已读/静默/确认退订与一键撤销恢复）。
SubscriptionManagerParts.tsx: BatchAction 决定忙碌反馈。确认区提示不可撤销的订阅。SubscriptionManager 的单行视图（`SubscriptionRow`）、筛选项（`FilterChip`）与底部批量操作坞/撤销条（`SubscriptionBatchDock`）。
subscriptionManagerModel.ts: createRowSearch 在筛选或排序变化后重建索引。输入只做匹配。SubscriptionManager 的纯数据建模、健康分桶与多维排序模块。
SettingsObsidianPanel.tsx: 发现、侧栏「本地文件夹」和设置共用本地文件夹弹窗，支持连续添加多个 Obsidian 仓库或 Markdown 目录，选择后确认并按来源编辑别名和写入偏好。
WeReadSettings.tsx: 书架弹窗与设置复用同步配置。列出暂停和隐藏的书并提供恢复。
SettingsBrainMcpPanel.tsx: 复制连接指引与各工具示例。手动配置和测试默认收起。
SettingsAboutPanel.tsx: 显示图片与书籍资料占用。分开清理。区分阅读和音视频快捷键。支持连点应用图标 5 次解锁「实验功能（Labs）」开关卡片、点击版本号徽标弹出本版更新说明浮窗并在下载/重启前缓存 OTA Release Notes。Standalone Settings › 网络与通用 (proxy, RSS origin, live network diagnostics, optional YouTube WKWebView sign-in/sign-out card, shortcuts incl. T/⌘V/⌘F, cache, data paths with Finder links) and About (native-first dual-track auto-updater with live byte progress bar, disabled 45s stall timeout, AbortController cancel, GitHub fallback, changelog, 使用指南, WeChat & Coffee Reward QR cards).
UpdateWhatsNewCard.tsx: 右下角非模态「Sip 已更新」亮点说明浮窗，按 `version#build` 每版严格只弹一次、支持 Esc 关闭、自动避让 Toast 与随机漫步底部栏、提供「完整更新日志」外链与「知道了」确认。
OnboardingArt.tsx: 原生画布叠加热气、水光、银杏叶和窗外雪。WGSL 绘制翻页。
OnboardingPodcast.tsx: AudioPlayer 播放本地英文示例。字幕点按定位。离页释放。
OnboardingOverlay.tsx: 关于页手动打开四季指南。提供播客试听、海外资讯双语试读、AI 伴读与主题对照。仅点击下载时获取离线模型。
SettingsView.tsx: 搜索框回车直达首项。4 组 10 项全屏设置中心（外观与阅读 / 内容与书库 / AI 与连接 / 系统），顶部内置全局设置搜索索引与一键跳转。
SipShell.tsx: 文章列表用 ⌘F 查找。弹窗接管最上层的操作提示。节目页用 ⌘F 搜索字幕，非编辑态支持 ⌘V 一键直读/预览剪贴板链接，并在窗口回到前台时展示无感剪贴板智能胶囊。裸单键快捷键严格按活跃视图作用域隔离（文章阅读 / 音视频 / 电子书 / 漫步 / 灯箱 / 动态卡片），知识本（含生词拼写）、书架、发现与设置页屏蔽文章/媒体单字母快捷键。全局挂载统一图片 `MediaLightbox`（Esc 最优先退出，支持 `←`/`→`/`H`/`L`/`Home`/`End` 翻页、`=`/`-`/`0` 缩放、`O` 在浏览器打开）。弹窗与全屏灯箱优先于播放器/列表快捷键。`T` 键在阅读与动态页循环切换双语对照模式。漫步视频进入全屏时保留原视图。提示不加装饰圆点。 直接进入阅读，测试窗口可注入海报渲染器。挂载词卡、工具设置、译文、分组管理与统一重命名移组弹窗（`SubscriptionActionDialog`）以及按需触发的全局 `SocialLoginDialog`。弹窗关闭后漫步页响应 `←`/`→`、`J`/`K` 与空格双向切换，阅读器可返回。提示避开翻阅按钮。Borderless desktop workspace shell.

WatchFolders.tsx: 浏览并选择多个目录（支持递归扫描子文件夹）。仅在手动检查时扫描并去重，启动和添加文件夹时不扫描。
WebDavSettings.tsx: 全站多端云同步配置卡片与后台静默同步钩子（useWebDavSync），在设置与书架弹窗复用，支持「云盘文件夹（iCloud / OneDrive / 坚果云本地盘，免密码一键开启）」与「WebDAV（坚果云安全页直达 + 剪贴板填密）」，提供 7 项同步内容范围开关（电子书/订阅分组/播客视频节目/已读收藏/跨模态金句/生词本/AI 阅读记忆）、子文件夹扫描开关与浏览目录入口，已配置时默认收起表单只呈摘要。
WebDavBrowserModal.tsx: 全局云端目录挑书弹窗，支持多级子文件夹钻取、本页筛选、单本「加入并阅读」与多选批量加入书架，兼容 WebDAV 与本机云盘文件夹。
ArtControls.tsx: 卡片与海报共用字体、比例等控件。设置复用开关。

FeedGroups.tsx: 导出 `resolveSiteFaviconUrl`（为 Newsletter/乔木精选/个人 RSS 解析站点 favicon）与 `SubscriptionMark`（首字彩色占位并在原生头像加载完成后无缝覆盖）、`openSubscriptionManager` 与预设状态；侧栏弹窗和设置页共用分组编辑器与全类型重命名/新建分组移入弹窗（`SubscriptionActionDialog`）。

PlaybackControls.tsx: SeekBar 禁用时禁止定位。拖动预览进度，松开定位。节目和朗读共用倍速浮层，分别保存选择。

DeepReader.tsx: 接入共享 `sipTts` 与 `TtsTransportBar`，支持按句拖动跳句、暂停态安全跳转、可搜索音色弹窗、最近 8 组历史、指纹持久化续播与自动跟随开关。
TtsTransportBar.tsx: 零抖动统一朗读控制条，提供可搜索音色触发器、按句 `PanResponder` 进度滑块（拖动预览、松手跳转且保持暂停态）、常驻跟随/定位回读按钮与实时倍速切换，供电子书、文章与精读面板共用。
TtsVoicePopover.tsx: 一站式可搜索朗读语音选择器弹窗（显式滚动高度防塌陷、左对齐锚点），按就绪态优先排列引擎芯片、标记当前朗读引擎、弹窗内直接切换模型与音色、一键直切引擎、未配 Key 引导、最近 8 组「引擎+模型+音色」历史（不含密钥、可清空）、macOS 本机音色加载、无损试听（试听中选音色自动恢复并续播）及全局持久化保存。

StudyDialog.tsx: 章节、字幕轨、补译、校准、校订、导出、下载和队列共用一个弹窗。修改带上字幕版本。
SocialStreamView.tsx: 640 pt 居中纸感动态卡片速览视图。仅在聚合「全部动态」保留轻量「找博主」按钮，自动隐藏 `uid:...`/UUID 内部 ID 并修复时间戳隔点；支持按已订阅平台筛选、`SocialAvatar` 头像角标、长文 5 行收起、长引用 2 行收起、微博截断正文与引用按需点击拉取完整长文（`/social/weibo-hydrate`）、顶栏 `双语 | 中文 | 原文` 模式切换与 4 套排印样式、内嵌 `SocialVideoPlayer`、多外链展示、`MediaLightbox` 全屏多图灯箱、收金句、做海报、自定义 `SipTooltip` 与一键切回三栏精读。
SocialAvatar.tsx: 统一社交作者圆形头像与右下角 11px `PlatformIcon` 矢量平台品牌微角标组件，无头像时降级首字圆标。
PlatformIcon.tsx: 从各平台官网抓取并本地打包的 14 个官方 favicon PNG（X、微博、Bluesky、即刻、知乎、Reddit、GitHub、Hacker News、Mastodon、Substack、V2EX、小红书、Threads、B 站）离线渲染组件，自动为透明底图标补齐浅色衬底，未知平台回退为简洁 Globe 图标。
BilingualArticleBody.tsx: 出版级逐行/逐段双语对照正文渲染组件，纯排/批注/微底及仅中文/仅原文模式合并输出单一原生可拖选 `<TextView>`（同时支持中文译文自由选中、跨段跨语种连续拖选与双语划线高亮），遮罩模式展开后亦使用可拖选 `<TextView>`。
SocialVideoPlayer.tsx: 统一行内社交视频/GIF 播放器，展示视频封面与时长角标，支持即刻 `/social/mediaMeta` 与微博 `/social/weibo-video` 按需解析与过期地址自动续签、行内 NSH `<Video controls>` 播放、右上角呼起 `MediaLightbox` 全屏放大，以及解码受限时自动无缝切换 Safari UA `WKWebView` 内嵌播放或浏览器打开。
MediaLightbox.tsx: 基于 NSH `<Dialog>` 的统一全屏图片画廊翻页（`object-contain` + `pointerEvents: "none"` 穿透空白点关 + `←`/`→`/`Esc`/页码条）与视频全屏播放（含自动 Safari `WKWebView` 降级）灯箱组件。
SocialLoginDialog.tsx: 基于 SipDialog（640px 桌面视口）的跨平台社交登录弹窗：macOS 下 X 与 Reddit 使用支持 Google/Apple 弹窗的独立 `WKWebView` 窗口，Windows 下除即刻外全部使用自动注入 Sip 代理且支持 Google/Apple 弹窗与 `HttpOnly` Cookie 捕获的独立 `WebView2` 窗口；自动检测窗口关闭与网络受阻并保留一键「改用浏览器凭证」兜底。
YouTubeLoginDialog.tsx: 基于 SipDialog 的 YouTube 可选登录弹窗（macOS 内嵌 Safari UA `WKWebView`，Windows 独立 `WebView2` 窗口共享 `Sip/webview2-login` 登录态与 Sip 代理；过滤重定向取消误报），供 `SettingsAboutPanel` 与 `MediaWorkspace` 机器人校验兜底一键调用。
BilibiliLoginDialog.tsx: 基于 SipDialog 的 B 站一键登录弹窗（`passport.bilibili.com`，macOS 内嵌 Safari UA `WKWebView`，Windows 独立 `WebView2` 窗口共享 `Sip/webview2-login` 登录态；过滤重定向取消误报），供 `VideoPlatformHub`、`SettingsAboutPanel` 与 `MediaWorkspace` 调用。
TedLoginDialog.tsx: 基于 SipDialog 与 macOS 原生独立 OAuth 窗口（`auth.ted.com/session/new`，支持 Google / Apple / 邮箱登录）的 TED 登录弹窗，含窗口存活感知轮询、登录后自动同步「TED 最新演讲」最近 8 条双语视频到视听库、非 macOS 降级说明，供 `VideoPlatformHub`、`SocialVideoTab`、`PreviewDrawer`、`DiscoverView` 与 `MediaWorkspace` 调用。
VideoPlatformHub.tsx: 挂载于 `DiscoverView`「视频与播客」Tab 顶部的 YouTube、B 站与 TED 统一入口面板，支持外部指定平台切换与片单导入触发，提供三平台登录态展示、一键导入我的订阅/关注/片单弹窗，以及频道/UP 主与单视频双模式搜索直达 `MediaWorkspace`。
JikeFollowsDialog.tsx: 共享 `SocialFollowsDialog` 实现的即刻、微博、知乎与 Reddit 关注/社区导入弹窗（`JikeFollowsDialog` / `WeiboFollowsDialog` / `ZhihuFollowsDialog` / `RedditFollowsDialog`），支持切换用户与圈子/超话/专栏/社区 Tab、本地实时筛选、单条预览、多选勾选与节流顺序批量订阅。
StatsView.tsx: 跨模态学习统计工作台（全语义配色、880px 统一栏宽、嵌入单行时段栏）。整合播客视频、图书、文章、动态、金句与生词；提供 24 小时 Canvas 生物钟、多模态配比、耳朵/词汇成长、可点回放年热力图与 AI 学习画像。

XBookmarkDeleteDialog.tsx: 基于 SipDialog 的自定义双选删除弹窗（仅从 Sip 移除并记墓碑 vs 同步取消 X 端书签）。
MediaStreamDialogs.tsx: 视听流管理弹窗集合（`MediaLinkImportDialog`、`MediaRenameDialog`、`MediaDeleteDialog`），基于统一 `SipDialog` + `SipDialogFooter`、带边框与剪贴板一键粘贴/清空的链接输入框、实时平台识别微标与支持站点卡片。

[PROTOCOL]: Update this header on change, then check AGENTS.md
