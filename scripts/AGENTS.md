# scripts/
> L2 | Parent: ../AGENTS.md

prepare.sh: 核验内嵌 SubCast 与压缩词典资产，缺少书目时生成示例，并校验核心资产 SHA-256 清单。
assets-manifest.py: 生成与校验 `ext/sip-native/assets/assets-manifest.json` 核心打包资产 SHA-256 与字节大小清单。
sample-books.json: 仅提供六条书目与统计值。不含书评与封面。
dev.sh: 使用指定 Rust 工具链运行本地应用。
check-build-cache.py: 从原生源码、配置和工具链计算缓存键。对比 NSH 构建记录与程序摘要。记录 Cargo 库复用量。
release_api.py: 统一 GitHub 仓库、包名和只读查询。并发核对线上文件大小及清单、签名原文。
desktop_release.py: 统一三个平台的版本数据。按提交、版本和构建号派发并复用 CI 任务。Windows 检查时只临时下载。成功后复核任务次数和产物编号。仅将核验后的安装包与校验文件送入发布目录。
release_transfer.py: 向指定草稿复制桌面候选包和镜像别名。按本地记录核对草稿和续传。仅本机公开。
test-release-transfer.py: 模拟草稿上传。覆盖远端半成品、目标变化、续传拒绝和清单顺序。
test-desktop-release.py: 用微型 ZIP 和 tar.gz 验证候选包。覆盖临时包隔离、原生缓存损坏、公证失败、源码漂移、失败中断、缓存续跑与版本不符。
test-sync-release.py: 测试清单原文、线上大小、完整包、热更新、查询重试、分批上传、超时和新版本抢先发布。
sync-release.py: 校验各平台 GitHub 产物。仅对短暂读取错误重试。SIP_WAIT_FOR_DESKTOP=1 时等齐安装包与校验文件。并发校验官网五个入口，再提交 README。
notarized_cache.py: 核对应用签名摘要、归档和镜像。复验票据与镜像内应用后恢复双架构产物。
manifest-cache.mjs: 复验 NSH 清单和热更新签名。比对代码、说明、归档与差分基准。只移交同一快照。
release.sh: 全平台模式并行构建三端。Mac 串行编译并签名两种架构。并行公证、制镜与生成差分。全部通过后移交清单。--prepare 只准备候选包。--resume-draft 仅续传原草稿。并发校验线上下载。演练用临时 nsh.json 核对目标版本。按暂存目录大小加 128 MiB 生成 HFS+ 镜像。双轨双频道发版脚本（`ota`/`app` × `stable`/`beta`）：`ota` 模式内置 `git diff` 原生层改动护栏（`--force-ota` 可覆写）；`app` 模式生成剥离本地符号 (`strip -x`)、Developer ID 签名并经 Apple notarization 公证装订的双架构应用与 DMG、zstd 差分补丁、多语言 `--notes-en`/`--notes-zh-tw`、签名 `latest.json(.sig)`，上传后自动执行线上 HTTP 200 与 `content-length` 逐字节验真，正式版完成后同步官网与 README。仅发布时执行。
pack-hackerbooks.py: 将站点数据转换为内置快照（支持 `--slim` / `--slim-existing` 仅保留全量目录与榜单，封面与单本详情首次浏览按需缓存）。更新时运行 python3 scripts/pack-hackerbooks.py ../hackerbook/site。
pack-dict.py: 将 `en.json` 编译为 `WITHOUT ROWID` 只读 SQLite 索引并 gzip 压缩为 `en.sqlite.gz`。
check-sip-guards.mjs: 自动化工程与设计守卫脚本（校验设置搜索索引全覆盖、禁用 AI 星星图标、禁用左竖线装饰、禁用原生弹窗、最小字号下限、`font-mono`/`tabular-nums` 分离，以及 Rust/TS `SipSettings` 字段漂移守卫）。

公开构建使用 --sample。完整快照留在本机。完整快照来源为 Hacker Books 站点 2026-11-02 数据。包括 15,362 本书与 13,591 张封面。更新后校验源数据总数，并更新 hackerbooks.rs 的快照测试。

[PROTOCOL]: Update this header on change, then check AGENTS.md
