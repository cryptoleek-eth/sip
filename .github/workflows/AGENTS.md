# workflows/
> L2 | Parent: ../AGENTS.md

build-windows.yml: 并行检查源码、测试翻译和构建 Windows ZIP。检查任务复验 NSH 编译记录。打包命中后跳过大缓存。两项通过后复验 SHA-256 与 ZIP 并上传。
build-linux.yml: 为 nsh check 恢复依赖缓存。原生程序按源码单独校验。构建 GTK 包并启动验证。仅有正式标签时上传到 Release。

copy-release-assets.yml: 检查任务来源和文件摘要。audit 只读。copy 只向指定草稿写入六个副本。

两端只为 runner 分配 16 个代码生成单元。保留优化等级与符号剥离。
恢复程序后核对摘要。NSH 校验编译输入后再决定是否复用。
留空 release_tag 时，两端仅生成 CI 产物。main 上的任务可保存缓存。
candidate 指定统一版本与构建号。候选任务不进入写入 Release 的作业。
release.sh 已捆绑两端安装包时，发布事件跳过重复构建。
check-build-cache.py 记录编译库数量和构建耗时。

[PROTOCOL]: Update this header on change, then check AGENTS.md
