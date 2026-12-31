import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import https from "node:https";
import vm from "node:vm";
import zlib from "node:zlib";

const script = fs.readFileSync(
    process.argv[2] || new URL("../v6/sources/fanqie/script.js", import.meta.url), "utf8");
const DH_P = BigInt("2410312426921032588552076022197566074856950548502459942654116941958108831682612228890093858261341614673227141477904012196503648957050582631942730706805009223062734745341073406696246014589361659774041027169249453200378729434170325843778659198143763193776859869524088940195577346119843545301547043747207749969763750084308926339295559968882457872412993810129130294592999947926365264059284647209730384947211681434464714438488520940127459844288859336526896320919633919");
const readBig = bytes => { let n = 0n; for (const b of bytes) n = (n << 8n) | BigInt(b & 255); return n; };
const writeBig = n => { if (n === 0n) return Buffer.alloc(0); let h = n.toString(16); if (h.length % 2) h = "0" + h; return Buffer.from(h, "hex"); };
const modPow = (b, e, m) => { let r = 1n; b %= m; while (e > 0n) { if (e & 1n) r = (r * b) % m; b = (b * b) % m; e >>= 1n; } return r; };

function harness(routes) {
    const calls = [];
    const context = {
        console, Date, Math, JSON, BigInt, Uint8Array, Int32Array, Uint32Array, DataView, ArrayBuffer,
        String, Number, RegExp, Error, Array, Object, Promise, encodeURIComponent, decodeURIComponent,
        parseInt, isFinite, setTimeout,
        NovelSource: class { loadData() { return null; } saveData() {} },
        randomInt: (min, max) => crypto.randomInt(min, max),
        Network: {
            async get(url, headers) {
                calls.push({ url, headers: headers || {} });
                const route = routes(url, headers || {});
                if (route instanceof Error) throw route;
                return route;
            },
            async post(url, headers, body) {
                calls.push({ url, headers, body });
                return routes(url, headers, body);
            }
        }
    };
    vm.createContext(context);
    vm.runInContext(script, context, { filename: "fanqie.js" });
    const FQ = vm.runInContext("_FQ", context);
    const src = vm.runInContext("new FanqieSource()", context);
    return { src, FQ, calls };
}

function dhResponse(FQ, itemId, html, { gzipped = false, cHeader = false, code = 0 } = {}) {
    // The request's y header encrypts the client public key with the fixed request key.
    const request = lastContentRequest;
    const yRaw = Buffer.from(FQ.base64ToBytes(request.headers.y));
    const plain = Buffer.from(FQ.pkcs7UnpadStrict(
        FQ.aesCbcDecrypt(yRaw.subarray(16), FQ.base64ToBytes("rCXGfd2POMGzeiNIgo4iLg=="), yRaw.subarray(0, 16)), 16));
    const clientPub = readBig(plain);
    const serverPriv = readBig(Uint8Array.from({ length: 32 }, (_, i) => i + 7));
    const serverPub = modPow(2n, serverPriv, DH_P);
    const shared = modPow(clientPub, serverPriv, DH_P);
    const sharedBytes = writeBig(shared);
    const key = sharedBytes.subarray(0, 32);
    const iv = Uint8Array.from({ length: 16 }, (_, i) => 0x30 + i);
    const body = gzipped ? zlib.gzipSync(Buffer.from(html, "utf8")) : Buffer.from(html, "utf8");
    const padded = FQ.pkcs7Pad(Uint8Array.from(body), 16);
    const ct = FQ.aesCbcEncrypt(padded, Uint8Array.from(key), iv);
    const content = FQ.bytesToBase64(new Uint8Array([...iv, ...ct]));
    const serverY = FQ.bytesToBase64(new Uint8Array(writeBig(serverPub)));
    if (code !== 0) {
        return { status: 200, headers: { y: serverY, c: "1" }, body: JSON.stringify({ code, data: {} }) };
    }
    return {
        status: 200,
        headers: { y: serverY, [cHeader ? "c" : "X-Dummy"]: cHeader ? content : "" },
        body: JSON.stringify({ code: 0, data: cHeader ? {} : { content, title: "第一章" } }),
    };
}

