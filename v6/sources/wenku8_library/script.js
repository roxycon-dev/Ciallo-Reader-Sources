class Wenku8LibrarySource extends NovelSource {
    name = "Wenku8 Library"
    key = "wenku8_library"
    version = "2.0.0"
    url = "https://wenku8.ywy.moe"

    _headers = {
        "Accept": "application/json",
        "Referer": "https://wenku8.ywy.moe/",
        "User-Agent": "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36"
    }

    _toBook(d) {
        const id = String(d.id);
        const cover = d.coverUrl ? (d.coverUrl.startsWith("http") ? d.coverUrl : this.url + d.coverUrl) : "";
        return {
            id,
            title: String(d.title || "").trim(),
            author: String(d.author || "").trim(),
            cover,
            description: String(d.synopsis || "").replace(/<[^>]+>/g, " ").trim(),
            status: d.status === "completed" ? "已完结" : d.status === "ongoing" ? "连载中" : "",
            volumeCount: Number(d.volumeCount || 0) || undefined,
            chapterCount: Number(d.chapterCount || 0) || undefined,
            publisher: d.publisher || "",
            tags: Array.isArray(d.tags) ? d.tags : [],
        };
    }

    search = {
        load: async (keyword, options, page) => {
            const p = Math.max(1, Number(page) || 1);
            const res = await Network.get(`${this.url}/api/books?q=${encodeURIComponent(keyword)}&page=${p}&limit=24`, this._headers);
            if (res.status !== 200) throw new Error("Wenku8 HTTP " + res.status);
            const data = JSON.parse(res.body);
            const items = Array.isArray(data.items) ? data.items : [];
            return { comics: items.map(x => this._toBook(x)), maxPage: Number(data.totalPages || 1) };
        }
    }

    comic = {
        loadInfo: async (id) => {
            const res = await Network.get(`${this.url}/api/books/${encodeURIComponent(id)}`, this._headers);
            if (res.status !== 200) throw new Error("Wenku8 HTTP " + res.status);
            const d = JSON.parse(res.body);
            const book = this._toBook(d);
            return {
                ...book,
                chapters: [],
                url: `${this.url}/books/${id}`,
            };
        }
    }

    novel = {
        loadDownload: async (bookId, preferredFormat) => {
            const detailRes = await Network.get(`${this.url}/api/books/${encodeURIComponent(bookId)}`, this._headers);
            if (detailRes.status !== 200) throw new Error("Wenku8 HTTP " + detailRes.status);
            const d = JSON.parse(detailRes.body);
            const title = String(d.title || bookId).replace(/[\\/:*?"<>|]/g, "_").trim();
            return {
                url: `${this.url}/api/books/${encodeURIComponent(bookId)}/download`,
                fileName: `${title}.epub`,
                format: "epub",
                size: d.epubBytes ? Number(d.epubBytes) : null,
                referer: `${this.url}/`,
                headers: { "Referer": `${this.url}/` }
            };
        }
    }
}
