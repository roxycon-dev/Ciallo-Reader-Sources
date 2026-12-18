# Ciallo Reader 书源规则 · Engine 4 开发预览

这个目录只供明确开启 V3 开发预览、且规则引擎为 4 的 App 使用。
封装仍是 schema 3；当前规则修订 206，minEngine 和 maxEngine 都是 4。
已有 Engine 3 的 runtime-v3/catalog.json 和 202 修订保持原样。
普通书源规则改动仍然在本目录递增 revision 就能更新，不必换 App 或改路径。
这不是正式发布通道，也不是对 38 个旧源的全量接管或可用率声明。

## 206 的覆盖和边界

206 保留 38 个已有 ID 和 Pepper&Carrot，以及 205 的五个已接管部分。下表注明
205 与 206 合计十个旧源的已接管部分；原站身份、网络和授权不因这次规则增加而扩大。

| 源 | 可由本仓库控制的部分 | 依据和未覆盖项 |
|---|---|---|
| 爱漫画 | 结果区 shelf-grid，发现分类容器 genre-filter，编辑推荐卡 feature，目录响应键 data。预览也支持验证后的发现卡片、链接和分页 class。 | 来源是 Apk 内现有自有脚本的固定解析结构及已存在的目录/编辑推荐规则。保留多语言查询和原站结果顺序，不做书名二次过滤、不拼推荐。图页与登录不迁。 |
| 普通拷贝漫画 | 官方普通版搜索响应 results 下的 list 键；允许经过审查的 items 兼容值。 | 来自锁定普通版原解析；items 是本地差分能力，不是本版启用值。不触多账号版、发现、目录、读图或手动安装。 |
| 漫画人 | 已有原生兼容层的分类分页模式 requested-page-size。 | 同原请求已知尺寸和响应 Count；保持既有提供器、权限、ID 和暂停状态，不改其它栏目或媒体。 |
| MangaDex | 原 APK 已用的 12 项固定官方 API 路径/搜索键，以及 5 个受限的请求数、封面和画质选项。 | 不换官方请求方式或镜像，205 继续 original。真实历史搜索/详情/目录有记录；官方图片 404 未解决，不宣称已修。 |
| 速读谷 | 202 的搜索、目录、正文选择规则，加上既有详情标题容器 .itemtxt h1。 | 保留正常原站请求和标题去徽章。可选同章续页只在本地另稿有证据，205 不配置；发现、真实整章下载和离线复开未验。 |
| 嗶哩漫画（206） | 原 APK 里 searchTitleClass=book-title、catalogLinkClass=chapter-li-a、discoverCardClass=book-layout。 | 首项只影响图片 alt 和链接 title 均缺时的标题兜底；目录保持同域同作品；发现用原卡片解析器。审查过的默认字段且正式源没有额外保护时保留原封面路径；非默认的卡片或标题/Catalog 选择仍走既有受保护封面路径。未接管图页、验证或下载。 |
| 漫小肆（206） | 同源已知目录链接的尾斜线恢复，加同源同作品 canonical 身份检查。 | 只比较 canonical，不跟它另行请求；原榜单、设置、图页保留。授权整章和离线未验。 |
| SF轻小说（206） | 原匿名搜索参数 Key、详情 .book_newtitle、目录 /i 和 .mulu_list a[href]、正文 .yuedu、发现入口 /category/。 | E4 独立按每次操作一次性取规则和传输；整章翻页途中更新仍保持本次原传输、封面及旧合法 CDN。不同的正式配置优先，目录锁和付费拒绝检查不改。不计新的真实阅读或下载。 |
| 全本小说（206） | 原公开搜索/详情、目录、正文容器和发现分类链接字段；固定 /index.php、/list.html 和发现 /。 | 只走原 App 已有受控处理，正式已换路由时不覆盖；推荐、分页、媒体与 EPUB 原路线保留。旧原站样本不计这版下载/离线。 |
| 扑飞漫画（206） | 原公开搜索和发现列表键 data，以及已有发现每页上限 40 的可配值。 | 仅验获审列表与分页映射且正式层未开启已有保护时保留原封面路线；图页、域名、原两套布局和目录/详情保持。未知规则或任何正式已有保护仍由既有媒体防线处理。 |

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
它使用既有授权，不在 206 的五个新增局部接管旧来源中。
