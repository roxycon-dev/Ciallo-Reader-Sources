import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
const script = fs.readFileSync(process.argv[2] || new URL("../v6/sources/copymanga_novel/script.js", import.meta.url), "utf8");
const book = "fictional-book", volume = "v1";
const asset = "https://api.copy202601.com/qa/public-volume.txt";
const image = "https://www.mangacopy.com/qa/public-illustration.png";
const bytes = text => new TextEncoder().encode(text);
const references = { book: { path_word: book }, volume: { id: volume, txt_addr: asset } };

function source({ data = references, txt = "首行", headers = { "Content-Type": "text/plain" }, status = 200,
    txtStatus = 200, finalUrl, apiReject, bodyBytes, saved } = {}) {
    const seen = [];
    const context = {
        NovelSource: class { loadData() { return saved; } saveData() {} },
        Network: {
            async get(url) {
                seen.push(url);
                if (apiReject) throw new Error(apiReject);
                return { status, body: JSON.stringify({ code: status, results: data }) };
            },
            async fetchBytes(method, url, headersIn) {
                seen.push(url);
                assert.equal(method, "GET");
                assert.match(url, /^https:\/\//);
                assert.equal(headersIn.Referer, "https://www.mangacopy.com/");
                assert.equal(Object.keys(headersIn).length, 1);
                return { status: txtStatus, headers, url: finalUrl || url, body: bodyBytes || bytes(txt) };
            }
        },
        Convert: {
            decodeUtf8(value) { return new TextDecoder().decode(value); },
            decodeResponseText(value, headers) {
                const charset = Object.values(headers || {}).join("").match(/charset\s*=\s*([a-z0-9-]+)/i)?.[1];
                if (charset) return new TextDecoder(charset, { fatal: true }).decode(value);
                try { return new TextDecoder("utf-8", { fatal: true }).decode(value); }
                catch (_) { return new TextDecoder("gb18030", { fatal: true }).decode(value); }
            }
        }
    };
    const launch = vm.runInNewContext(script + "\nnew CopyMangaNovelSource()", context);
    // This is the same function and payload consumed by online reading and whole-book packing.
    return { read: () => launch.novel.loadChapter.call(launch, book, volume), seen };
}

const publicVolume = source({ data: { ...references, volume: {
    ...references.volume, txt_addr: asset,
    contents: [{ name: "卷", start_lines: 0, end_lines: 1 }, { content_type: 2, content: image }]
}}, txt: "正文\r\n不应写入的内容" });
const parsed = await publicVolume.read();
assert.equal(publicVolume.seen[1], asset);
assert.equal(parsed.text, "卷\n\n正文");
assert.equal(parsed.blocks[0].isHeading, true);
assert.equal(parsed.blocks.length, 2);
assert.ok(parsed.blocks.every(block => !block.imageUrl));

const illustration = source({ data: {...references, volume: {...references.volume,
    contents: [{ content_type: 2, content: image }]}}, txt: "", txtStatus: 204 });
await assert.rejects(illustration.read(), /没有可读取的正文/);
assert.equal(illustration.seen.length, 2);

const unknownArt = source({ data: {...references, volume: {...references.volume,
    contents: [{ content_type: 2, content: "https://unknown.example.org/test.png" }]}}, txt: "" });
await assert.rejects(unknownArt.read());
assert.equal(unknownArt.seen.length, 2);

const legacy = source({ data: {...references, volume: {...references.volume, txt_addr: "https://cdn.example.org/delivered/plain"}},
    bodyBytes: Uint8Array.from([0xd6,0xd0,0xce,0xc4]) });
assert.equal((await legacy.read()).text, "中文");
const utf8 = source({ txt: "\uFEFF普通公开正文\n第二行" });
assert.equal((await utf8.read()).text, "普通公开正文\n\n第二行");
const arrayCarrier = source({ bodyBytes: bytes("ArrayBuffer 正文").buffer });
assert.equal((await arrayCarrier.read()).text, "ArrayBuffer 正文");

for (const data of [
    { ...references, volume: {...references.volume, is_vip: true} },
    { ...references, volume: {...references.volume, contents: [{ is_locked: true }] } },
    { ...references, volume: {...references.volume, contents: {} } },
    { ...references, volume: {...references.volume, id: "different"} },
    { ...references, volume: {...references.volume, txt_addr: "//unknown.example.org/q.txt"} },
    { ...references, volume: {...references.volume, txt_addr: "//api.copy202601.com/q.txt"} },
    { ...references, volume: {...references.volume, txt_addr: "https://who@api.copy202601.com/q.txt"} },
    { ...references, volume: {...references.volume, txt_addr: "http://api.copy202601.com/q.txt"} }
]) {
    const denied = source({ data });
    await assert.rejects(denied.read());
    assert.equal(denied.seen.length, 1);
}
for (const options of [{ status: 403 }, { status: 429 }, { apiReject: "源站返回验证页面" }]) {
    const denied = source(options);
    await assert.rejects(denied.read());
    assert.equal(denied.seen.length, 1);
}
for (const options of [{ txtStatus: 403 }, { headers: { "content-type": "TEXT/HTML" } },
    { txt: "<html><title>Access denied</title></html>" }, { finalUrl: "https://other.example.org/no" }]) {
    const denied = source(options);
    await assert.rejects(denied.read());
    assert.equal(denied.seen.length, 2);
}
const stored = source({ saved: "invalid.example.org" });
assert.equal((await stored.read()).text, "首行");
assert.match(stored.seen[0], /^https:\/\/api\.copy202601\.com\//);
console.log("CopyManga v6 public chapter fixture: 21 scenarios passed");
