import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { deflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { probeDiscovery, inspectImage } from '../tools/venera_node_runner.mjs';

const row = id => ({ id, title: 'Fixture ' + id });
const catalog = {
    feeds: [{ id: 'explore:0', type: 'singlePage', kind: 'personal' },
        { id: 'explore:1', type: 'multiPage', kind: 'updates' }],
    categories: [],
};

test('same App query routes, real metadata and advertised numeric continuation', async () => {
    const requests = [];
    const result = await probeDiscovery({
        discover: async q => {
            requests.push(q);
            if (q.catalogOnly) return catalog;
            return { entries: q.page === 1 ? [row('a'), row('b')] : [row('c')], hasMore: q.page === 1 };
        },
        detail: async id => {
            assert.equal(id, 'a');
            return row(id);
        },
    });
    assert.equal(requests[1].feedId, 'explore:1');
    assert.equal(requests[1].includeAdult, false);
    assert.equal(requests[2].feedId, 'explore:1');
    assert.equal(requests[2].page, 2);
    assert.equal(requests[2].offset, 2);
    assert.equal(requests[2].cursor, null);
    assert.equal(result.discovery.status, 'passed');
    assert.equal(result.discovery.detailResolved, true);
    assert.equal(result.discoveryPagination.status, 'passed');
    assert.equal(result.discoveryPagination.newCount, 1);
});

test('passes opaque cursor verbatim, rejects duplicate-only page', async () => {
    const result = await probeDiscovery({
        discover: async q => {
            if (q.catalogOnly) return catalog;
            if (q.page === 2) assert.equal(q.cursor, 'opaque cursor?=1');
            return { entries: [row('a')], hasMore: true, nextCursor: 'opaque cursor?=1' };
        },
        detail: async id => row(id),
    });
    assert.equal(result.discovery.status, 'passed');
    assert.equal(result.discoveryPagination.status, 'failed');
    assert.equal(result.discoveryPagination.newCount, 0);
});

test('discovery entry without actual detail is not a pass', async () => {
    const result = await probeDiscovery({
        discover: async q => q.catalogOnly ? catalog : { entries: [row('a')], hasMore: true },
        detail: async () => ({}),
    });
    assert.equal(result.discovery.status, 'failed');
    assert.equal(result.discoveryPagination.status, 'blocked');
});

test('one-page route, no advertised capability and missing runtime are distinct', async () => {
    let pages = 0;
    const one = await probeDiscovery({
        discover: async q => q.catalogOnly ? catalog : (++pages, { entries: [row('a')], hasMore: false }),
        detail: async id => row(id),
    });
    assert.equal(pages, 1);
    assert.equal(one.discoveryPagination.status, 'not_supported');
    const bare = await probeDiscovery({ discover: async () => ({ feeds: [], categories: [] }), detail: async () => null });
    assert.equal(bare.discovery.status, 'not_supported');
    const absent = await probeDiscovery({ bridgeAvailable: false });
    assert.equal(absent.discovery.status, 'blocked');
});

test('authentication/rate limit stop additional probe requests', async () => {
    const stopped = await probeDiscovery({
        trace: [{ status: 429 }],
        discover: async () => assert.fail('restricted feed must not be probed'),
        detail: async () => assert.fail('restricted detail must not be probed'),
    });
    assert.equal(stopped.discovery.status, 'blocked');
    assert.equal(stopped.discoveryPagination.status, 'blocked');
});

test('AVIF container marker alone is not validated image bytes', () => {
    const blob = Buffer.alloc(1000);
    blob.write('ftypavif', 4);
    assert.equal(inspectImage(blob, 'image/avif'), null);
});

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const assets = process.env.VENERA_APP_ASSETS;
const havePinnedAssets = assets && ['_venera_.js', 'source_responses.js', 'comic_metadata.js', 'discover_bridge.js']
    .every(name => fs.existsSync(path.join(assets, name)));

function crc32(buf) {
    let crc = 0xffffffff;
    for (const byte of buf) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(kind, data) {
    const header = Buffer.alloc(8);
    header.writeUInt32BE(data.length, 0);
    header.write(kind, 4);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([header.subarray(4), data])));
    return Buffer.concat([header, data, crc]);
}
function fixtureImage() {
    const dimensions = Buffer.alloc(13);
    dimensions.writeUInt32BE(64, 0);
    dimensions.writeUInt32BE(64, 4);
    dimensions[8] = 8;
    dimensions[9] = 2;
    const pixels = Buffer.alloc((64 * 3 + 1) * 64);
    let seed = 42;
    for (let y = 0; y < 64; y++) {
        for (let x = 1; x <= 64 * 3; x++) {
            seed = Math.imul(seed, 1664525) + 1013904223 | 0;
            pixels[y * (64 * 3 + 1) + x] = seed >>> 24;
        }
    }
    return Buffer.concat([
        Buffer.from([137,80,78,71,13,10,26,10]), pngChunk('IHDR', dimensions),
        pngChunk('IDAT', deflateSync(pixels)), pngChunk('IEND', Buffer.alloc(0)),
    ]);
}

