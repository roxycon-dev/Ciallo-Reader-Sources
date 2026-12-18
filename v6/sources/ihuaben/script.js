class IhuabenSource extends NovelSource {
    name = "话本小说"
    key = "ihuaben"
    version = "2.0.0"
    url = "https://www.ihuaben.com"

    _headers = {
        "Referer": "https://www.ihuaben.com/",
        "User-Agent": "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36"
    }

    search = {
        load: async (keyword, options, page) => {
            const p = Math.max(1, Number(page) || 1);
            const res = await Network.get(`https://so.ihuaben.com/search?keyword=${encodeURIComponent(keyword)}&page=${p}`, this._headers);
            if (res.status !== 200) throw new Error("ihuaben HTTP " + res.status);
            const doc = new HtmlDocument(res.body);
            try {
                const comics = [];
                for (const card of doc.querySelectorAll(".searchresult, .booklist li")) {
                    const a = card.querySelector("h2 a[href*='/book/'], a[href*='/book/']");
                    const href = a?.attributes?.href || "";
                    const m = href.match(/\/book\/(\d+)\.html/);
                    const title = (a?.text || "").trim();
                    if (!m || !title) continue;
                    const author = (card.querySelector("p.text-muted a")?.text || "").trim();
                    comics.push({ id: m[1], title, author });
                }
                return { comics, maxPage: 1 };
            } finally { doc.dispose(); }
        }
    }

    comic = {
        loadInfo: async (id) => {
            const [pageRes, tocRes] = await Promise.all([
                Network.get(`${this.url}/book/${id}.html`, this._headers),
                Network.get(`${this.url}/book/chapters/${id}`, this._headers)
            ]);
            if (pageRes.status !== 200) throw new Error("ihuaben HTTP " + pageRes.status);
            const doc = new HtmlDocument(pageRes.body);
            let title = id, author = "", cover = "", desc = "";
            try {
                title = (doc.querySelector("h1")?.text || id).trim();
                author = (doc.querySelector("a[href*='user.ihuaben.com']")?.text || "").trim();
                cover = (doc.querySelector("meta[property='og:image']")?.attributes?.content || "").trim();
                desc = (doc.querySelector(".bookintro, .book-intro, .bookIntro")?.text || "").trim();
            } finally { doc.dispose(); }
            const chapters = [];
            if (tocRes.status === 200) {
                const data = JSON.parse(tocRes.body);
                if (data.code === 0 && Array.isArray(data.chapters)) {
                    for (const ch of data.chapters) {
                        if (ch.chapterType !== "FREE" || ch.status !== "PUBLISHED") continue;
                        chapters.push({
                            id: String(ch.chapterId),
                            title: String(ch.title || "").trim(),
                            order: chapters.length + 1
                        });
                    }
                }
            }
            return { id, title, author, cover, description: desc, chapters, url: `${this.url}/book/${id}.html` };
        }
    }

    novel = {
        loadChapter: async (bookId, chId) => {
            const res = await Network.get(`${this.url}/book/${bookId}/${chId}.html`, this._headers);
            if (res.status !== 200) throw new Error("ihuaben chapter HTTP " + res.status);
            const doc = new HtmlDocument(res.body);
            try {
                const root = doc.querySelector("#contentsource, .contentsource, #chapterContent");
                if (!root) throw new Error("未找到正文或本章为付费章节");
                const ps = root.querySelectorAll("p").map(p => p.text.trim()).filter(t => t && !/^\d+$/.test(t));
                return ps.length ? ps.join("\n\n") : root.text.trim();
            } finally { doc.dispose(); }
        }
    }
}
