# api/
> L2 | Parent: ../AGENTS.md

client.ts: getArticle 允许后台预取关闭 markRead。batchMarkArticlesRead 按文章 ID 写入。视频接口传递原文、联网授权和编辑参数，查询首镜、耗时与发布素材。提供 `generateAiMemory`（`/ai/memory-generate`）按引导偏好与可选本机阅读足迹由 AI 优化生成 `MEMORY.md`；`generateXhsSlides`/`generateArticleXhsSlides`/`generateBookXhsSlides` 支持 `streamKey` 流式取消与 `aiWarning` 诊断回传；提供 `getSettingsWriteEpoch`/`bumpSettingsWriteEpoch` 拦截 `saveSettings` 写入代次以防止并发慢读取覆盖新设置；提供 `/fonts/system` 与 `/books/font/{import,delete}` 字体读写接口。study 按单集 ID 调用精听操作，并封装 `/media/shadow/*` 跟读打分与 `/export/pdf` 原生 A4 PDF 导出。 用单集 ID 与快照标识请求恢复。转发缓存统计、分类清理和单集转写控制。文章与节目列表接口均提供 `offset` 分页与 `hasMore` 标识，个人源与动态源刷新直接返回 `personalFeeds`，并提供分组排序和独立模型选择。 将 TSX 请求转给 SipEngine。选文翻译与词典查询使用独立请求。收藏生词时携带出处。提供 `hydrateWeiboArticle`（`/social/weibo-hydrate`）微博截断长文按需水合，以及 X 书签状态、CLI 检测与一键安装、JSON 导入、官方 OAuth 同步及删除/恢复接口。

[PROTOCOL]: Update this header on change, then check AGENTS.md
