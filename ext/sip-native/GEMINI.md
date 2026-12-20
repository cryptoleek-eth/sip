# ext/sip-native/
> L2 | Parent: ../../AGENTS.md

Member list
Cargo.toml: libloading 加载本机引擎。tempfile 隔离临时目录。链接仓库内嵌的 `ext/subcast-core` 核心库，彻底摆脱外部兄弟目录依赖。 Native nshm crate manifest linking nsh-core 0.9.0, bundled subcast-core, SQLite, HTTP, XML, notify FSEvents watcher, and Tokio runtime.
build.rs: 仅在 macOS 编译 Cookie、PDF、WebKit 视频和原生分镜桥。跟踪画布与角色头文件变化。链接 WebKit、AVFoundation、CoreText 等系统框架。
assets/hackerbooks.bin: 由打包脚本生成，不提交。默认保留全量 15,362 本书目、榜单与话题索引；单本详情与封面首次浏览按需缓存。
assets/starter-books/covers/catalog.json: 记录六张封面的来源、许可与哈希。
src/hackerbooks.rs: 离线读取精简目录与榜单；单本详情（`fetch_detail`）与封面（`fetch_cover`）首次浏览按需拉取并永久缓存本地磁盘。
assets/independent-blogs.json.gz: Gzip-compressed offline catalog of 894 verified Chinese independent blogs with RSS URLs, curated Chinese descriptions, and tags.
assets/bestblogs-wechat.json: 375 BestBlogs free WeChat Official Account RSS feeds with curated 1-sentence Chinese introductions.
assets/qiaomu-source-descriptions.json: 201 Qiaomu Featured source descriptions (132 WeChat, 35 Podcasts, 19 Newsletters, 15 Blogs & News) embedded for instant offline lookup.
src/font_assets.rs: 内嵌压缩默认霞鹜文楷（`wenkai.ttf.gz`），并提供四套可选内置字体的按需镜像下载、SHA-256 校验与本地缓存，供原生界面与阅读器共用单副本。
src/lib.rs: 注册 rss_unsubscribe。声明 activity_history、card_ai、system_fonts、study、http_client、shadow_rpc、pdf_export 与 hn/hn_discussion/weibo/xiaohongshu/zhihu 模块。 转写子进程在窗口启动前分流至各自引擎。 NSH #[native_module("sip-native")] entry exporting SipEngine.request(route, body).
src/activity_history.rs: SQLite 持久化后台任务和 AI 产出。`/activity/*` 提供历史、清理、回填和目录定位。按清理水位扫描 `generated-videos/` 与 `generated-images/`。跳过带 `.pending` 的视频目录。
src/ai_memory.rs: 引导式 AI 阅读记忆生成器（`/ai/memory-generate`），采样本机订阅源、书架藏书、视听节目与近期金句足迹，结合用户勾选的话题/降权/风格偏好与旧版 `MEMORY.md`，由已配置模型生成兼容推荐引擎的规范中文 `MEMORY.md`。
src/bilibili.rs: 原生 B 站视听引擎（WBI 签名与纯 Rust MD5、WebKit `SESSDATA` 登录态校验、我的关注列表分页导入、UP 主与单视频 WBI 搜索、UP 主投稿 Feed 订阅/刷新、单视频导入、本地代理 MP4 播放流、B 站官方/AI 字幕拉取与 DASH 音频下载供 ASR 转写）。
src/local_media.rs: 本地音视频受管资产引擎（APFS clone/原子复制托管与仅引用模式、SHA-256 快速内容指纹去重、后台 ffmpeg 时长与缩略图探测、`hlsproxy::local_file` Range 回环播放、原生系统多选文件选择器、重新定位与 Finder 定位、托管磁盘统计）。
src/generic_media.rs: 通用 yt-dlp 长尾站点视听策略（SSRF/参数注入防护、`--ignore-config --no-playlist` 安全探测、按站点隔离的 0600 临时 Cookie jar、三层自动流路由：Progressive MP4/音频直通 → HLS 动态安全白名单代理 → 720p 限流缓存下载，及 ASR 音频提取）。
src/local_media.rs: 本地音视频受管资产引擎（APFS clone/原子复制托管与仅引用模式、SHA-256 快速内容指纹去重、后台 ffmpeg 时长与缩略图探测、`hlsproxy::local_file` Range 回环播放、原生系统多选文件选择器、重新定位与 Finder 定位、托管磁盘统计）。
src/generic_media.rs: 通用 yt-dlp 长尾站点视听策略（SSRF/参数注入防护、`--ignore-config --no-playlist` 安全探测、按站点隔离的 0600 临时 Cookie jar、三层自动流路由：Progressive MP4/音频直通 → HLS 动态安全白名单代理 → 720p 限流缓存下载，及 ASR 音频提取）。
src/ted.rs: 原生 TED 视听与双语字幕引擎（`ted.com/talks` 最新演讲订阅与登录后一次性自动同步、`ted.com/talks/<slug>` 与 `/topics` 解析、明文 GraphQL `viewer` 真实登录态复核、独立原生 OAuth 窗口配合 Google/Apple/邮箱登录、主题浏览与关键词搜索、离屏 WKWebView 我的片单 JSON.stringify 只读导入、HLS/MP4 代理播放流、官方英中双语时间轴对齐直取与本地音频提取）。
src/youtube.rs: 原生 YouTube 账号与搜索扩展（复用 WebKit Cookie 会话与离屏兜底实现「我的 YouTube 订阅频道」一键导入，以及频道/单条视频双模式搜索直达 MediaWorkspace）。
src/system_fonts.rs: 使用 `cosmic_text::fontdb` 扫描本机已安装字体，解析中/英家族名、按用户自装与 CJK 支持度分级缓存，并提供受白名单约束的本地路径查询供 WKWebView 安全加载。
src/http_client.rs: 5 秒 TTL 动态系统代理感知 HTTP 客户端中心（对接 `subcast_core::net::effective_proxy`，`socks5`→`socks5h` 远端 DNS、`NoProxy` 与失效缓存刷新），供 RSS、社交、WebDAV、书籍刮削与卡片绘制共用。
src/shadow_rpc.rs: 暴露 `/media/shadow/{status,start,level,clear,hear,stop,open-mic-settings}` 接口，桥接 `subcast_core::shadow` 本地与云端（DeepSeek/豆包/OpenAI）跟读打分。
src/macos_pdf.m: macOS Objective-C 离屏 `WKWebView` + `NSPrintOperation` A4 PDF 渲染桥接（禁用脚本、44pt 页边距、主队列安全释放与 30s 超时保护）。
src/video_gen.rs: `/ai/video-{start,status,cancel,export,reveal}` 的任务入口。按编号返回进度、预览和成片路径。
src/video_pipeline.rs: `run_video_pipeline` 为分镜与舞台传入同一创意偏好。记录阶段耗时，验收后写入成片记录。
src/video_output.rs: 统一录制、验收和交付。按出错时刻补画一镜。局部修复失败才改用内置舞台。
src/video_director.md: 指导原生分镜选题、取证、艺术定调和复核。由 video_editor 编译进提示词。
src/video_direction.rs: 自由分镜按媒介设计动作。StageBrief 传递完整风格与实测起音。带图镜头保留取景。无图旧稿的笔记另列备查，脱离重绘时间轴。
src/macos_video_figure.h: 用关节姿态和步态绘制原生线描人物。macos_video_studio.m 传入脚底坐标与动作。
src/video_editor.rs: 提取正文。自由创作分开记录事实和拍法。校验引用、数值和素材。早报按条目绑定图片和片尾。
src/video_prompt.rs: 镜号兼容非负整数，写回字符串。screenFacts 保存可选事实。visualBeat 保存拍法。定义素材、全图意图与封面时刻。`ReviewFrames` 统一抽帧时刻和原镜号。
src/video_inference.rs: `run_video_llm` 调用流式模型，响应取消与超时。可选视觉模型审阅镜头拼图。
src/video_research.rs: 仅用获准公开的关键词检索维基百科、Crossref 和 Europe PMC。返回编号摘录。`research.md` 记录来源与素材许可。
src/video_commons.rs: 按域名和许可筛选 Wikimedia Commons 素材。仅收录符合条件的公有领域或 CC0 文件。FFmpeg 离线截取无声短片。
src/video_assets.rs: 在配音时补绘缺少画面的镜头。将原文图片、可选生成图和本地字体写入任务目录。
src/video_review.rs: 录音前检查主副语言。`reconcile` 对照原文和检索资料校正论断、画面事实和冲突的拍法。保留原镜顺序。
src/video_speech_track.rs: 同一音色最多并发合成四镜。按实测音长和停顿排镜。无声模式单独估时。
src/video_alignment.rs: 启用且已安装强制对齐时，按镜分窗匹配原词起音。校验失败的镜头保留估时。
src/video_audio.rs: 合成立体声转场音效与氛围声。混音时随旁白压低背景音乐。输出时按帧数固定音轨终点。
src/video_reuse.rs: 换画幅、重拍、换风格与精修复用旧素材和混音。保留人声校准起音。改稿或缺配音时重新录音。
src/video_studio.rs: macOS 原生渲染最多并行编码三镜。按绘制代码、镜头内容与帧数复用缓存。先输出首镜预览，再合并全片与音轨。
src/macos_video_canvas.h: 计算标题与图片边界、取景和纸色渐变。提供 sRGB 绘图和字色校正。
src/macos_video_layers.h: SipStudioPlate 的图层绘制。向量图避让文字。插图和媒体使用画布边界。
src/macos_video_studio.m: `sip_studio_clip` 编排标题和双语时间窗。跨画幅时保护原图。合成图层后编码 H.264。单独绘制封面。
src/video_custom.rs: `design_stage` 按 StageBrief 生成或重绘舞台。作品卡只用风格短名。StagePreview 合并补画并复检故障时刻。只把选定稿的角标配色写入录制页。
src/video_stage_audit.rs: 记录失败采样序号。比对可见文字与分镜。核实多帧重复的日期和计量疑点。单独传递本稿的角标配色。
src/video_captions.rs: 按起音配对完整语句与分句停顿。旧稿按唯一原话或唯一问句定位。自由舞台与 SRT 共用译文配对判定。舞台为未配对长单句保留整句、分段和主字幕省略的尾标点。
src/video_stage_runtime.rs: 在作者脚本前注入 `SipStage` 轨迹与图表。只给可见字幕预留空间。转义角标配色和图片数据。补画层记录镜号。
src/video_stage_seek.js: 只在录制出错时试绘同镜前后时刻。两侧都成功才在一帧内重采样。
src/video_stage_media.js: 对要求全图的本地图片校正取景和推近边界。其他镜头恢复原样。
src/video_stage_text.js: 本帧修正误填的裸数字宽度。单位按字形共同高度避让斜切数字。拼图和录制按时间窗、位置和原色匹配角标。坐标容许浮点舍入误差。绘制后立即恢复字色。
src/video_stage_clock.js: `shot` 定位当前镜。 `time` 查询任一镜原词起音。 `track` 用保形三次插值维持跨镜速度。
src/video_storyboard.js: 用分镜和本地插图补画指定镜头。其余镜头保持原时间轴。无可用舞台时绘制全片。
src/video_caption_hud.js: 自由舞台逐帧绘制字幕和进度。未配对的长单句先试排整句。超限时按两种语言共有的唯一停顿和实测起音试排。译文超过两行或合排超高时保留原分段。字体加载后重测。译文退场时保留主字幕基线。
src/video_stage_audit.js: 预检记录失败采样与排版问题。跨时刻复核字幕遮挡和离屏纹理灰底。三帧确认顶角小字对比度不足后，借用同位置的清晰字色。若角标跨镜延续，用剩余采样复核转场。每次预检最多读 12 次贴图和 64 次局部底色。
src/video_webkit.rs: 多窗口录制与 FFmpeg 封装。Canvas 单窗口绘制。按实际写入帧统计重采样。传回脚本故障时刻。
src/video_frame_pipe.rs: 后台按序写入 FFmpeg。跨窗口逐字节比对首尾帧与整秒帧。核对总帧数。
src/macos_video_render.m: WKWebView 等待换镜图片解码。回传实际故障帧号。后台提交 RGBA 帧与重采样标记。
src/video_delivery.rs: `inspect` 解码成片，抽查镜头中点和音轨峰值。`deliver` 将单片 DESIGN.md、script.md、封面、字幕、旁白、分镜、来源、文案和检查结果写入 `kit/`。
src/pdf_export.rs: 暴露 `/export/pdf` 串行化生成 A4 PDF 与 `/export/annotated-pdf` 保存无损增量带批注 PDF 至下载文件夹。
src/pdf_layout_model.rs: 按需下载与 SHA-256 校验 67MB `PP-DocLayoutV3-FP16-ONNX` 本地深度版面模型（`/pdf/layout-model/{status,ensure}`）。
src/router.rs: 后台预取关闭 markRead。按文章 ID 标已读。入库后再统计未读数。`/rss/article` 移除短摘要个人 RSS 的同步整源重拉阻塞以保障本地亚毫秒直出；`/rss/articles` 支持 `offset`+`hasMore` 分页；`/rss/personal/refresh` 与 `/social/refresh` 直接返回 `personalFeeds`。暴露 `/fonts/system`、`/fonts/builtin/{status,ensure}` 与 `/books/font/{import,delete}` 字体端点；将高并发只读查询切至 `state.rss_read()` 只读池。将 /media/study 交给 study 模块。注册 `/media/shadow/*` 跟读打分与 `/export/pdf` 原生 A4 PDF 导出端点。 恢复字幕时排除同一集的转写和翻译。分派缓存读写与转写控制。接收分组排序（含 `/rss/folders/reorder` 与 `/rss/subscriptions/order`）与分页参数。注册 `/article/bilingual-translate` 段落批量双语翻译端点、`/rss/personal/restore` 订阅撤销恢复与 `/rss/sources/batch-read` 批量标已读、`/social/jike-following`、`/social/jike-video`、`/social/weibo-following`、`/social/weibo-video`、`/social/weibo-hydrate`（及 `/rss/article` 微博截断长文自动按需水合）、`/social/zhihu-following`、`/social/xhs-hydrate`（及 `/rss/article` 小红书存根按需水合）与 `/hn/*`（榜单、讨论缓存、AI 总结、评论翻译）端点。提供 `/ai/stream`（支持 `offset` 增量 delta）队列状态、`/ai/cancel` 任务取消与 `/agents/models`、`/agents/pool/{status,reset}` 路由。 JSON-RPC route dispatcher connecting TSX UI calls to RSS, HN, Discovery, and Media/AI handlers. 微信读书按 bookId 取简介与目录，按 chapterUid 取热门榜。
src/state.rs: 打开单集库后注册快照触发器；`#[cfg(test)]` 下 `sip_data_dir()` 自动隔离至进程独立临时目录并跳过旧库迁移/文件监听/MCP 端口占用，杜绝单测污染真实用户库。Process-global Tokio runtime, SipRssDb WAL 读写分离连接池（`rss_db` + 3 只读连接 `rss_read()`）, SubCast CoreCtx, 0600 local API key store (`keys.local.json`), bounded 512-entry in-memory preview article cache & unified `resolve_article`/`resolve_article_or_cache` resolver, live LLM delta（`read_stream_from`）& queue status stream hub (`LlmStreamSink` / `streams` / `stream_statuses`), translation abort registry, and background task progress registry.
src/rss_unsubscribe.rs: 单条、批量和同步退订共用事务。保留用户收藏、批注或讨论过的原文。
src/rss_db.rs: 按文章 ID 批量已读。退订交给 rss_unsubscribe。订阅流隐藏已退订的源。配置 SQLite `cache_size`/`mmap_size`/`temp_store=MEMORY` 与 `open_readonly` 只读工厂，启动幂等迁移旧 `rss.t5t6.com` 微信公众号订阅至 BestBlogs 源并清空旧错误，维护 `articles_fts` / `highlights_fts` FTS5 trigram 全文索引与触发器、`list_articles_paged` 偏移分页及零 Schema 迁移的 `FTS5 + 零分配 INSTR/LIKE 正文与作者短词/混合词融合召回`、批量高亮聚合查询、`upsert_articles` 微博/X Article 已水合长文防降级保护，并持久化 `english_font_family` / `english_font_size_offset`、分组顺序、订阅桶手动排序（`subscription_order`）、侧栏排序与展开记忆（`sidebar_sort_mode`/`sidebar_expanded_folders`）、各频道倍速和精读语速、外文默认双语模式/排印顺序/样式配置，以及 `hn_origin`/`hn_source_mode` 与 `hn_discussions` 讨论缓存表，并聚合 `PersonalFeed` 入库时间与内容活跃度及支持事务级批量退订/恢复/标已读。 Local SQLite persistence for personal RSS feeds, cached Qiaomu/personal/Obsidian articles, unified article_meta (labels/docNote/triage), read/bookmark markers, W3C-extended highlights, local `behavior_events` signals, persisted article AI chat histories (`article_chat:{id}`), article XHS card caches, and SipSettings.
src/obsidian_db.rs: 保存本地文件夹、划线和笔记。重命名只更新数据库。取消订阅保留笔记。
src/obsidian_source.rs: 读取 Obsidian 目录建议，提供 macOS (`osascript`) 与 Windows (`rfd` 独立 STA 线程 `IFileOpenDialog`) 原生文件夹选择器及跨平台路径归一化（去除 Windows `\\?\` 逐字前缀）。确认后索引 Markdown 与划线。监听文件变化，按偏好写回。
src/query_dsl.rs: 解析文章搜索、划线筛选和导出条件。
src/readability.rs: 统一三层网页正文提取引擎（Layer 0 微信/GitHub/Substack/arXiv 站点特化提取器 → Layer 1 纯 Rust HTML5 DOM `dom_smoothie` 评分与懒图/相对链接归一化 → Layer 2 macOS 离屏 `WKWebView` 注入离线打包 `Defuddle` 兜底），供 RSS/HN 原文正文、社交链接剪藏与 X 书签外链归档共用。
src/web_clipper.rs: 本地优先网页剪藏器（`/clip/url-to-folder`、`/clip/folder/{get,set}`），抓取外部链接为 Obsidian Web Clipper 格式图文 Markdown（含 YAML frontmatter 与本地化下载图片至 `assets/<slug>/`），自动挂载为本地文件夹源并即时索引。
assets/sip-defuddle.js.gz: Gzip 预压缩的离线 Obsidian Web Clipper `Defuddle` 浏览器引擎（由 `book-engine/build-defuddle.mjs` 生成）。
src/weread_sync.rs: 同步书架、进度和笔记。唯一书名匹配到本地书。按章节获取热门划线。
src/web_archive.rs: Pure-Rust Monolith-inspired single-file offline HTML archiver with bounded Base64 image inlining served via `/archive/{id}`.
src/ambient_brain.rs: Local privacy-first bilingual CJK/EN cross-modal hybrid search across highlights, full-history articles, books, Obsidian notes, and ALL SubCast media episodes (including `tr_cache`/`title-zh` Chinese translated titles and transcript/guide/deep-read bodies, with exact + multi-token + bigram IDF cosine + RRF fusion) and Ambient Connections recommender while reading.
assets/assets-manifest.json: 核心打包资产（词典、电子书引擎、离线脚本）的 SHA-256 与字节大小校验清单，构建期校验并内嵌进 `diagnostics.rs`。
src/capabilities.rs: 单一能力注册表（统一维护 9 项读写能力元数据、权限级别、输入 Schema 与调度执行），同时服务 `mcp_server`、`router` 与前端自检。
src/diagnostics.rs: 结构化错误码枚举（`SipErrorCode`）与零泄露本地健康自检引擎（`/diagnostics/run`，核验数据库、内嵌资产清单、MCP、同步、AI 引擎与动态代理并输出脱敏 Markdown 报告）。
src/mcp_server.rs: Embedded local MCP 2025-03-26 JSON-RPC 2.0 Streamable HTTP server (`127.0.0.1:41937/mcp`) backed by `capabilities.rs`, persistent read/write Bearer token separation (`mcp-tokens.json`), and `/api/x-bookmarks/*` Clipper gateway.
src/rss_api.rs: 正文补全只更新内容。路由决定是否写入已读。Qiaomu RSS public API client (https://rss.qiaomu.ai), priority-ordered full-text RSS 2.0/Atom 1.0 XML parser (content before summary + multi-node CDATA/XHTML), non-mutating RSS feed preview, and OPML 2.0 import/export.
src/discovery.rs: Offline/online discovery catalog unifying Qiaomu featured feeds (with `lookup_qiaomu_source_description` over 201 curated intros), BestBlogs-backed WeChat RSS (375 accounts with curated intros and `lookup_bestblogs_wechat_for_legacy_t5t6` migration resolver), 894 verified independent blogs with curated intros, and SubCast video/podcast picks.
src/english_study.rs: 英语学习后端引擎（`/study/scan-words` 100% 离线 SQLite 词典 8 级考试标签+词频+FSRS 生词本回显扫描、`/study/known-words/*` 已认识词表维护、`/study/analyze-sentence` 长难句主干/意群/从句/阅读难点结构化剖析、`/study/word-tips` 去幻觉 AI 词根/辨析/CEFR 记忆技巧）。
src/knowledge.rs: 汇总文章、书籍和媒体划线。内嵌预编译 SQLite 只读词典索引 `assets/dict/en.sqlite.gz`（零 JSON 启动解析、mmap 亚毫秒查词）。生词与原句出处一起保存。
src/card_ai.rs: 小红书知识卡片统一 AI 提炼引擎（`cardsProvider`/`cardsModel` 场景路由、固定系统提示词复用 Claude 温进程、本机 CLI Agent 180s 协作式超时取消、容错流式 JSON 解析与历史机械切片缓存自动识别自愈）。
src/cards.rs: 将文章、社交动态、预览剪藏、电子书和播客分页绘制为小红书 3:4 知识卡片（委托 `card_ai` 执行 AI 提炼并杜绝机械回退切片污染持久化缓存，支持结构化社交引用/外链/多图提取与防盗链 Referer 下载）。复用 card_art 字体与绘图函数。
src/models_catalog.rs: Remote LLM catalog fetcher (`/settings/fetch-models`) querying Google Gemini native `/v1beta/models` (with `models/` normalization, pagination, filtering & Gemini 4 newest-first ranking), OpenRouter, OpenAI-compatible gateways, Anthropic, and Ollama `/api/tags`.
src/recommend_pool.rs: External discovery candidate pool (unsubscribed Featured/WeChat/894 Independent Blogs, 62 SubCast Video/Podcast picks, and embedded Hacker Books rankings) backing infinite "换一批" rotation.
src/daily_briefing.rs: 合并离线与生成结果后再补译标题。「今日细品」每日 3 篇必精读 + 10 条事件聚类速览引擎（`/recommend/daily-briefing`、`/recommend/briefing/mark-read`），结合本机阅读画像、短讯/版本日志前置过滤、多源事件合并与按日 SQLite KV 缓存，支持 AI 编排与离线引擎优雅降级。
src/reading_cache.rs: 按账号和书籍隔离资料、目录与热门划线。汇总并清理原生缓存。
src/transcript_history.rs: 保存字幕来源选择、时间映射和手动偏移。 字幕覆盖前保存每集上一版。事务交换字幕、译文、导读与精读。随单集删除快照。
src/transcription.rs: 约束单集任务并发。按阶段上报进度与剩余时间。转发停止和分段暂停。
src/media.rs: 返回字幕版本和离线路径，并在单集迁移后经 `resolve_episode_id` 自动跟随规范 ID 防止孤儿写入。补译时只合并同版目标行。 单集详情返回上一版标识。同一单集共用转写任务。重新识别跳过共享字幕。按发布时间混排节目。分开本地模型与云端配置。精读长文按 articleProvider 路由并归一化 Gemini 设置，支持本地 Agent 模型拉取、真实对话级连通性测试（`test_llm_provider`）、`resolve_scenario_provider` 未就绪服务商自动降级默认引擎、`translate_titles` 支持 `titleTranslateMode`/`titleProvider` 可配置 AI 批量标题翻译与谷歌回退、池状态/重置与任务取消；`ask_article` 自动注入 `hn_discussions` 社区讨论与精选评论上下文；`resolve_video_stream` 支持 `native-hls`/`proxy-hls`/`mp4` 分级解析。 SubCast bridge for live YouTube/Apple Podcasts search, show preview (keep_preview), two-way community shared transcripts/translations/deep-read articles/guides, progressive batch subtitle translation & single-line retranslate, cached bilingual list titles, multi-engine ASR (with qwen3-asr default + CrispASR prewarm), AI deep-read/guide/Q&A, local CLI agents, TTS preview, and unified settings (merging user-added custom provider models + crispasrInstalled).
src/book_db.rs: 新增 `english_font_family` / `english_font_size_offset`、WebDAV 同步字段、同步墓碑表与释放本地缓存。Local SQLite persistence (`sip-books.db`) for Bookshelf items (including rich metadata & attached audio paths), reading progress/timer, named bookmarks, per-book AI chat sessions & drafts, 20 custom quick prompts, appearance/watch-folder preferences KV, and 6 bundled public-domain starter EPUB seeding with deletion guard.
src/webdav_client.rs: 统一同步传输层（SyncTransport），封装纯 Rust RFC 4918 WebDAV 客户端（含并发限流与坚果云 429 退避）、零配置本机云盘文件夹驱动（LocalSyncClient 原子写入）与 macOS / Windows 跨平台云盘目录自动探测（iCloud/坚果云本地盘/OneDrive/Dropbox/Google Drive）。
src/app_sync.rs: 同步退订以本机源 ID 记录远端删除时间。全站多端数据同步引擎（`_sip/sync/*.json`），基于 `SyncTransport` 实现订阅源与分组、播客/视频节目（`subcast-core`）、文章已读/收藏/元数据、跨模态金句划线、生词本 FSRS + 已认识词、AI 阅读记忆（`MEMORY.md`）与白名单安全设置（`settings.json`）的语义级无冲突合并、墓碑防复活与每域 ETag 快路径。
src/book_webdav.rs: 全站与书籍云同步统一编排引擎（同时支持本机云盘文件夹与 WebDAV 且数据格式 100% 互通），按 `AppSyncScopes` 调度书籍原件/进度/书签/划线/伴读与 `app_sync` 六大域同步，并以 `index.json` 的 `app_revision` 保持闲置态 1 次 `HEAD` 请求零传输快路径。
src/test_state.rs: 在独立目录初始化运行时、书籍库、订阅库和媒体库。仅供测试。
src/media_request_tests.rs: 本机模型记录播客请求。核对模型覆盖、个人偏好和长文片段还原。
src/webdav_tests.rs: 本机 Mock WebDAV 与本地云盘双端集成测试，覆盖书籍无冲突合并、按需下载、网盘新书发现、墓碑删除、1 请求 ETag 快路径以及全站六大域双端同步合并与冲突保留。
src/book_meta.rs: 查找作者和封面。按目录及子文件夹递归检查新书（跳过隐藏目录与包目录），以文件指纹和内容去重。
src/book_extract.rs: 纯 Rust 零新增依赖 EPUB/CBZ 内嵌元数据与 5 级封面提取器，在本地复制/软链/文件夹导入时自动提取封面与作者，并在 `/books/list` 自动补全存量缺失封面。
src/book_read_along.rs: Local audiobook attachment (`mp3`/`m4b`/`m4a`/`wav`/`ogg`/`flac`) and companion `.srt`/`.vtt`/`.lrc` timestamp cue parser backing Read-Along sync.
src/kindle_sync.rs: Bidirectional Kindle/KOReader synchronization engine parsing KOReader `.sdr/metadata.*.lua` and bilingual Kindle `My Clippings.txt` via SSH, USB, or local file with highlight deduplication and KOReader progress pushback.
assets/sip-joka.js.gz: Gzip 预压缩的内嵌 Joka 渲染器和授权声明。由 book-engine/build-joka.mjs 生成。
src/book_server.rs: /joka/ 为海报提供本机页面、预压缩脚本和共享标志。/fonts/ 与 /fonts/system/ 提供默认文楷、按需缓存内置字体及本机白名单字体直出。/hackerbooks/{id} 按需拉取并永久缓存封面缩略图。/yt-embed 提供含 `strict-origin-when-cross-origin` 与 `YT.Player` 双向桥接的 YouTube 内嵌播放器宿主页。Zero-CORS Tokio HTTP/1.1 loopback asset server (`127.0.0.1:0` + random session token) serving gzip-precompressed Foliate/PDF.js/TextBook engine, fonts, cover images, HTTP Range-streamed book & audiobook files, allowlisted `/img-proxy` and Safari-header/HLS `.m3u8` URI-rewriting/streaming `Range`/`206` `/media-proxy/*` (weibo/x/wechat/bluesky/jike/xiaohongshu/bilibili/threads/pixiv/zhihu/reddit/github/v2ex), and root-allowlisted `/vault-asset` local Obsidian images.
src/book_ai.rs: translateOnly 区分短选文翻译与查词；Google 翻译采用「动态代理直连重试 → SubCast/Relay 双轨兜底 → 内嵌离线词典兜底」三级容灾，AI 划词翻译遵循 `bilingualProvider` 场景路由。Book AI Companion streaming Q&A, local smart note-title extraction, Google Translate + AI context-aware lookup/translation, AnkiConnect (`127.0.0.1:8765`) live sync, and Obsidian-compatible `type: reading-note` Markdown exporter.
src/book_discovery.rs: Three-source book discovery client for personal Hacker Books lists, Project Gutenberg OPDS search & EPUB import, and Qiaomu Ebook Library (`ebook-mcp.qiaomu.ai`) with 0600 refresh token & SHA-256 verification.
src/book_tools.rs: Local book/cover/font importers & font deletion (`import_custom_font`/`delete_custom_font`), native read-only `rusqlite` Calibre `metadata.db` searcher/importer, wireless Kindle delivery (KOReader & Native with USB pairing & offline EPUB→AZW3 conversion), and macOS native `say` + unified TTS synthesis.
src/recommender.rs: Pure-local privacy-first cross-media recommender (`/recommend/feed`, `/recommend/event`) with bilingual CJK+EN tokenizer, TF-IDF cosine similarity, Bayesian source affinity, media-aware decay, MMR diversity reranking, 15% serendipity exploration slots, and explainable local reason tags.
src/stream_ranker.rs: Local-first personalized stream ranker powering `/rss/articles` (`sort=recommended`) and `/recommend/impressions` with bilingual concept bridge, Okapi BM25 + Cosine RRF fusion, 60s cached user profile, gravity time decay, Thompson Sampling source exploration, 48h cross-source consensus boost, impression decay, MMR diversity + sliding-window source scatter, and session-snapshot pagination.

src/weread_policy.rs: 按书记录暂停或隐藏。恢复时保留旧笔记。
src/walk_translation.rs: 漫步、标题、文章和 HN 评论共用翻译缓存。按 bilingualProvider 与 bilingualModel 选择模型。按句切分超长段落，缺片时保留空位。免费引擎补译失败项。
src/card_art.rs: 共用字体、颜色、文字度量、绘图与 PNG 编码。
src/quote_poster.rs: 为无浏览器测试提供原生图片渲染。独立保存接口按用户选择写入图片。

src/cohere.rs: 复用音频缓存。按语音段暂停和继续。按需下载并 SHA-256 校验运行库及权重。获取音频，启动识别并写入字幕。

src/cohere_worker.rs: 直接从本地引擎目录加载签名的 transcribe.cpp 动态库（零临时写盘）。切分语音，把词时间换算到整期时间轴。

assets/transcribe-macos-arm64/: 保存 Apple 芯片引擎声明（NOTICES.txt），动态库按需下载缓存至用户数据目录。

src/study.rs: 复用 SubCast 的字幕轨、章节、自动校准、离线下载和片段识别。按版本写入单句校订，按播放时间提取原声。
src/social.rs: 全平台连接器注册表（X / 微博 / Bluesky / 即刻 / 知乎 / Reddit / GitHub / Hacker News / Mastodon / Substack / V2EX / 小红书 / Threads / B 站 / RSSHub），含微博/知乎/小红书原生引擎委托、Reddit 原生 WebKit Cookie 登录态 JSON API + 离屏 WKWebView 同源兜底 + 自建 RSSHub 四轨解析、小红书 30 分钟全量刷新冷却、即刻 `api.ruguoapp.com` Token 直连与自动刷新、即刻全站搜即友与圈子、`/topic/:id` 圈子订阅、关注列表导入（`/social/jike-following`）及 `/1.0/mediaMeta/interactive` 视频地址解析（`/social/jike-video`）与转发媒体提取、`zhihu:column:` 专栏解析、GitHub/V2EX/Substack 免登录原生解析、`SocialPostMeta.hn` 扩展字段、HN 委托 `hn`/`hn_discussion` 双轨引擎与单篇剪藏、`/social/clip-url` 单篇正文抓取、统一社交/文章 AI 上下文格式化（`format_article_content_with_social` / `build_article_ai_material`）、委托 `social_discover` 提供全平台精选与 GitHub/Reddit/B 站实时账号搜、及 `social_filter` 安全过滤、搬运/粉丝标注、跨平台本尊混排与可扩展 `limit` 深搜支持。
src/social_discover.rs: 全平台探索发现与统一内容检索模块，维护 14 个平台 100+ 高质量热门精选账号（`curated_social_picks`）、5 套跨平台「主题一键订阅包」（`/social/starter-packs`）、GitHub/Reddit/B 站免登录或登录态实时账号检索，以及统一平台帖子/视频/仓库内容检索端点（`/social/search-content`：HN Algolia、Reddit、Bluesky、GitHub、B 站、YouTube、公众号）。
src/weibo.rs: 微博原生引擎，支持 Cookie 登录态真实校验（`fetch_weibo_current_user`）、桌面/移动与 `$render_data` 四级兜底长文水合及单篇按需展开（`weibo_obj_needs_longtext` / `hydrate_weibo_article`）、微博超话时间线（`fetch_weibo_supertopic`）、桌面全站搜博主与超话（`/ajax/side/search`，识别认证状态并支持可配置抓取条数）、关注与超话分页批量导入（`list_weibo_following`）、单条微博结构化剪藏（`clip_weibo_single_post`）及过期视频地址按需刷新（`resolve_weibo_video_for_post`）。
src/wechat_mp.rs: 微信公众号三轨订阅引擎，粘贴任意 `mp.weixin.qq.com/s/...` 文章链接自动提取 `biz`（`fakeid`）、公众号名称、头像与数字 ID，轨道 1 自动探测自定义桥接（`we-mp-rss`/`wewe-rss`）及默认公共源，轨道 2 复用本机 WKWebView 扫码登录个人订阅号后台直连 `appmsg`/`appmsgpublish`/同源 XHR，轨道 3 支持极致了数据（`dajiala.com`）`post_history` 稳定兜底、免费余额检测与批量刷新 4 小时防重复扣费保护。
src/xiaohongshu.rs: 小红书原生 WKWebView 引擎，提供 2.5s 串行请求门禁、15 分钟验证码熔断器、6 小时 `xsec_token` 缓存、登录态博主搜索（`search_xiaohongshu_live`）、主页笔记存根流（`fetch_xiaohongshu_user`，未登录保留 RSSHub 兜底）、单篇笔记按需水合（`hydrate_xiaohongshu_article`）与剪藏解析。
src/zhihu/: 知乎原生与 WKWebView 双轨引擎目录模块（3 个子文件：`mod.rs`、`feeds.rs`、`social.rs`，详见 `src/zhihu/GEMINI.md`）。
src/social_filter.rs: 非 AI 确定性社交安全过滤与跨平台排序引擎（Unicode 数学花体/全角/繁简归一、Bluesky ATProto `labels` 识别、X 原生 `possibly_sensitive`/媒体警告识别、NSFW 账号/帖子分层规则打分、X 随机数字垃圾小号过滤，以及粉丝量解析、搬运/后援会降权与跨平台 Top-1 保底混排）。
src/hn.rs: Hacker News 双轨引擎核心模型、主题元数据、升温榜/产品雷达/最佳评论启发式算法，以及云端快照（`hn.qiaomu.ai`）+ 本机 Algolia/Firebase 兜底榜单拉取。
src/hn_discussion.rs: Hacker News 讨论与前 24 条评论双轨拉取、SQLite `hn_discussions` 持久化缓存、本机 AI 中文讨论速读生成、批量评论中文翻译、单帖剪藏及 AI 伴读上下文格式化。
src/x_client.rs: X Cookie 直连 GraphQL 引擎（UserByScreenName、UserTweets、Bookmarks、DeleteBookmark、TweetResultByRestId）、统一 X Article 长文 DraftJS 富文本/内嵌配图提取与 `/rss/article` 按需水合（`extract_x_article`、`needs_x_article_hydration`、`hydrate_x_article`）及单帖结构化剪藏（FxTwitter → 官方 Syndication → GraphQL 三级提取 MP4 视频流/多图/引用/外链卡片），适配 2026 `/core/` 用户资料与 `/avatar/image_url` 头像路径、`video_info/variants` MP4 视频流提取、`t.co` 外链与 Link Card 展开，内置动态 queryId 自愈、四道防风控护栏（缺失头像或过期代理缓存自动跳过冷却）及 `social_filter` 敏感推文/账号元数据过滤。
src/wk_cookies.rs: 封装跨平台原生 WebView 会话（macOS WKWebView + Windows WebView2 `CookieManager` 读取清理、代理参数注入 `format_chromium_proxy_arg`、离屏 `fetch_page_via_wkwebview` 提取、`supports_native_cookie_capture` 能力标记、公众号 URL token 解析与原生登录窗口 `native_login_last_error`/`native_login_current_url`），自动提取 X / 微博 / 即刻 / 知乎 / 小红书 / Reddit / 微信公众号后台 / YouTube / B 站 / TED 登录态。
src/windows_cookies.rs: Windows 原生独立 WebView2 登录窗与 Cookie 桥接（专用 STA 线程、`ICoreWebView2EnvironmentOptions` 自动注入 Sip 生效代理、`ICoreWebView2CookieManager` 读取/清理 `HttpOnly` Cookie、原生允许 Google/Apple `NewWindowRequested` 子弹窗与中文加载失败诊断页）。
src/word_atlas.rs: 词光（Word Atlas）富媒体词典增强层，通过 `https://words.qiaomu.ai` 懒加载并持久化缓存轻量索引、批量缩略图元信息查询（`/vocab/atlas/batch`）、词条分块、512px WebP 插画、英美/例句 MP3 音频及交互音效（`/vocab/atlas/sfx`），结合本地 SQLite 词典做词形还原匹配。
src/macos_cookies.m: macOS Objective-C WebKit 桥接，主队列安全读取/清理 `WKWebsiteDataStore.defaultDataStore` Cookie 与存储，提供按目标站点动态设置 `Referer` 的 `sip_wk_fetch_page_json` 离屏 SPA 页面提取，以及带完整 `WKUIDelegate` 子弹窗与 `WKNavigationDelegate` 加载失败中文诊断页支持的原生 OAuth 登录窗口（`sip_open_native_login_window`/`sip_close_native_login_window`/`sip_native_login_last_error`，支持 X 与 Reddit Google/Apple 登录弹窗）。
src/stats.rs: 聚合播客视频、电子书、微信读书、文章、动态、金句与生词数据。记录跨模态学习心跳并生成 AI 学习画像。

src/x_bookmarks.rs: X 书签 SQLite 持久化（元数据、墓碑防复活、待取消队列、多账号状态）、多格式 JSON 标准化解析、推文/X Article 富文本渲染与结构化 SocialPostMeta（含旧书签图片兜底补全）。

src/x_sync_sources.rs: 零外部 CLI 依赖的 X 书签同步引擎（Sip 原生 X GraphQL 书签拉取与取消收藏、官方 X API v2 OAuth 2.0 PKCE 本机回调、JSON 文件导入、外链正文抓取离线归档）。

## 讲解视频

- 新建任务时，`video_editor::brief` 与 `build_director_guidance` 共同指导分镜。配音时长决定镜头边界。
- macOS 新建讲解视频默认自由定制。快制、预览和视频早报显式使用原生分镜。原生分镜用 `colorScript` 和单镜 `design` 定义构图与运镜。
- 自由舞台按口播时序生成离线 HTML。画面可跨句延续。换风格和精修走 WebKit 渲染路径。
- 两条路径共用成片验收。任务交付后移除 `.pending`，历史扫描才收录 `video.mp4`。

[PROTOCOL]: Update this header on change, then check AGENTS.md
