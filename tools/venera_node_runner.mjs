import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const { parseHTML } = require('linkedom');
const nativeFetch = globalThis.fetch.bind(globalThis);
const APP_ASSETS = path.resolve(
    process.env.VENERA_APP_ASSETS || path.join(path.dirname(fileURLToPath(import.meta.url)), 'app-assets')
);
const EPUB_VALIDATOR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'validate_epub.py');
const requestTrace = [];
let lastRequestAt = 0;
let requestQueue = Promise.resolve();

function waitForRequestSlot() {
    const request = requestQueue.then(async () => {
        const remaining = 1000 - (Date.now() - lastRequestAt);
        if (remaining > 0) await new Promise(resolve => setTimeout(resolve, remaining));
        lastRequestAt = Date.now();
    });
    requestQueue = request.catch(() => {});
    return request;
}

function safeTraceUrl(rawUrl) {
    try {
        const url = new URL(rawUrl);
        for (const key of url.searchParams.keys()) url.searchParams.set(key, '[redacted]');
        const path = url.pathname.split('/').map(segment =>
            segment.length > 32 || /^[a-f0-9]{24,}$/i.test(segment) ? '[redacted]' : segment
        ).join('/');
        return `${url.origin}${path}${url.search}`;
    } catch {
        return '[invalid URL]';
    }
}

