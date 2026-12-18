# 安全与数据 / Security and data

发现安全问题，请通过 [@vista8](https://x.com/vista8) 私信联系维护者，注明版本、影响和最小复现步骤。请勿在公开 Issue 中发布漏洞细节、书库、Cookie、访问令牌或未打码的日志。

Report security issues privately to [@vista8](https://x.com/vista8) with the version, impact and minimal reproduction. Keep credentials, personal content and vulnerability details out of public issues.

- [本地存储](ext/sip-native/src/state.rs)包括 SQLite 文件和本地密钥文件。请把整个应用数据目录视为敏感信息。开发时可设置 `SIP_DATA_DIR` 和 `SUBCAST_DATA_DIR` 隔离测试。
- [本机 MCP](ext/sip-native/src/mcp_server.rs) 监听回环地址。持有令牌的客户端可调用阅读和笔记工具。不要分享带有令牌的配置或截图。
- [社区缓存](https://github.com/joeseesun/subcast/blob/04af3af12764cc13dba8cc901d5ee5a9df2b1f41/crates/subcast-core/src/shared.rs)会查询匹配的节目。[字幕、精读、导读](ext/sip-native/src/media.rs)和[图文卡片](ext/sip-native/src/cards.rs)有共享上传路径。本开发分支默认关闭上传。已有设置保留，社区查询仍然开启。请求可包含节目或文章标识、标题、生成内容、模型名和安装标识。仅在愿意共享且有权共享时使用这些功能。
- 云端 AI、转写、翻译、订阅和同步服务有各自的数据政策。本机命令行工具也能发起网络请求。本机模型仅说明推理位置。

Community lookup and sharing are distinct from local inference. Eligible uploads can include identifiers, titles, generated text, model names and an installation ID. This development branch defaults uploads to off. Previously saved settings still apply. Community queries remain enabled. Use these features only with material you can share. Protect the local data directory and bearer tokens.
