class Dingdian888Source extends NovelSource {
    name = "顶点小说"
    key = "dingdian888"
    version = "2.0.0"
    url = "https://www.dingdian888.com"

    _headers(extra = {}) {
        return {
            "Referer": this.url + "/",
            "User-Agent": "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36",
            ...extra
        };
    }

    _abs(href) {
        if (!href) return "";
        if (href.startsWith("http")) return href;
        if (href.startsWith("//")) return "https:" + href;
        return this.url + (href.startsWith("/") ? "" : "/") + href;
    }

    search = {
        load: async (keyword, options, page) => {
            let res;
            const searchUrl = `${this.url}/s.php`;
            if ("POST" === "POST") {
                const parts = [`s=${encodeURIComponent(keyword)}`, "submit="];
                res = await Network.sendRequest("POST", searchUrl, this._headers({
                    "Content-Type": "application/x-www-form-urlencoded"
                }), parts.join("&"));
            } else {
                res = await Network.get(`${searchUrl}?s=${encodeURIComponent(keyword)}`, this._headers());
            }
            if (res.status !== 200) throw new Error("dingdian888 search HTTP " + res.status);
            const doc = new HtmlDocument(res.body);
            try {
                const comics = [];
                const seen = new Set();
                for (const card of doc.querySelectorAll("li")) {
                    const a = card.querySelector("span.name a[href*='/xiaoshuo/']");
                    const href = a?.attributes?.href || "";
                    const m = href.match(/\/xiaoshuo\/(\d+)\/?/);
                    const title = (a?.text || "").trim();
                    if (!m || !title || seen.has(m[1])) continue;
                    seen.add(m[1]);
                    const author = ("span.zuo" ? card.querySelector("span.zuo")?.text : "") || "";
                    comics.push({ id: m[1].replace(/^\/+|\/+$/g, ""), title, author: author.trim() });
                }
                return { comics, maxPage: 1 };
            } finally { doc.dispose(); }
        }
    }

    comic = {
        loadInfo: async (id) => {
            const bookUrl = this._bookUrl(id);
            let res = await Network.get(bookUrl, this._headers()).catch(() => null);
            if (!res || res.status !== 200) res = await Network.get(bookUrl, this._headers());
            if (res.status !== 200) throw new Error("dingdian888 detail HTTP " + res.status);
            const doc = new HtmlDocument(res.body);
            try {
                const title = (doc.querySelector("h1")?.text || doc.querySelector("meta[property='og:novel:book_name']")?.attributes?.content || id).trim();
                const author = (doc.querySelector("meta[property='og:novel:author']")?.attributes?.content || "").trim();
                const desc = (doc.querySelector("meta[property='og:description']")?.attributes?.content || "").trim();
                const chapters = [];
                const seen = new Set();
                for (const a of doc.querySelectorAll(".fen_4 li a[href]")) {
                    const href = this._abs(a.attributes?.href || "");
                    if (!href || !new RegExp("\\/zhangjie\\/\\d+\\/\\d+").test(href) || seen.has(href)) continue;
                    seen.add(href);
                    const t = a.text.trim();
                    if (t) chapters.push({ id: href, title: t, order: chapters.length + 1 });
                }
                return { id, title, author, description: desc, chapters, url: bookUrl };
            } finally { doc.dispose(); }
        }
    }

    _bookUrl(id) {
        return `${this.url}/xiaoshuo/${id.replace(/^xiaoshuo\//, "").replace(/^\/+|\/+$/g, "")}/`;
    }

    novel = {
        loadChapter: async (bookId, chId) => {
            let cur = this._abs(chId);
            const out = [];
            for (let i = 0; i < 15; i++) {
                const res = await Network.get(cur, this._headers());
                if (res.status !== 200) throw new Error("dingdian888 chapter HTTP " + res.status);
                const doc = new HtmlDocument(res.body);
                let next = "";
                try {
                    const el = doc.querySelector("#txt");
                    if (!el) break;
                    const ps = el.querySelectorAll("p").map(p => p.text.trim()).filter(Boolean);
                    out.push(ps.length ? ps.join("\n\n") : el.text.trim());
                    if ("#pb_next[href]") {
                        const n = doc.querySelector("#pb_next[href]");
                        const nh = this._abs(n?.attributes?.href || "");
                        if (nh && nh !== cur && nh.includes("_")) next = nh;
                    }
                } finally { doc.dispose(); }
                if (!next) break;
                cur = next;
            }
            return out.join("\n\n");
        }
    }
}
