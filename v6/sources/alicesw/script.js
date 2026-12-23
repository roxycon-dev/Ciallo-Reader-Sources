class AliceSwSource extends NovelSource {
    name = "爱丽丝书屋"
    key = "alicesw"
    version = "2.1.0"
    url = "https://www.alicesw.homes"

    _hosts = [
        "https://www.alicesw.homes",
        "https://www.alicesw5.homes",
        "https://alicesw.homes",
        "https://alicesw5.homes",
        "https://alicesw2.homes",
        "https://www.alicesw2.homes",
        "https://alicesw3.homes",
        "https://www.alicesw1.homes",
        "https://alicesw1.homes",
        "https://alicesw4.homes",
        "https://www.alicesw.tw",
        "https://www.alicesw8.homes",
        "https://www.alicesw.com"
    ]
    _tickets = {}

    _headers(base, extra = {}) {
        return {
            "Accept": "application/json, text/html",
            "Referer": base + "/",
            "Origin": base,
            "User-Agent": "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36",
            ...extra
        };
    }

    _fnv1a32(text) {
        let hash = 0x811c9dc5;
        for (let i = 0; i < text.length; i++) {
            hash ^= (text.charCodeAt(i) & 0xff);
            hash = Math.imul(hash, 0x01000193) >>> 0;
        }
        return hash >>> 0;
    }

    _ticketProof(clientId, ts, nonce) {
        const firstHex = this._fnv1a32(`nb-rtk-v1:${clientId}:${ts}:${nonce}`).toString(16).padStart(8, "0");
        const secondHex = this._fnv1a32(`nb-rtk-v1#:${nonce}:${ts}:${clientId}:${firstHex}`).toString(16).padStart(8, "0");
        return firstHex + secondHex;
    }

    _decodeContent(encodedBase64, nonce, token) {
        const rawBuf = Convert.decodeBase64(String(encodedBase64).trim());
        const data = new Uint8Array(rawBuf);
        const keyBuf = Convert.encodeUtf8(`nb-rs-v1:${nonce}:${token}`);
        const key = new Uint8Array(keyBuf);
        const s = new Uint8Array(256);
        for (let i = 0; i < 256; i++) s[i] = i;
        let j = 0;
        for (let i = 0; i < 256; i++) {
            const k = key.length ? key[i % key.length] : 0;
            j = (j + s[i] + k) & 0xff;
            const tmp = s[i]; s[i] = s[j]; s[j] = tmp;
        }
        let a = 0;
        j = 0;
        for (let step = 0; step < 256; step++) {
            a = (a + 1) & 0xff;
            j = (j + s[a]) & 0xff;
            const tmp = s[a]; s[a] = s[j]; s[j] = tmp;
        }
        const out = new Uint8Array(data.length);
        for (let i = 0; i < data.length; i++) {
            a = (a + 1) & 0xff;
            j = (j + s[a]) & 0xff;
            const tmp = s[a]; s[a] = s[j]; s[j] = tmp;
            out[i] = data[i] ^ s[(s[a] + s[j]) & 0xff];
        }
        return Convert.decodeUtf8(out.buffer);
    }

    async _ensureTicket(base, force = false) {
        const now = Date.now();
        const cached = this._tickets[base];
        if (!force && cached && cached.exp > now + 30000) return cached.token;
        const ts = Math.floor(now / 1000);
        const nonce = (Math.random().toString(16).slice(2) + "0000000000000000").slice(0, 16);
        const clientId = "web-reader-1";
        const sig = this._ticketProof(clientId, ts, nonce);
        const res = await Network.sendRequest("POST", `${base}/api/v1/reader/ticket`, this._headers(base, {
            "Content-Type": "application/json",
            "X-Reader-Client": clientId,
        }), JSON.stringify({ client_id: clientId, ts, nonce, sig }));
        if (res.status !== 200) throw new Error("HTTP " + res.status);
        const json = JSON.parse(res.body);
        const token = json?.data?.token;
        const expSec = Number(json?.data?.expires_in || 600);
        if (!token) throw new Error("票据获取失败");
        this._tickets[base] = { token, exp: now + expSec * 1000 };
        return token;
    }

    async _apiWithFailover(pathAndQuery) {
        let lastErr = null;
        const startHost = this.loadData("active_host");
        const list = startHost ? [startHost, ...this._hosts.filter(h => h !== startHost)] : this._hosts;
        for (const base of list) {
            try {
                const res = await Network.get(base + pathAndQuery, this._headers(base));
                if (res.status === 200) {
                    const data = JSON.parse(res.body);
                    this.saveData("active_host", base);
                    return { base, data };
                }
                lastErr = new Error(`HTTP ${res.status} (${base})`);
            } catch (e) {
                lastErr = e;
            }
        }
        throw lastErr || new Error("爱丽丝书屋全部线路不可用");
    }

    search = {
        load: async (keyword, options, page) => {
            const p = Math.max(1, Number(page) || 1);
            const { base, data } = await this._apiWithFailover(`/api/v1/search?q=${encodeURIComponent(keyword)}&page=${p}&page_size=20`);
            const items = data?.data?.items || data?.items || [];
            const comics = items.map(it => ({
                id: String(it.id),
                title: String(it.title || "").trim(),
                author: String(it.author_name || it.author || "").trim(),
                cover: it.cover_url ? (it.cover_url.startsWith("http") ? it.cover_url : base + it.cover_url) : "",
                description: String(it.description || it.intro || "").trim(),
                status: it.is_finished ? "已完结" : "连载中",
                tags: Array.isArray(it.tags) ? it.tags.map(t => typeof t === "string" ? t : t?.name).filter(Boolean) : []
            })).filter(x => x.id && x.title);
            return { comics, maxPage: Number(data?.data?.total_pages || 1) };
        }
    }

    comic = {
        loadInfo: async (id) => {
            const { base, data } = await this._apiWithFailover(`/api/v1/books/${encodeURIComponent(id)}`);
            const b = data?.data || data;
            let rawChs = b.chapters || [];
            if (!rawChs.length) {
                const chRes = await Network.get(`${base}/api/v1/books/${encodeURIComponent(id)}/chapters?page_size=2000`, this._headers(base));
                if (chRes.status === 200) {
                    const chJson = JSON.parse(chRes.body);
                    rawChs = chJson?.data?.items || chJson?.data || [];
                }
            }
            const chapters = rawChs.map((c, idx) => ({
                id: String(c.chapter_no ?? c.id),
                title: String(c.title || `第 ${idx + 1} 章`).trim(),
                order: idx + 1
            }));
            return {
                id: String(b.id || id),
                title: String(b.title || "").trim(),
                author: String(b.author_name || b.author || "").trim(),
                cover: b.cover_url ? (b.cover_url.startsWith("http") ? b.cover_url : base + b.cover_url) : "",
                description: String(b.description || b.intro || "").trim(),
                status: b.status === "completed" || b.is_finished ? "已完结" : "连载中",
                chapterCount: Number(b.chapter_count || chapters.length),
                chapters,
                url: `${base}/book/${id}`
            };
        }
    }

    novel = {
        loadChapter: async (bookId, chId) => {
            let lastErr = null;
            const startHost = this.loadData("active_host");
            const list = startHost ? [startHost, ...this._hosts.filter(h => h !== startHost)] : this._hosts;
            for (const base of list) {
                try {
                    let token = await this._ensureTicket(base, false);
                    for (let attempt = 0; attempt < 2; attempt++) {
                        const res = await Network.get(`${base}/api/v1/chapters/${encodeURIComponent(chId)}`, this._headers(base, {
                            "X-Reader-Token": token,
                            "X-Reader-Shield": "1",
                            "X-Reader-Client": "web-reader-1",
                        }));
                        if (res.status === 200) {
                            const d = JSON.parse(res.body)?.data || {};
                            if (d.content_encoded && d.content_nonce) {
                                const text = this._decodeContent(d.content_encoded, d.content_nonce, token);
                                this.saveData("active_host", base);
                                return text;
                            }
                            if (d.content) {
                                this.saveData("active_host", base);
                                return String(d.content);
                            }
                            throw new Error("章节内容为空");
                        }
                        if (res.status === 401 && res.body.includes("GUEST_LOGIN_REQUIRED")) {
                            throw new Error("本作品前 3 章可免登录阅读，后续章节需要登录");
                        }
                        if (res.status === 403 && res.body.includes("READER_TICKET_REQUIRED") && attempt === 0) {
                            token = await this._ensureTicket(base, true);
                            continue;
                        }
                        lastErr = new Error(`HTTP ${res.status} (${base})`);
                        break;
                    }
                } catch (e) {
                    if (String(e).includes("免登录")) throw e;
                    lastErr = e;
                }
            }
            throw lastErr || new Error("爱丽丝书屋章节读取失败");
        }
    }
}
