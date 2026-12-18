class AutoNovelSource extends NovelSource {
    name = "Novelia"
    key = "auto_novel"
    version = "2.0.0"
    url = "https://n.novelia.cc"

    _headers = {
        "Accept": "application/json",
        "Referer": "https://n.novelia.cc/",
        "User-Agent": "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36"
    }

    _toBook(bookId, d) {
        const authors = Array.isArray(d.authors) ? d.authors.map(a => a?.name).filter(Boolean).join("、") : "";
        const toc = Array.isArray(d.toc) ? d.toc : [];
        return {
            id: bookId,
            title: String(d.titleZh || d.titleJp || bookId).trim(),
            originalTitle: d.titleJp || "",
            author: authors,
            description: String(d.introductionZh || "").trim(),
            status: d.type || "",
            chapterCount: toc.filter(c => c && c.chapterId).length || d.jp || 0,
            tags: Array.isArray(d.keywords) ? d.keywords.filter(Boolean) : [],
        };
    }

    search = {
        load: async (keyword, options, page) => {
            const q = String(keyword || "").trim();
            const p = Math.max(0, (Number(page) || 1) - 1);
            const providers = "syosetu,kakuyomu,novelup,hameln,alphapolis";
            const url = `${this.url}/api/novel?page=${p}&pageSize=20&query=${encodeURIComponent(q)}&provider=${providers}&type=0&level=1&translate=2&sort=0`;
            const res = await Network.get(url, this._headers);
            if (res.status !== 200) throw new Error("Novelia HTTP " + res.status);
            const data = JSON.parse(res.body);
            const items = Array.isArray(data.items) ? data.items : [];
            const comics = items.map(it => this._toBook(`${it.providerId}/${it.novelId}`, it))
                .filter(x => x.id && x.title);
            return { comics, maxPage: Math.max(1, Number(data.pageNumber || 1)) };
        }
    }

    comic = {
        loadInfo: async (id) => {
            const res = await Network.get(`${this.url}/api/novel/${id}`, this._headers);
            if (res.status !== 200) throw new Error("Novelia HTTP " + res.status);
            const d = JSON.parse(res.body);
            const book = this._toBook(id, d);
            let group = "";
            const chapters = [];
            (d.toc || []).forEach((it, idx) => {
                if (!it) return;
                if (!it.chapterId) {
                    group = String(it.titleZh || it.titleJp || "").trim();
                    return;
                }
                chapters.push({
                    id: String(it.chapterId),
                    title: String(it.titleZh || it.titleJp || `第 ${chapters.length + 1} 话`).trim(),
                    group,
                    order: idx + 1,
                });
            });
            return { ...book, chapters, url: `${this.url}/novel/${id}` };
        }
    }

    novel = {
        loadChapter: async (bookId, chId) => {
            const res = await Network.get(`${this.url}/api/novel/${bookId}/chapter/${encodeURIComponent(chId)}`, this._headers);
            if (res.status !== 200) throw new Error("Novelia HTTP " + res.status);
            const d = JSON.parse(res.body);
            const orig = Array.isArray(d.paragraphs) ? d.paragraphs : [];
            const trans = ["sakuraParagraphs", "gptParagraphs", "youdaoParagraphs", "baiduParagraphs"]
                .map(k => d[k]).find(a => Array.isArray(a) && a.length === orig.length);
            const out = [];
            for (let i = 0; i < orig.length; i++) {
                const t = (trans?.[i] || "").trim() || String(orig[i] || "").trim();
                if (t) out.push(t);
            }
            return out.join("\n\n");
        }
    }
}
