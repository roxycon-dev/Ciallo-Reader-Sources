# Ciallo Reader 官方书源

Android 1.9.11 及以上从 [v6 清单](v6/manifest.json) 同步书源。修改 [v6/sources](v6/sources) 中的配置和脚本后运行 `python -B tools/build_v6.py`。脚本静态扫描规则和已评审的基线记录在 [tools/v6_scan_baseline.json](tools/v6_scan_baseline.json)：新增命中会让构建失败，评审通过后带原因登记到基线。清单中 `runtime: native` 的条目由 App 的原生适配器处理。更新其声明式解析规则时，请按 [规则维护说明](runtime-v5/README.md) 修改 [runtime-v5/sources](runtime-v5/sources)。保留书源 ID 和类型，下线时将该条目标记为 `removed`。

## 书源发布版本

从 `2026.12.24.01` 起，v6 清单的 `displayVersion` 使用北京时间的 `YYYY.MM.DD.NN`（日期和当天发布序号）。当天第二次真实发布为 `2026.12.24.02`，翌日从 `01` 开始。原来的整数 `revision` 仍严格递增，用于 App 比较、校验和防回滚；旧版 App 可继续同步。原生规则通道独立维护日期版本：[runtime-v5/version.json](runtime-v5/version.json)，它包含目录 revision 及原始目录文件的 SHA-256，用于将日期版本与实际安装的规则匹配；不会改变旧版 App 要求的严格目录格式。

发布号由构建脚本生成，不需手改。仅规则或清单发生真实变化（或显式 `--bump`）时递增，重复构建和校验不修改日期。两条通道分别编号；同一天最多发布 99 次。

## 旧版通道

维护旧版书源时，修改本仓库 `main` 分支的 `catalog/source.json` 并提交 PR。CI 自动检查，不需要私钥、不用签名，也不需要改 APK。合并后 GitHub Actions 会校验并发布普通 JSON 到 `channel/public/catalog.json`，成功发布后 App 可自动或手动同步。目录版本由发布流程递增，不用在 PR 里手动调整。

- 最新通道只接收声明式配置，不下发任何可执行脚本。来源固定为此 GitHub 仓库，守住已有书源 ID 和类型。
- [可调整的规则和验证方式](catalog/README.md)
- 已发布的 1.9.10 只能读取旧 `channel/stable/catalog-v1.json`。旧地址和内容原样保留以免旧版同步失效；后续目录走新通道，不再给旧通道签发。

## 云端书源检测

GitHub Actions 每日北京时间 08:00 和 20:00 只读巡检书源，也可手动触发并指定单个源。运行资源来源、检测报告和未覆盖能力见[只读巡检说明](tools/source-health.md)。PR 先跑离线测试；定时任务在主分支遍历全部书源并记录入口连通性（登录/年龄限制源仅匿名入口探测），同时检查允许的公开搜索、详情、目录、代表性发现及分页。只有经过审查的固定作品样本才执行正文、原图和下载验证。原生路由静态检查与实时检查分开报告。缺少样本、运行能力或环境时明确标记为阻塞；自动修复当前关闭。
