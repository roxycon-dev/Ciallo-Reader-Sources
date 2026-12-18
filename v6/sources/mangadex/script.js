class MangaDexSource extends ComicSource {
    name = "MangaDex 漫画"
    key = "mangadex"
    version = "1.0.0"
    url = "https://api.mangadex.org"

    _headers = {
        "Accept": "application/json",
        "User-Agent": "CialloReader/1.0 (https://mangadex.org)"
    }

    async _getJson(url) {
        const res = await Network.get(url, this._headers);
        if (res.status !== 200) throw new Error("MangaDex HTTP " + res.status);
        return JSON.parse(res.body);
    }

    _pickTitle(attrs) {
        const t = attrs?.title || {};
        return t["zh"] || t["zh-hk"] || t["zh-ro"] || t["en"] || t["ja-ro"] || t["ja"] || Object.values(t)[0] || "";
    }

    _pickDesc(attrs) {
        const d = attrs?.description || {};
        return d["zh"] || d["zh-hk"] || d["en"] || Object.values(d)[0] || "";
    }

    _toBook(item) {
        const attrs = item.attributes || {};
        const rels = item.relationships || [];
        const authors = rels.filter(r => r.type === "author" || r.type === "artist")
            .map(r => r.attributes?.name).filter(Boolean);
        const coverRel = rels.find(r => r.type === "cover_art");
        const coverFile = coverRel?.attributes?.fileName;
        const cover = coverFile ? `https://uploads.mangadex.org/covers/${item.id}/${coverFile}.256.jpg` : "";
        return {
            id: item.id,
            title: this._pickTitle(attrs) || item.id,
            author: [...new Set(authors)].join("、"),
            cover,
            description: this._pickDesc(attrs),
            tags: (attrs.tags || []).map(t => t.attributes?.name?.en).filter(Boolean),
            status: attrs.status || "",
        };
    }

    search = {
        load: async (keyword, options, page) => {
            const p = Math.max(1, Number(page) || 1);
            const offset = (p - 1) * 20;
            const url = `${this.url}/manga?title=${encodeURIComponent(keyword)}&limit=20&offset=${offset}&includes[]=cover_art&includes[]=author&includes[]=artist&contentRating[]=safe&contentRating[]=suggestive&contentRating[]=erotica`;
            const data = await this._getJson(url);
            const total = Number(data.total || 0);
            const maxPage = Math.max(1, Math.ceil(total / 20));
            return {
                comics: (data.data || []).map(item => this._toBook(item)),
                maxPage,
            };
        }
    }

    comic = {
        loadInfo: async (id) => {
            const detailUrl = `${this.url}/manga/${encodeURIComponent(id)}?includes[]=cover_art&includes[]=author&includes[]=artist`;
            const detailJson = await this._getJson(detailUrl);
            const book = this._toBook(detailJson.data);
            const chapters = new Map();
            let offset = 0;
            while (offset < 2000) {
                const feedUrl = `${this.url}/manga/${encodeURIComponent(id)}/feed?limit=100&offset=${offset}&order[chapter]=asc&translatedLanguage[]=zh&translatedLanguage[]=zh-hk&translatedLanguage[]=en&contentRating[]=safe&contentRating[]=suggestive&contentRating[]=erotica`;
                const feed = await this._getJson(feedUrl);
                const rows = feed.data || [];
                if (!rows.length) break;
                for (const row of rows) {
                    const a = row.attributes || {};
                    if (a.externalUrl || !(a.pages > 0)) continue;
                    const lang = a.translatedLanguage || "";
                    const num = a.chapter != null ? `Ch.${a.chapter}` : (a.volume ? `Vol.${a.volume}` : "Oneshot");
                    const label = [num, a.title, lang ? `[${lang}]` : ""].filter(Boolean).join(" ");
                    chapters.set(row.id, label);
                }
                offset += rows.length;
                if (offset >= Number(feed.total || 0) || rows.length < 100) break;
            }
            return new ComicDetails({
                ...book,
                chapters,
                url: `https://mangadex.org/title/${id}`,
            });
        },
        loadEp: async (comicId, epId) => {
            const data = await this._getJson(`${this.url}/at-home/server/${encodeURIComponent(epId)}`);
            const base = data.baseUrl;
            const ch = data.chapter || {};
            const hash = ch.hash;
            const files = ch.dataSaver?.length ? ch.dataSaver : (ch.data || []);
            const mode = ch.dataSaver?.length ? "data-saver" : "data";
            if (!base || !hash || !files.length) throw new Error("该章节没有可读取的图片");
            return {
                images: files.map(f => `${base}/${mode}/${hash}/${f}`)
            };
        },
        onImageLoad: (url) => ({
            url,
            headers: { "Referer": "https://mangadex.org/", "User-Agent": "CialloReader/1.0" }
        })
    }
}
