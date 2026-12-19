import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const SCRATCH_DOM = 'C:/Users/GuanXingRen/.gemini/antigravity/brain/f14f075b-f29b-496c-b321-1da49912b77d/scratch/dom-deps/node_modules/linkedom/cjs/index.js';
let parseHTML;
if (fs.existsSync(SCRATCH_DOM)) {
    ({ parseHTML } = require(SCRATCH_DOM));
} else {
    ({ parseHTML } = require('linkedom'));
}

const APP_ASSETS = 'c:/Users/GuanXingRen/Downloads/novel-reader (1)/novel-reader/app/src/main/assets/venera';

function toBytes(v) {
    if (v instanceof ArrayBuffer) return Buffer.from(v);
    if (ArrayBuffer.isView(v)) return Buffer.from(v.buffer, v.byteOffset, v.byteLength);
    if (typeof v === 'string') return Buffer.from(v, 'utf8');
    if (Array.isArray(v)) return Buffer.from(v);
    return Buffer.alloc(0);
}

function toArrayBuffer(buf) {
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

function wrapElement(el) {
    if (!el) return null;
    return {
        get text() { return (el.textContent || '').replace(/\s+/g, ' ').trim(); },
        get innerHTML() { return el.innerHTML || ''; },
        get id() { return el.id || ''; },
        get localName() { return (el.localName || el.tagName || '').toLowerCase(); },
        get classNames() {
            const cls = el.getAttribute?.('class') || '';
            return cls ? cls.trim().split(/\s+/) : [];
        },
        get attributes() {
            const out = {};
            if (el.attributes) {
                for (const a of el.attributes) {
                    out[a.name] = a.value;
                }
            }
            return out;
        },
        get children() {
            return Array.from(el.children || []).map(wrapElement);
        },
        get nodes() {
            return Array.from(el.childNodes || []).map(n => ({
                get text() { return n.textContent || ''; },
                get type() { return n.nodeType === 3 ? 'text' : n.nodeType === 1 ? 'element' : 'other'; },
                toElement() { return n.nodeType === 1 ? wrapElement(n) : null; },
            }));
        },
        get parent() { return el.parentElement ? wrapElement(el.parentElement) : null; },
        get previousElementSibling() { return el.previousElementSibling ? wrapElement(el.previousElementSibling) : null; },
        get nextElementSibling() { return el.nextElementSibling ? wrapElement(el.nextElementSibling) : null; },
        querySelector(sel) {
            try { return wrapElement(el.querySelector(sel)); } catch { return null; }
        },
        querySelectorAll(sel) {
            try { return Array.from(el.querySelectorAll(sel)).map(wrapElement); } catch { return []; }
        },
    };
}

class NodeHtmlDocument {
    constructor(html) {
        const { document } = parseHTML(String(html || ''));
        this._doc = document;
    }
    querySelector(sel) {
        try { return wrapElement(this._doc.querySelector(sel)); } catch { return null; }
    }
    querySelectorAll(sel) {
        try { return Array.from(this._doc.querySelectorAll(sel)).map(wrapElement); } catch { return []; }
    }
    getElementById(id) {
        return wrapElement(this._doc.getElementById(id));
    }
    dispose() { this._doc = null; }
}

function createRuntime(sourceJs, settingsOverrides = {}) {
    const store = new Map();
    const cookiesByHost = new Map();
    const settings = new Map(Object.entries(settingsOverrides));
    const __veneraRuntime = fs.readFileSync(path.join(APP_ASSETS, '_venera_.js'), 'utf8');
    const __sourceResponses = fs.readFileSync(path.join(APP_ASSETS, 'source_responses.js'), 'utf8');
    const __comicMetadata = fs.readFileSync(path.join(APP_ASSETS, 'comic_metadata.js'), 'utf8');

    const sendMessageBridge = (msg) => {
        if (msg.method === 'http' || msg.method === 'delay') return sendMessageSync(msg);
        return sendMessageSync(msg);
    };

    function sendMessageSync(msg) {
        switch (msg.method) {
            case 'getPlatform': return 'android';
            case 'getLocale': return 'zh_CN';
            case 'uuid': return crypto.randomUUID();
            case 'log': return null;
            case 'load_data': return store.get(`${msg.key}:${msg.data_key}`) ?? null;
            case 'save_data': store.set(`${msg.key}:${msg.data_key}`, msg.data); return null;
            case 'delete_data': store.delete(`${msg.key}:${msg.data_key}`); return null;
            case 'load_setting': return settings.get(msg.setting_key) ?? null;
            case 'isLogged': return false;
            case 'UI': return null;
            case 'random': {
                if (msg.type === 'int') {
                    return Math.floor(Math.random() * (msg.max - msg.min + 1)) + msg.min;
                }
                return Math.random() * (msg.max - msg.min) + msg.min;
            }
            case 'cookie': {
                const host = new URL(msg.url).host;
                if (msg.function === 'get') return JSON.stringify(cookiesByHost.get(host) || []);
                if (msg.function === 'set') cookiesByHost.set(host, msg.cookies || []);
                return null;
            }
            case 'convert': {
                const t = msg.type;
                if (t === 'utf8') {
                    return msg.isEncode
                        ? toArrayBuffer(Buffer.from(String(msg.value), 'utf8'))
                        : toBytes(msg.value).toString('utf8');
                }
                if (t === 'gbk') {
                    if (msg.isEncode) {
                        const raw = execFileSync('python', ['-c', 'import sys;sys.stdout.buffer.write(sys.stdin.read().encode("gbk","ignore"))'], { input: String(msg.value) });
                        return toArrayBuffer(raw);
                    }
                    return new TextDecoder('gbk').decode(toBytes(msg.value));
                }
                if (t === 'base64') {
                    return msg.isEncode
                        ? toBytes(msg.value).toString('base64')
                        : toArrayBuffer(Buffer.from(String(msg.value), 'base64'));
                }
                if (t === 'md5' || t === 'sha1' || t === 'sha256' || t === 'sha512') {
                    return toArrayBuffer(crypto.createHash(t).update(toBytes(msg.value)).digest());
                }
                if (t === 'hmac') {
                    const h = crypto.createHmac(msg.hash || 'sha256', toBytes(msg.key)).update(toBytes(msg.value));
                    return msg.isString ? h.digest('hex') : toArrayBuffer(h.digest());
                }
                if (t === 'hex') {
                    return toBytes(msg.value).toString('hex');
                }
                if (t === 'aes-ecb' || t === 'aes-cbc' || t === 'aes-cfb' || t === 'aes-ofb') {
                    const val = toBytes(msg.value);
                    const key = toBytes(msg.key);
                    const bits = key.length * 8;
                    const mode = t.split('-')[1];
                    const alg = `aes-${bits}-${mode}`;
                    const iv = mode === 'ecb' ? null : toBytes(msg.iv || Buffer.alloc(16));
                    const d = crypto.createDecipheriv(alg, key, iv);
                    if (mode === 'ecb' || mode === 'cfb' || mode === 'ofb') d.setAutoPadding(false);
                    return toArrayBuffer(Buffer.concat([d.update(val), d.final()]));
                }
                throw new Error(`Unsupported convert type: ${t}`);
            }
            case 'delay':
                return new Promise(r => setTimeout(r, Number(msg.time || 0)));
            case 'http':
                return (async () => {
                    const method = (msg.http_method || 'GET').toUpperCase();
                    const reqHeaders = {};
                    for (const [k, v] of Object.entries(msg.headers || {})) {
                        if (v != null) reqHeaders[k] = String(v);
                    }
                    if (!Object.keys(reqHeaders).some(k => k.toLowerCase() === 'user-agent')) {
                        reqHeaders['User-Agent'] = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36';
                    }
                    let body = undefined;
                    if (msg.data != null && method !== 'GET' && method !== 'HEAD') {
                        if (typeof msg.data === 'string' || Buffer.isBuffer(msg.data)) {
                            body = msg.data;
                        } else if (typeof msg.data === 'object') {
                            const ct = Object.entries(reqHeaders).find(([k]) => k.toLowerCase() === 'content-type')?.[1] || '';
                            if (ct.includes('application/x-www-form-urlencoded')) {
                                body = new URLSearchParams(msg.data).toString();
                            } else {
                                body = JSON.stringify(msg.data);
                                if (!ct) reqHeaders['Content-Type'] = 'application/json';
                            }
                        }
                    }
                    const ctrl = new AbortController();
                    const timer = setTimeout(() => ctrl.abort(), 18000);
                    try {
                        const res = await fetch(msg.url, {
                            method,
                            headers: reqHeaders,
                            body,
                            signal: ctrl.signal,
                            redirect: 'follow',
                        });
                        const ab = await res.arrayBuffer();
                        const buf = Buffer.from(ab);
                        const respHeaders = {};
                        res.headers.forEach((v, k) => { respHeaders[k] = v; });
                        if (msg.bytes) {
                            return JSON.stringify({
                                status: res.status,
                                url: res.url,
                                headers: respHeaders,
                                body: buf.toString('base64'),
                            });
                        }
                        const ct = (res.headers.get('content-type') || '').toLowerCase();
                        let charset = 'utf-8';
                        const m = ct.match(/charset\s*=\s*["']?([a-z0-9_-]+)/i);
                        if (m) charset = m[1].toLowerCase();
                        if (charset === 'gb2312' || charset === 'gbk' || charset === 'gb18030') {
                            return JSON.stringify({
                                status: res.status,
                                url: res.url,
                                headers: respHeaders,
                                body: new TextDecoder('gbk').decode(buf),
                            });
                        }
                        return JSON.stringify({
                            status: res.status,
                            url: res.url,
                            headers: respHeaders,
                            body: buf.toString('utf8'),
                        });
                    } catch (err) {
                        const cause = err?.cause ? ` (${err.cause.code || err.cause.message || err.cause})` : '';
                        return JSON.stringify({ error: String(err?.message || err) + cause });
                    } finally {
                        clearTimeout(timer);
                    }
                })();
            default:
                return null;
        }
    }

    const sandbox = {
        console,
        setTimeout,
        clearTimeout,
        URL,
        URLSearchParams,
        TextEncoder,
        TextDecoder,
        Buffer,
        Uint8Array,
        ArrayBuffer,
        fetch,
        sendMessage: sendMessageBridge,
        sendMessageSync,
        APP: { version: '1.9.11', locale: 'zh_CN' },
        appVersion: '1.9.11',
        HtmlDocument: NodeHtmlDocument,
        Chapter: class Chapter {
            constructor(options = {}) {
                this.id = options.id;
                this.title = options.title;
                this.order = options.order;
                this.group = options.group;
                this.external = options.external;
                this.externalUrl = options.externalUrl;
            }
        },
        Category: class Category {
            constructor(options = {}) {
                this.title = options.title;
                this.category = options.category;
            }
        },
        Image: class Image { constructor(k) { this.key = k; } },
    };
    sandbox.globalThis = sandbox;
    const ctx = vm.createContext(sandbox);

    vm.runInContext(__veneraRuntime, ctx);
    vm.runInContext(`
        if (typeof ComicSource !== 'undefined' && typeof NovelSource === 'undefined') {
            globalThis.NovelSource = class NovelSource extends ComicSource {};
        }
    `, ctx);
    vm.runInContext(__sourceResponses, ctx);
    vm.runInContext(__comicMetadata, ctx);
    ctx.__NodeHtmlDocument = NodeHtmlDocument;
    vm.runInContext(`HtmlDocument = __NodeHtmlDocument;`, ctx);
    vm.runInContext(`
        Convert.encodeUtf8 = (v) => sendMessageSync({ method: 'convert', type: 'utf8', value: v, isEncode: true });
        Convert.decodeUtf8 = (v) => sendMessageSync({ method: 'convert', type: 'utf8', value: v, isEncode: false });
        Convert.decodeResponseText = (v, headers) => {
            const bytes = v instanceof ArrayBuffer ? new Uint8Array(v)
                : ArrayBuffer.isView(v) ? new Uint8Array(v.buffer, v.byteOffset, v.byteLength)
                : Uint8Array.from(v || []);
            let charset = '';
            try {
                for (const [k, val] of Object.entries(headers || {})) {
                    if (k.toLowerCase() === 'content-type') {
                        const m = String(val).match(/charset\s*=\s*["']?([a-z0-9_-]+)/i);
                        if (m) charset = m[1].toLowerCase();
                    }
                }
            } catch (_) {}
            try {
                if (charset && charset !== 'auto') return new TextDecoder(charset).decode(bytes);
                return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
            } catch (_) {
                return new TextDecoder('gb18030').decode(bytes);
            }
        };
        Convert.decodeGbk = (v) => sendMessageSync({ method: 'convert', type: 'gbk', value: v, isEncode: false });
        Convert.encodeBase64 = (v) => sendMessageSync({ method: 'convert', type: 'base64', value: v, isEncode: true });
        Convert.decodeBase64 = (v) => sendMessageSync({ method: 'convert', type: 'base64', value: v, isEncode: false });
        Convert.md5 = (v) => sendMessageSync({ method: 'convert', type: 'md5', value: v, isEncode: true });
        Convert.sha1 = (v) => sendMessageSync({ method: 'convert', type: 'sha1', value: v, isEncode: true });
        Convert.sha256 = (v) => sendMessageSync({ method: 'convert', type: 'sha256', value: v, isEncode: true });
        Convert.sha512 = (v) => sendMessageSync({ method: 'convert', type: 'sha512', value: v, isEncode: true });
        Convert.hmac = (k, v, h) => sendMessageSync({ method: 'convert', type: 'hmac', key: k, value: v, hash: h });
        Convert.hmacString = (k, v, h) => sendMessageSync({ method: 'convert', type: 'hmac', key: k, value: v, hash: h, isString: true });
        Convert.decryptAesEcb = (v, k) => sendMessageSync({ method: 'convert', type: 'aes-ecb', value: v, key: k });
        Convert.decryptAesCbc = (v, k, iv) => sendMessageSync({ method: 'convert', type: 'aes-cbc', value: v, key: k, iv });
        Convert.hexEncode = (v) => sendMessageSync({ method: 'convert', type: 'hex', value: v });
        Network.sendRequest = async function (method, url, headers, data) {
            let result = await sendMessage({ method: 'http', http_method: method, url, headers, data });
            if (typeof result === 'string') result = JSON.parse(result);
            if (result.error) throw new Error(result.error);
            return result;
        };
        Network.fetchBytes = async function (method, url, headers, data) {
            let result = await sendMessage({ method: 'http', http_method: method, bytes: true, url, headers, data });
            if (typeof result === 'string') result = JSON.parse(result);
            if (result.error) throw new Error(result.error);
            if (typeof result.body === 'string') {
                const raw = Buffer.from(result.body, 'base64');
                result.body = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
            }
            return result;
        };
        Network.getCookies = async (url) => JSON.parse(await sendMessage({ method: 'cookie', function: 'get', url }));
        Network.setCookies = (url, cookies) => sendMessageSync({ method: 'cookie', function: 'set', url, cookies });
        globalThis.createUuid = () => sendMessageSync({ method: 'uuid' });
        globalThis.randomInt = (a, b) => sendMessageSync({ method: 'random', type: 'int', min: a, max: b });
        globalThis.randomDouble = (a, b) => sendMessageSync({ method: 'random', type: 'double', min: a, max: b });
    `, ctx);

    vm.runInContext(sourceJs, ctx);

    const match = sourceJs.match(/class\s+([A-Za-z_$][\w$]*)\s+extends\s+(?:ComicSource|NovelSource)/);
    if (!match) throw new Error('No ComicSource/NovelSource class found');
    const clsName = match[1];
    ctx.__src = vm.runInContext(`new ${clsName}()`, ctx);
    if (ctx.__src?.key === 'wnacg') {
        vm.runInContext(fs.readFileSync(path.join(APP_ASSETS, 'wnacg_info.js'), 'utf8'), ctx);
    } else if (ctx.__src?.key === 'jm') {
        vm.runInContext(fs.readFileSync(path.join(APP_ASSETS, 'jm_response.js'), 'utf8'), ctx);
    }
    vm.runInContext(`
        if (__src.settings) {
            for (const [k, def] of Object.entries(__src.settings)) {
                if (def && 'default' in def && ${JSON.stringify(settingsOverrides)}[k] === undefined) {
                    ${'__setDefault'}(k, def.default);
                }
            }
        }
    `.replace('__setDefault', '((k,v)=>{})'), ctx);
    // Apply settings defaults into Map
    const srcSettings = ctx.__src.settings || {};
    for (const [k, def] of Object.entries(srcSettings)) {
        if (!settings.has(k) && def && 'default' in def) {
            settings.set(k, def.default);
        }
    }
    return { ctx, src: ctx.__src };
}

async function runCli() {
    const [, , scriptPath, action, ...args] = process.argv;
    const script = fs.readFileSync(scriptPath, 'utf8');
    const { ctx, src } = createRuntime(script);
    if (typeof src.init === 'function') {
        await Promise.resolve(src.init());
    }
    let out;
    if (action === 'search') {
        const kw = args[0] || '';
        const page = Number(args[1] || 1);
        out = await vm.runInContext(`CialloSourceResponse.search(__src, ${JSON.stringify(kw)}, null, null, ${page})`, ctx);
        // fallback if search.load takes (kw, options, page)
        if (!out) {
            out = await src.search.load(kw, [], page);
        }
    } else if (action === 'detail') {
        out = await src.comic.loadInfo(args[0]);
    } else if (action === 'chapter') {
        const fn = src.novel?.loadChapter || src.comic?.loadChapter || src.comic?.loadEp;
        out = await fn.call(src, args[0], args[1] || '');
    } else if (action === 'image') {
        const fn = src.comic?.onImageLoad;
        out = fn ? await fn.call(src, args[0], args[1] || '', args[2] || '') : { url: args[0], headers: {} };
    } else if (action === 'download') {
        const fn = src.novel?.loadDownload || src.comic?.loadDownload;
        out = fn ? await fn.call(src, args[0], args[1] || 'epub') : null;
    } else if (action === 'e2e') {
        const keyword = args[0] || '斗罗';
        const kind = args[1] || (src instanceof ctx.NovelSource ? 'novel' : 'comic');
        const res = { kind, search: null, detail: null, read: null, download: null };
        try {
            const s = await vm.runInContext(`CialloSourceResponse.search(__src, ${JSON.stringify(keyword)}, null, null, 1)`, ctx);
            const comics = s?.comics || [];
            res.search = { count: comics.length, firstId: comics[0]?.id, firstTitle: comics[0]?.title, maxPage: s?.maxPage };
            if (comics.length > 0) {
                const bookId = comics[0].id;
                const d = await Promise.resolve((src.comic?.loadInfo || src.novel?.loadInfo).call(src, bookId));
                let chaptersList = [];
                if (Array.isArray(d?.chapters)) {
                    chaptersList = d.chapters.map(c => ({ id: c.id, title: c.title }));
                } else if (d?.chapters && typeof d.chapters.entries === 'function') {
                    for (const [k, v] of d.chapters.entries()) {
                        if (v && typeof v.entries === 'function') {
                            for (const [ck, cv] of v.entries()) chaptersList.push({ id: ck, title: cv, group: k });
                        } else {
                            chaptersList.push({ id: k, title: v });
                        }
                    }
                } else if (d?.chapters && typeof d.chapters === 'object') {
                    for (const [k, v] of Object.entries(d.chapters)) {
                        chaptersList.push({ id: k, title: String(v) });
                    }
                }
                res.detail = { title: d?.title, author: d?.author, chapters: chaptersList.length, firstChapter: chaptersList[0] };
                const chId = chaptersList[0]?.id ?? '';
                if (kind === 'novel') {
                    const fn = src.novel?.loadChapter || src.comic?.loadChapter || src.comic?.loadEp;
                    if (typeof fn === 'function' && chaptersList.length > 0) {
                        const ch = await Promise.resolve(fn.call(src, bookId, chId));
                        const text = typeof ch === 'string' ? ch : (ch?.text || '');
                        res.read = { ok: text.trim().length > 20, length: text.length, sample: text.trim().slice(0, 80) };
                    }
                    const dlFn = src.novel?.loadDownload || src.comic?.loadDownload;
                    if (typeof dlFn === 'function') {
                        const dl = await Promise.resolve(dlFn.call(src, bookId, 'epub'));
                        res.download = dl?.url ? { mode: 'direct', url: dl.url, format: dl.format } : null;
                    }
                    if (!res.download && res.read?.ok) {
                        res.download = { mode: 'epub-pack', chaptersChecked: 1 };
                    }
                } else {
                    const ep = await Promise.resolve(src.comic.loadEp(bookId, chId));
                    const images = ep?.images || [];
                    res.read = { images: images.length, firstImage: images[0] || null };
                    if (images.length > 0) {
                        let resolvedUrl = images[0];
                        let imgHeaders = {};
                        if (typeof src.comic.onImageLoad === 'function') {
                            const cfg = await Promise.resolve(src.comic.onImageLoad(images[0], bookId, chId));
                            if (cfg?.url) resolvedUrl = cfg.url;
                            if (cfg?.headers) imgHeaders = cfg.headers;
                        }
                        if (!Object.keys(imgHeaders).some(k => k.toLowerCase() === 'user-agent')) {
                            imgHeaders['User-Agent'] = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36';
                        }
                        const imgRes = await fetch(resolvedUrl, { headers: imgHeaders });
                        const buf = Buffer.from(await imgRes.arrayBuffer());
                        const magic = buf.subarray(0, 4).toString('hex');
                        res.download = {
                            status: imgRes.status,
                            bytes: buf.length,
                            contentType: imgRes.headers.get('content-type'),
                            magic,
                            url: resolvedUrl,
                        };
                    }
                }
            }
        } catch (err) {
            res.error = String(err?.stack || err?.message || err);
        }
        out = res;
    }
    console.log(JSON.stringify(out, (_, v) => (v instanceof Map ? Object.fromEntries(v) : v), 2));
}

runCli().catch(err => {
    console.error(err?.stack || err);
    process.exit(1);
});