let lastContentRequest = null;
const bookId = "7143038691944959011";
const chapterA = "7173216089122439711";
const chapterB = "7173217408294453791";
const pageHtml = `<html><head><script>window.__INITIAL_STATE__=${JSON.stringify({ page: {
    bookName: "十日终焉", author: "杀虫队队员", abstract: "简介文字", creationStatus: "0",
    categoryV2: JSON.stringify([{ Name: "悬疑脑洞" }]), thumbUrl: "https://p6-novel.byteimg.com/cover.jpg",
    chapterTotal: 2, lastChapterTitle: "第2章 说谎",
} })};</script></head><body></body></html>`;
const directory = {
    code: 0,
    data: {
        allItemIds: [chapterA, chapterB],
        chapterListWithVolume: [[
            { itemId: chapterA, title: "第1章 空屋", volume_name: "第一卷", needPay: 0, isPaidPublication: false, isPaidStory: false },
            { itemId: chapterB, title: "第2章 说谎", volume_name: "第一卷", needPay: 0, isPaidPublication: false, isPaidStory: false },
        ]],
    },
};
const html = `<header><div class="tt-title">第1章 空屋</div></header><article><p idx="0">老旧的钨丝灯悬在屋子中央，&ldquo;昏暗&rdquo;的光芒闪烁。</p><p idx="1">  第二段正文，包含标点与「引号」。  </p></article><footer></footer>`;

const happyRoutes = (url, headers) => {
    if (url.includes("/search/search/v1/")) {
        return { status: 200, headers: {}, body: JSON.stringify({ code: 0, data: { has_more: false, ret_data: [
            { book_id: bookId, genre: "0", title: "十日<em>终焉</em>", author: "杀虫队队员", thumb_url: "https://cover", abstract: "简介", creation_status: "0", category: "悬疑脑洞" },
            { book_id: "7143038691944959022", genre: "1", title: "不是小说", author: "x" },
            { book_id: "bad", genre: "0", title: "坏编号" },
        ] } }) };
    }
    if (url.includes("/page/" + bookId)) return { status: 200, headers: { "content-type": "text/html" }, body: pageHtml };
    if (url.includes("/api/reader/directory/detail")) return { status: 200, headers: {}, body: JSON.stringify(directory) };
    if (url.includes("/api/novel/book/reader/content/v1")) {
        lastContentRequest = { headers };
        return dhResponse(null, null, "");
    }
    throw new Error("unexpected url " + url);
};

// 1) search maps/filters official results
{
    const { src } = harness((url) => happyRoutes(url, {}));
    // Harness's route needs FQ for content only; search requires none.
    const page = await src.search.load("十日终焉", [], 1);
    assert.equal(page.comics.length, 1);
    assert.equal(page.comics[0].id, bookId);
    assert.equal(page.comics[0].title, "十日终焉");
    assert.equal(page.comics[0].author, "杀虫队队员");
    assert.equal(page.comics[0].status, "已完结");
    assert.equal(page.comics[0].category, "悬疑脑洞");
    assert.equal(page.maxPage, 1);
}

// 2) detail + chapters + signed content with header c and inline data.content variants
for (const [gzipped, cHeader] of [[false, false], [false, true], [true, true]]) {
    const ctx = harness(null);
    ctx.src = null;
    const { src, FQ, calls } = harness((url, headers) => {
        if (url.includes("/search/search/v1/")) return { status: 200, headers: {}, body: JSON.stringify({ code: 0, data: { has_more: true, ret_data: [] } }) };
        if (url.includes("/page/" + bookId)) return { status: 200, headers: {}, body: pageHtml };
        if (url.includes("/api/reader/directory/detail")) return { status: 200, headers: {}, body: JSON.stringify(directory) };
        if (url.includes("/api/novel/book/reader/content/v1")) {
            lastContentRequest = { headers };
            return dhResponse(FQ, chapterA, html, { gzipped, cHeader });
        }
        throw new Error("unexpected url " + url);
    });
    const info = await src.comic.loadInfo.call(src, bookId);
    assert.equal(info.title, "十日终焉");
    assert.equal(info.author, "杀虫队队员");
    assert.equal(info.category, "悬疑脑洞");
    assert.equal(info.status, "已完结");
    assert.equal(info.chapterCount, 2);
    assert.equal(info.chapters.length, 2);
    assert.equal(info.chapters[0].id, chapterA);
    assert.equal(info.chapters[1].title, "第2章 说谎");
    assert.equal(info.chapters[0].group, "第一卷");
    for (const [i, ch] of [["0", "老旧的钨丝灯悬在屋子中央，“昏暗”的光芒闪烁。"], ["1", "第二段正文，包含标点与「引号」。"]] ) {
        const content = await src.novel.loadChapter.call(src, bookId, chapterA);
        assert.equal(content.text, "老旧的钨丝灯悬在屋子中央，“昏暗”的光芒闪烁。\n\n第二段正文，包含标点与「引号」。");
        assert.equal(content.blocks.length, 2);
        assert.equal(content.blocks[0].text, "老旧的钨丝灯悬在屋子中央，“昏暗”的光芒闪烁。");
        assert.equal(content.blocks[1].text, "第二段正文，包含标点与「引号」。");
    }
    const contentCall = calls.find(c => c.url.includes("/reader/content/v1"));
    assert.ok(contentCall.headers.y.startsWith("") && contentCall.headers.y.length > 20);
    assert.ok(contentCall.headers["x-argus"] && contentCall.headers["x-ladon"] && contentCall.headers["x-khronos"]);
    assert.equal(contentCall.headers["x-khronos"], contentCall.headers["x-ss-req-ticket"].slice(0, -3));
    assert.ok(contentCall.url.includes("aid=13&app_name=novelapp&channel=0&device_platform=android&device_type=25053RT47C&item_id=" + chapterA));
}

