class CopyMangaNovelSource extends NovelSource {
    name = "拷贝漫画·轻小说"
    key = "copymanga_novel"
    version = "2.1.1"
    url = "https://api.copy202601.com"

    _hosts = [
        "api.copy202601.com",
        "api.copy2000.online",
        "api.2026copy.com",
        "api.mangacopy.com",
        "www.mangacopy.com"
    ]

    _headers = {
        "Accept": "application/json",
        "User-Agent": "COPY/2.3.2"
    }

    async _api(path) {
        let lastErr = null;
        const saved = this.loadData("active_host");
        const candidates = saved ? [saved, ...this._hosts.filter(h => h !== saved)] : this._hosts;
        for (const host of candidates) {
            const sep = path.includes("?") ? "&" : "?";
            try {
                const res = await Network.get(`https://${host}${path}${sep}platform=3`, this._headers);
                if (res.status === 200) {
                    const data = JSON.parse(res.body);
                    if (data.code === 200) {
                        this.saveData("active_host", host);
                        return data.results;
                    }
                    throw new Error(data.message || "CopyManga API error");
                }
                lastErr = new Error(`HTTP ${res.status} (${host})`);
            } catch (e) {
                lastErr = e;
            }
        }
        throw lastErr || new Error("拷贝轻小说节点不可用");
    }

    _bookPage(result, pageSize) {
        const list = result?.list || [];
        return {
            comics: list.map(book => ({
                id: String(book.path_word || ""),
                title: String(book.name || "").trim(),
                author: Array.isArray(book.author) ? book.author.map(author => author?.name).filter(Boolean).join("、") : "",
                cover: book.cover || "",
                description: book.brief || "",
                updatedAt: book.datetime_updated || null,
                status: book.status === 0 ? "连载" : book.status === 1 ? "完结" : book.status?.display || null
            })).filter(book => book.id && book.title),
            maxPage: Math.max(1, Math.ceil(Number(result?.total ?? list.length) / pageSize))
        };
    }

    async _browse(ordering, theme, page) {
        const limit = 21;
        const offset = (Math.max(1, Number(page) || 1) - 1) * limit;
        const result = await this._api(
            `/api/v3/books?ordering=${ordering}&theme=${encodeURIComponent(theme)}&free_type=1&limit=${limit}&offset=${offset}&_update=true`
        );
        return this._bookPage(result, limit);
    }

    explore = [
        { title: "最新更新", type: "multiPageComicList", load: page => this._browse("-datetime_updated", "", page) }
    ]

    category = {
        title: "拷贝轻小说分类",
        parts: [{
            name: "题材",
            type: "dynamic",
            loader: async () => {
                const result = await this._api("/api/v3/theme/book/count?free_type=1&limit=100&offset=0&_update=true");
                return (result?.list || []).flatMap(theme => {
                    const label = theme.name?.trim();
                    const param = theme.path_word;
                    if (!label || !/^[a-z0-9_-]+$/i.test(param || "") || !(theme.count > 0)) return [];
                    return [{ label, target: { page: "category", attributes: { category: label, param } } }];
                });
            }
        }]
    }

    categoryComics = {
        optionList: [{
            options: [
                { value: "-datetime_updated", label: "最新更新" },
                { value: "-popular", label: "人气" }
            ]
        }],
        load: (_category, theme, options, page) => {
            if (!/^[a-z0-9_-]+$/i.test(theme || "")) throw new Error("拷贝轻小说分类参数无效");
            return this._browse(options?.[0] === "-popular" ? "-popular" : "-datetime_updated", theme, page);
        },
        ranking: {
            options: [{ value: "popular", label: "人气总榜" }],
            load: (key, page) => {
                if (key !== "popular") throw new Error("拷贝轻小说榜单参数无效");
                return this._browse("-popular", "", page);
            }
        }
    }

    search = {
        load: async (keyword, options, page) => {
            const p = Math.max(1, Number(page) || 1);
            const offset = (p - 1) * 30;
            const r = await this._api(`/api/v3/search/books?q=${encodeURIComponent(keyword)}&q_type=&limit=30&offset=${offset}`);
            return this._bookPage(r, 30);
        }
    }

    comic = {
        loadInfo: async (id) => {
            const [d, v] = await Promise.all([
                this._api(`/api/v3/book/${encodeURIComponent(id)}`),
                this._api(`/api/v3/book/${encodeURIComponent(id)}/volumes`)
            ]);
            const b = d?.book || {};
            const list = v?.list || [];
            const chapters = list.map((vol, i) => ({
                id: String(vol.id),
                title: String(vol.name || `第 ${i + 1} 卷`).trim(),
                order: Number(vol.index ?? i + 1)
            }));
            return {
                id,
                title: String(b.name || id).trim(),
                author: Array.isArray(b.author) ? b.author.map(a => a?.name).filter(Boolean).join("、") : "",
                cover: b.cover || "",
                description: b.brief || "",
                chapters
            };
        }
    }

    novel = {
        loadChapter: async (bookId, volId) => {
            const r = await this._api(`/api/v3/book/${encodeURIComponent(bookId)}/volume/${encodeURIComponent(volId)}`);
            const vol = r?.volume || r;
            const txtUrl = vol?.txt_addr;
            if (!txtUrl) throw new Error("该卷尚未公开或需要登录");
            const bytesRes = await Network.fetchBytes("GET", txtUrl, { "Referer": "https://www.mangacopy.com/" }, null);
            if (bytesRes.status !== 200) throw new Error("TXT 获取失败 HTTP " + bytesRes.status);
            let text;
            const enc = String(vol.txt_encoding || "").toLowerCase();
            if (enc.includes("gb")) text = Convert.decodeGbk(bytesRes.body);
            else {
                try { text = Convert.decodeUtf8(bytesRes.body); }
                catch (_) { text = Convert.decodeGbk(bytesRes.body); }
            }
            const blocks = [];
            for (const line of String(text || "").split(/\r?\n/)) {
                const t = line.trim();
                if (!t) continue;
                blocks.push({ text: t });
            }
            return { text: blocks.map(b => b.text).join("\n\n"), blocks };
        }
    }
}
