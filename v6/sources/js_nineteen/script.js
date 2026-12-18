/** Adapter for 19漫画 (https://www.19manhua.com) */
class Nineteen extends ComicSource {
    name = "19漫画";
    key = "nineteen";
    version = "1.3.1";
    minAppVersion = "1.6.0";
    url = "https://www.19manhua.com";
    baseUrl = "https://www.19manhua.com";
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36",
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Referer": "https://www.19manhua.com/"
    };

    abs(raw) {
        const value = String(raw || "").trim();
        if (!value || /^(?:data|javascript|blob):/i.test(value)) return "";
        if (value.startsWith("//")) return "https:" + value;
        if (/^https?:\/\//.test(value)) return value;
        return this.baseUrl + (value.startsWith("/") ? value : "/" + value);
    }

    parseCards(html, page = 1) {
        const doc = new HtmlDocument(html);
        try {
            const comics = [];
            const seen = new Set();
            for (const item of doc.querySelectorAll("li.hl-list-item")) {
                const thumb = item.querySelector("a.hl-item-thumb, a[href*='/comics-reading/']");
                const href = thumb?.attributes?.href || "";
                const m = href.match(/\/comics-reading\/(\d+)\.html/);
                if (!m) continue;
                const id = this.abs(`/comics-reading/${m[1]}.html`);
                if (seen.has(id)) continue;
                const titleLink = item.querySelector(".hl-item-title a") || thumb;
                const title = (titleLink?.attributes?.title || titleLink?.text || thumb?.attributes?.title || "").trim();
                if (!title) continue;
                seen.add(id);
                const coverRaw = thumb?.attributes?.["data-original"] || thumb?.attributes?.["data-src"] || "";
                const cover = coverRaw && !coverRaw.startsWith("data:") ? this.abs(coverRaw) : "";
                const sub = (item.querySelector(".hl-item-sub")?.text || "").trim();
                comics.push(new Comic({
                    id,
                    title,
                    subTitle: sub,
                    cover,
                    latestChapter: sub || null,
                    tags: []
                }));
            }
            let maxPage = page;
            for (const a of doc.querySelectorAll("ul.hl-page-wrap a[href]")) {
                const href = a.attributes?.href || "";
                const mp = href.match(/[?&]page=(\d+)|\/page\/(\d+)/);
                if (mp) {
                    const n = parseInt(mp[1] || mp[2], 10);
                    if (n > maxPage) maxPage = n;
                }
            }
            return { comics, maxPage };
        } finally { doc.dispose(); }
    }

    explore = [
        {
            title: "19漫画",
            type: "multiPartPage",
            load: async () => {
                const [latestRes, rankRes] = await Promise.all([
                    Network.get(`${this.baseUrl}/latest-comics`, this.headers).catch(() => null),
                    Network.get(`${this.baseUrl}/desirable-comics`, this.headers).catch(() => null),
                ]);
                const parts = [];
                if (latestRes && latestRes.status === 200) {
                    parts.push({ title: "最新更新", comics: this.parseCards(latestRes.body).comics });
                }
                if (rankRes && rankRes.status === 200) {
                    parts.push({ title: "热门推荐", comics: this.parseCards(rankRes.body).comics });
                }
                if (!parts.length) throw new Error("19漫画首页加载失败");
                return parts;
            }
        }
    ];

    async browseCatalog(genre, order, page) {
        if (!/^[\p{L}\p{N}-]{1,20}$/u.test(genre) || !["time", "hits"].includes(order) ||
            !Number.isSafeInteger(page) || page < 1) throw new Error("19漫画分类参数无效");
        const path = "/comics-catalog/" + encodeURIComponent(genre) + "/ob/" + order + "/st/all";
        const res = await Network.get(this.baseUrl + path + (page > 1 ? "/page/" + page : ""), this.headers);
        if (res.status !== 200) throw new Error("19漫画分类 HTTP " + res.status);
        return this.parseCards(res.body, page);
    }

    category = {
        title: "19漫画分类",
        parts: [{
            name: "原站分类",
            type: "dynamic",
            loader: async () => {
                const res = await Network.get(this.baseUrl + "/comics-catalog", this.headers);
                if (res.status !== 200) throw new Error("19漫画分类目录 HTTP " + res.status);
                const doc = new HtmlDocument(res.body);
                try {
                    const genres = new Map();
                    for (const link of doc.querySelectorAll(".hl-filter-list a[href]")) {
                        const match = /^\/comics-catalog\/([^/?#]+)\/ob\/time\/st\/all$/.exec(link.attributes.href || "");
                        if (!match) continue;
                        let genre;
                        try { genre = decodeURIComponent(match[1]); } catch (_) { continue; }
                        const label = link.text.trim();
                        if (!/^[\p{L}\p{N}-]{1,20}$/u.test(genre) || (genre === "all" ? label !== "全部" : label !== genre)) continue;
                        genres.set(genre, {label, target: {page: "category", attributes: {category: label, param: genre}}});
                    }
                    if (!genres.size) throw new Error("19漫画未返回分类目录");
                    return Array.from(genres.values());
                } finally { doc.dispose(); }
            }
        }]
    };

    categoryComics = {
        load: async (_category, genre, _options, page) => this.browseCatalog(genre, "time", page),
        ranking: {
            options: ["hits-阅读排行"],
            load: async (order, page) => this.browseCatalog("all", order, page)
        }
    };

    search = {
        load: async (keyword, options, page = 1) => {
            const q = String(keyword || "").trim();
            if (!q) return { comics: [], maxPage: 1 };
            let url = `${this.baseUrl}/cata.php?key=${encodeURIComponent(q)}`;
            if (page > 1) url += `&page=${page}`;
            const res = await Network.get(url, this.headers);
            if (res.status !== 200) throw new Error("19漫画搜索失败: HTTP " + res.status);
            return this.parseCards(res.body, page);
        }
    };

    comic = {
        loadInfo: async (id) => {
            const url = this.abs(id);
            const m = url.match(/\/comics-reading\/(\d+)\.html/);
            if (!m) throw new Error("19漫画作品链接无效");
            const bookNum = m[1];
            const res = await Network.get(url, this.headers);
            if (res.status !== 200) throw new Error("19漫画详情加载失败: HTTP " + res.status);
            const doc = new HtmlDocument(res.body);
            try {
                const title = (doc.querySelector("h1.hl-dc-title, h1")?.text || "").trim() || bookNum;
                const coverEl = doc.querySelector(".hl-dc-pic .hl-item-thumb, .hl-dc-pic img");
                const cover = this.abs(coverEl?.attributes?.["data-original"] || coverEl?.attributes?.src || "");
                let desc = "";
                const tags = {};
                for (const li of doc.querySelectorAll(".hl-full-box li, .hl-dc-content li")) {
                    const txt = (li.text || "").trim();
                    if (txt.startsWith("简介：") || txt.startsWith("简介:")) {
                        desc = txt.replace(/^简介[：:]\s*/, "").trim();
                    } else if (txt.includes("：")) {
                        const [k, v] = txt.split("：", 2);
                        if (k && v) tags[k.trim()] = v.trim().split(/[,，/\s]+/).filter(Boolean);
                    }
                }
                const chapters = new Map();
                const chPrefix = `/comics-reading/${bookNum}/`;
                for (const a of doc.querySelectorAll("#hl-plays-list a[href], ul.hl-plays-list a[href]")) {
                    const href = a.attributes?.href || "";
                    if (!href.includes(chPrefix)) continue;
                    const chUrl = this.abs(href);
                    const chTitle = (a.attributes?.title || a.text || "").trim();
                    if (chTitle && !chapters.has(chUrl)) chapters.set(chUrl, chTitle);
                }
                if (chapters.size === 0) {
                    for (const a of doc.querySelectorAll(`a[href*='${chPrefix}']`)) {
                        const chUrl = this.abs(a.attributes?.href || "");
                        const chTitle = (a.attributes?.title || a.text || "").trim();
                        if (chTitle && !chapters.has(chUrl)) chapters.set(chUrl, chTitle);
                    }
                }
                if (chapters.size === 0) throw new Error("19漫画未返回章节列表");
                return new ComicDetails({
                    title,
                    cover,
                    description: desc,
                    tags,
                    chapters
                });
            } finally { doc.dispose(); }
        },
        loadEp: async (comicId, epId) => {
            const url = this.abs(epId);
            const res = await Network.get(url, { ...this.headers, "Referer": this.abs(comicId) || `${this.baseUrl}/` });
            if (res.status !== 200) throw new Error("19漫画章节加载失败: HTTP " + res.status);
            const doc = new HtmlDocument(res.body);
            try {
                const images = [];
                const seen = new Set();
                for (const img of doc.querySelectorAll("img.hl-lazy, img.lazy, img")) {
                    const src = this.abs(img.attributes?.["data-original"] || img.attributes?.["data-src"] || img.attributes?.src || "");
                    if (!src || seen.has(src)) continue;
                    if (/\/manga_pics\//i.test(src)) {
                        seen.add(src);
                        images.push(src);
                    }
                }
                if (!images.length) throw new Error("19漫画章节未返回图片");
                return { images };
            } finally { doc.dispose(); }
        },
        onImageLoad: () => ({ headers: this.headers }),
        onThumbnailLoad: () => ({ headers: this.headers })
    };
}
