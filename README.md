# Ciallo Reader 官方书源

这是 Ciallo Reader 安卓书源配置的官方分发仓库，不包含 APK、用户数据或书籍正文。

**App 固定同步地址**：https://raw.githubusercontent.com/roxycon-dev/Ciallo-Reader-Sources/refs/heads/channel/stable/catalog-v1.json

- main：编辑、测试和审核书源配置。
- channel/stable：App 读取的已签名单文件。分支应保留校验工具、CI 和固定公钥。
- 书源清单不代表每个站点此刻可用。网络或平台授权失败时不自动删源，也不改用户选择、登录或书架。
- 只同步资料和已获准的公开 HTML 选择器。App 内原生执行器、账号流程、网络目的地等不由源仓改写；新的执行能力须随 APK 审核部署。
- 每次发布增加 revision。紧急回退以更高 revision 重发旧的良好配置，不回滚 revision。

## 日常维护

1. 修改 main 的 catalog/source.json。保留已有 ID 和 kind，维护项可附可复跑的公开数据验收证据。编辑器可以加载 catalog/schema-v1.json；发布判断仍以校验工具为准。
2. 运行 python3 -B tools/catalog.py validate catalog/source.json 和 python3 -B -m unittest discover -s tests -v。
3. 提交 PR。审查既有 ID、客户端兼容、许可、站点公开访问范围和回归结果。排除书籍内容、凭据、自动验证脚本、可执行扩展以及用户数据。
4. 注意外置字段范围：schema 1 公开 HTML 选择器只适用于速读谷、笔趣阁与顶点小说的公开目录和正文，不包括登录内容或网络配置。爱漫画可调整一个搜索结果容器类名。其余书源同步标识与显示元数据，其 Kotlin 或脚本执行器不在远端热更新。

## 签名与发布

1. 使用维护者 Windows 发布账户的 CNG 非导出 RSA-3072 专用书源发布密钥。仓库只保存 X.509/SPKI 公钥 keys/stable-rsa-2026-01.pem，APK 固定的 SPKI SHA-256 为 fdb33861097b0e1b0c76500a2e1a75298c9d837a517d4d57a5ad320a10762b45。与 APK 发布密钥完全独立。勿把任何私钥放进 CI、Git、聊天或日志；普通 PR 和 GitHub Actions 不签名。
2. 保存先前的公开 catalog-v1.json，并用已固定公钥验签。初次发布必须 revision=1；以后 revision 必须大于现网，且维护原有源 ID 与 kind。
3. 在本地审查通过的 catalog/source.json。由发布账户在独立发布目录调用受控的 CNG 签名工具，使用 -Action Sign、-PayloadPath、-OutputPath 生成候选，以新文件路径输出。开发者可在隔离测试环境使用 tools/catalog.py sign 做 OpenSSL 互操作演练；测试密钥不允许用于生产。
4. 无私钥环境中运行 python3 -B tools/catalog.py verify /path/to/candidate.json --previous /path/to/old-catalog-v1.json。首次没有旧包，省略 --previous 并确认 revision=1。
5. 首次建 channel/stable 时保留 tools、tests、keys 和只读 CI；以后只提交经批准的 catalog-v1.json 更新。启用分支保护，限制发布账户，禁止强推、禁止删除、必须审查。CI 在 PR 及 stable 更新时拒绝无签名、签名不符、版本倒退或 ID 不兼容。
6. 通过固定 URL 下载重新验签，确认 Android app 读到预期 revision。CDN 缓存可能延迟；遇到不完整或旧配置时 app 保留上次可用状态。以公开原站兼容测试记录、安装包验收和仓库当前状态为准，不把测试夹具当真实书源。

若发布密钥不可用或疑似泄露，停止写入 stable；须由 APK 更新切换信任公钥并重新启用发布，不能只替换仓库公钥继续分发。

## 协议 v1

外层是严格 UTF-8 JSON，最大 384 KiB，仅有 format、keyId、payload、signature。format=1，keyId=stable-rsa-2026-01。payload 和 signature 是标准 RFC 4648 Base64 且保持规范填充，不能含空白。payload 解码后最多 256 KiB，signature 恰好 384 字节。签名算法 SHA256withRSA / PKCS#1 v1.5，消息为 ASCII CIALLO-SOURCES-V1、一个 LF，紧接解码后的 payload 原始字节；禁止重复序列化再验签。

payload 只包含 schema=1、channel=stable、revision、minEngine、maxEngine、sources。三个版本数字为 1 至 2147483647 的整数，引擎允许区间须覆盖目标版本。sources 为 1 至 128 项，必含 id、kind、title。ID 用 [a-z][a-z0-9_-]{0,63}，kind 只能是 novel、comic 或 ebook，title 1 至 80 个 Unicode 码点，不允许控制、格式字符、未配对代理、行分隔符或段落分隔符。即使没有附加规则，速读谷、笔趣阁和顶点小说的 kind 也必须是 novel，爱漫画必须是 comic。JSON 拒绝未知字段、重复键、BOM 和非整数数字。

publicHtml 可选，只能用于 sudugu、biquge_co、dingdian888，且 kind 必须为 novel。只接受 catalog、reader 字符串中的一个或两个，至少有一项不同于 APK 默认选择器。每个选择器长度 1 至 120 个 ASCII 字符、最多 6 段，只支持标签、ID、类以及后代/直接子级组合；目录最后一段必须是带 [href] 的 a 标签，正文最后一段必须含 ID 或类，正文不允许属性选择器。禁止伪类、逗号、通配和危险标签；工具中有完整校验规则。

comicSearch 可选，只允许 js_aimanhua / comic，仅有 resultClass 键。值是一枚小写 ASCII CSS 类名，不带点号、选择器或空格，例如 search-results-grid。只能以 search-、shelf- 或 result- 开头，后缀为 1 至 25 个小写字母、数字或连字符，首字符不能是连字符。禁止 recommend、related、popular、promo、featured 子串，以及用连字符分隔的 ad、ads、hot、rank、ranking 段。该字段只供 APK 已审查的内置爱漫画搜索适配器识别结果容器，不会联网下载脚本或改动地址，也不会把推荐内容补进搜索。

流程及 CI 最小权限参考：[GitHub Actions 安全指南](https://docs.github.com/en/actions/reference/security/secure-use)。