// 3) direct numeric id search loads detail
{
    const { src } = harness((url) => {
        if (url.includes("/page/" + bookId)) return { status: 200, headers: {}, body: pageHtml };
        if (url.includes("/api/reader/directory/detail")) return { status: 200, headers: {}, body: JSON.stringify(directory) };
        throw new Error("unexpected url " + url);
    });
    const page = await src.search.load(bookId, [], 1);
    assert.equal(page.comics.length, 1);
    assert.equal(page.comics[0].id, bookId);
}

// 4) paid / malformed directory rejected; gated / garbled content rejected
{
    const { src, FQ } = harness((url, headers) => {
        if (url.includes("/page/" + bookId)) return { status: 200, headers: {}, body: pageHtml };
        if (url.includes("/api/reader/directory/detail")) {
            return { status: 200, headers: {}, body: JSON.stringify({ data: { ...directory.data, chapterListWithVolume: [[
                { ...directory.data.chapterListWithVolume[0][0], needPay: 1 },
                directory.data.chapterListWithVolume[0][1],
            ]] } }) };
        }
        if (url.includes("/api/novel/book/reader/content/v1")) { lastContentRequest = { headers }; return dhResponse(FQ, chapterA, html); }
        throw new Error("unexpected url " + url);
    });
    await assert.rejects(src.comic.loadInfo.call(src, bookId), /付费章节/);
}
for (const badHtml of [
    "<header>x</header><article><p>请登录后阅读</p></article>",
    "<article><p>中文\uE012乱码</p></article>",
    "<article><p>   </p></article>",
]) {
    const { src, FQ, calls } = harness((url, headers) => {
        if (url.includes("/api/novel/book/reader/content/v1")) { lastContentRequest = { headers }; return dhResponse(FQ, chapterA, badHtml); }
        throw new Error("unexpected url " + url);
    });
    await assert.rejects(src.novel.loadChapter.call(src, bookId, chapterA));
    assert.equal(calls.filter(c => c.url.includes("/reader/content/v1")).length, 2, "retries once before failing");
}
{
    const { src, FQ } = harness((url, headers) => {
        if (url.includes("/api/novel/book/reader/content/v1")) { lastContentRequest = { headers }; return dhResponse(FQ, chapterA, "", { code: 500 }); }
        throw new Error("unexpected url " + url);
    });
    await assert.rejects(src.novel.loadChapter.call(src, bookId, chapterA), /暂时不可用/);
}
// 5) wrong book id / chapter id rejected before any request
{
    const { src, calls } = harness(() => { throw new Error("no request expected"); });
    await assert.rejects(src.novel.loadChapter.call(src, bookId, "bad"), /地址无效/);
    await assert.rejects(src.novel.loadChapter.call(src, "bad", chapterA), /标识无效/);
    await assert.rejects(src.comic.loadInfo.call(src, "bad"), /标识无效/);
    assert.equal(calls.length, 0);
}
// Comment anchors use zero-based body paragraphs; header text and empty paragraphs are omitted.
{
    const { src, calls } = harness((url, headers, body) => {
        const params = new URL(url).searchParams;
        assert.equal(params.get("book_id"), bookId);
        assert.equal(params.get("item_id"), chapterA);
        assert.equal(headers.Authorization, undefined);
        if (url.includes("/idea/list/")) return {
            status: 200,
            body: JSON.stringify({ code: 0, data: { chapter_comment_count: 6, data: {
                0: { count: 2, para_src_content: "第一段" }, 1: { count: 4 }, 2: { count: 0 }
            } } })
        };
        assert.ok(url.includes("/idea/comment_list/v/"));
        assert.equal(params.get("para_index"), "0");
        assert.equal(params.get("offset"), "20");
        assert.equal(body, undefined);
        return { status: 200, body: JSON.stringify({ data: { data_list: [{
            comment: { comment_id: "9007199254740993", stat: { digg_count: 3 },
                common: { content: { text: "评论" }, user_info: { base_info: { user_name: "读者" } } } }
        }], common_list_info: { has_more: 1, cursor: "40", total_count: 45 } } }) };
    });
    const content = src._parseContent("<article><header><h1>第一章</h1></header><p>第一段</p><p> </p><p>第二段</p></article>");
    assert.equal(content.text, "第一段\n\n第二段");
    const summary = await src.novel.loadCommentSummary(bookId, chapterA);
    assert.equal(summary.chapterCommentCount, 6);
    assert.equal(summary.paragraphSummaries.length, 2);
    assert.equal(summary.paragraphSummaries[0].quoteText, content.blocks[0].text);
    const page = await src.novel.loadParagraphComments(bookId, chapterA, 0, chapterB, "20");
    assert.equal(page.items[0].id, "9007199254740993");
    assert.equal(page.items[0].likes, 3);
    assert.equal(page.nextCursor, "40");
    assert.equal(calls.length, 2);
}
for (const response of [{ status: 200, body: "" }, { status: 429, body: "" }]) {
    const { src, calls } = harness(() => response);
    await assert.rejects(src.novel.loadCommentSummary(bookId, chapterA), /空响应|429/);
    assert.equal(calls.length, 1);
}
{
    const { src, calls } = harness((url, headers) => {
        const { origin, pathname, searchParams } = new URL(url);
        if (pathname === "/reading/ugc/idea/list/v/") {
            return { status: 200, body: JSON.stringify({ data: { idea_data: {} } }) };
        }
        assert.equal(origin, "https://reading.snssdk.com");
        assert.equal(pathname, "/reading/ugc/novel_comment/book/v/");
        assert.equal(searchParams.get("book_id"), bookId);
        assert.equal(searchParams.get("count"), "20");
        assert.equal(searchParams.has("item_id"), false);
        assert.equal(headers.Authorization, undefined);
        const first = searchParams.get("offset") === "0";
        const comment = first ? [{
            comment_id: "7410004521599910718", text: "好看", score: "8", digg_count: 123,
            reply_count: 2, create_timestamp: 1725279974, is_hot: true,
            user_info: { user_name: "读者", user_avatar: "https://example.org/a.jpg", is_author: true }
        }] : null;
        return { status: 200, body: JSON.stringify({ data: {
            comment, comment_cnt: 27144, score_cnt: 119745, has_more: first, next_offset: 20
        } }) };
    });
    const page = await src.novel.loadBookReviews(bookId, null);
    assert.equal(page.totalCount, 27144);
    assert.equal(page.nextCursor, "20");
    const [review] = page.items;
    assert.equal(review.id, "7410004521599910718");
    assert.equal(review.ratingOutOfTen, 8);
    assert.equal(review.likes, 123);
    assert.equal(review.replyCount, 2);
    assert.ok(review.isHot && review.isAuthor && review.hasReplies && review.createdAtText);
    const end = await src.novel.loadBookReviews(bookId, page.nextCursor);
    assert.equal(end.items.length, 0);
    assert.equal(end.hasMore, false);
    assert.equal((await src.novel.loadCommentSummary(bookId, chapterA)).bookReviewCount, 27144);
    assert.equal(calls.length, 3);
}
for (const data of [{ comments: null }, { comment: [] }]) {
    const { src } = harness(() => ({ status: 200, body: JSON.stringify({ data }) }));
    const page = await src.novel.loadBookReviews(bookId, null);
    assert.equal(page.items.length, 0);
    assert.equal(page.hasMore, false);
}
if (process.argv.includes("--live-reviews")) {
    const { src } = harness((url, headers) => new Promise((resolve, reject) => {
        const request = https.get(url, { headers, agent: new https.Agent() }, response => {
            let body = "";
            response.setEncoding("utf8");
            response.on("data", chunk => { body += chunk; });
            response.on("end", () => resolve({ status: response.statusCode, body }));
            response.on("error", reject);
        });
        request.on("error", reject);
        request.setTimeout(15000, () => request.destroy(new Error("review request timed out")));
    }));
    for (const id of ["7380211153592388632", bookId]) {
        const first = await src.novel.loadBookReviews(id, null);
        assert.equal(first.nextCursor, "20");
        const second = await src.novel.loadBookReviews(id, first.nextCursor);
        assert.equal(second.nextCursor, "40");
        for (const page of [first, second]) {
            assert.ok(page.totalCount > 0 && page.items.length > 0 && page.hasMore);
            assert.ok(page.items.every(row => /^\d{18,20}$/.test(row.id) && row.content && row.createdAtText));
            assert.ok(page.items.some(row => row.author && row.avatarUrl && row.ratingOutOfTen));
        }
        const ids = new Set(first.items.map(row => row.id));
        const fresh = second.items.filter(row => !ids.has(row.id)).length;
        assert.ok(fresh > 0);
        console.log(id, "total", first.totalCount, "pages", first.items.length, second.items.length, "new", fresh);
    }
}
console.log("fanqie fixture ok");
