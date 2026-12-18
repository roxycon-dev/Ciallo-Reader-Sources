class FanqieSource extends NovelSource {
    name = "番茄小说（公开聚合）"
    key = "fanqie"
    version = "2.0.0"
    url = "https://fanqienovel.com"

    _headers = {
        "Accept": "application/json",
        "User-Agent": "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36"
    }

    search = {
        load: async (keyword, options, page) => {
            const p = Math.max(1, Number(page) || 1);
            const offset = (p - 1) * 15;
            const url = `https://novel.snssdk.com/api/novel/channel/homepage/search/search/v1/?device_platform=android&parent_enterfrom=novel_channel_search.tab.&offset=${offset}&aid=1967&q=${encodeURIComponent(keyword)}`;
            const res = await Network.get(url, { ...this._headers, "Referer": "https://novel.snssdk.com/" });
            if (res.status !== 200) throw new Error("Fanqie search HTTP " + res.status);
            const json = JSON.parse(res.body);
            const rows = json?.data?.ret_data || [];
            const comics = [];
            for (const row of rows) {
                const bid = String(row.book_id || "");
                const title = String(row.title || row.book_name || "").replace(/<[^>]+>/g, "").trim();
                if (!/^\d{15,22}$/.test(bid) || !title || title.includes("***")) continue;
                comics.push({
                    id: bid,
                    title,
                    author: String(row.author || "").trim(),
                    cover: row.thumb_url || "",
                    description: String(row.abstract || "").trim(),
                    status: row.creation_status === "0" ? "已完结" : "连载中",
                    category: String(row.category || "").trim()
                });
            }
            return { comics, maxPage: 1 };
        }
    }

    comic = {
        loadInfo: async (id) => {
            const [sRes, cRes] = await Promise.all([
                Network.get(`https://www.shuhuangdian.com/api/book?id=${encodeURIComponent("fq" + id)}`, this._headers).catch(() => null),
                Network.get(`${this.url}/api/reader/directory/detail?bookId=${encodeURIComponent(id)}`, this._headers)
            ]);
            if (cRes.status !== 200) throw new Error("Fanqie toc HTTP " + cRes.status);
            const tocJson = JSON.parse(cRes.body)?.data || {};
            let bookInfo = (sRes && sRes.status === 200 ? JSON.parse(sRes.body)?.data?.bookInfo : null) || null;
            if (!bookInfo || !bookInfo.bookTitle) {
                const dRes = await Network.get(`https://biek.top/api/fq.php?action=detail&book_id=${encodeURIComponent(id)}`, this._headers).catch(() => null);
                const infos = dRes && dRes.status === 200 ? JSON.parse(dRes.body)?.data?.book_infos : null;
                if (Array.isArray(infos)) bookInfo = infos.find(x => String(x?.book_id) === id) || infos[0] || {};
            }
            bookInfo = bookInfo || {};
            const volumes = tocJson.chapterListWithVolume || [];
            const chapters = [];
            for (const vol of volumes) {
                if (!Array.isArray(vol)) continue;
                for (const it of vol) {
                    if (!it || it.needPay !== 0 || it.isPaidPublication || it.isPaidStory) continue;
                    chapters.push({
                        id: String(it.itemId),
                        title: String(it.title || "").trim(),
                        group: String(it.volume_name || "").trim(),
                        order: chapters.length + 1
                    });
                }
            }
            return {
                id,
                title: String(bookInfo.bookTitle || bookInfo.book_name || tocJson.bookName || id).trim(),
                author: String(bookInfo.authorName || bookInfo.author || "").trim(),
                cover: bookInfo.coverImgUrl || bookInfo.thumb_url || "",
                description: String(bookInfo.bookIntro || bookInfo.abstract || "").trim(),
                chapters,
                url: `${this.url}/page/${id}`
            };
        }
    }

    novel = {
        loadChapter: async (bookId, chId) => {
            let lastErr = null;
            for (let attempt = 0; attempt < 2; attempt++) {
                try {
                    const res = await Network.get(`https://biek.top/api/fq.php?action=content&item_id=${encodeURIComponent(chId)}`, this._headers);
                    if (res.status !== 200) throw new Error("Fanqie chapter HTTP " + res.status);
                    const json = JSON.parse(res.body);
                    const html = json?.data?.content || json?.content || json?.data?.txt || "";
                    if (!html) throw new Error("番茄正文接口暂时不可用");
                    const doc = new HtmlDocument(html);
                    try {
                        const ps = doc.querySelectorAll("p").map(p => p.text.trim()).filter(Boolean);
                        return ps.length ? ps.join("\n\n") : String(html).replace(/<[^>]+>/g, "\n").trim();
                    } finally { doc.dispose(); }
                } catch (e) {
                    lastErr = e;
                    if (attempt < 1) await new Promise(r => setTimeout(r, 400));
                }
            }
            throw lastErr || new Error("番茄正文接口暂时不可用");
        }
    }
}
