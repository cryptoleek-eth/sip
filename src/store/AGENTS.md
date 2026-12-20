# store/
> L2 | Parent: ../AGENTS.md

selection.ts: 保存选文工具位置。冻结出处、译文和定位。向金句和生词提供同一份选文。
appStore.ts: 缺失偏好回退到默认值。首次同步复用同一请求。visibleArticles 驱动翻篇、预取和当前列表已读。文章与问答状态按 ID 隔离。维护全频道文章流排序偏好（`streamSortMode`/`setStreamSortMode`/`rerankRecommendedStream`/`feedbackStreamArticle`/`queueArticleImpressions`）及 Session 快照分页；导出 `isProviderReadyInSettings` 并在 `syncChatModelFromSettings` 中自动越过未配置 Key 的旧服务商同步到就绪的默认引擎/本机 Agent；启动时同步扫描本机字体并原生注册已导入字体；管理置顶常用本机字体列表（`pinnedSystemFonts`、`pinSystemFont`、`unpinSystemFont`）与五套界面主题及浅色/深色/跟随系统偏好（`setAppTheme`、`setAppColorMode`、`toggleAppColorMode`、`initSavedAppearance`），按收藏、划线或笔记显示保存结果。跨全频道与前后台切换（`handleAppLifecycleChange`）强制刷盘阅读心跳且后台不虚增时长，阅读/切未读实时同步个人源、动态源与本地文件夹侧栏未读角标（`adjustSourceUnread`）；文章与收藏列表支持 `offset` 分页加载（`loadOlderArticles`/`moreArticles`/`pagingArticles`）及 `J`/`K` 按当前可见筛选列表步进预取（`navigateStream`），单源刷新免 `/bootstrap` 直更订阅计数，短摘要个人 RSS 仅后台单次补抓全文。按任务更新时间获取译文，核对单集和字幕版本；`openEpisode` 先置 `episodeLoading` 再写入乐观 stub 并同步后端迁移后的规范单集 ID。`selectArticle` 同步回写后端水合后的正文/摘要/阅读时长/`socialMetaJson` 并导出 `applyHydratedArticle` 供社交长文原位展开。 恢复后只刷新仍在打开的单集。停止后保留已有字幕。按名称跨五类订阅（乔木精选/RSS/动态/音视频/本地文件夹）统一索引分组成员，维护 `subscriptionOrder` 与侧栏四维排序/分组展开记忆（`reorderFeedFolders`/`saveSubscriptionOrderBucket`/`saveSubscriptionOrderMap`/`setSidebarSortMode`/`setSidebarExpandedFolders`/`moveSubscriptionToFolder`）以及书房「收藏」「知识本」最近激活标签页记忆（`lastSavedTab`/`lastKnowledgeTab`/`openSavedHub`/`openKnowledgeHub`），提供 `subscribedQiaomuSources`/`unsubscribedQiaomuSources` 与单体/批量改名移组退订刷新标已读操作，并提供 `searchLibraryFromCommand` / `openArticleFromCommand` / `openEpisodeFromCommand` / `openHighlightFromCommand` / `pendingHighlightFocus` / `openDiscoverPreviewFromCommand` / `openDiscoverBookFromCommand` / `pendingDiscoverQuery` / `pendingDiscoverBookQuery` / `pendingDiscoverReturn` 供 Cmd+K 面板检索直达与预览返回还原。混合节目分页。按本次选择发起转写。 启动直接加载信息流。使用指南由关于页打开。导航、文件夹订阅、未读数、文章与节目、全局图片灯箱状态与控制信号 (`imageLightbox`/`openImageLightbox`/`setImageLightboxIndex`/`closeImageLightbox`/`lightboxNavTick`/`lightboxActionTick`)、按需社交登录提示 (`socialLoginPrompt` / `tryPromptSocialLogin`，仅在未登录或明确会话失效时弹出)、静默开关 (`toggleMuteSocialFeed`) 与单篇链接剪藏直读 (`openSingleUrlInReader`)。维护摘录与生词状态。
bookStore.ts: 提供 `trackBookProgressSave` 串行门禁确保阅读器退出/切书时的异步进度落盘严格先于书架重读与 WebDAV 同步；支持自定义字体导入后即时原生注册与移除（`deleteCustomFont`）。返回原书时用金句位置初始化阅读器。复用原生书籍缓存。详情与书摘共用同一份全书热门榜。分章请求独立。管理本地书架与微信读书状态。按关联书 ID 合并展示两处笔记。
walk.ts: 短暂复用书摘。原生层管理过期时间。与词卡共用生词本。按类型抽取。书摘先选书再选句，避开上本书。保留最近 40 条并以游标支持回看与还原下一条。

walkTranslation.ts: 提供查词原文、显示语言和摘要翻译请求。保护本地笔记。

transcription.ts: 从模型清单和服务状态生成转写参数。Cohere 使用 Sip 独立偏好。

playback.ts: 转发查找字幕动作。 有序字幕二分定位。乱序时顺序查找。接收 SipShell 的快捷键。区分单双击，跟踪系统窗口模式和全屏控制条。

study.ts: 换算字幕时间，识别漏译，核对引用（受 `showCiteStamps` 控制，`T` 快捷键切换），解析章节，输出双语字幕。持有搜索、跟读（`shadowMode` / `shadowTriggerSignal`）与队列状态。
listening.ts: 接收原生播放进度，调度跟读（句末触发 `shadowTriggerSignal`）、循环、定时停止与续播。查词打开词卡时自动暂停，关闭后延时 300ms 防抖恢复（连续点查下一词不闪播），仅恢复因查词暂停的当前节目。
xBookmarks.ts: 维护 X 书签状态、文件夹筛选、忽略列表与删除确认弹窗，驱动删除与恢复流程。
activity.ts: 统一「生成产出」与「后台任务」状态源，聚合后端异步任务（含转写/翻译停止回调）、前端追踪任务与 SQLite 持久化历史（含磁盘富化 `previewUrl`/`fileSizeBytes`/`durationSec`/`aspectRatio`/`hasKit`/`fileExists`），导出 `isDeliverableActivity`、`cleanDeliverableTitle`、`formatActivityMessage`、`dismissActivityEntry`、`clearTaskActivities` 与智能 Tab 路由 `openActivityCenter`。
aiMemory.ts: 透明可编辑的 AI 阅读记忆（MEMORY.md）状态与持久化封装。
featureTips.ts: 持久化语境式轻提示已关闭状态（`dismissedTips`）。
updater.ts: 全局单例自动更新状态机（与页面卸载解耦、NSH 单并发锁、每 6 小时静默周期检查、自动后台下载与 `installOnQuit` 退出静默安装、Stable/Beta 频道切换、平滑下载速度与 ETA、跳过此版本持久化、分类错误诊断与断点续传重试）。
briefingVideo.ts: 今日细品视频早报与实时画报状态及三级预热调度（L1 静默原图预热、L2 每日至多一次自动预制护栏、L3 非阻塞后台制片轮询与活动中心联动）。

[PROTOCOL]: Update this header on change, then check AGENTS.md
