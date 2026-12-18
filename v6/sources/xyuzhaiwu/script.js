class XyuzhaiwuSource extends NovelSource {
    name = "御宅书屋"
    key = "xyuzhaiwu"
    version = "2.2.0"
    url = "https://m.xyuzhaiwu7.com"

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

    _bookUrl(id) {
        return `${this.url}/novel/${id}.html`;
    }

    async _post(url, body) {
        let lastErr;
        for (let i = 0; i < 2; i++) {
            try {
                return await Network.sendRequest("POST", url, this._headers({
                    "Content-Type": "application/x-www-form-urlencoded"
                }), body);
            } catch (e) { lastErr = e; }
        }
        throw lastErr;
    }

    async discoveryPage(path, parse) {
        const response = await Network.get(this.url + path, this._headers());
        if (response.status !== 200) throw new Error("御宅书屋发现 HTTP " + response.status);
        const document = new HtmlDocument(response.body);
        try { return parse(document); }
        finally { document.dispose(); }
    }

    discoveryBooks(links, genre) {
        const books = new Map();
        for (const link of links) {
            const id = /^\/novel\/(\d+)\.html$/.exec(link.attributes.href || "")?.[1];
            const title = link.text.trim();
            if (!id || !title || books.has(id)) continue;
            const card = link.parent?.parent;
            const image = card?.querySelector("img");
            const cover = image?.attributes?.["data-src"] || image?.attributes?.src || "";
            books.set(id, {id, title, cover: this._abs(cover), tags: genre ? [genre] : []});
        }
        return Array.from(books.values());
    }

    explore = [{
        title: "最新小说",
        type: "multiPageComicList",
        load: () => this.discoveryPage("/", document => {
            const section = document.querySelector(".q_top.c_big")?.nextElementSibling;
            const comics = this.discoveryBooks(section?.querySelectorAll("a[href*='/novel/']") || []);
            if (!comics.length) throw new Error("御宅书屋未返回最新小说");
            return {comics, maxPage: 1};
        })
    }];

    category = {
        title: "御宅书屋分类",
        parts: [{
            name: "原站题材",
            type: "dynamic",
            loader: () => this.discoveryPage("/", document => {
                const genres = new Map();
                for (const a of document.querySelectorAll("a[href]")) {
                    const id = /^\/wapsort\/([1-9]\d?)_1\.html$/.exec(a.attributes.href || "")?.[1];
                    const label = a.text.trim();
                    if (id && label && !genres.has(id))
                        genres.set(id, {label, target: {page: "category", attributes: {category: label, param: id}}});
                }
                if (!genres.size) throw new Error("御宅书屋未返回分类导航");
                return Array.from(genres.values());
            })
        }]
    };

    categoryComics = {
        load: async (genre, id, _options, page) => {
            if (!/^[1-9]\d?$/.test(id) || !Number.isSafeInteger(page) || page < 1) throw new Error("御宅书屋分类参数无效");
            const path = "/wapsort/" + id + "_" + page + ".html";
            const next = "/wapsort/" + id + "_" + (page + 1) + ".html";
            return this.discoveryPage(path, document => ({
                comics: this.discoveryBooks(document.querySelectorAll(".common-bookele h3 a[href]"), genre),
                maxPage: document.querySelectorAll("a[href]").some(a => a.attributes.href === next) ? page + 1 : page
            }));
        },
        ranking: {
            options: ["all-总热榜", "day-今日热榜", "week-本周热榜", "month-本月热榜"],
            load: (id, page) => {
                const tabs = {day: "今日热榜", week: "本周热榜", month: "本月热榜", all: "总热榜"};
                if (!Object.hasOwn(tabs, id) || page !== 1) throw new Error("御宅书屋榜单参数无效");
                return this.discoveryPage("/", document => {
                    const labels = document.querySelectorAll(".visit-top h2 span");
                    const index = labels.findIndex(label => label.text.trim() === tabs[id]);
                    const panel = document.querySelectorAll(".visit-top .chapterList > div")[index];
                    const comics = this.discoveryBooks(panel?.querySelectorAll("li a[href]") || []);
                    if (!comics.length) throw new Error("御宅书屋未返回所选榜单");
                    return {comics, maxPage: 1};
                });
            }
        }
    };

    search = {
        load: async (keyword, options, page) => {
            const q = String(keyword || "").trim();
            if (!q) return { comics: [], maxPage: 1 };
            const searchUrl = `${this.url}/s.php`;
            const body = `s=${encodeURIComponent(q)}&type=articlename`;
            const res = await this._post(searchUrl, body);
            if (res.status !== 200) throw new Error("xyuzhaiwu search HTTP " + res.status);
            const doc = new HtmlDocument(res.body);
            try {
                const comics = [];
                const seen = new Set();
                for (const a of doc.querySelectorAll("a[href*='/novel/'], a[href*='/book/']")) {
                    const href = a?.attributes?.href || "";
                    const m = href.match(/\/(?:novel|book)\/(\d+)\.html(?:$|[?#])/);
                    const title = (a?.text || "").trim();
                    if (!m || !title || title === "开始阅读" || title === "目录" || seen.has(m[1])) continue;
                    seen.add(m[1]);
                    comics.push({ id: m[1], title, author: "" });
                }
                return { comics, maxPage: 1 };
            } finally { doc.dispose(); }
        }
    }

    comic = {
        loadInfo: async (id) => {
            const bookId = String(id || "").replace(/^\/+|\/+$/g, "");
            const bookUrl = this._bookUrl(bookId);
            const res = await Network.get(bookUrl, this._headers());
            if (res.status !== 200) throw new Error("xyuzhaiwu detail HTTP " + res.status);
            let title = bookId;
            let author = "";
            let desc = "";
            const fallbackChapters = [];
            const seenFallback = new Set();
            const doc = new HtmlDocument(res.body);
            try {
                const rawTitle = (doc.querySelector("title")?.text || "").trim();
                const parts = rawTitle.split("_").map(s => s.trim()).filter(Boolean);
                if (parts.length >= 2 && !parts[0].includes("御宅屋")) {
                    title = parts[0];
                    if (!parts[1].includes("御宅屋")) author = parts[1];
                } else {
                    const ogTitle = doc.querySelector("meta[property='og:novel:book_name']")?.attributes?.content?.trim();
                    if (ogTitle) title = ogTitle;
                }
                author = author || (doc.querySelector("meta[property='og:novel:author']")?.attributes?.content || "").trim();
                desc = (doc.querySelector("meta[name='description']")?.attributes?.content
                    || doc.querySelector("meta[property='og:description']")?.attributes?.content || "").trim();
                const chRegex = new RegExp(`^\\/?novel\\/${bookId}\\/(\\d+)\\.html$`);
                for (const a of doc.querySelectorAll("a[href]")) {
                    const href = a.attributes?.href || "";
                    const path = href.replace(/^https?:\/\/[^/]+/, "");
                    if (!chRegex.test(path)) continue;
                    const t = (a.text || "").trim();
                    if (!t || t === "开始阅读" || t === "点击阅读") continue;
                    const absUrl = this._abs(path);
                    if (seenFallback.has(absUrl)) continue;
                    seenFallback.add(absUrl);
                    fallbackChapters.push({ id: absUrl, title: t, order: fallbackChapters.length + 1 });
                }
            } finally { doc.dispose(); }

            const chapters = [];
            const seenCh = new Set();
            let page = 1;
            const visitedPages = new Set();
            while (page <= 40 && !visitedPages.has(page)) {
                visitedPages.add(page);
                const listUrl = `${this.url}/novel/list/${bookId}/${page}.html`;
                const listRes = await Network.get(listUrl, this._headers({ "Referer": bookUrl })).catch(() => null);
                if (!listRes || listRes.status !== 200) break;
                const listDoc = new HtmlDocument(listRes.body);
                let nextPage = 0;
                try {
                    const chRegex = new RegExp(`^\\/?novel\\/${bookId}\\/(\\d+)\\.html$`);
                    for (const a of listDoc.querySelectorAll(`a[href*='/novel/${bookId}/']`)) {
                        const path = (a.attributes?.href || "").replace(/^https?:\/\/[^/]+/, "");
                        if (!chRegex.test(path)) continue;
                        const absUrl = this._abs(path);
                        const t = (a.text || "").trim();
                        if (!t || seenCh.has(absUrl)) continue;
                        seenCh.add(absUrl);
                        chapters.push({ id: absUrl, title: t, order: chapters.length + 1 });
                    }
                    const nextHref = listDoc.querySelector("#next")?.attributes?.href || "";
                    const nm = nextHref.match(new RegExp(`/novel/list/${bookId}/(\\d+)\\.html`));
                    if (nm) {
                        const np = parseInt(nm[1], 10);
                        if (np > page) nextPage = np;
                    }
                } finally { listDoc.dispose(); }
                if (!nextPage) break;
                page = nextPage;
            }

            return {
                id: bookId,
                title,
                author,
                description: desc,
                chapters: chapters.length ? chapters : fallbackChapters,
                url: bookUrl
            };
        }
    }

    novel = {
        loadChapter: async (bookId, chId) => {
            let cur = this._abs(chId);
            const basePath = cur.replace(/^https?:\/\/[^/]+/, "").replace(/\.html$/i, "");
            const splitRegex = new RegExp(`${basePath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}_\\d+\\.html$`, "i");
            const out = [];
            const seen = new Set();
            for (let i = 0; i < 15 && !seen.has(cur); i++) {
                seen.add(cur);
                const res = await Network.get(cur, this._headers({ "Referer": this._bookUrl(bookId) }));
                if (res.status !== 200) throw new Error("xyuzhaiwu chapter HTTP " + res.status);
                const doc = new HtmlDocument(res.body);
                let next = "";
                try {
                    const el = doc.querySelector("#nr") || doc.querySelector("#nr1");
                    if (!el) break;
                    const ps = el.querySelectorAll("p").map(p => (p.text || "").replace(/\u00a0/g, " ").trim()).filter(Boolean);
                    const raw = ps.length ? ps.join("\n\n") : (el.text || "");
                    const cleaned = raw
                        .replace(/&nbsp;/gi, " ")
                        .replace(/\u00a0/g, " ")
                        .split(/\r?\n/)
                        .map(line => line.trim())
                        .filter(Boolean)
                        .join("\n\n");
                    if (cleaned) out.push(cleaned);
                    const nh = this._abs(doc.querySelector("#pb_next")?.attributes?.href || doc.querySelector("#pt_next")?.attributes?.href || "");
                    if (nh && splitRegex.test(nh.replace(/^https?:\/\/[^/]+/, ""))) {
                        next = nh;
                    }
                } finally { doc.dispose(); }
                if (!next) break;
                cur = next;
            }
            return out.join("\n\n");
        }
    }
}
