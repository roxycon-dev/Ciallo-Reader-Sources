class XbookcnSource extends NovelSource {
    name = "书阁"
    key = "xbookcn"
    version = "2.0.0"
    url = "https://xbookcn.app"

    _headers = {
        "Referer": "https://xbookcn.app/",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "zh-CN,zh;q=0.9"
    }

    search = {
        load: async (keyword, options, page) => {
            const p = Math.max(1, Number(page) || 1);
            const res = await Network.get(`${this.url}/search?q=${encodeURIComponent(keyword)}&page=${p}`, this._headers);
            if (res.status !== 200) throw new Error("xbookcn HTTP " + res.status);
            const doc = new HtmlDocument(res.body);
            try {
                const comics = [];
                for (const li of doc.querySelectorAll("#search-books li, ul li:has(a[href*='/book/'])")) {
                    const a = li.querySelector("h3 a[href*='/book/'], a[href*='/book/']");
                    const href = a?.attributes?.href || "";
                    const m = href.match(/\/book\/([0-9a-fA-F]{12}|[^/?#]+)/);
                    const title = (a?.text || "").trim();
                    if (!m || !title) continue;
                    const author = (li.querySelector("a[href^='/author/']")?.text || "").trim();
                    const desc = (li.querySelector("p.line-clamp-2, p")?.text || "").trim();
                    comics.push({ id: m[1].split("-")[0], title, author, description: desc });
                }
                return { comics, maxPage: 1 };
            } finally { doc.dispose(); }
        }
    }

    comic = {
        loadInfo: async (id) => {
            const res = await Network.get(`${this.url}/book/${encodeURIComponent(id)}`, this._headers);
            if (res.status !== 200) throw new Error("xbookcn HTTP " + res.status);
            const doc = new HtmlDocument(res.body);
            try {
                const title = (doc.querySelector("h1")?.text || id).trim();
                const author = (doc.querySelector("a[href^='/author/']")?.text || "").trim();
                const desc = (doc.querySelector("p.mt-3, main p")?.text || "").trim();
                const chapters = [];
                for (const a of doc.querySelectorAll("section ol li a[href*='/book/'], ol a[href*='/book/']")) {
                    const href = a.attributes?.href || "";
                    const m = href.match(/\/book\/[^/]+\/(\d+)/);
                    if (!m) continue;
                    const label = (a.querySelector("span.truncate")?.text || a.text || `第 ${m[1]} 章`).trim();
                    chapters.push({ id: m[1], title: label, order: Number(m[1]) || chapters.length + 1 });
                }
                return { id, title, author, description: desc, chapters, url: `${this.url}/book/${id}` };
            } finally { doc.dispose(); }
        }
    }

    novel = {
        loadChapter: async (bookId, chId) => {
            const res = await Network.get(`${this.url}/book/${encodeURIComponent(bookId)}/${encodeURIComponent(chId)}`, this._headers);
            if (res.status !== 200) throw new Error("xbookcn HTTP " + res.status);
            const doc = new HtmlDocument(res.body);
            try {
                const art = doc.querySelector("article.reading-text, article");
                if (!art) throw new Error("未找到正文内容");
                const ps = art.querySelectorAll("p").map(p => p.text.trim()).filter(Boolean);
                return ps.length ? ps.join("\n\n") : art.text.trim();
            } finally { doc.dispose(); }
        }
    }
}
