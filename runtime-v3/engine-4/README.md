# Ciallo Reader 书源规则 · Engine 4 开发预览

这个目录只供明确开启 V3 开发预览、且规则引擎为 4 的 App 使用。
封装仍是 schema 3；当前规则修订 205，minEngine 和 maxEngine 都是 4。
已有 Engine 3 的 runtime-v3/catalog.json 和 202 修订保持原样。
普通书源规则改动仍然在本目录递增 revision 就能更新，不必换 App 或改路径。
这不是正式发布通道，也不是对 38 个旧源的全量接管或可用率声明。

## 205 的覆盖和边界

205 保留 38 个已有 ID 和 Pepper&Carrot。下表只列这次新增受控的旧源能力：

| 源 | 可由本仓库控制的部分 | 依据和未覆盖项 |
|---|---|---|
| 爱漫画 | 结果区 shelf-grid，发现分类容器 genre-filter，编辑推荐卡 feature，目录响应键 data。预览也支持验证后的发现卡片、链接和分页 class。 | 来源是 Apk 内现有自有脚本的固定解析结构及已存在的目录/编辑推荐规则。保留多语言查询和原站结果顺序，不做书名二次过滤、不拼推荐。图页与登录不迁。 |
| 普通拷贝漫画 | 官方普通版搜索响应 results 下的 list 键；允许经过审查的 items 兼容值。 | 来自锁定普通版原解析；items 是本地差分能力，不是本版启用值。不触多账号版、发现、目录、读图或手动安装。 |
| 漫画人 | 已有原生兼容层的分类分页模式 requested-page-size。 | 同原请求已知尺寸和响应 Count；保持既有提供器、权限、ID 和暂停状态，不改其它栏目或媒体。 |
| MangaDex | 原 APK 已用的 12 项固定官方 API 路径/搜索键，以及 5 个受限的请求数、封面和画质选项。 | 不换官方请求方式或镜像，205 继续 original。真实历史搜索/详情/目录有记录；官方图片 404 未解决，不宣称已修。 |
| 速读谷 | 202 的搜索、目录、正文选择规则，加上既有详情标题容器 .itemtxt h1。 | 保留正常原站请求和标题去徽章。可选同章续页只在本地另稿有证据，205 不配置；发现、真实整章下载和离线复开未验。 |
| SF轻小说 | **本版未启用仓库规则**。 | 现有网络、封面和插图行为原样保留；另稿需要独立的宿主守卫验证。 |

## 审阅和编译

贡献者修改 authoring/sources.json。review/approvals.json 是独立维护者审阅的
新增来源授权；本版没有新增或扩大主机/路径权限。不接受凭据、验证绕过、
动态 JS 或 Kotlin、用户私有链接和镜像。目录只保存声明式内容，不分发图页。

在仓库根目录验证编译散列：

    python -B runtime-v3/engine-4/authoring_guard.py --baseline catalog/source.json --sources runtime-v3/engine-4/authoring/sources.json --approvals runtime-v3/engine-4/review/approvals.json

输出 SHA-256 必须与 runtime-v3/engine-4/catalog.json 原字节匹配。写候选时可
用 --out 指定现有临时目录内的 catalog-v3-development.json，之后比对；比较
已发布的同引擎候选时用 --previous 审核修订和 ID 是否倒退。不得用 E3 202
冒充 E4 上一修订。日后回退需提交更高修订并保留以前启用过的 ID；被撤销的
授权不会从损坏缓存恢复。

Pepper&Carrot：David Revoy 与贡献者，CC BY 4.0。
[官方许可说明](https://www.peppercarrot.com/en/philosophy/index.html)；
[官方作品入口](https://www.peppercarrot.com/en/webcomics/peppercarrot.html)。
它使用既有授权，不在本轮五个局部接管的旧来源中。