function invoke(file, flags, kind = 'comic') {
    return new Promise((resolve, reject) => {
        const proc = spawn(process.execPath, [path.join(root, 'tools', 'venera_node_runner.mjs'), file, 'e2e', 'fixture', kind, ...flags], {
            env: { ...process.env, VENERA_APP_ASSETS: assets },
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        let out = '';
        let err = '';
        proc.stdout.on('data', chunk => { out += chunk; });
        proc.stderr.on('data', chunk => { err += chunk; });
        proc.once('error', reject);
        proc.once('close', code => code === 0 ? resolve(JSON.parse(out)) : reject(Error(err)));
    });
}

test('pinned runtime + localhost metadata and exact authorized fixture selection', { skip: !assets, timeout: 90000 }, async () => {
    assert.ok(havePinnedAssets, 'All configured pinned runtime assets must exist');
    const requests = [];
    const server = http.createServer((req, res) => {
        requests.push(req.url);
        if (req.url === '/image') {
            res.setHeader('content-type', 'image/png');
            return res.end(fixtureImage());
        }
        res.setHeader('content-type', 'application/json');
        if (req.url === '/search') return res.end(JSON.stringify({ comics: [row('other'), row('safe')] }));
        if (req.url.startsWith('/detail/')) {
            return res.end(JSON.stringify({ title: 'Fixture', chapters: { one: 'Fixture chapter' }}));
        }
        if (req.url.startsWith('/chapter/')) {
            assert.equal(req.url, '/chapter/safe/one');
            const addr = server.address();
            return res.end(JSON.stringify({ images: ['http://127.0.0.1:' + addr.port + '/image'] }));
        }
        if (req.url.startsWith('/feed/')) return res.end(JSON.stringify({
            comics: [row(req.url === '/feed/1' ? 'other' : 'new')], maxPage: 2,
        }));
        res.statusCode = 404;
        return res.end('{}');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + server.address().port;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ciallo-discovery-fixture-'));
    const file = path.join(tmp, 'fixture.js');
    fs.writeFileSync(file, `
        class FixtureSource extends ComicSource {
            key = "fixture"; name = "Fixture"; url = ${JSON.stringify(origin)};
            async getJson(route) {
                const response = await fetch(this.url + route);
                return response.json();
            }
            search = { load: async () => this.getJson('/search') };
            comic = {
                loadInfo: async id => this.getJson('/detail/' + id),
                loadEp: async (id, chapter) => this.getJson('/chapter/' + id + '/' + chapter),
            };
            explore = [{
                title: '最近更新', type: 'multiPageComicList', load: async page => this.getJson('/feed/' + page),
            }];
        }
    `);
    try {
        const metadata = await invoke(file, []);
        assert.equal(metadata.metadataOnly, true);
        assert.equal(metadata.read, null);
        assert.equal(metadata.download, null);
        assert.equal(metadata.discovery.status, 'passed');
        assert.equal(metadata.discoveryPagination.status, 'passed');
        assert.equal(requests.includes('/image'), false);
        assert.equal(requests.some(p => p.startsWith('/chapter/')), false);
        requests.length = 0;
        const missing = await invoke(file, ['--sample-id', 'missing']);
        assert.equal(missing.sampleUnavailable, true);
        assert.equal(missing.read, null);
        assert.equal(requests.some(p => p.startsWith('/chapter/')), false);
        requests.length = 0;
        const full = await invoke(file, ['--sample-id', 'safe']);
        assert.equal(full.metadataOnly, false);
        assert.equal(full.sampleUnavailable, false);
        assert.equal(full.download.validImage, true);
        assert.equal(full.discoveryPagination.status, 'passed');
        assert.ok(requests.includes('/chapter/safe/one'));
        assert.ok(requests.includes('/image'));
        assert.ok(requests.includes('/feed/2'));
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
        await new Promise(resolve => server.close(resolve));
    }
});

function fixtureEpub(chapters) {
    // Standard library generates the actual ZIP; the E2E path calls the same
    // standalone validate_epub.py used with real downloaded bytes.
    return execFileSync('python3', ['-c', `
import io, sys, zipfile
n = int(sys.argv[1])
buf = io.BytesIO()
with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as z:
    z.writestr('mimetype', 'application/epub+zip', compress_type=zipfile.ZIP_STORED)
    z.writestr('META-INF/container.xml', '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>')
    manifest = ''.join('<item id="c%d" href="chapter%d.xhtml" media-type="application/xhtml+xml"/>' % (i,i) for i in range(n))
    spine = ''.join('<itemref idref="c%d"/>' % i for i in range(n))
    z.writestr('OEBPS/content.opf', '<package xmlns="http://www.idpf.org/2007/opf"><manifest>' + manifest + '</manifest><spine>' + spine + '</spine></package>')
    for i in range(n): z.writestr('OEBPS/chapter%d.xhtml' % i, '<html><body>Locally authored test chapter %d.</body></html>' % i)
sys.stdout.buffer.write(buf.getvalue())
`, String(chapters)]);
}

test('pinned runtime downloads actual two-chapter novel EPUB and rejects incomplete spine', { skip: !assets, timeout: 90000 }, async () => {
    assert.ok(havePinnedAssets, 'All configured pinned runtime assets must exist');
    let epub = fixtureEpub(2);
    const requests = [];
    const text = 'A locally composed synthetic test passage; the sample has no external copyright content.';
    const server = http.createServer((req, res) => {
        requests.push(req.url);
        if (req.url === '/download') {
            assert.equal(req.headers['referer'], 'https://fixture.example.invalid/');
            assert.equal(req.headers['x-fixture'], 'yes');
            res.setHeader('content-type', 'application/epub+zip');
            return res.end(epub);
        }
        res.setHeader('content-type', 'application/json');
        if (req.url === '/search') return res.end(JSON.stringify({ comics: [row('other'), row('safe-novel')] }));
        if (req.url.startsWith('/detail/')) {
            return res.end(JSON.stringify({ title: 'Fixture novel', chapters: { one: 'Ch 1', two: 'Ch 2' } }));
        }
        if (req.url.startsWith('/chapter/')) {
            assert.equal(req.url, '/chapter/safe-novel/one');
            return res.end(JSON.stringify({ text }));
        }
        if (req.url.startsWith('/feed/')) {
            return res.end(JSON.stringify({ comics: [row(req.url === '/feed/1' ? 'other' : 'new')], maxPage: 2 }));
        }
        res.statusCode = 404;
        return res.end('{}');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + server.address().port;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ciallo-novel-fixture-'));
    const file = path.join(tmp, 'fixture.js');
    fs.writeFileSync(file, `
        class FixtureNovel extends NovelSource {
            key = "fixture_novel"; name = "Novel fixture"; url = ${JSON.stringify(origin)};
            async getJson(route) {
                const response = await fetch(this.url + route);
                return response.json();
            }
            search = { load: async () => this.getJson('/search') };
            novel = {
                loadInfo: async id => this.getJson('/detail/' + id),
                loadChapter: async (id, chapter) => this.getJson('/chapter/' + id + '/' + chapter),
                loadDownload: async (id, format) => {
                    if (id !== 'safe-novel' || format !== 'epub') throw Error('wrong sample');
                    return { url: this.url + '/download', format: 'epub', headers: { 'X-Fixture': 'yes' }, referer: 'https://fixture.example.invalid/' };
                },
            };
            explore = [{ title: '最近更新', type: 'multiPageComicList', load: async page => this.getJson('/feed/' + page) }];
        }
    `);
    try {
        const metadata = await invoke(file, ['--metadata-only'], 'novel');
        assert.equal(metadata.metadataOnly, true);
        assert.equal(metadata.discovery.status, 'passed');
        assert.equal(metadata.discoveryPagination.status, 'passed');
        assert.equal(metadata.read, null);
        assert.equal(metadata.download, null);
        assert.equal(requests.some(p => p.startsWith('/chapter/') || p === '/download'), false);
        requests.length = 0;
        const valid = await invoke(file, ['--sample-id', 'safe-novel'], 'novel');
        assert.equal(valid.read.ok, true);
        assert.equal(valid.read.length, text.length);
        assert.equal(valid.detail.chapters, 2);
        assert.equal(valid.download.mode, 'direct');
        assert.equal(valid.download.status, 200);
        assert.equal(valid.download.bytes, epub.length);
        assert.equal(valid.download.validEpub, true);
        assert.ok(requests.includes('/chapter/safe-novel/one'));
        assert.ok(requests.includes('/download'));
        requests.length = 0;
        epub = fixtureEpub(1);
        const incomplete = await invoke(file, ['--sample-id', 'safe-novel'], 'novel');
        assert.equal(incomplete.read.ok, true);
        assert.equal(incomplete.detail.chapters, 2);
        assert.equal(incomplete.download.status, 200);
        assert.equal(incomplete.download.bytes, epub.length);
        assert.equal(incomplete.download.validEpub, false);
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
        await new Promise(resolve => server.close(resolve));
    }
});
