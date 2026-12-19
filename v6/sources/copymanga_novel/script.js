class CopyMangaNovelSource extends NovelSource {
    name = "拷贝漫画·轻小说"
    key = "copymanga_novel"
    version = "2.1.3"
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
        const candidates = this._hosts.includes(saved) ? [saved, ...this._hosts.filter(h => h !== saved)] : this._hosts;
        for (const host of candidates) {
            const sep = path.includes("?") ? "&" : "?";
            const res = await Network.get(`https://${host}${path}${sep}platform=3`, this._headers);
            if (res.status === 200) {
                const data = JSON.parse(res.body);
                if (data?.code !== 200 || !data.results || typeof data.results !== "object" || Array.isArray(data.results)) {
                    throw new Error("拷贝轻小说未返回公开接口数据");
                }
                this.saveData("active_host", host);
                return data.results;
            }
            lastErr = new Error(`拷贝轻小说 HTTP ${res.status}`);
            // The app can throw directly for access denials and verification pages.
            // Let those errors propagate; only retry unambiguous server transport errors.
            if (![500, 502, 504].includes(res.status)) throw lastErr;
        }
        throw lastErr || new Error("拷贝轻小说节点不可用");
    }

    _isLocked(node) {
        const fields = ["is_lock", "is_locked", "is_vip", "isVip", "need_pay", "needPay"];
        return !!node && fields.some(key => Object.prototype.hasOwnProperty.call(node, key)
            && !["false", "0"].includes(String(node[key]).trim().toLowerCase()));
    }

    _publicAssetUrl(value) {
        if (typeof value !== "string") return "";
        const url = value.trim();
        // Keep the original HTTPS access policy; no alternate URL or credentials.
        const target = /^https:\/\/((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*)(?::443)?(\/[^?#]*)(?:\?[^#]*)?$/i.exec(url);
        if (/[\s\\]/.test(url) || !target) return "";
        return url;
    }

    _chapterBlocks(text, entries) {
        const lines = text.split(/\r\n|\n|\r/);
        const blocks = [];
        const appendText = (start, end) => {
            for (let index = start; index < end; index++) {
                const value = lines[index].trim();
                if (value) blocks.push({ text: value });
            }
        };
        if (!entries.length) {
            appendText(0, lines.length);
        } else {
            for (const entry of entries) {
                const title = String(entry?.name || "").trim();
                const type = Number(entry?.content_type ?? 1);
                if (type === 1) {
                    if (entry?.start_lines == null || entry?.end_lines == null) continue;
                    const start = Number(entry.start_lines), end = Number(entry.end_lines);
                    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) continue;
                    const before = blocks.length;
                    appendText(Math.max(0, start), Math.min(lines.length, end));
                    if (title && blocks.length > before) blocks.splice(before, 0, { text: title, isHeading: true });
                }
                // Existing APKs cannot package new image blocks for this JS source.
                // Do not emit artwork until the dedicated EPUB transport is supported.
            }
        }
        return blocks;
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
            if (!vol || typeof vol !== "object" || Array.isArray(vol) ||
                (vol.contents != null && (!Array.isArray(vol.contents) || vol.contents.some(entry =>
                    !entry || typeof entry !== "object" || Array.isArray(entry))))) {
                throw new Error("拷贝轻小说返回的卷格式异常");
            }
            const entries = vol.contents || [];
            const book = String(r?.book?.path_word ?? "").trim();
            const volume = String(vol?.id ?? "").trim();
            if ((book && book !== String(bookId)) || (volume && volume !== String(volId))) {
                throw new Error("拷贝轻小说返回的作品或卷标识不一致");
            }
            if (this._isLocked(r) || this._isLocked(vol) || entries.some(entry => this._isLocked(entry))) {
                throw new Error("该卷尚未公开或需要登录");
            }
            const txtUrl = this._publicAssetUrl(vol?.txt_addr);
            if (!txtUrl) throw new Error("该卷尚未公开或需要登录");
            const bytesRes = await Network.fetchBytes("GET", txtUrl, { "Referer": "https://www.mangacopy.com/" }, null);
            if (bytesRes.status !== 200 && bytesRes.status !== 204) throw new Error("TXT 获取失败 HTTP " + bytesRes.status);
            if (typeof bytesRes.url === "string" && bytesRes.url !== txtUrl) throw new Error("卷正文请求地址发生跳转");
            const type = Object.entries(bytesRes.headers || {}).find(([key]) => key.toLowerCase() === "content-type")?.[1] || "";
            if (/\b(?:html|json|xml)\b/i.test(type)) throw new Error("源站未返回卷正文");
            const enc = String(vol.txt_encoding || "").trim().toLowerCase();
            const charset = /^(?:gbk|gb2312|gb18030|cp936)$/.test(enc) ? "GB18030"
                : /^(?:big5|latin1|iso-8859-1)$/.test(enc) ? enc : "";
            // Older APK JS bridges drop ArrayBuffer arguments passed to Convert helpers;
            // hand Int8Array bytes so both old and new runtimes decode the TXT body.
            const rawBytes = bytesRes.body == null ? new Uint8Array(0)
                : bytesRes.body instanceof ArrayBuffer ? new Uint8Array(bytesRes.body) : bytesRes.body;
            const text = String(Convert.decodeResponseText(rawBytes,
                charset ? { "Content-Type": "text/plain; charset=" + charset } : bytesRes.headers) ?? "")
                .replace(/^\uFEFF/, "");
            if (/^[\s\uFEFF]*</.test(text) || /\x00/.test(text)) throw new Error("源站未返回卷正文");
            const blocks = this._chapterBlocks(text, entries);
            if (!blocks.length) throw new Error("该卷没有可读取的正文");
            return { text: blocks.map(b => b.text || "").filter(Boolean).join("\n\n"), blocks };
        }
    }
}
