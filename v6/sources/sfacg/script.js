class SfacgSource extends NovelSource {
    name = "SF轻小说"
    key = "sfacg"
    version = "2.0.0"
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

    novel = {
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