function safeResponsePreview(bytes, contentType) {
    if (!/^(text\/|application\/(json|xml|[^;]+\+json))/i.test(contentType || '')) return undefined;
    return bytes.toString('utf8')
        .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, ' ')
        .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\bBearer\s+\S+/gi, 'Bearer [redacted]')
        .replace(/(["']?(?:token|cookie|password|authorization|api[_-]?key)["']?\s*[:=]\s*["'])[^"']+(["'])/gi, '$1[redacted]$2')
        .replace(/https?:\/\/[^\s"'<>]+/gi, safeTraceUrl)
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 240);
}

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

async function readLimitedResponse(response, maxBytes) {
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body || []) {
        size += chunk.length;
        if (size > maxBytes) throw new Error(`Response exceeded ${maxBytes} bytes`);
        chunks.push(chunk);
    }
    return Buffer.concat(chunks, size);
}

async function trackedFetch(input, init = {}) {
    await waitForRequestSlot();
    const requestUrl = typeof input === 'string' || input instanceof URL ? String(input) : input.url;
    const method = String(init.method || input.method || 'GET').toUpperCase();
    const started = Date.now();
    try {
        const response = await nativeFetch(input, init);
        const contentType = (response.headers.get('content-type') || '').toLowerCase();
        const lengthHeader = response.headers.get('content-length');
        const declaredBytes = /^\d+$/.test(lengthHeader || '') ? Number(lengthHeader) : undefined;
        const trace = {
            method,
            url: safeTraceUrl(requestUrl),
            status: response.status,
            contentType,
            bytes: declaredBytes,
            elapsedMs: Date.now() - started,
        };
        if (/^(text\/|application\/(json|xml|[^;]+\+json))/i.test(contentType) &&
            (declaredBytes === undefined || declaredBytes <= 8 * 1024 * 1024)) {
            try {
                const bytes = await readLimitedResponse(response.clone(), 8 * 1024 * 1024);
                trace.bytes = bytes.length;
                trace.bodySha256 = crypto.createHash('sha256').update(bytes).digest('hex');
                trace.preview = safeResponsePreview(bytes, contentType);
            } catch {
                trace.preview = '[body omitted: response exceeds the diagnostic size limit]';
            }
        }
        if (response.url && response.url !== requestUrl) trace.finalUrl = safeTraceUrl(response.url);
        if (requestTrace.length < 40) requestTrace.push(trace);
        return response;
    } catch (err) {
        if (requestTrace.length < 40) {
            requestTrace.push({
                method,
                url: safeTraceUrl(requestUrl),
                error: String(err?.message || err).replace(/https?:\/\/[^\s"'<>]+/gi, safeTraceUrl),
                elapsedMs: Date.now() - started,
            });
        }
        throw err;
    }
}

function isValidEpub(bytes, expectedChapters) {
    try {
        execFileSync('python3', [EPUB_VALIDATOR, String(expectedChapters)], {
            input: bytes,
            stdio: ['pipe', 'ignore', 'ignore'],
            timeout: 10000,
        });
        return true;
    } catch {
        return false;
    }
}

function inspectImage(bytes, contentType) {
    if (bytes.length < 512 || !String(contentType || '').toLowerCase().startsWith('image/')) return null;
    if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
        const width = bytes.readUInt32BE(16);
        const height = bytes.readUInt32BE(20);
        const complete = bytes.subarray(-8, -4).toString() === 'IEND';
        return width * height >= 4096 && complete ? { format: 'png', width, height } : null;
    }
    if (bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) {
        let offset = 2;
        while (offset + 9 < bytes.length) {
            if (bytes[offset] !== 0xff) break;
            const marker = bytes[offset + 1];
            const segmentLength = bytes.readUInt16BE(offset + 2);
            if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
                const height = bytes.readUInt16BE(offset + 5);
                const width = bytes.readUInt16BE(offset + 7);
                const complete = bytes.lastIndexOf(Buffer.from([255, 217])) >= offset;
                return width * height >= 4096 && complete ? { format: 'jpeg', width, height } : null;
            }
            if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
                offset += 2;
            } else {
                if (segmentLength < 2) break;
                offset += 2 + segmentLength;
            }
        }
        return null;
    }
    if (bytes.subarray(0, 6).toString() === 'GIF87a' || bytes.subarray(0, 6).toString() === 'GIF89a') {
        const width = bytes.readUInt16LE(6);
        const height = bytes.readUInt16LE(8);
        return width * height >= 4096 && bytes.at(-1) === 0x3b ? { format: 'gif', width, height } : null;
    }
    if (bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP') {
        const riffSize = bytes.readUInt32LE(4);
        if (riffSize + 8 > bytes.length) return null;
        const chunk = bytes.subarray(12, 16).toString();
        let width;
        let height;
        if (chunk === 'VP8X' && bytes.length >= 30) {
            width = 1 + bytes.readUIntLE(24, 3);
            height = 1 + bytes.readUIntLE(27, 3);
        } else if (chunk === 'VP8L' && bytes.length >= 25) {
            width = 1 + bytes[21] + ((bytes[22] & 0x3f) << 8);
            height = 1 + (bytes[22] >> 6) + (bytes[23] << 2) + ((bytes[24] & 0x0f) << 10);
        } else if (chunk === 'VP8 ' && bytes.length >= 30 && bytes.subarray(23, 26).equals(Buffer.from([0x9d, 0x01, 0x2a]))) {
            width = bytes.readUInt16LE(26) & 0x3fff;
            height = bytes.readUInt16LE(28) & 0x3fff;
        }
        return width && height && width * height >= 4096 ? { format: 'webp', width, height } : null;
    }
    // BMFF signatures alone cannot establish AVIF/HEIC dimensions or completeness;
    // readers needing these encodings require a real decoder to pass.
    return null;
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
    for (const asset of ['_venera_.js', 'source_responses.js', 'comic_metadata.js']) {
        if (!fs.existsSync(path.join(APP_ASSETS, asset))) {
            throw new Error(`Missing Venera runtime asset ${asset}; set VENERA_APP_ASSETS to the app's venera assets directory`);
        }
    }
    const store = new Map();
    const cookiesByHost = new Map();
    const settings = new Map(Object.entries(settingsOverrides));
    const __veneraRuntime = fs.readFileSync(path.join(APP_ASSETS, '_venera_.js'), 'utf8');
    const __sourceResponses = fs.readFileSync(path.join(APP_ASSETS, 'source_responses.js'), 'utf8');
    const __comicMetadata = fs.readFileSync(path.join(APP_ASSETS, 'comic_metadata.js'), 'utf8');
    // The deployed App's complete discovery adapter is pinned with the runtime assets.
    const discoverBridgePath = path.join(APP_ASSETS, 'discover_bridge.js');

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
                        const res = await trackedFetch(msg.url, {
                            method,
                            headers: reqHeaders,
                            body,
                            signal: ctrl.signal,
                            redirect: 'follow',
                        });
                        const buf = await readLimitedResponse(res, msg.bytes ? 32 * 1024 * 1024 : 8 * 1024 * 1024);
                        const respHeaders = {};
                        res.headers.forEach((v, k) => { respHeaders[k] = v; });
                        const contentType = (res.headers.get('content-type') || '').toLowerCase();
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
        fetch: trackedFetch,
        sendMessage: sendMessageBridge,
        sendMessageSync,
        APP: { version: process.env.VENERA_APP_VERSION || '1.9.11', locale: 'zh_CN' },
        appVersion: process.env.VENERA_APP_VERSION || '1.9.11',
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
    if (fs.existsSync(discoverBridgePath)) {
        vm.runInContext(fs.readFileSync(discoverBridgePath, 'utf8'), ctx);
    }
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

// Probe the actual App discovery bridge. A representative route is bounded to
// its first page, one detail lookup and a claimed continuation, not every feed.
const accessPattern = /captcha|verify you are human|sign[ -]?in required|login required|access denied|验证码|安全验证|验证或拦截|请先登录|登录后阅读|需要登录|年龄验证/i;

function discoveryBlocker(trace = [], error = '') {
    if (accessPattern.test(String(error))) return true;
    return trace.some(row =>
        [401, 403, 429].includes(row.status) || Number(row.status) >= 500 ||
        accessPattern.test(String(row.preview || '')) ||
        /ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|fetch failed|socket hang up/i.test(String(row.error || '')));
}

function validDiscoveryRows(page) {
    const raw = page?.entries ?? page?.comics;
    // Match JsDiscoverAdapter.page's rows and nested-book handling.
    return Array.isArray(raw)
        ? raw.map(row => row?.book ?? row).filter(row => row && row.id != null &&
            String(row.id).trim() && String(row.id) !== 'null' &&
            !String(row.id).startsWith('__') && row.title != null &&
            String(row.title).trim() && String(row.title) !== 'null')
        : [];
}

function chooseDiscoveryRoute(catalog) {
    const feeds = (Array.isArray(catalog?.feeds) ? catalog.feeds : []).filter(
        row => row && typeof row.id === 'string' && row.id && row.kind !== 'personal');
    const categories = (Array.isArray(catalog?.categories) ? catalog.categories : []).filter(
        row => row && typeof row.id === 'string' && row.id &&
            (row.itemType === 'search' || catalog.hasCategoryLoader));
    const advertised = catalog?.capabilities || {};
    if (catalog?.explicit) {
        for (const [dimension, defaults] of Object.entries({
            updates: ['最新'], ranking: ['热门'], discussion: ['24h'], clicks: ['总'],
        })) {
            const ranges = advertised[dimension];
            if (Array.isArray(ranges) && ranges.length) {
                return { dimension, range: ranges[0] || defaults[0] };
            }
        }
    }
    const base = { dimension: 'ranking', range: '热门' };
    // Prefer a known pageable public feed, allowing a meaningful second-page test.
    const paged = feeds.find(row => /multiPage|mixed|ranking|categoryFeed/i.test(row.type || ''));
    const feed = paged || feeds[0];
    if (feed) return { ...base, feedId: feed.id };
    if (categories.length) return { ...base, categoryId: categories[0].id };
    if (catalog?.explicit) return base;
    return null;
}

const discoveryResult = (status, fields = {}) => ({ status, ...fields });

async function probeDiscovery({ discover, detail, trace = [], bridgeAvailable = true, sourceAdvertises = false }) {
    const scope = 'representative-route';
    let discovery = discoveryResult('blocked', { scope, reason: 'discovery_runtime_unavailable' });
    let discoveryPagination = discoveryResult('blocked', { scope, reason: 'discovery_runtime_unavailable' });
    if (!bridgeAvailable) return { discovery, discoveryPagination };
    if (discoveryBlocker(trace)) {
        return {
            discovery: discoveryResult('blocked', { scope, reason: 'access_or_upstream' }),
            discoveryPagination: discoveryResult('blocked', { scope, reason: 'access_or_upstream' }),
        };
    }
    let routeCount = 0;
    let first;
    let rows;
    let q;
    try {
        // Dynamic categories are resolved only if there is no usable static route.
        let catalog = await discover({ catalogOnly: true, resolveDynamic: false });
        if (!catalog || typeof catalog !== 'object') throw new Error('Missing discovery catalog');
        let route = chooseDiscoveryRoute(catalog);
        if (!route && catalog.dynamicCategories) {
            catalog = await discover({ catalogOnly: true, resolveDynamic: true });
            route = chooseDiscoveryRoute(catalog);
        }
        routeCount = (Array.isArray(catalog.feeds) ? catalog.feeds.filter(f => f?.kind !== 'personal').length : 0) +
            (Array.isArray(catalog.categories) ? catalog.categories.length : 0);
        if (!route) {
            const status = discoveryBlocker(trace) ? 'blocked'
                : sourceAdvertises || catalog.dynamicCategories || routeCount ? 'blocked' : 'not_supported';
            const reason = status === 'not_supported' ? 'no_discovery_route_declared' : 'no_public_discovery_route';
            return {
                discovery: discoveryResult(status, { scope, routeCount, reason }),
                discoveryPagination: discoveryResult(status, { scope, reason }),
            };
        }
        q = {
            page: 1, cursor: null, offset: 0, includeAdult: false, categoryIds: [], status: null, ...route,
        };
        first = await discover(q);
        rows = validDiscoveryRows(first);
        if (first?.supported === false || !rows.length) {
            const blocked = discoveryBlocker(trace, first?.notice);
            discovery = discoveryResult(blocked ? 'blocked' : 'failed', {
                scope, routeCount, entryCount: rows.length, detailResolved: false,
                reason: blocked ? 'access_or_upstream' : 'empty_or_unsupported_declared_route',
            });
            return { discovery, discoveryPagination: discoveryResult('blocked', { scope, reason: 'first_page_unavailable' }) };
        }
        const metadata = await detail(rows[0].id);
        const detailResolved = Boolean(metadata && typeof metadata.title === 'string' && metadata.title.trim());
        discovery = discoveryResult(detailResolved ? 'passed' : discoveryBlocker(trace) ? 'blocked' : 'failed', {
            scope, routeCount, entryCount: rows.length, detailResolved,
            ...(!detailResolved ? { reason: 'discovered_entry_detail_unavailable' } : {}),
        });
    } catch (error) {
        const blocked = discoveryBlocker(trace, error);
        discovery = discoveryResult(blocked ? 'blocked' : 'failed', {
            scope, routeCount, detailResolved: false, reason: blocked ? 'access_or_upstream' : 'discovery_call_failed',
        });
        return { discovery, discoveryPagination: discoveryResult('blocked', { scope, reason: 'first_page_unavailable' }) };
    }
    if (discovery.status !== 'passed') {
        return { discovery, discoveryPagination: discoveryResult('blocked', { scope, reason: 'first_page_detail_unavailable' }) };
    }
    if (first.hasMore !== true) {
        const status = first.hasMore === false ? 'not_supported' : 'blocked';
        return { discovery, discoveryPagination: discoveryResult(status, {
            scope, firstCount: rows.length, reason: status === 'not_supported'
                ? 'selected_route_does_not_advertise_more' : 'missing_pagination_contract',
        }) };
    }
    try {
        // A numeric route receives page=2; a cursor route gets the unmodified
        // cursor from App bridge plus offset for a stable native list order.
        const second = await discover({
            ...q, page: 2, offset: rows.length, cursor: first.nextCursor ?? null,
        });
        const nextRows = validDiscoveryRows(second);
        const oldIds = new Set(rows.map(r => String(r.id)));
        const newCount = new Set(nextRows.filter(r => !oldIds.has(String(r.id))).map(r => String(r.id))).size;
        const blocked = discoveryBlocker(trace, second?.notice);
        const passed = second?.supported !== false && nextRows.length > 0 && newCount > 0 &&
            (first.nextCursor == null || second.hasMore !== true || second.nextCursor !== first.nextCursor);
        discoveryPagination = discoveryResult(passed ? 'passed' : blocked ? 'blocked' : 'failed', {
            scope, firstCount: rows.length, secondCount: nextRows.length, newCount,
            ...(!passed ? { reason: blocked ? 'access_or_upstream' : 'continuation_empty_repeated_or_unsupported' } : {}),
        });
    } catch (error) {
        const blocked = discoveryBlocker(trace, error);
        discoveryPagination = discoveryResult(blocked ? 'blocked' : 'failed', {
            scope, firstCount: rows.length, reason: blocked ? 'access_or_upstream' : 'continuation_call_failed',
        });
    }
    return { discovery, discoveryPagination };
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
        const sampleIndex = args.indexOf('--sample-id');
        const sampleId = sampleIndex >= 0 ? args[sampleIndex + 1] : null;
        if (sampleIndex >= 0 && (!sampleId || sampleId.startsWith('--') || args.includes('--metadata-only'))) {
            throw new Error('Expected --sample-id <id> without --metadata-only');
        }
        // Full reading/download is opt-in for an explicitly vetted work, never the
        // first arbitrary search result. Metadata-only is the safe default.
        const metadataOnly = sampleId == null;
        const res = {
            kind,
            metadataOnly,
            sampleUnavailable: false,
            search: null,
            detail: null,
            read: null,
            download: null,
            optionalFeatures: {
                discovery: Boolean(src.discover || src.explore?.length || src.category?.parts?.length || src.categoryComics?.ranking),
                pagination: false,
                inlineArtwork: Boolean(src.supportsInlineArtwork),
            },
        };
        try {
            const s = await vm.runInContext(`CialloSourceResponse.search(__src, ${JSON.stringify(keyword)}, null, null, 1)`, ctx);
            const comics = s?.comics || [];
            res.search = { count: comics.length, firstId: comics[0]?.id, firstTitle: comics[0]?.title, maxPage: s?.maxPage };
            const candidate = metadataOnly ? comics[0]
                : comics.find(row => row?.id != null && String(row.id) === sampleId);
            if (!metadataOnly && !candidate) res.sampleUnavailable = true;
            if (candidate) {
                const bookId = candidate.id;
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
                const chapterGroups = new Set(chaptersList.map(c => c.group).filter(Boolean));
                res.detail = {
                    title: d?.title,
                    chapters: chaptersList.length,
                    chapterGroups: chapterGroups.size,
                    firstChapterId: chaptersList[0]?.id,
                };
                const chId = chaptersList[0]?.id ?? '';
                if (metadataOnly || discoveryBlocker(requestTrace)) {
                    // Metadata-only runs never load a chapter or retrieve media/files.
                } else if (kind === 'novel') {
                    const fn = src.novel?.loadChapter || src.comic?.loadChapter || src.comic?.loadEp;
                    if (typeof fn === 'function' && chaptersList.length > 0) {
                        const ch = await Promise.resolve(fn.call(src, bookId, chId));
                        const text = typeof ch === 'string' ? ch : (ch?.text || '');
                        const challengePage = /captcha|verify you are human|sign[ -]?in required|login required|验证码|安全验证|请先登录|登录后阅读/i.test(text);
                        res.read = {
                            ok: text.trim().length > 20 && !challengePage,
                            length: text.trim().length,
                            sha256: crypto.createHash('sha256').update(text.trim()).digest('hex'),
                            challengePage,
                        };
                    }
                    const dlFn = src.novel?.loadDownload || src.comic?.loadDownload;
                    if (typeof dlFn === 'function' && !res.read?.challengePage && !discoveryBlocker(requestTrace)) {
                        const dl = await Promise.resolve(dlFn.call(src, bookId, 'epub'));
                        if (dl?.url) {
                            const controller = new AbortController();
                            const timer = setTimeout(() => controller.abort(), 20000);
                            try {
                                const headers = { ...(dl.headers || {}) };
                                if (dl.referer && !Object.keys(headers).some(k => k.toLowerCase() === 'referer')) {
                                    headers.Referer = dl.referer;
                                }
                                const response = await trackedFetch(dl.url, { headers, signal: controller.signal });
                                const bytes = await readLimitedResponse(response, 64 * 1024 * 1024);
                                res.download = {
                                    mode: 'direct',
                                    status: response.status,
                                    bytes: bytes.length,
                                    format: dl.format || 'epub',
                                    validEpub: response.ok && isValidEpub(bytes, chaptersList.length),
                                    sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
                                };
                            } finally {
                                clearTimeout(timer);
                            }
                        }
                    }
                } else {
                    const ep = await Promise.resolve(src.comic.loadEp(bookId, chId));
                    const images = ep?.images || [];
                    res.read = { images: images.length, firstImage: images[0] || null };
                    if (images.length > 0 && !discoveryBlocker(requestTrace)) {
                        let resolvedUrl = images[0];
                        let imgHeaders = {};
                        if (typeof src.comic.onImageLoad === 'function') {
                            const cfg = await Promise.resolve(src.comic.onImageLoad(images[0], bookId, chId));
                            if (cfg?.url) resolvedUrl = cfg.url;
                            if (cfg?.headers) imgHeaders = { ...cfg.headers };
                            if (cfg?.referer && !Object.keys(imgHeaders).some(k => k.toLowerCase() === 'referer')) {
                                imgHeaders.Referer = cfg.referer;
                            }
                            // A source-specific image modifier runs in Android, not this
                            // Node runner. Never claim decoded reader pixels in this case.
                            if (cfg?.modifyImage) res.read.imageTransformRequired = true;
                        }
                        if (!Object.keys(imgHeaders).some(k => k.toLowerCase() === 'user-agent')) {
                            imgHeaders['User-Agent'] = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36';
                        }
                        const controller = new AbortController();
                        const timer = setTimeout(() => controller.abort(), 20000);
                        try {
                            const imgRes = await trackedFetch(resolvedUrl, { headers: imgHeaders, signal: controller.signal });
                            const buf = await readLimitedResponse(imgRes, 32 * 1024 * 1024);
                            const imageInfo = inspectImage(buf, imgRes.headers.get('content-type'));
                            res.download = {
                                status: imgRes.status,
                                bytes: buf.length,
                                contentType: imgRes.headers.get('content-type'),
                                validImage: Boolean(imgRes.ok && imageInfo && !res.read.imageTransformRequired),
                                imageTransformRequired: Boolean(res.read.imageTransformRequired),
                                imageInfo,
                                sha256: crypto.createHash('sha256').update(buf).digest('hex'),
                            };
                        } finally {
                            clearTimeout(timer);
                        }
                    }
                }
            }
        } catch (err) {
            res.error = String(err?.stack || err?.message || err);
        }
        const probe = await probeDiscovery({
            discover: q => vm.runInContext(`__cialloDiscover(__src, ${JSON.stringify(q)})`, ctx),
            detail: id => {
                if (typeof src.discoverMetadata === 'function') return src.discoverMetadata(id);
                const fn = src.comic?.loadInfo || src.novel?.loadInfo;
                if (typeof fn !== 'function') throw new Error('No metadata loader');
                return fn.call(src, id);
            },
            trace: requestTrace,
            bridgeAvailable: vm.runInContext("typeof __cialloDiscover === 'function'", ctx),
            sourceAdvertises: res.optionalFeatures.discovery,
        });
        Object.assign(res, probe);
        res.optionalFeatures.discovery = probe.discovery.status !== 'not_supported';
        res.optionalFeatures.pagination = probe.discoveryPagination.status !== 'not_supported';
        res.requestTrace = requestTrace;
        out = res;
    }
    console.log(JSON.stringify(out, (_, v) => (v instanceof Map ? Object.fromEntries(v) : v), 2));
}

export { probeDiscovery, chooseDiscoveryRoute, inspectImage };

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    runCli().catch(err => {
        console.error(err?.stack || err);
        process.exit(1);
    });
}
