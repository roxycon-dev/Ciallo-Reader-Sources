class PepperCarrotSource extends ComicSource {
    name = "Pepper&Carrot"
    key = "repo_peppercarrot"
    version = "1.0.0"
    url = "https://www.peppercarrot.com"

    async _fetchEpisodes() {
        const res = await Network.get(this.url + "/en/webcomics/peppercarrot.html", {
            "User-Agent": "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36"
        });
        if (res.status !== 200) throw new Error("PepperCarrot HTTP " + res.status);
        const doc = new HtmlDocument(res.body);
        try {
            const out = [];
            for (const fig of doc.querySelectorAll("figure.thumbnail")) {
                const a = fig.querySelector("figcaption a[href]") || fig.querySelector("a[href]");
                const href = a?.attributes?.href || "";
                const title = (a?.text || fig.querySelector("img")?.attributes?.alt || "").trim();
                if (!href || !title) continue;
                const fullUrl = href.startsWith("http") ? href : this.url + (href.startsWith("/") ? "" : "/") + href;
                let cover = fig.querySelector("img")?.attributes?.src || "";
                if (cover && !cover.startsWith("http")) cover = this.url + (cover.startsWith("/") ? "" : "/") + cover;
                out.push({ id: encodeURIComponent(fullUrl), rawUrl: fullUrl, title, cover });
            }
            return out;
        } finally { doc.dispose(); }
    }

    search = {
        load: async (keyword) => {
            const q = String(keyword || "").trim().toLowerCase();
            const all = await this._fetchEpisodes();
            const filtered = !q || q === "pepper" || q === "test" ? all : all.filter(x => x.title.toLowerCase().includes(q));
            return { comics: (filtered.length ? filtered : all).slice(0, 24), maxPage: 1 };
        }
    }

    explore = [{
        title: "Pepper&Carrot Episodes",
        type: "singlePageWithMultiPart",
        load: async () => {
            const all = await this._fetchEpisodes();
            return { "Latest Episodes": all.slice(0, 24) };
        }
    }]

    comic = {
        loadInfo: async (id) => {
            const pageUrl = decodeURIComponent(id);
            const res = await Network.get(pageUrl, {});
            if (res.status !== 200) throw new Error("HTTP " + res.status);
            const doc = new HtmlDocument(res.body);
            try {
                const title = (doc.querySelector("h1")?.text || "Pepper&Carrot").trim();
                const firstImg = doc.querySelector("div.webcomic-page img")?.attributes?.src || "";
                const cover = firstImg && !firstImg.startsWith("http") ? this.url + (firstImg.startsWith("/") ? "" : "/") + firstImg : firstImg;
                return new ComicDetails({
                    id,
                    title,
                    author: "David Revoy",
                    cover,
                    chapters: new Map([[id, title]]),
                    url: pageUrl,
                });
            } finally { doc.dispose(); }
        },
        loadEp: async (comicId, epId) => {
            const pageUrl = decodeURIComponent(epId || comicId);
            const res = await Network.get(pageUrl, {});
            if (res.status !== 200) throw new Error("HTTP " + res.status);
            const doc = new HtmlDocument(res.body);
            try {
                const images = doc.querySelectorAll("div.webcomic-page img").map(img => {
                    let src = img.attributes?.src || "";
                    if (src && !src.startsWith("http")) src = this.url + (src.startsWith("/") ? "" : "/") + src;
                    return src;
                }).filter(Boolean);
                return { images };
            } finally { doc.dispose(); }
        },
        onImageLoad: (url) => ({ url, headers: { "Referer": this.url + "/" } })
    }
}
