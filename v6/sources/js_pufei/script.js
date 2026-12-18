/** Archive reader adapter for 扑飞漫画网 (https://www.pufeimanhua.com/) */
class Pufei extends ComicSource {
    name = "扑飞漫画";
    key = "pufei";
    version = "1.2.0";
    minAppVersion = "1.6.0";
    url = "https://www.pufeimanhua.com";
    baseUrl = "https://www.pufeimanhua.com";
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36",
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Referer": "https://www.pufeimanhua.com/"
    };

    abs(path, origin = this.baseUrl) {
        path = String(path || "").trim();
        if (!path || /^(?:data|javascript|blob):/i.test(path)) return "";
        if (path.startsWith("//")) return "https:" + path;
        if (/^https?:\/\//i.test(path)) {
            return path.replace(/^http:\/\/((?:www\.)?pufeimanhua\.com|mhpic\.cnmanhua\.com|image\.zymkcdn\.com)/i, "https://$1");
        }
        const clean = path.replace(/^(?:\.\.\/)+/, "");
        return origin + (clean.startsWith("/") ? clean : "/" + clean);
    }

    safeImgUrl(raw) {
        const u = this.abs(raw);
        if (!u) return "";
        if (/[^\x00-\x7f]/.test(u)) {
            try { return encodeURI(u); } catch (_) { return u; }
        }
        return u;
    }

    initial(text) {
        const first = String(text || "").trim().charAt(0).toUpperCase();
        if (/^[A-Z]$/.test(first)) return first;
        if (!first) return "";
        try {
            const bytes = Array.from(new Uint8Array(Convert.encodeGbk(first)));
            if (bytes.length !== 2) return "";
            const code = bytes[0] * 256 + bytes[1] - 65536;
            const limits = [-20319,-20284,-19776,-19219,-18711,-18527,-18240,-17923,-17418,-16475,-16213,-15641,-15166,-14923,-14915,-14631,-14150,-14091,-13319,-12839,-12557,-11848,-11056];
            const letters = "ABCDEFGHJKLMNOPQRSTWXYZ";
            for (let i = limits.length - 1; i >= 0; i--) {
                if (code >= limits[i]) return letters.charAt(i);
            }
        } catch (_) {}
        return "";
    }

    extractEntries(html, outMap, selector = "a[href*='manhua/']") {
        const doc = new HtmlDocument(html);
        try {
            for (const a of doc.querySelectorAll(selector)) {
                const href = a.attributes?.href || "";
                const m = href.match(/manhua\/(\d+)\/?/);
                if (!m) continue;
                const bid = m[1];
                const id = `${this.baseUrl}/manhua/${bid}/`;
                let rawTitle = (a.attributes?.title || a.text || "").trim();
                rawTitle = rawTitle.replace(/漫画$/, "").trim();
                if (!rawTitle || rawTitle.length > 60) continue;
                const img = a.querySelector("img");
                const coverRaw = img?.attributes?.["data-src"] || img?.attributes?.src || "";
                const cover = coverRaw && !coverRaw.includes("space.gif")
                    ? this.abs(coverRaw)
                    : `https://image.zymkcdn.com/file/cover/${String(Math.floor(Number(bid) / 1000)).padStart(3, "0")}/${String(Number(bid) % 1000).padStart(3, "0")}.jpg`;
                const existing = outMap.get(id);
                if (!existing) {
                    outMap.set(id, new Comic({ id, title: rawTitle, cover, tags: [] }));
                } else if (!existing.title || (coverRaw && !coverRaw.includes("space.gif"))) {
                    outMap.set(id, new Comic({
                        id,
                        title: existing.title || rawTitle,
                        cover: (coverRaw && !coverRaw.includes("space.gif")) ? this.abs(coverRaw) : existing.cover,
                        tags: []
                    }));
                }
            }
        } finally { doc.dispose(); }
    }

    async loadCatalogEntries(keyword = "") {
        const letter = this.initial(keyword);
        const urls = [`${this.baseUrl}/rank/`, `${this.baseUrl}/update/`, `${this.baseUrl}/`];
        if (letter) urls.unshift(`${this.baseUrl}/sort/l${letter}/`);
        const cacheKey = `pufei_v1_${letter || "base"}`;
        const cached = this.loadData(cacheKey);
        if (cached && Array.isArray(cached.items) && Date.now() - (cached.at || 0) < 6 * 60 * 60 * 1000) {
            return cached.items.map(it => new Comic(it));
        }
        const responses = await Promise.all(urls.map(u => Network.get(u, this.headers).catch(() => null)));
        const map = new Map();
        for (const r of responses) {
            if (r && r.status === 200 && r.body) this.extractEntries(r.body, map);
        }
        const items = Array.from(map.values());
        if (items.length) {
            this.saveData(cacheKey, {
                at: Date.now(),
                items: items.map(c => ({ id: c.id, title: c.title, cover: c.cover }))
            });
        }
        return items;
    }

    async browse(path, selector) {
        const response = await Network.get(this.baseUrl + path, this.headers);
        if (response.status !== 200) throw new Error("扑飞漫画目录 HTTP " + response.status);
        const works = new Map();
        this.extractEntries(response.body, works, selector);
        if (!works.size) throw new Error("扑飞漫画未返回作品目录");
        return {comics: Array.from(works.values()), maxPage: 1};
    }

    explore = [
        {title: "编辑推荐", type: "multiPageComicList", load: () => this.browse("/rec/", ".editorRecommend a[href]")},
        {title: "最近更新", type: "multiPageComicList", load: () => this.browse("/update/", "a[href*='manhua/']")},
        {title: "漫画总榜", type: "multiPageComicList", load: () => this.browse("/rank/", ".rank-type-box .rank-list a[href]")}
    ];

    category = {
        title: "扑飞漫画分类",
        parts: [{
            name: "原站题材",
            type: "dynamic",
            loader: async () => {
                const response = await Network.get(this.baseUrl + "/sort/", this.headers);
                if (response.status !== 200) throw new Error("扑飞漫画分类 HTTP " + response.status);
                const document = new HtmlDocument(response.body);
                try {
                    const routes = new Map();
                    for (const a of document.querySelectorAll("a[href]")) {
                        const match = /^(?:\.\.\/|\/)?sort\/(t[1-9]\d?)\/$/.exec(a.attributes.href || "");
                        const label = a.text.trim();
                        if (match && label && !routes.has(match[1]))
                            routes.set(match[1], {label, target: {page: "category", attributes: {category: label, param: match[1]}}});
                    }
                    if (!routes.size) throw new Error("扑飞漫画未返回题材导航");
                    return Array.from(routes.values());
                } finally { document.dispose(); }
            }
        }]
    };

    categoryComics = {
        load: (_genre, id) => {
            if (!/^t[1-9]\d?$/.test(id)) throw new Error("扑飞漫画分类参数无效");
            return this.browse("/sort/" + id + "/", ".rank-list h3 a[href]");
        }
    };

    search = {
        load: async (keyword, options, page = 1) => {
            const q = String(keyword || "").trim().toLowerCase();
            if (!q) return { comics: [], maxPage: 1 };
            const entries = await this.loadCatalogEntries(q);
            const matched = entries.filter(c => c.title.toLowerCase().includes(q));
            return { comics: matched, maxPage: 1 };
        }
    };

    comic = {
        loadInfo: async (id) => {
            const rawId = String(id || "").trim();
            const mNum = rawId.match(/(?:manhua\/)?(\d+)/);
            if (!mNum) throw new Error("扑飞漫画作品链接无效");
            const bookNum = mNum[1];
            const url = `${this.baseUrl}/manhua/${bookNum}/`;
            const res = await Network.get(url, this.headers);
            if (res.status !== 200) throw new Error("扑飞详情加载失败: HTTP " + res.status);
            const doc = new HtmlDocument(res.body);
            try {
                const title = (doc.querySelector("h1.title, h1")?.text || "").trim() || bookNum;
                const coverEl = doc.querySelector(".detail-cover img, .comic-cover img, .hd img");
                const cover = this.abs(coverEl?.attributes?.["data-src"] || coverEl?.attributes?.src || "");
                const desc = (doc.querySelector("#comic_desc, .desc-con, .desc")?.text || "").trim();
                const tags = (doc.querySelectorAll("#randomColor a.tags, .attr a.tags").map(a => (a.text || "").trim()).filter(Boolean));
                const list = [];
                const seen = new Set();
                for (const a of doc.querySelectorAll("#chapterList a[href*='chapter/'], ul.chapter-list a[href*='chapter/']")) {
                    const mc = (a.attributes?.href || "").match(/chapter\/(\d+)\/?/);
                    if (!mc) continue;
                    const chUrl = `${this.baseUrl}/chapter/${mc[1]}/`;
                    if (seen.has(chUrl)) continue;
                    const chTitle = (a.attributes?.title || a.text || "").trim();
                    if (!chTitle) continue;
                    seen.add(chUrl);
                    list.push([chUrl, chTitle]);
                }
                if (!list.length) throw new Error("该作品在扑飞归档镜像暂无可读章节");
                const chapters = new Map(list.reverse());
                return new ComicDetails({
                    title,
                    cover,
                    description: desc,
                    tags: { "标签": tags },
                    chapters
                });
            } finally { doc.dispose(); }
        },
        loadEp: async (comicId, epId) => {
            const url = this.abs(epId);
            const res = await Network.get(url, { ...this.headers, "Referer": this.abs(comicId) || `${this.baseUrl}/` });
            if (res.status !== 200) throw new Error("扑飞章节加载失败: HTTP " + res.status);
            const images = [];
            const seen = new Set();
            const rawBody = String(res.body || "");
            const mArr = rawBody.match(/chapter_list_all\s*:\s*(\[[^\]]*\])/);
            if (mArr) {
                try {
                    const parsed = JSON.parse(mArr[1]);
                    if (Array.isArray(parsed)) {
                        for (const raw of parsed) {
                            const clean = this.safeImgUrl(raw);
                            if (clean && !seen.has(clean)) {
                                seen.add(clean);
                                images.push(clean);
                            }
                        }
                    }
                } catch (_) {}
            }
            if (!images.length) {
                const doc = new HtmlDocument(rawBody);
                try {
                    for (const img of doc.querySelectorAll("img")) {
                        const raw = img.attributes?.["data-src"] || img.attributes?.["data-original"] || img.attributes?.src || "";
                        if (!/mhpic\.[^/]+\/comic\//i.test(raw)) continue;
                        const clean = this.safeImgUrl(raw);
                        if (clean && !seen.has(clean)) {
                            seen.add(clean);
                            images.push(clean);
                        }
                    }
                } finally { doc.dispose(); }
            }
            if (!images.length) {
                const matches = rawBody.match(/https?:\/\/mhpic\.[^/\s"'<>]+\/comic\/[^\s"'<>]+/gi) || [];
                for (const raw of matches) {
                    const clean = this.safeImgUrl(raw);
                    if (clean && !seen.has(clean)) {
                        seen.add(clean);
                        images.push(clean);
                    }
                }
            }
            if (!images.length) throw new Error("扑飞章节未返回图片");
            return { images };
        },
        onImageLoad: () => ({
            headers: {
                "User-Agent": this.headers["User-Agent"],
                "Referer": "https://www.zymk.cn/"
            }
        }),
        onThumbnailLoad: () => ({
            headers: {
                "User-Agent": this.headers["User-Agent"],
                "Referer": "https://www.zymk.cn/"
            }
        })
    };
}
