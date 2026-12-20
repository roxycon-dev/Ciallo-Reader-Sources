# Ciallo Reader 官方书源

Android 1.9.11 及以上从 [v6 清单](v6/manifest.json) 同步书源。修改 [v6/sources](v6/sources) 中的配置和脚本后运行 `python -B tools/build_v6.py`。脚本静态扫描规则和已评审的基线记录在 [tools/v6_scan_baseline.json](tools/v6_scan_baseline.json)：新增命中会让构建失败，评审通过后带原因登记到基线。清单中 `runtime: native` 的条目由 App 的原生适配器处理。更新其声明式解析规则时，请按 [规则维护说明](runtime-v5/README.md) 修改 [runtime-v5/sources](runtime-v5/sources)。保留书源 ID 和类型，下线时将该条目标记为 `removed`。

## 旧版通道

维护旧版书源时，修改本仓库 `main` 分支的 `catalog/source.json` 并提交 PR。CI 自动检查，不需要私钥、不用签名，也不需要改 APK。合并后 GitHub Actions 会校验并发布普通 JSON 到 `channel/public/catalog.json`，成功发布后 App 可自动或手动同步。目录版本由发布流程递增，不用在 PR 里手动调整。

- 最新通道只接收声明式配置，不下发任何可执行脚本。来源固定为此 GitHub 仓库，守住已有书源 ID 和类型。
- [可调整的规则和验证方式](catalog/README.md)
- 已发布的 1.9.10 只能读取旧 `channel/stable/catalog-v1.json`。旧地址和内容原样保留以免旧版同步失效；后续目录走新通道，不再给旧通道签发。

## 云端书源检测

GitHub Actions 每日北京时间 08:00 和 20:00 检查书源，也可手动触发。检测报告、AI 修复边界和启用所需的运行时/权限见[定时检测说明](tools/source-health.md)。未接入的原生运行时会明确标记为阻塞，不会伪报通过。
