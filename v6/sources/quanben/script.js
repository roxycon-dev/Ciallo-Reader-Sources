class QuanbenSource extends NovelSource {
    name = "全本小说网"
    key = "quanben"
    version = "2.0.0"
    url = "https://www.quanben.io"

    _cipher = "PXhw7UT1B0a9kQDKZsjIASmOezxYG4CHo5Jyfg2b8FLpEvRr3WtVnlqMidu6cN"
    _headers = {
        "Referer": "https://www.quanben.io/",
        "User-Agent": "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36"
    }

    _encodeCallback(cb) {
        const n = this._cipher.length;
        let out = "";
        for (let i = 0; i < cb.length; i++) {
            const idx = this._cipher.indexOf(cb[i]);
            const mapped = idx === -1 ? cb[i] : this._cipher[(idx + 3) % n];
            out += this._cipher[(i * 7 + 1) % n] + mapped + this._cipher[(i * 11 + 5) % n];
        }
        return out;
    }

    search = {
        load: async (keyword, options, page) => {
            const res = await Network.get(`${this.url}/index.php?c=book&a=search&keywords=${encodeURIComponent(keyword)}`, this._headers);
            if (res.status !== 200) throw new Error("Quanben HTTP " + res.status);
            const doc = new HtmlDocument(res.body);
            try {
                const comics = [];
                for (const card of doc.querySelectorAll(".list2")) {
                    const a = card.querySelector("h3 a[href*='/n/'], a[href*='/n/']");
                    const href = a?.attributes?.href || "";
                    const m = href.match(/\/n\/([^/]+)\/?/);
                    const title = (a?.text || "").trim();
                    if (!m || !title) continue;
                    const author = (card.querySelector("p.author, .author")?.text || "").trim();
                    const img = card.querySelector("img")?.attributes?.src || "";
                    const cover = img ? (img.startsWith("http") ? img : this.url + (img.startsWith("/") ? "" : "/") + img) : "";
                    comics.push({ id: m[1], title, author, cover });
                }
                return { comics, maxPage: 1 };
            } finally { doc.dispose(); }
        }
    }

    comic = {
        loadInfo: async (id) => {
            const bookRes = await Network.get(`${this.url}/n/${id}/`, this._headers);
            if (bookRes.status !== 200) throw new Error("Quanben HTTP " + bookRes.status);
            const listRes = await Network.get(`${this.url}/n/${id}/list.html`, this._headers);
            if (listRes.status !== 200) throw new Error("Quanben list HTTP " + listRes.status);
            const bDoc = new HtmlDocument(bookRes.body);
            let title = id, author = "", cover = "", desc = "";
            try {
                title = (bDoc.querySelector("meta[property='og:novel:book_name']")?.attributes?.content ||
                         bDoc.querySelector("h1")?.text || id).trim();
                author = (bDoc.querySelector("meta[property='og:novel:author']")?.attributes?.content || "").trim();
                cover = (bDoc.querySelector("meta[property='og:image']")?.attributes?.content || "").trim();
                desc = (bDoc.querySelector(".description")?.text || "").trim();
            } finally { bDoc.dispose(); }

            let listHtml = listRes.body;
            const lm = listHtml.match(/load_more\(\s*'(\d+)'\s*\)/);
            const cm = listHtml.match(/var\s+callback\s*=\s*'([A-Za-z0-9_]+)'/);
            if (lm) {
                const cb = cm ? cm[1] : "cb12345";
                const b = this._encodeCallback(cb);
                const jr = await Network.get(`${this.url}/index.php?c=book&a=list.jsonp&callback=${cb}&book_id=${lm[1]}&b=${encodeURIComponent(b)}`, {
                    ...this._headers,
                    "Referer": `${this.url}/n/${id}/list.html`
                });
                if (jr.status === 200) {
                    const mJson = jr.body.match(/\{[\s\S]*\}/);
                    if (mJson) {
                        const obj = JSON.parse(mJson[0]);
                        if (obj.content) listHtml = obj.content;
                    }
                }
            }
            const lDoc = new HtmlDocument(listHtml);
            const chapters = [];
            try {
                for (const a of lDoc.querySelectorAll(".list3 a[href], a[href*='/n/']")) {
                    const href = a.attributes?.href || "";
                    const m = href.match(/\/n\/[^/]+\/(\d+\.html)/);
                    if (!m) continue;
                    const ctitle = a.text.trim();
                    if (!ctitle || ctitle.includes("[锁]")) continue;
                    chapters.push({ id: m[1], title: ctitle, order: chapters.length + 1 });
                }
            } finally { lDoc.dispose(); }
            return { id, title, author, cover, description: desc, chapters, url: `${this.url}/n/${id}/` };
        }
    }

    novel = {
        loadChapter: async (bookId, chId) => {
            let curUrl = chId.startsWith("http") ? chId : `${this.url}/n/${bookId}/${chId}`;
            const allText = [];
            for (let page = 1; page <= 20; page++) {
                const res = await Network.get(curUrl, this._headers);
                if (res.status !== 200) throw new Error("Quanben chapter HTTP " + res.status);
                const doc = new HtmlDocument(res.body);
                let nextUrl = null;
                try {
                    const root = doc.querySelector("#content");
                    if (!root) break;
                    const ps = root.querySelectorAll("p").map(p => p.text.trim()).filter(Boolean);
                    allText.push(ps.length ? ps.join("\n\n") : root.text.trim());
                    for (const a of doc.querySelectorAll("a[href]")) {
                        if (/下一页|下一頁/.test(a.text)) {
                            const h = a.attributes?.href || "";
                            if (h.includes("_")) {
                                nextUrl = h.startsWith("http") ? h : `${this.url}${h.startsWith("/") ? "" : `/n/${bookId}/`}${h}`;
                            }
                        }
                    }
                } finally { doc.dispose(); }
                if (!nextUrl || nextUrl === curUrl) break;
                curUrl = nextUrl;
            }
            return allText.join("\n\n");
        }
    }
}
