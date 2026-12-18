class IxdzsSource extends NovelSource {
    name = "爱下电子书"
    key = "ixdzs8"
    version = "2.0.0"
    url = "https://ixdzs8.com"

    _headers(extra = {}) {
        const savedCk = this.loadData("cn_v_cookie");
        return {
            "User-Agent": "EASYREADER/1.6 (+Android Reader)",
            "Referer": "https://ixdzs8.com/",
            "Cookie": savedCk || "__cn_v=ix26_k7m9p3w8",
            ...extra
        };
    }

    async _getDoc(url) {
        let res = await Network.get(url, this._headers());
        if (res.body && res.body.includes("__cn_v=")) {
            const pm = res.body.match(/document\.cookie\s*=\s*"__cn_v=([^"]+)"\s*\+\s*"_"\s*\+\s*s/);
            const sm = res.body.match(/(?:var|let|const)\s+s\s*=\s*\(\s*(\d+)\s*\)\.toString\(36\)\s*\+\s*\(\s*(\d+)\s*\)\.toString\(36\)/);
            if (pm && sm) {
                const ck = `__cn_v=${pm[1]}_${Number(sm[1]).toString(36)}${Number(sm[2]).toString(36)}`;
                this.saveData("cn_v_cookie", ck);
                res = await Network.get(url, this._headers({ "Cookie": ck }));
            }
        }
        const saved = this.loadData("cn_v_cookie");
        if (saved && res.status === 200 && res.body.includes("<title>Loading...</title>")) {
            res = await Network.get(url, this._headers({ "Cookie": saved }));
        }
        if (res.status !== 200) throw new Error("ixdzs8 HTTP " + res.status);
        return res.body;
    }

    search = {
        load: async (keyword, options, page) => {
            const p = Math.max(1, Number(page) || 1);
            const body = await this._getDoc(`${this.url}/bsearch?q=${encodeURIComponent(keyword)}&page=${p}`);
            const doc = new HtmlDocument(body);
            try {
                const comics = [];
                for (const card of doc.querySelectorAll("ul.u-list > li, .u-list li, .l-info")) {
                    const a = card.querySelector("h3.bname a[href]") || card.querySelector("a[href*='/read/']");
                    const href = a?.attributes?.href || "";
                    const m = href.match(/\/read\/(\d+)/);
                    const title = (a?.text || "").trim();
                    if (!m || !title) continue;
                    const author = (card.querySelector(".bauthor a, .author")?.text || "").trim();
                    const img = card.querySelector("img")?.attributes?.src || "";
                    const cover = img ? (img.startsWith("http") ? img : this.url + (img.startsWith("/") ? "" : "/") + img) : "";
                    const desc = (card.querySelector(".l-p, .bintro")?.text || "").trim();
                    comics.push({ id: m[1], title, author, cover, description: desc });
                }
                return { comics, maxPage: 1 };
            } finally { doc.dispose(); }
        }
    }

    comic = {
        loadInfo: async (id) => {
            const body = await this._getDoc(`${this.url}/read/${id}/`);
            const doc = new HtmlDocument(body);
            let title = "", author = "", cover = "", desc = "";
            let chapters = [];
            try {
                title = (doc.querySelector("h1, .n-text h1")?.text || id).trim();
                author = (doc.querySelector(".n-text a[href*='/author'], .author")?.text || "").trim();
                cover = doc.querySelector(".n-img img, meta[property='og:image']")?.attributes?.content ||
                        doc.querySelector(".n-img img")?.attributes?.src || "";
                if (cover && !cover.startsWith("http")) cover = this.url + (cover.startsWith("/") ? "" : "/") + cover;
                desc = (doc.querySelector("#intro, .p_intro, meta[name='description']")?.attributes?.content ||
                        doc.querySelector("#intro, .p_intro")?.text || "").trim();
                for (const a of doc.querySelectorAll("#clist a[href], .chapter a[href]")) {
                    const href = a.attributes?.href || "";
                    const m = href.match(/p(\d+)\.html/);
                    if (m) {
                        chapters.push({ id: `p${m[1]}.html`, title: a.text.trim(), order: chapters.length + 1 });
                    }
                }
            } finally { doc.dispose(); }
            if (!chapters.length) {
                const clRes = await Network.sendRequest("POST", `${this.url}/novel/clist/`, this._headers({
                    "Content-Type": "application/x-www-form-urlencoded"
                }), `bid=${encodeURIComponent(id)}`);
                if (clRes.status === 200) {
                    const json = JSON.parse(clRes.body);
                    const rows = json?.data || [];
                    chapters = rows.filter(r => r && r.ordernum != null).map((r, i) => ({
                        id: `p${r.ordernum}.html`,
                        title: String(r.title || `第 ${i + 1} 章`).trim(),
                        order: i + 1
                    }));
                }
            }
            return { id, title, author, cover, description: desc, chapters, url: `${this.url}/read/${id}/` };
        }
    }

    novel = {
        loadChapter: async (bookId, chId) => {
            const path = chId.startsWith("http") ? chId : `${this.url}/read/${bookId}/${chId}`;
            const body = await this._getDoc(path);
            const doc = new HtmlDocument(body);
            try {
                const el = doc.querySelector("article.page-content section, #content, .page-content, article");
                if (!el) throw new Error("未找到正文内容");
                const ps = el.querySelectorAll("p").map(p => p.text.trim()).filter(t => t && !t.includes("ixdzs"));
                return ps.length ? ps.join("\n\n") : el.text.trim();
            } finally { doc.dispose(); }
        }
    }
}
