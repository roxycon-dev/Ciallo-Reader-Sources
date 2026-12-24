# Android 1.9.11 书源维护

新版在启动时和书源管理的「立即同步」读取 [catalog.json](catalog.json)。它由本目录的 [sources](sources) 生成。请只编辑各源目录，保留生成文件。旧版通道独立。

## 日期版本

[`version.json`](version.json) 提供当前原生规则目录的日期版本号 `YYYY.MM.DD.NN`，按北京时间自动编号。它还包含对应 `catalog.json` 的 revision 与完整文件 SHA-256；App 仅在两者与已验收目录一致时展示该日期版本。目录原来的整数 revision 和严格格式不变，旧版 App 可继续同步。生成目录时同时提交 `catalog.json` 与 `version.json`，不要手改日期版本。

## 日常操作

- 新增公开网页源时，在 `sources/repo_新标识/rule.json` 写入规则。标识必须以 `repo_` 开头，后接小写英文字母、数字、下划线或短横线。使用稳定的 ASCII 标识。目录名与 id 必须相同。
- 修改旧源时保留 id、kind、作品编号和章节编号的格式。不要把 Cookie、账号、令牌或脚本写进规则。修改后在同一安装上比较前后结果。
- 下线时删除该源的目录，或设置 `"availability":"paused"`。编译器为已发布的 ID 保留暂停记录。恢复同 ID、同类型的目录即可重新上线。删除规则不应清除设备上的用户数据。
- 回退时只恢复上个可用提交里的源目录，重新生成更高版本。不要把整个 catalog.json 回退到旧版本。设备拒绝低版本和同版本不同内容。
- 推送 main 后，GitHub Actions 编译并提交新目录。也可在仓库根目录运行以下命令后把生成文件一起提交。App 使用 HTTPS 固定地址拉取完整快照。网络错误或校验失败时继续使用已安装快照。语法正确但解析内容错误时，须在仓库回退。

```sh
python -B tools/runtime_v5.py
python -B tools/runtime_v5.py --check
python -B -m unittest discover -s tests
```

## 公开 HTML 小说示例

下面是演示域名。替换成相应站点的真实 HTTPS 地址与选择器。搜索、发现都使用详情页的站内路径作为作品 ID。目录链接的站内路径是章节 ID。

```json
{
  "id":"repo_sample", "kind":"novel", "title":"样例书库",
  "publicAdapter":{
    "origin":"https://books.example.org",
    "search":{"path":"/search","query":"q","rows":"div.book","title":"a","link":"a[href]","cover":"img"},
    "detail":{"title":"h1","author":".author","description":".summary"},
    "catalog":{"rows":"li.chapter","link":"a[href]","title":"a"},
    "reader":{"content":"article.text"},
    "discover":[
      {"id":"top","label":"热门","kind":"ranking","range":"热门","path":"/rank",
       "sortQuery":"sort","sortValue":"hot","pagination":{"query":"page","next":"a.next[href]","maxPages":8}},
      {"id":"fantasy","label":"奇幻","kind":"category","path":"/fantasy/{page}/",
       "pagination":{"mode":"path","next":"a.next[href]","maxPages":8}}
    ]
  }
}
```

漫画使用 `kind: comic` 和 `"images":{"rows":"div.pages img"}` 替换 reader。电子书使用 `kind: ebook`，用 `"download":{"link":"a.download[href]","format":"epub"}` 替换 catalog 和 reader。仅支持公开、同站、匿名 GET，不转发登录状态或跟随重定向。

## 发现和 JSON 列表

- [速读谷](sources/sudugu/rule.json) 的 directory 单独增加原站榜单、更新和分类，点击后仍使用原源的详情与章节。bookPath 只允许一个数字占位符 `{id}`，bookId 可选 path 或 number。每个 feed 都写明 entries。分页通过精确匹配下一页链接校验，最多 8 页。sortQuery 与 sortValue 共同指定站点排序。
- 在 publicAdapter 或 directory 中添加 `"jsonList":{"use":"both","rows":"result.items","title":"name","id":"code","path":"/books/{id}/","author":"writer","cover":"img","next":"next"}` 可接公开 JSON 列表。use 可选 search、discover 或 both。返回完整详情链接时可把 id、path 换为 link 字段。列表投影使用 `"rows":"div.entry","link":"a[href]","title":"a","author":"span.author","cover":"img"`，下一页用 `a.next[href]`。详情和阅读仍走对应的网页或原生适配器。

## 旧源的实际范围

38 个既有 ID 沿用原来的用户数据。nativeNovel、nativeComic 与 comicSearch 控制对应解析器已支持的字段。scoped 表示沿用受限请求和账户策略。comicPayload 控制 JS 接口返回后的搜索列表、标题、章节、图集模式、图片数组与发现分页映射。它不能改变旧 JS 内部的请求、签名或解密。旧 Venera 源仍依赖设备已有的适配器，规则同步不会自动执行仓库脚本。录入映射不能证明上游可访问。

可把适配公开网页的旧源整行替换成同 ID、同类型的 publicAdapter。先验证旧书架里的作品和章节路径与新规则一致。仅新增发现时优先使用 directory。通用规则没有覆盖登录、收费内容或专有解码。不要把仓库的源数当成全站实测通过的数量。

## 爱丽丝书屋线路

`alicesw` 的 `nativeNovel.hosts` 是逗号分隔的线路域名列表（App 线路池优先读取它），`nativeNovel.publish` 是逗号分隔的 https 发布页列表（App 会自动从这些页面发现新线路）。修改 `sources/alicesw/rule.json` 后运行 `python -B tools/runtime_v5.py`，App 同步目录即可生效，无需更新 App。App 同时支持用户在书源管理的「节点」中选择线路或添加自定义线路。
