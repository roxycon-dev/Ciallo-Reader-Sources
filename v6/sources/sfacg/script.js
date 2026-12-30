class SfacgSource extends NovelSource {
    name = "SF轻小说"
    key = "sfacg"
    version = "2.0.1"
    url = "https://m.sfacg.com"

    _headers = {
        "Referer": "https://m.sfacg.com/",
        "User-Agent": "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36"
    }

    search = {
        load: async (keyword, options, page) => {
            const p = Math.max(1, Number(page) || 1);
            const res = await Network.get(`https://s.sfacg.com/?Key=${encodeURIComponent(keyword)}&S=1&SS=0&PageIndex=${p}`, {
                "Referer": "https://s.sfacg.com/",
                "User-Agent": this._headers["User-Agent"]
            });
            if (res.status !== 200) throw new Error("SF HTTP " + res.status);
            const doc = new HtmlDocument(res.body);
            try {
                const comics = [];
                const seen = new Set();
                for (const a of doc.querySelectorAll("a[href*='/Novel/'], ul a[href*='/b/']")) {
                    const href = a.attributes?.href || "";
                    const m = href.match(/\/(?:Novel|b)\/(\d+)/);
                    const title = a.text.trim();
                    if (!m || !title || seen.has(m[1])) continue;
                    seen.add(m[1]);
                    comics.push({ id: m[1], title });
                }
                return { comics, maxPage: 1 };
            } finally { doc.dispose(); }
        }
    }

    comic = {
        loadInfo: async (id) => {
            const [bRes, iRes] = await Promise.all([
                Network.get(`${this.url}/b/${id}/`, this._headers),
                Network.get(`${this.url}/i/${id}/`, this._headers)
            ]);
            if (bRes.status !== 200) throw new Error("SF HTTP " + bRes.status);
            const bDoc = new HtmlDocument(bRes.body);
            let title = id, author = "", cover = "", desc = "";
            try {
                title = (bDoc.querySelector(".book_newtitle")?.text || id).trim();
                author = (bDoc.querySelector(".book_info3")?.text || "").split("/")[0].trim();
                cover = (bDoc.querySelector("meta[property='og:image'], .book_img img")?.attributes?.content ||
                         bDoc.querySelector(".book_img img")?.attributes?.src || "").trim();
                desc = (bDoc.querySelector(".book_Profile, .book_profile")?.text || "").trim();
            } finally { bDoc.dispose(); }
            const chapters = [];
            if (iRes.status === 200) {
                const iDoc = new HtmlDocument(iRes.body);
                try {
                    for (const a of iDoc.querySelectorAll(".mulu_list a[href*='/c/']")) {
                        if (a.querySelector(".icon-lock2, .icon-lock, .vip")) continue;
                        const m = (a.attributes?.href || "").match(/\/c\/(\d+)\/?/);
                        if (!m) continue;
                        chapters.push({ id: m[1], title: a.text.trim(), order: chapters.length + 1 });
                    }
                } finally { iDoc.dispose(); }
            }
            return { id, title, author, cover, description: desc, chapters, url: `${this.url}/b/${id}/` };
        }
    }

    async _chapterComments(chapterId) {
        if (!/^\d{1,18}$/.test(chapterId)) throw new Error("SF轻小说章节标识无效");
        const res = await Network.get(`https://api.sfacg.com/chaps/0/${chapterId}/tsukkomis`,
            { Accept: "application/json" });
        if (!res || res.status !== 200) throw new Error("SF轻小说评论 HTTP " + (res ? res.status : "?"));
        let root;
        try { root = JSON.parse(res.body); } catch (_) { throw new Error("源站返回的SF轻小说评论格式异常"); }
        const code = Number(root?.status?.httpCode ?? root?.code ?? 200);
        if (code !== 200 && code !== 0) throw new Error("SF轻小说评论 HTTP " + code);
        const data = root?.data;
        const rows = Array.isArray(data) ? data : data?.tsukkomis ?? data?.items ?? data?.comments ?? root?.items;
        if (!Array.isArray(rows)) throw new Error("源站未返回SF轻小说评论列表");
        const seen = new Set();
        const comments = rows.flatMap(row => {
            const id = row?.tsukkomiId ?? row?.commentId ?? row?.id;
            const content = row?.content ?? row?.text;
            if (!(typeof id === "string" || Number.isSafeInteger(id)) || typeof content !== "string" || !content.trim() ||
                seen.has(String(id))) return [];
            seen.add(String(id));
            const user = row.user || row.author;
            const value = row.paragraphIndex ?? row.para_index;
            const index = value == null ? -1 : Number(value);
            return [{ id: String(id), content, author: user?.nickName || user?.name || "", avatarUrl: user?.avatar,
                paragraphIndex: Number.isInteger(index) && index >= 0 ? index : null,
                anchorId: row.paragraphId == null ? null : String(row.paragraphId),
                quoteText: row.quoteText || row.originalText, likes: row.likeCount, replyCount: row.replyCount,
                createdAtText: row.createTime }];
        });
        if (rows.length && !comments.length) throw new Error("源站返回的SF轻小说评论条目格式异常");
        return comments;
    }

    _commentPage(items, cursor) {
        const start = cursor == null ? 0 : Number(cursor);
        if (!Number.isSafeInteger(start) || start < 0) throw new Error("SF轻小说评论分页游标无效");
        const page = items.slice(start, start + 20);
        const hasMore = page.length > 0 && start + page.length < items.length;
        return { items: page, hasMore, nextCursor: hasMore ? String(start + page.length) : null, totalCount: items.length };
    }

    novel = {
        loadCommentSummary: async (bookId, chapterId) => {
            const rows = await this._chapterComments(chapterId);
            const groups = new Map();
            let chapterCommentCount = 0;
            const highlights = [];
            for (const row of rows) {
                if (row.paragraphIndex == null && !row.quoteText) { chapterCommentCount++; continue; }
                if (row.paragraphIndex == null) highlights.push(row);
                const key = JSON.stringify([row.paragraphIndex, row.anchorId, row.paragraphIndex == null ? row.quoteText : null]);
                const group = groups.get(key) || {
                    paragraphIndex: row.paragraphIndex, quoteText: row.quoteText, anchorId: row.anchorId, count: 0
                };
                group.count++;
                groups.set(key, group);
            }
            return { chapterCommentCount, paragraphSummaries: Array.from(groups.values()), highlights };
        },
        loadParagraphComments: async (bookId, chapterId, paraIndex, anchorId, cursor) => {
            const rows = await this._chapterComments(chapterId);
            return this._commentPage(rows.filter(row => row.paragraphIndex === paraIndex &&
                (anchorId == null || row.anchorId === anchorId)), cursor);
        },
        loadChapterComments: async (bookId, chapterId, cursor) => {
            const rows = await this._chapterComments(chapterId);
            return this._commentPage(rows.filter(row => row.paragraphIndex == null && !row.quoteText), cursor);
        },
        loadChapter: async (bookId, chId) => {
            const res = await Network.get(`${this.url}/c/${chId}/`, this._headers);
            if (res.status !== 200) throw new Error("SF chapter HTTP " + res.status);
            const doc = new HtmlDocument(res.body);
            try {
                const root = doc.querySelector(".yuedu");
                if (!root) throw new Error("未找到正文内容");
                const ps = root.querySelectorAll("p").map(p => p.text.trim()).filter(Boolean);
                return ps.length ? ps.join("\n\n") : root.text.trim();
            } finally { doc.dispose(); }
        }
    }
}
