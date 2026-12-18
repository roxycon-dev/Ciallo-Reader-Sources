# 编辑目录

修改 `source.json` 后提交 PR 到 `main`。保留现有的 ID 和 kind。只提交公开的声明式规则，不交账号、脚本或源站内容。发布流程自动分配目录 revision，作者不需要动该字段。

```sh
python3 -B tools/catalog.py validate catalog/source.json
python3 -B -m unittest discover -s tests -v
```

现有 App 允许速读谷、笔趣阁、顶点小说的公开目录和正文选择器，以及爱漫画的搜索结果区配置。其他条目作为目录元数据，不代表可远程替换原生解析或访问控制。失败时客户端保留旧目录。
