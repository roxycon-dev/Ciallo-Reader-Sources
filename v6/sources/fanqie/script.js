/*
 * key = "fanqie"
 * version = "3.0.4"
 *
 * Fanqie public novel source (v6 JS runtime).
 * Search / detail / table of contents come from Fanqie's public pages and APIs;
 * chapter bodies are requested through Fanqie's signed Android reader channel
 * and decrypted locally (DH + AES-CBC + optional gzip).
 */

const _FQ = (function () {
  // ===== 编码工具 =====
  // 字节、十六进制与 base64 互转。签名链路全程按字节运算，不经过字符串。

  const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

  function hexToBytes(hex) {
    const out = new Uint8Array(hex.length >> 1);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
    return out;
  }

  function bytesToHex(bytes) {
    let out = '';
    for (const b of bytes) out += (b >> 4).toString(16) + (b & 15).toString(16);
    return out;
  }

  function bytesToHexUpper(bytes) {
    return bytesToHex(bytes).toUpperCase();
  }

  function concatBytes(...arrays) {
    let total = 0;
    for (const a of arrays) total += a.length;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const a of arrays) {
      out.set(a, offset);
      offset += a.length;
    }
    return out;
  }

  function randomBytes(n) {
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      let value = -1;
      if (typeof randomInt === "function") {
        try { value = Number(randomInt(0, 256)); } catch (_) { value = -1; }
      }
      if (!(value >= 0 && value < 256)) value = Math.floor(Math.random() * 256);
      out[i] = value & 255;
    }
    return out;
  }

  function bytesToBase64(bytes) {
    let out = '';
    let i = 0;
    for (; i + 2 < bytes.length; i += 3) {
      const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
      out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + B64[n & 63];
    }
    const rest = bytes.length - i;
    if (rest === 1) {
      const n = bytes[i] << 16;
      out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + '==';
    } else if (rest === 2) {
      const n = (bytes[i] << 16) | (bytes[i + 1] << 8);
      out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + '=';
    }
    return out;
  }

  function base64ToBytes(text) {
    const clean = String(text).replace(/[^A-Za-z0-9+/]/g, '');
    const out = new Uint8Array((clean.length * 3) >> 2);
    let acc = 0;
    let bits = 0;
    let index = 0;
    for (const ch of clean) {
      const value = B64.indexOf(ch);
      if (value < 0) continue;
      acc = (acc << 6) | value;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        out[index++] = (acc >> bits) & 0xff;
      }
    }
    return out.subarray(0, index);
  }

  function utf8Bytes(text) {
    const s = String(text);
    const out = [];
    for (let i = 0; i < s.length; i++) {
      let c = s.charCodeAt(i);
      if (c >= 0xD800 && c <= 0xDBFF && i + 1 < s.length) {
        const c2 = s.charCodeAt(i + 1);
        if (c2 >= 0xDC00 && c2 <= 0xDFFF) { c = 0x10000 + ((c - 0xD800) << 10) + (c2 - 0xDC00); i++; }
      }
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xC0 | (c >> 6), 0x80 | (c & 63));
      else if (c < 0x10000) out.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      else out.push(0xF0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
    return Uint8Array.from(out);
  }
  function utf8Decode(bytes) {
    let out = "";
    let i = 0;
    const b = bytes;
    while (i < b.length) {
      const c = b[i++];
      if (c < 0x80) out += String.fromCharCode(c);
      else if ((c & 0xE0) === 0xC0) {
        if (i >= b.length) break;
        out += String.fromCharCode(((c & 31) << 6) | (b[i++] & 63));
      } else if ((c & 0xF0) === 0xE0) {
        if (i + 1 >= b.length) break;
        const c2 = b[i++], c3 = b[i++];
        out += String.fromCharCode(((c & 15) << 12) | ((c2 & 63) << 6) | (c3 & 63));
      } else if ((c & 0xF8) === 0xF0) {
        if (i + 2 >= b.length) break;
        const c2 = b[i++], c3 = b[i++], c4 = b[i++];
        let cp = (((c & 7) << 18) | ((c2 & 63) << 12) | ((c3 & 63) << 6) | (c4 & 63)) - 0x10000;
        out += String.fromCharCode(0xD800 + (cp >> 10), 0xDC00 + (cp & 0x3FF));
      } else out += "\uFFFD";
    }
    return out;
  }

  // ===== MD5 =====
  // 供 x-ss-stub 使用：对请求体取摘要，作为签名输入之一。

  const MD5_S = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
  ];
  const MD5_K = new Uint32Array(64);
  for (let i = 0; i < 64; i++) MD5_K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0;

  function md5(input) {
    const data = typeof input === 'string' ? utf8Bytes(input) : input;
    const bitLen = data.length * 8;
    const padded = new Uint8Array((((data.length + 8) >> 6) + 1) << 6);
    padded.set(data);
    padded[data.length] = 0x80;
    const view = new DataView(padded.buffer);
    view.setUint32(padded.length - 8, bitLen >>> 0, true);
    view.setUint32(padded.length - 4, Math.floor(bitLen / 0x100000000), true);

    let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
    const m = new Uint32Array(16);

    for (let offset = 0; offset < padded.length; offset += 64) {
      for (let i = 0; i < 16; i++) m[i] = view.getUint32(offset + i * 4, true);
      let a = a0, b = b0, c = c0, d = d0;
      for (let i = 0; i < 64; i++) {
        let f, g;
        if (i < 16) { f = (b & c) | (~b & d); g = i; }
        else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) % 16; }
        else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) % 16; }
        else { f = c ^ (b | ~d); g = (7 * i) % 16; }
        f = (f + a + MD5_K[i] + m[g]) >>> 0;
        a = d; d = c; c = b;
        b = (b + ((f << MD5_S[i]) | (f >>> (32 - MD5_S[i])))) >>> 0;
      }
      a0 = (a0 + a) >>> 0; b0 = (b0 + b) >>> 0; c0 = (c0 + c) >>> 0; d0 = (d0 + d) >>> 0;
    }

    const out = new Uint8Array(16);
    const outView = new DataView(out.buffer);
    outView.setUint32(0, a0, true);
    outView.setUint32(4, b0, true);
    outView.setUint32(8, c0, true);
    outView.setUint32(12, d0, true);
    return out;
  }

  const md5Hex = (bytes) => bytesToHex(md5(bytes));

  const MASK64 = 0xffffffffffffffffn;
  // ===== SM3 =====
  // 国密哈希算法，x-argus 用它计算 query 与 body 的摘要。

  const SM3_IV = [0x7380166f,0x4914b2b9,0x172442d7,0xda8a0600,0xa96f30bc,0x163138aa,0xe38dee4d,0xb0fb0e4e];
  const rotl32 = (v, s) => { s %= 32; return s === 0 ? v >>> 0 : ((v << s) | (v >>> (32 - s))) >>> 0; };
  const sm3P0 = (x) => (x ^ rotl32(x, 9) ^ rotl32(x, 17)) >>> 0;
  const sm3P1 = (x) => (x ^ rotl32(x, 15) ^ rotl32(x, 23)) >>> 0;

  function sm3Compress(v, block, offset) {
    const w = new Uint32Array(68);
    for (let i = 0; i < 16; i++) {
      const p = offset + i * 4;
      w[i] = ((block[p] << 24) | (block[p + 1] << 16) | (block[p + 2] << 8) | block[p + 3]) >>> 0;
    }
    for (let j = 16; j < 68; j++) {
      w[j] = (sm3P1((w[j - 16] ^ w[j - 9] ^ rotl32(w[j - 3], 15)) >>> 0) ^ rotl32(w[j - 13], 7) ^ w[j - 6]) >>> 0;
    }
    const w1 = new Uint32Array(64);
    for (let j = 0; j < 64; j++) w1[j] = (w[j] ^ w[j + 4]) >>> 0;

    let [a, b, c, d, e, f, g, h] = v;
    for (let j = 0; j < 64; j++) {
      const tj = j < 16 ? 0x79cc4519 : 0x7a879d8a;
      const ss1 = rotl32((rotl32(a, 12) + e + rotl32(tj, j)) >>> 0, 7);
      const ss2 = (ss1 ^ rotl32(a, 12)) >>> 0;
      const ff = j < 16 ? (a ^ b ^ c) >>> 0 : ((a & b) | (a & c) | (b & c)) >>> 0;
      const gg = j < 16 ? (e ^ f ^ g) >>> 0 : ((e & f) | (~e & g)) >>> 0;
      const tt1 = (ff + d + ss2 + w1[j]) >>> 0;
      const tt2 = (gg + h + ss1 + w[j]) >>> 0;
      d = c; c = rotl32(b, 9); b = a; a = tt1;
      h = g; g = rotl32(f, 19); f = e; e = sm3P0(tt2);
    }
    return [
      (a ^ v[0]) >>> 0, (b ^ v[1]) >>> 0, (c ^ v[2]) >>> 0, (d ^ v[3]) >>> 0,
      (e ^ v[4]) >>> 0, (f ^ v[5]) >>> 0, (g ^ v[6]) >>> 0, (h ^ v[7]) >>> 0,
    ];
  }

  function sm3Hash(message) {
    const data = typeof message === 'string' ? utf8Bytes(message) : message;
    const origLen = data.length;
    const reserve = (origLen % 64) + 1;
    let rangeEnd = 56;
    if (rangeEnd < reserve) rangeEnd += 64;
    const padded = new Uint8Array(origLen + 1 + (rangeEnd - reserve) + 8);
    padded.set(data);
    padded[origLen] = 0x80;
    const view = new DataView(padded.buffer);
    view.setUint32(padded.length - 8, Math.floor((origLen * 8) / 0x100000000), false);
    view.setUint32(padded.length - 4, (origLen * 8) >>> 0, false);

    let v = SM3_IV.slice();
    for (let i = 0; i < padded.length; i += 64) v = sm3Compress(v, padded, i);

    const out = new Uint8Array(32);
    const outView = new DataView(out.buffer);
    for (let i = 0; i < 8; i++) outView.setUint32(i * 4, v[i], false);
    return out;
  }

  // ===== Simon =====
  // 轻量分组密码，x-argus 用它加密 protobuf bean。

  const SIMON_Z = 0x3dc94c3a046d678bn;
  const rotl64 = (v, n) => { const s = BigInt(n); return ((v << s) | (v >> (64n - s))) & MASK64; };
  const rotr64 = (v, n) => { const s = BigInt(n); return ((v >> s) | (v << (64n - s))) & MASK64; };

  function simonKeyExpansion(key) {
    const out = key.slice();
    for (let i = 4; i < 72; i++) {
      let tmp = rotr64(out[i - 1], 3);
      tmp ^= out[i - 3];
      tmp ^= rotr64(tmp, 1);
      const notVal = ~out[i - 4] & MASK64;
      const bitVal = (SIMON_Z >> BigInt((i - 4) % 62)) & 1n;
      out[i] = (notVal ^ tmp ^ bitVal ^ 3n) & MASK64;
    }
    return out;
  }

  function simonEncrypt(pt0, pt1, keyWords) {
    const key = simonKeyExpansion(keyWords);
    let xi = pt0, xi1 = pt1;
    for (let i = 0; i < 72; i++) {
      const tmp = xi1;
      const f = rotl64(xi1, 1) & rotl64(xi1, 8);
      xi1 = (xi ^ f ^ rotl64(xi1, 2) ^ key[i]) & MASK64;
      xi = tmp;
    }
    return [xi, xi1];
  }

  const readU64LE = (bytes, offset) => {
    let value = 0n;
    for (let i = 0; i < 8; i++) value |= BigInt(bytes[offset + i]) << BigInt(i * 8);
    return value;
  };

  const writeU64LE = (bytes, offset, value) => {
    for (let i = 0; i < 8; i++) bytes[offset + i] = Number((value >> BigInt(i * 8)) & 0xffn);
  };

  // ===== AES =====
  // 用于两处：x-argus 外层加密与正文解密。此处为纯 JS 实现，因为签名链路
  // 要求同步返回，无法使用 WebCrypto 的异步接口。

  const SBOX = new Uint8Array(256);
  const INV_SBOX = new Uint8Array(256);
  (function buildSbox() {
    const rotl8 = (x, s) => ((x << s) | (x >> (8 - s))) & 0xff;
    let p = 1, q = 1;
    do {
      p = (p ^ (p << 1) ^ (p & 0x80 ? 0x1b : 0)) & 0xff;
      q ^= q << 1; q ^= q << 2; q ^= q << 4; q &= 0xff;
      if (q & 0x80) q ^= 0x09;
      const x = q ^ rotl8(q, 1) ^ rotl8(q, 2) ^ rotl8(q, 3) ^ rotl8(q, 4);
      SBOX[p] = (x ^ 0x63) & 0xff;
    } while (p !== 1);
    SBOX[0] = 0x63;
    for (let i = 0; i < 256; i++) INV_SBOX[SBOX[i]] = i;
  })();

  const xtime = (a) => ((a << 1) ^ (a & 0x80 ? 0x1b : 0)) & 0xff;

  function gmul(a, b) {
    let result = 0, x = a, y = b;
    while (y) {
      if (y & 1) result ^= x;
      x = xtime(x);
      y >>= 1;
    }
    return result & 0xff;
  }

  /**
   * AES 密钥扩展，支持 128 位（10 轮）和 256 位（14 轮）。
   * full/mget 接口用 AES-256，其余地方用 AES-128。
   */
  function aesExpandKey(key) {
    const nk = key.length / 4;            // 4 或 8
    const rounds = nk + 6;                // 10 或 14
    const total = (rounds + 1) * 16;
    const roundKeys = new Uint8Array(total);
    roundKeys.set(key);
    let rcon = 1;
    for (let i = key.length; i < total; i += 4) {
      let t0 = roundKeys[i - 4], t1 = roundKeys[i - 3], t2 = roundKeys[i - 2], t3 = roundKeys[i - 1];
      if (i % key.length === 0) {
        const tmp = t0;
        t0 = SBOX[t1] ^ rcon; t1 = SBOX[t2]; t2 = SBOX[t3]; t3 = SBOX[tmp];
        rcon = xtime(rcon);
      } else if (nk > 6 && i % key.length === 16) {
        // AES-256 额外做一次 SubWord
        t0 = SBOX[t0]; t1 = SBOX[t1]; t2 = SBOX[t2]; t3 = SBOX[t3];
      }
      roundKeys[i] = roundKeys[i - key.length] ^ t0;
      roundKeys[i + 1] = roundKeys[i - key.length + 1] ^ t1;
      roundKeys[i + 2] = roundKeys[i - key.length + 2] ^ t2;
      roundKeys[i + 3] = roundKeys[i - key.length + 3] ^ t3;
    }
    return { roundKeys, rounds };
  }

  const aes128ExpandKey = (key) => aesExpandKey(key);

  function aesEncryptBlock(block, roundKeys, rounds) {
    const state = Uint8Array.from(block);
    for (let i = 0; i < 16; i++) state[i] ^= roundKeys[i];
    for (let round = 1; round <= rounds; round++) {
      for (let i = 0; i < 16; i++) state[i] = SBOX[state[i]];
      let t = state[1]; state[1] = state[5]; state[5] = state[9]; state[9] = state[13]; state[13] = t;
      t = state[2]; state[2] = state[10]; state[10] = t;
      t = state[6]; state[6] = state[14]; state[14] = t;
      t = state[3]; state[3] = state[15]; state[15] = state[11]; state[11] = state[7]; state[7] = t;
      if (round !== rounds) {
        for (let c = 0; c < 4; c++) {
          const i = c * 4;
          const a0 = state[i], a1 = state[i + 1], a2 = state[i + 2], a3 = state[i + 3];
          state[i] = gmul(a0, 2) ^ gmul(a1, 3) ^ a2 ^ a3;
          state[i + 1] = a0 ^ gmul(a1, 2) ^ gmul(a2, 3) ^ a3;
          state[i + 2] = a0 ^ a1 ^ gmul(a2, 2) ^ gmul(a3, 3);
          state[i + 3] = gmul(a0, 3) ^ a1 ^ a2 ^ gmul(a3, 2);
        }
      }
      const offset = round * 16;
      for (let i = 0; i < 16; i++) state[i] ^= roundKeys[offset + i];
    }
    return state;
  }

  function aesDecryptBlock(block, roundKeys, rounds) {
    const state = Uint8Array.from(block);
    for (let i = 0; i < 16; i++) state[i] ^= roundKeys[rounds * 16 + i];
    for (let round = rounds - 1; round >= 0; round--) {
      let t = state[13]; state[13] = state[9]; state[9] = state[5]; state[5] = state[1]; state[1] = t;
      t = state[2]; state[2] = state[10]; state[10] = t;
      t = state[6]; state[6] = state[14]; state[14] = t;
      t = state[3]; state[3] = state[7]; state[7] = state[11]; state[11] = state[15]; state[15] = t;
      for (let i = 0; i < 16; i++) state[i] = INV_SBOX[state[i]];
      const offset = round * 16;
      for (let i = 0; i < 16; i++) state[i] ^= roundKeys[offset + i];
      if (round !== 0) {
        for (let c = 0; c < 4; c++) {
          const i = c * 4;
          const a0 = state[i], a1 = state[i + 1], a2 = state[i + 2], a3 = state[i + 3];
          state[i] = gmul(a0, 14) ^ gmul(a1, 11) ^ gmul(a2, 13) ^ gmul(a3, 9);
          state[i + 1] = gmul(a0, 9) ^ gmul(a1, 14) ^ gmul(a2, 11) ^ gmul(a3, 13);
          state[i + 2] = gmul(a0, 13) ^ gmul(a1, 9) ^ gmul(a2, 14) ^ gmul(a3, 11);
          state[i + 3] = gmul(a0, 11) ^ gmul(a1, 13) ^ gmul(a2, 9) ^ gmul(a3, 14);
        }
      }
    }
    return state;
  }

  function aesCbcEncrypt(data, key, iv) {
    const { roundKeys, rounds } = aesExpandKey(key);
    const out = new Uint8Array(data.length);
    let prev = Uint8Array.from(iv);
    for (let offset = 0; offset < data.length; offset += 16) {
      const block = new Uint8Array(16);
      for (let i = 0; i < 16; i++) block[i] = data[offset + i] ^ prev[i];
      const encrypted = aesEncryptBlock(block, roundKeys, rounds);
      out.set(encrypted, offset);
      prev = encrypted;
    }
    return out;
  }

  function aesCbcDecrypt(data, key, iv) {
    const { roundKeys, rounds } = aesExpandKey(key);
    const out = new Uint8Array(data.length);
    let prev = Uint8Array.from(iv);
    for (let offset = 0; offset < data.length; offset += 16) {
      const block = data.subarray(offset, offset + 16);
      const decrypted = aesDecryptBlock(block, roundKeys, rounds);
      for (let i = 0; i < 16; i++) out[offset + i] = decrypted[i] ^ prev[i];
      prev = Uint8Array.from(block);
    }
    return out;
  }

  function pkcs7Pad(data, block = 16) {
    const pad = block - (data.length % block);
    const out = new Uint8Array(data.length + pad);
    out.set(data);
    out.fill(pad, data.length);
    return out;
  }

  function pkcs7Unpad(data, max = 16) {
    if (data.length === 0) return data;
    const pad = data[data.length - 1];
    if (pad > 0 && pad <= max && pad <= data.length) return data.subarray(0, data.length - pad);
    return data;
  }

  function pkcs7UnpadStrict(data, block = 16) {
    const pad = data[data.length - 1];
    if (pad === 0 || pad > block || pad > data.length) throw new Error('pkcs7 填充无效');
    for (let i = data.length - pad; i < data.length; i++) {
      if (data[i] !== pad) throw new Error('pkcs7 填充不一致');
    }
    return data.subarray(0, data.length - pad);
  }

  // ===== Protobuf =====
  // x-argus 的 bean 以 protobuf 编码，此处仅实现写入，不需要解析。

  function writeVarint(value) {
    let v = value & 0xffffffffn;
    const out = [];
    while (v >= 128n) {
      out.push(Number((v & 127n) | 128n));
      v >>= 7n;
    }
    out.push(Number(v & 127n));
    return Uint8Array.from(out);
  }

  class ProtoBuf {
    constructor() { this.fields = []; this.blobs = []; }
    putVarint(index, value) { this.fields.push({ index, type: 0, uint: BigInt(value) }); return this; }
    putBlob(index, data) { this.blobs.push(data); this.fields.push({ index, type: 2, blob: this.blobs.length - 1 }); return this; }
    putUtf8(index, text) { return this.putBlob(index, utf8Bytes(text)); }
    putBytes(index, data) { return this.putBlob(index, data); }
    putProtobuf(index, nested) { return this.putBlob(index, nested.toBuffer()); }
    toBuffer() {
      const chunks = [];
      for (const field of this.fields) {
        const key = (BigInt(field.index) << 3n) | BigInt(field.type & 7);
        chunks.push(writeVarint(key));
        if (field.type === 0) chunks.push(writeVarint(field.uint));
        else if (field.type === 2) {
          const blob = this.blobs[field.blob];
          chunks.push(writeVarint(BigInt(blob.length)));
          chunks.push(blob);
        }
      }
      return concatBytes(...chunks);
    }
  }

  // ===== x-argus =====
  // 主签名：protobuf → PKCS7 → Simon → 分帧 → AES-CBC → base64。

  const ARGUS_SIGN_KEY = 'fc78e0a9657a0c748ce51559903ccf03510e51d3cff232d71343e88a321c5304';
  const ARGUS_AES_KEY = 'd31e3718288a1027baab59f146a09a9c';
  const ARGUS_AES_IV = 'ea180a0336ed352fcd24e4d50018ae54';
  const ARGUS_PREFIX = Uint8Array.from([0xf2, 0x81]);
  const ARGUS_MAGIC8 = Uint8Array.from([0xf2, 0xf7, 0xfc, 0xff, 0xf2, 0xf7, 0xfc, 0xff]);
  const ARGUS_TAIL9 = Uint8Array.from([0xea, 0xfb, 0x2c, 0xfe, 0x85, 0x68, 0x51, 0x91, 0x54]);

  const sm3Prefix6 = (msg) => sm3Hash(msg).subarray(0, 6);
  const argusBodyHash = (stubHex) => !stubHex ? sm3Prefix6(new Uint8Array(16)) : sm3Prefix6(hexToBytes(stubHex));
  const argusQueryHash = (query) => !query ? sm3Prefix6(new Uint8Array(16)) : sm3Prefix6(utf8Bytes(query));

  const simonKeyList = () => {
    const key = hexToBytes(ARGUS_SIGN_KEY);
    return [0, 1, 2, 3].map((i) => readU64LE(key, i * 8));
  };

  function simonEncryptPadded(protobuf) {
    const key = simonKeyList();
    const out = new Uint8Array(protobuf.length);
    for (let i = 0; i < protobuf.length / 16; i++) {
      const offset = i * 16;
      const [c0, c1] = simonEncrypt(readU64LE(protobuf, offset), readU64LE(protobuf, offset + 8), key);
      writeU64LE(out, offset, c0);
      writeU64LE(out, offset + 8, c1);
    }
    return out;
  }

  function argusEncrypt551(bean) {
    const protobuf = pkcs7Pad(bean.toBuffer(), 16);
    const encPb = simonEncryptPadded(protobuf);

    const un = concatBytes(ARGUS_MAGIC8, encPb, ARGUS_TAIL9);
    const buf = new Uint8Array(un.length);
    buf.set(ARGUS_MAGIC8.subarray(0, 8));
    for (let i = 8; i < un.length; i++) buf[i] = un[i] ^ ARGUS_MAGIC8[i % 8];
    buf.reverse();

    const aligned = pkcs7Pad(concatBytes(buf, Uint8Array.from([0x61, 0x6f])), 16);
    const encrypted = aesCbcEncrypt(aligned, hexToBytes(ARGUS_AES_KEY), hexToBytes(ARGUS_AES_IV));
    return bytesToBase64(concatBytes(ARGUS_PREFIX, encrypted));
  }

  function queryParam(queryString, name) {
    if (!queryString) return '';
    for (const part of queryString.split('&')) {
      const eq = part.indexOf('=');
      if (eq < 0) continue;
      const key = decodeURIComponent(part.slice(0, eq).replace(/\+/g, ' '));
      if (key !== name) continue;
      return decodeURIComponent(part.slice(eq + 1).replace(/\+/g, ' '));
    }
    return '';
  }

  function argusGetSign(params) {
    const aid = params.aid || 1967;
    const licenseId = params.licenseId || 1611921764;
    const randField = params.randField === undefined || params.randField === 0
      ? new DataView(randomBytes(4).buffer).getInt32(0, true)
      : params.randField;

    const bean = new ProtoBuf();
    bean.putVarint(1, 1077940818);
    bean.putVarint(2, 2);
    bean.putVarint(3, randField);
    bean.putUtf8(4, String(aid));
    bean.putUtf8(5, params.deviceId || '');
    bean.putUtf8(6, String(licenseId));
    bean.putUtf8(7, queryParam(params.queryString, 'version_name'));
    bean.putUtf8(8, 'v04.04.05-ov-android');
    bean.putVarint(9, 134744640);
    bean.putBytes(10, new Uint8Array(8));
    bean.putVarint(11, 0);
    bean.putVarint(12, params.timestamp * 2);
    bean.putBytes(13, argusBodyHash(params.stubHex || ''));
    bean.putBytes(14, argusQueryHash(params.queryString || ''));

    const sub15 = new ProtoBuf();
    sub15.putVarint(1, 1);
    sub15.putVarint(2, 1);
    sub15.putVarint(3, 1);
    sub15.putVarint(7, 0xc792eccc);
    bean.putProtobuf(15, sub15);

    bean.putUtf8(16, params.installId || '');
    bean.putUtf8(20, 'none');
    bean.putVarint(21, 738);

    const sub23 = new ProtoBuf();
    sub23.putUtf8(1, 'NX551J');
    sub23.putVarint(2, 8196);
    sub23.putVarint(4, 0x80e0d800);
    bean.putProtobuf(23, sub23);

    bean.putVarint(25, 2);
    return argusEncrypt551(bean);
  }

  // ===== x-ladon =====
  // 独立签名头，基于 34 轮 ARX 分组密码。

  function ladonExpandHashTable(md5HexValue) {
    const ht = new Uint8Array(288);
    const bytes = utf8Bytes(md5HexValue);
    ht.set(bytes.subarray(0, Math.min(32, bytes.length)));

    const load = (offset) => {
      let v = 0n;
      for (let j = 0; j < 8; j++) v |= BigInt(ht[offset + j]) << BigInt(j * 8);
      return v;
    };

    const temp = [load(0), load(8), load(16), load(24)];
    let bufB0 = temp[0], bufB8 = temp[1];
    temp.splice(0, 2);

    for (let i = 0; i < 34; i++) {
      const x9 = bufB0;
      let x8 = bufB8;
      x8 = rotr64(x8, 8);
      x8 = (x8 + x9) & MASK64;
      x8 ^= BigInt(i);
      temp.push(x8);
      x8 ^= rotl64(x9, 3);
      for (let j = 0; j < 8; j++) ht[(i + 1) * 8 + j] = Number((x8 >> BigInt(j * 8)) & 0xffn);
      bufB0 = x8;
      bufB8 = temp[0];
      temp.shift();
    }
    return ht;
  }

  function ladonEncryptBlock(ht, block) {
    let data0 = readU64LE(block, 0), data1 = readU64LE(block, 8);
    for (let i = 0; i < 34; i++) {
      let hash = 0n;
      for (let j = 0; j < 8; j++) hash |= BigInt(ht[i * 8 + j]) << BigInt(j * 8);
      data1 = hash ^ ((data0 + rotr64(data1, 8)) & MASK64);
      data0 = data1 ^ rotl64(data0, 3);
    }
    const out = new Uint8Array(16);
    writeU64LE(out, 0, data0);
    writeU64LE(out, 8, data1);
    return out;
  }

  function ladonEncryptRaw(md5HexValue, data) {
    const ht = ladonExpandHashTable(md5HexValue);
    const newSize = data.length + (16 - (data.length % 16));
    const input = new Uint8Array(newSize);
    input.set(data);
    input.fill(newSize - data.length, data.length);
    const out = new Uint8Array(newSize);
    for (let i = 0; i < newSize / 16; i++) {
      out.set(ladonEncryptBlock(ht, input.subarray(i * 16, i * 16 + 16)), i * 16);
    }
    return out;
  }

  function ladonEncrypt(khronos, lcId, aid, randomBytes4) {
    const data = utf8Bytes(`${khronos}-${lcId}-${aid}`);
    const keygen = concatBytes(randomBytes4, utf8Bytes(String(aid)));
    const encrypted = ladonEncryptRaw(md5Hex(keygen), data);
    return bytesToBase64(concatBytes(randomBytes4, encrypted));
  }

  // ===== DH 正文密钥交换 =====
  const DH_P = BigInt("2410312426921032588552076022197566074856950548502459942654116941958108831682612228890093858261341614673227141477904012196503648957050582631942730706805009223062734745341073406696246014589361659774041027169249453200378729434170325843778659198143763193776859869524088940195577346119843545301547043747207749969763750084308926339295559968882457872412993810129130294592999947926365264059284647209730384947211681434464714438488520940127459844288859336526896320919633919");
  const DH_Q = (DH_P - 1n) / 2n;
  const DH_REQ_KEY = hexToBytes("ac25c67ddd8f38c1b37a2348828e222e");
  const LC_ID = 1611921764;
  const AID_NEWS = 13;

  function bytesToBig(bytes) {
    let n = 0n;
    for (let i = 0; i < bytes.length; i++) n = (n << 8n) | BigInt(bytes[i] & 255);
    return n;
  }
  function bigToBytes(value) {
    if (value === 0n) return new Uint8Array(0);
    let hex = value.toString(16);
    if (hex.length % 2) hex = "0" + hex;
    return hexToBytes(hex);
  }
  function javaBigIntBytes(value) {
    const raw = bigToBytes(value);
    if (raw.length && (raw[0] & 0x80)) {
      const out = new Uint8Array(raw.length + 1);
      out.set(raw, 1);
      return out;
    }
    return raw;
  }
  function modPow(base, exponent, modulus) {
    let result = 1n;
    let b = base % modulus;
    let e = exponent;
    while (e > 0n) {
      if (e & 1n) result = (result * b) % modulus;
      b = (b * b) % modulus;
      e >>= 1n;
    }
    return result;
  }
  function dhGenerateY() {
    const privateKey = randomBytes(32);
    const a = bytesToBig(privateKey);
    const pub = modPow(2n, a, DH_P);
    const iv = randomBytes(16);
    const ct = aesCbcEncrypt(pkcs7Pad(javaBigIntBytes(pub), 16), DH_REQ_KEY, iv);
    return { header: bytesToBase64(concatBytes(iv, ct)), privateKey };
  }
  function decryptDh(serverYBase64, contentBase64, privateKey) {
    const serverY = base64ToBytes(serverYBase64);
    if (!serverY.length) throw new Error("番茄正文缺少 DH 公钥");
    const b = bytesToBig(serverY);
    if (b < 2n || b > DH_P - 2n || modPow(b, DH_Q, DH_P) !== 1n) throw new Error("番茄正文 DH 公钥无效");
    const shared = modPow(b, bytesToBig(privateKey), DH_P);
    if (shared === 0n) throw new Error("番茄正文 DH 共享密钥为空");
    const sharedBytes = bigToBytes(shared);
    if (sharedBytes.length < 32) throw new Error("番茄正文 DH 共享密钥过短");
    const key = sharedBytes.slice(0, 32);
    const raw = base64ToBytes(contentBase64);
    if (raw.length < 32) throw new Error("番茄正文密文过短");
    const iv = raw.subarray(0, 16);
    const ct = raw.subarray(16);
    if (ct.length % 16 !== 0) throw new Error("番茄正文密文未按块对齐");
    let plain = pkcs7UnpadStrict(aesCbcDecrypt(ct, key, iv), 16);
    if (plain.length >= 2 && plain[0] === 0x1f && plain[1] === 0x8b) plain = gunzip(plain);
    return utf8Decode(plain);
  }

  // ===== gzip / DEFLATE =====
  const LEN_BASE = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
  const LEN_EXTRA = [0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
  const DIST_BASE = [1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577];
  const DIST_EXTRA = [0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];
  const CL_ORDER = [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15];

  function inflateRaw(data, start) {
    let bitbuf = 0, bitcnt = 0, p = start;
    function bits(n) {
      while (bitcnt < n) {
        if (p >= data.length) throw new Error("gzip 数据截断");
        bitbuf |= (data[p++] & 255) << bitcnt;
        bitcnt += 8;
      }
      const v = bitbuf & ((1 << n) - 1);
      bitbuf >>>= n;
      bitcnt -= n;
      return v;
    }
    function buildHuffman(lengths) {
      const count = new Array(16).fill(0);
      for (let i = 0; i < lengths.length; i++) count[lengths[i]]++;
      count[0] = 0;
      let left = 1;
      for (let len = 1; len <= 15; len++) {
        left <<= 1;
        left -= count[len];
        if (left < 0) throw new Error("gzip 编码表无效");
      }
      const offs = new Array(16).fill(0);
      for (let len = 1; len < 15; len++) offs[len + 1] = offs[len] + count[len];
      const symbols = new Array(lengths.length).fill(0);
      for (let i = 0; i < lengths.length; i++) if (lengths[i]) symbols[offs[lengths[i]]++] = i;
      return { count, symbols };
    }
    function decodeSym(h) {
      let code = 0, first = 0, index = 0;
      for (let len = 1; len <= 15; len++) {
        code |= bits(1);
        const count = h.count[len];
        if (code - first < count) return h.symbols[index + (code - first)];
        index += count;
        first = (first + count) << 1;
        code <<= 1;
      }
      throw new Error("gzip 编码无效");
    }
    const out = [];
    let finalBlock = 0;
    while (!finalBlock) {
      finalBlock = bits(1);
      const type = bits(2);
      if (type === 0) {
        bitbuf = 0; bitcnt = 0;
        const len = data[p] | (data[p + 1] << 8); p += 2;
        const nlen = data[p] | (data[p + 1] << 8); p += 2;
        if ((len ^ 0xffff) !== nlen) throw new Error("gzip 存储块长度无效");
        for (let i = 0; i < len; i++) out.push(data[p++]);
        continue;
      }
      let litH, distH;
      if (type === 1) {
        const ll = new Array(288);
        for (let i = 0; i < 144; i++) ll[i] = 8;
        for (let i = 144; i < 256; i++) ll[i] = 9;
        for (let i = 256; i < 280; i++) ll[i] = 7;
        for (let i = 280; i < 288; i++) ll[i] = 8;
        litH = buildHuffman(ll);
        distH = buildHuffman(new Array(32).fill(5));
      } else if (type === 2) {
        const hlit = bits(5) + 257;
        const hdist = bits(5) + 1;
        const hclen = bits(4) + 4;
        const cl = new Array(19).fill(0);
        for (let i = 0; i < hclen; i++) cl[CL_ORDER[i]] = bits(3);
        const clH = buildHuffman(cl);
        const lengths = [];
        while (lengths.length < hlit + hdist) {
          const sym = decodeSym(clH);
          if (sym < 16) lengths.push(sym);
          else if (sym === 16) {
            if (!lengths.length) throw new Error("gzip 重复码无效");
            const prev = lengths[lengths.length - 1];
            let n = bits(2) + 3;
            while (n--) lengths.push(prev);
          } else if (sym === 17) {
            let n = bits(3) + 3;
            while (n--) lengths.push(0);
          } else if (sym === 18) {
            let n = bits(7) + 11;
            while (n--) lengths.push(0);
          } else throw new Error("gzip 码长无效");
        }
        if (lengths.length > hlit + hdist) throw new Error("gzip 码长溢出");
        litH = buildHuffman(lengths.slice(0, hlit));
        distH = buildHuffman(lengths.slice(hlit));
      } else throw new Error("gzip 块类型无效");
      for (;;) {
        const sym = decodeSym(litH);
        if (sym < 256) out.push(sym);
        else if (sym === 256) break;
        else {
          const li = sym - 257;
          if (li < 0 || li >= 29) throw new Error("gzip 长度码无效");
          const len = LEN_BASE[li] + bits(LEN_EXTRA[li]);
          const di = decodeSym(distH);
          if (di < 0 || di >= 30) throw new Error("gzip 距离码无效");
          const dist = DIST_BASE[di] + bits(DIST_EXTRA[di]);
          if (dist > out.length) throw new Error("gzip 距离超出输出范围");
          for (let i = 0; i < len; i++) out.push(out[out.length - dist]);
        }
      }
    }
    return Uint8Array.from(out);
  }
  function gunzip(data) {
    if (data.length < 18 || data[0] !== 0x1f || data[1] !== 0x8b || data[2] !== 8) throw new Error("gzip 数据无效");
    const flags = data[3];
    let p = 10;
    if (flags & 4) {
      const xlen = data[p] | (data[p + 1] << 8);
      p += 2 + xlen;
    }
    if (flags & 8) { while (p < data.length && data[p] !== 0) p++; p++; }
    if (flags & 16) { while (p < data.length && data[p] !== 0) p++; p++; }
    if (flags & 2) p += 2;
    if (p >= data.length) throw new Error("gzip 头部无效");
    return inflateRaw(data, p);
  }

  function decodeEntities(text) {
    const named = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", ldquo: "“", rdquo: "”", lsquo: "‘", rsquo: "’", hellip: "…", mdash: "—", ndash: "–" };
    return String(text).replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, function (all, body) {
      if (body.charAt(0) === "#") {
        const code = body.charAt(1).toLowerCase() === "x" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
        if (isFinite(code) && code > 0 && code <= 0x10ffff) {
          try { return String.fromCodePoint(code); } catch (_) { return all; }
        }
        return all;
      }
      const value = named[body.toLowerCase()];
      return value === undefined ? all : value;
    });
  }

  return {
    argusGetSign, ladonEncrypt, dhGenerateY, decryptDh, gunzip, inflateRaw, decodeEntities,
    bytesToHex, md5Hex, sm3Hash, base64ToBytes, bytesToBase64, utf8Bytes, utf8Decode,
    aesCbcEncrypt, aesCbcDecrypt, pkcs7Pad, pkcs7UnpadStrict, randomBytes, AID_NEWS, LC_ID
  };
})();

class FanqieSource extends NovelSource {
    name = "番茄小说（公开聚合）"
    key = "fanqie"
    version = "3.0.4"
    url = "https://fanqienovel.com"
    apiUrl = "https://novel.snssdk.com"

    _pageHeaders = {
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "zh-CN,zh;q=0.9",
        "User-Agent": "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"
    }
    _searchHeaders = {
        "Accept": "application/json",
        "User-Agent": "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"
    }
    _contentHeaders = {
        "Accept": "application/json",
        "User-Agent": "com.ss.android.article.news/13400 (Linux; U; Android 10; zh_CN; tb8788p1_64_bsp; Build/QQ3A.200805.001; Cronet/TTNetVersion:fc4cebd3 2024-12-10 QuicVersion:d9628e3d 2024-10-11)"
    }
    _commentHeaders = {
        "Accept": "application/json",
        "User-Agent": "com.dragon.read/72432 (Linux; U; Android 13; zh_CN; Pixel 6; Build/TQ3A.230901.001; Cronet/TTNetVersion:b4d74d15 2023-04-20 QuicVersion:0144d358 2023-03-24)"
    }
    _commentBaseUrl = "https://api5-normal-sinfonlineb.fqnovel.com/reading/ugc/idea/"
    _reviewBaseUrl = "https://reading.snssdk.com/reading/ugc/novel_comment/"
    _chapterCommentParaIndex = 10000
    _contentUrl = "https://novel.snssdk.com/api/novel/book/reader/content/v1"
    _notice = "搜索、目录与正文来自番茄公开接口。接口可能调整或限制部分内容，更新与覆盖以实际返回为准。"

    _text(value) {
        return value === null || value === undefined ? "" : String(value).trim();
    }

    _bookId(raw) {
        const text = this._text(raw);
        const match = /^(?:https?:\/\/(?:www\.)?fanqienovel\.com\/(?:page|reader)\/)?([0-9]{18,20})\/?(?:\?.*)?$/.exec(text);
        const id = match ? match[1] : text;
        if (!/^[0-9]{18,20}$/.test(id)) throw new Error("番茄小说标识无效");
        return id;
    }

    _header(headers, name) {
        if (!headers || typeof headers !== "object") return "";
        const lower = String(name).toLowerCase();
        const keys = Object.keys(headers);
        for (let i = 0; i < keys.length; i++) {
            if (String(keys[i]).toLowerCase() === lower) {
                const value = headers[keys[i]];
                return value === null || value === undefined ? "" : String(value);
            }
        }
        return "";
    }

    _pageState(html) {
        const marker = "window.__INITIAL_STATE__=";
        const index = html.indexOf(marker);
        if (index < 0) return null;
        const start = html.indexOf("{", index + marker.length);
        if (start < 0) return null;
        let depth = 0, inString = false, escaped = false, quote = "";
        for (let i = start; i < html.length; i++) {
            const ch = html.charAt(i);
            if (inString) {
                if (escaped) escaped = false;
                else if (ch === "\\") escaped = true;
                else if (ch === quote) inString = false;
                continue;
            }
            if (ch === '"' || ch === "'") { inString = true; quote = ch; }
            else if (ch === "{") depth++;
            else if (ch === "}") {
                depth--;
                if (depth === 0) {
                    try { return JSON.parse(html.slice(start, i + 1)); } catch (_) { return null; }
                }
            }
        }
        return null;
    }

    async _getText(url, headers, label) {
        const res = await Network.get(url, headers);
        if (!res || res.status !== 200) throw new Error(label + "返回 HTTP " + (res ? res.status : "?"));
        const body = res.body === null || res.body === undefined ? "" : String(res.body);
        if (!body.trim()) throw new Error(label + "暂时返回空响应");
        return body;
    }

    async _getJson(url, headers, label) {
        const body = await this._getText(url, headers, label);
        try { return JSON.parse(body); } catch (_) { throw new Error(label + "返回数据格式异常"); }
    }

    _searchBook(row) {
        const bookId = this._text(row && row.book_id);
        if (!/^[0-9]{18,20}$/.test(bookId)) return null;
        const title = this._text(row && (row.title || row.book_name)).replace(/<[^>]+>/g, "").trim();
        if (!title || title.indexOf("***") >= 0) return null;
        const creation = row && row.creation_status !== undefined ? String(row.creation_status) : "";
        const status = creation === "0" ? "已完结" : creation === "1" ? "连载中" : "";
        const category = this._text(row && row.category);
        return {
            id: bookId,
            title: title,
            author: this._text(row && row.author),
            cover: this._text(row && row.thumb_url),
            description: this._text(row && row.abstract),
            status: status || undefined,
            category: category || undefined,
            format: "epub",
            language: "中文",
            translation: "中文网文",
            notice: this._notice
        };
    }

    search = {
        load: async (keyword, options, page) => {
            const query = this._text(keyword);
            if (!query) return { comics: [], maxPage: 1 };
            const direct = /^(?:https?:\/\/(?:www\.)?fanqienovel\.com\/page\/)?([0-9]{18,20})\/?(?:\?.*)?$/.exec(query);
            if (direct) {
                try {
                    const book = await this._loadInfo(direct[1]);
                    return { comics: [book], maxPage: 1 };
                } catch (_) {
                    return { comics: [], maxPage: 1 };
                }
            }
            const pageNo = Math.max(1, Math.floor(Number(page) || 1));
            const offset = (pageNo - 1) * 10;
            const url = "https://novel.snssdk.com/api/novel/channel/homepage/search/search/v1/" +
                "?device_platform=android&parent_enterfrom=novel_channel_search.tab.&offset=" + offset +
                "&aid=1967&q=" + encodeURIComponent(query);
            const payload = await this._getJson(url, this._searchHeaders, "番茄搜索接口");
            const code = payload && payload.code !== undefined ? Number(payload.code) : -1;
            if (code !== 0 && code !== 200) throw new Error("番茄搜索接口暂时不可用");
            const data = (payload && payload.data) || {};
            const rows = Array.isArray(data.ret_data) ? data.ret_data : [];
            const comics = [];
            for (let i = 0; i < rows.length; i++) {
                const row = rows[i];
                if (!row || String(row.genre) !== "0") continue;
                const book = this._searchBook(row);
                if (book) comics.push(book);
            }
            return { comics: comics, maxPage: data.has_more ? pageNo + 1 : pageNo };
        }
    }

    _bookFromPage(state, bookId) {
        const page = state && typeof state === "object" ? state.page : null;
        if (!page || typeof page !== "object") return null;
        const title = this._text(page.bookName);
        if (!title || title.indexOf("***") >= 0) return null;
        let category = "";
        try {
            const raw = page.categoryV2;
            const arr = typeof raw === "string" ? JSON.parse(raw) : raw;
            if (Array.isArray(arr) && arr.length && arr[0] && this._text(arr[0].Name)) category = this._text(arr[0].Name);
        } catch (_) { category = ""; }
        if (!category) category = this._text(page.category);
        const creation = page.creationStatus !== undefined ? String(page.creationStatus) : "";
        const status = creation === "0" ? "已完结" : creation === "1" ? "连载中" : "";
        return {
            id: bookId,
            title: title,
            author: this._text(page.author || page.authorName),
            cover: this._text(page.thumbUrl || page.thumbUri),
            description: this._text(page.abstract || page.description),
            status: status || undefined,
            category: category || undefined,
            latestChapter: this._text(page.lastChapterTitle) || undefined,
            format: "epub",
            language: "中文",
            translation: "中文网文",
            notice: this._notice,
            url: "https://fanqienovel.com/page/" + bookId
        };
    }

    async _loadChapters(bookId) {
        const payload = await this._getJson(
            "https://fanqienovel.com/api/reader/directory/detail?bookId=" + encodeURIComponent(bookId),
            this._searchHeaders, "番茄目录接口"
        );
        const data = payload && payload.data;
        if (!data || !Array.isArray(data.allItemIds) || !Array.isArray(data.chapterListWithVolume)) {
            throw new Error("番茄目录为空、重复或不完整");
        }
        const expected = data.allItemIds.map(item => String(item));
        const rows = [];
        for (let v = 0; v < data.chapterListWithVolume.length; v++) {
            const vol = data.chapterListWithVolume[v];
            if (!Array.isArray(vol)) continue;
            for (let i = 0; i < vol.length; i++) if (vol[i] && typeof vol[i] === "object") rows.push(vol[i]);
        }
        if (expected.length < 1 || expected.length > 30000 || rows.length !== expected.length) {
            throw new Error("番茄目录为空、重复或不完整");
        }
        const chapters = [];
        const seen = {};
        for (let i = 0; i < rows.length; i++) {
            const item = rows[i];
            const itemId = this._text(item.itemId);
            if (!/^[0-9]{18,20}$/.test(itemId) || itemId !== expected[i] || seen[itemId]) {
                throw new Error("番茄目录为空、重复或不完整");
            }
            seen[itemId] = true;
            const needPay = item.needPay;
            if (needPay === undefined || needPay === null || Number(needPay) !== 0 ||
                item.isPaidPublication === true || item.isPaidStory === true) {
                throw new Error("此书含付费章节，不能免登录完整下载");
            }
            const title = this._text(item.title);
            if (!title) throw new Error("番茄章节标题缺失");
            chapters.push({
                id: itemId,
                title: title,
                group: this._text(item.volume_name),
                order: i
            });
        }
        return chapters;
    }

    async _loadInfo(rawId) {
        const bookId = this._bookId(rawId);
        const pageHtml = await this._getText("https://fanqienovel.com/page/" + bookId, this._pageHeaders, "番茄详情页");
        const state = this._pageState(pageHtml);
        let book = this._bookFromPage(state, bookId);
        const chapters = await this._loadChapters(bookId);
        if (!book) throw new Error("番茄未返回可用书名，作品可能已下架");
        book.chapters = chapters;
        book.chapterCount = chapters.length;
        if (!book.latestChapter && chapters.length) book.latestChapter = chapters[chapters.length - 1].title;
        return book;
    }

    comic = {
        loadInfo: async (id) => {
            return await this._loadInfo(id);
        }
    }

    _parseContent(html) {
        let body = this._text(html);
        if (!body) throw new Error("番茄章节为空、缺失或未完整公开，未保存不完整正文");
        body = body.replace(/<header\b[^>]*>[\s\S]*?<\/header>/gi, "").replace(/<footer\b[^>]*>[\s\S]*?<\/footer>/gi, "");
        const article = /<article\b[^>]*>([\s\S]*?)<\/article>/i.exec(body);
        if (article) body = article[1];
        body = body.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
            .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
            .replace(/<br\s*\/?>/gi, "\n")
            .replace(/<\/(?:p|div|section|article|li|blockquote|h[1-6])>/gi, "\n")
            .replace(/<(?:p|div|section|article|li|blockquote|h[1-6])\b[^>]*>/gi, "\n")
            .replace(/<img\b[^>]*>/gi, "")
            .replace(/<[^>]+>/g, "");
        body = _FQ.decodeEntities(body);
        const lines = [];
        const rawLines = body.split(/\r?\n/);
        for (let i = 0; i < rawLines.length; i++) {
            const line = rawLines[i].replace(/[\t\u00a0\u200b\ufeff\u3000 ]+/g, " ").trim();
            if (line) lines.push(line);
        }
        const text = lines.join("\n\n");
        if (!text) throw new Error("番茄章节为空、缺失或未完整公开，未保存不完整正文");
        if (/[\uE000-\uF8FF\uFFFD]/.test(text)) throw new Error("番茄章节存在无法识别的字形，请稍后重试");
        const blocked = ["获取内容失败", "请登录后阅读", "登录后阅读", "本章未完", "购买本章", "订阅本章", "章节不存在", "内容不存在"];
        for (let i = 0; i < blocked.length; i++) {
            if (text.indexOf(blocked[i]) >= 0) throw new Error("番茄章节为空、缺失或未完整公开，未保存不完整正文");
        }
        const blocks = [];
        for (let i = 0; i < lines.length; i++) blocks.push({ text: lines[i] });
        return { text: text, blocks: blocks };
    }

    async _fetchChapterOnce(itemId) {
        const query = "aid=" + _FQ.AID_NEWS + "&app_name=novelapp&channel=0&device_platform=android" +
            "&device_type=25053RT47C&item_id=" + encodeURIComponent(itemId) + "&os_version=10&support_image=1&version_code=66.9";
        const generated = _FQ.dhGenerateY();
        const ts = Math.floor(Date.now() / 1000);
        const headers = {
            "Accept": this._contentHeaders["Accept"],
            "User-Agent": this._contentHeaders["User-Agent"],
            "y": generated.header,
            "x-ss-req-ticket": String(ts * 1000),
            "x-khronos": String(ts),
            "x-ladon": _FQ.ladonEncrypt(ts, _FQ.LC_ID, _FQ.AID_NEWS, _FQ.randomBytes(4)),
            "x-argus": _FQ.argusGetSign({
                queryString: query,
                stubHex: "",
                timestamp: ts,
                aid: _FQ.AID_NEWS,
                licenseId: _FQ.LC_ID,
                deviceId: "",
                installId: ""
            })
        };
        const res = await Network.get(this._contentUrl + "?" + query, headers);
        if (!res || res.status !== 200) throw new Error("番茄正文接口返回 HTTP " + (res ? res.status : "?"));
        const body = res.body === null || res.body === undefined ? "" : String(res.body);
        if (!body.trim()) throw new Error("番茄正文接口暂时返回空响应");
        let payload;
        try { payload = JSON.parse(body); } catch (_) { throw new Error("番茄正文接口返回数据格式异常"); }
        const code = payload && payload.code !== undefined ? Number(payload.code) : -1;
        if (code !== 0 && code !== 200) throw new Error("番茄正文接口暂时不可用（code=" + code + "）");
        const data = (payload && payload.data) || {};
        const headerContent = this._header(res.headers, "c");
        const encrypted = headerContent && headerContent !== "1" ? headerContent : this._text(data.content);
        const serverY = this._header(res.headers, "y");
        if (!serverY || !encrypted) throw new Error("番茄正文接口暂时无法提供此内容，请稍后重试或换源");
        let html;
        try {
            html = _FQ.decryptDh(serverY, encrypted, generated.privateKey);
        } catch (e) {
            throw new Error("番茄正文解密失败：" + (e && e.message ? e.message : String(e)));
        }
        return this._parseContent(html);
    }

    _ugcCommentUrl(endpoint, bookId, itemId, extra) {
        let url = (itemId == null ? this._reviewBaseUrl : this._commentBaseUrl) + endpoint +
            "?aid=1967&app_name=novelapp&device_platform=android&version_code=72432&version_name=7.2.4.32" +
            "&book_id=" + encodeURIComponent(bookId);
        if (itemId != null) url += "&item_id=" + encodeURIComponent(itemId) + "&item_version=0";
        if (extra && typeof extra === "object") {
            const keys = Object.keys(extra);
            for (let i = 0; i < keys.length; i++) {
                const k = keys[i];
                url += "&" + encodeURIComponent(k) + "=" + encodeURIComponent(String(extra[k]));
            }
        }
        return url;
    }

    _commentData(res) {
        if (!res || res.status !== 200) throw new Error("番茄小说评论 HTTP " + (res ? res.status : "?"));
        const body = this._text(res.body);
        if (!body || body.startsWith("<")) throw new Error("源站返回空响应或需要站点验证，番茄评论暂不可用");
        let root;
        try { root = JSON.parse(body); } catch (_) { throw new Error("源站返回的番茄评论格式异常"); }
        const code = Number(root?.code ?? root?.status_code ?? 0);
        if (code === 429) throw new Error("番茄小说评论 HTTP 429");
        if (code !== 0 && code !== 200) throw new Error("源站返回评论访问受限，番茄小说评论暂不可用");
        return root?.data || root;
    }

    _commentChapterId(chapterId) {
        const text = this._text(chapterId);
        const match = /^(?:https?:\/\/(?:www\.)?fanqienovel\.com\/reader\/)?([0-9]{18,20})\/?(?:\?.*)?$/.exec(text);
        const id = match ? match[1] : text;
        if (!/^[0-9]{18,20}$/.test(id)) throw new Error("番茄章节标识无效");
        return id;
    }

    _formatTimestamp(raw) {
        const n = Number(raw);
        if (!Number.isFinite(n) || n <= 0) return null;
        const ms = n < 10000000000 ? n * 1000 : n;
        const d = new Date(ms);
        if (Number.isNaN(d.getTime())) return null;
        const pad = v => (v < 10 ? "0" : "") + v;
        return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) +
            " " + pad(d.getHours()) + ":" + pad(d.getMinutes());
    }

    async _loadCommentList(bookId, chapterId, paraIndex, cursor) {
        const book = this._bookId(bookId);
        const item = chapterId === null ? null : this._commentChapterId(chapterId);
        let offset = 0;
        if (cursor !== null && cursor !== undefined && String(cursor).trim() !== "") {
            const parsed = Number(cursor);
            if (!Number.isSafeInteger(parsed) || parsed < 0) throw new Error("番茄评论分页游标无效");
            offset = parsed;
        }
        const url = this._ugcCommentUrl(item == null ? "book/v/" : "comment_list/v/", book, item, {
            ...(paraIndex == null ? {} : { para_index: paraIndex }),
            count: 20,
            offset: offset,
            sort: 0
        });
        const data = this._commentData(await Network.get(url, this._commentHeaders));
        const rawRows = data?.comment !== undefined ? data.comment
            : data?.comments !== undefined ? data.comments : data?.data_list;
        const rows = rawRows === null ? [] : rawRows;
        if (!Array.isArray(rows)) throw new Error("源站未返回番茄评论列表");
        const defaultQuote = this._text(data?.para_src_content) || undefined;
        const items = rows.flatMap(row => {
            const comment = row?.comment || row;
            const common = comment?.common || comment;
            const user = common?.user_info;
            const author = user?.base_info || user;
            const stats = comment?.stat || comment;
            const id = comment?.comment_id ?? comment?.id;
            const content = common?.content?.text || common?.text || (typeof common?.content === "string" ? common.content : "");
            if (!(typeof id === "string" || Number.isSafeInteger(id)) || !content) return [];
            const replyCount = Number(stats?.reply_count ?? 0) || 0;
            const hasReplies = comment?.has_reply === true || Number(comment?.has_reply) === 1 || replyCount > 0;
            const createdAtText = this._formatTimestamp(common?.create_timestamp) || common?.create_time || undefined;
            const quoteText = comment?.expand?.para_src_content || defaultQuote;
            const isAuthor = user?.is_author === true || user?.user_tag?.is_author === true;
            return [{
                id: String(id),
                author: author?.user_name || common.user_name || "",
                avatarUrl: author?.user_avatar,
                content,
                quoteText,
                likes: Number(stats?.digg_count ?? 0) || 0,
                replyCount,
                hasReplies,
                createdAtText,
                ratingOutOfTen: Number.isInteger(Number(comment.score)) && comment.score >= 1 && comment.score <= 10
                    ? Number(comment.score) : undefined,
                isHot: comment.is_hot === true || Number(comment.is_hot) === 1,
                isAuthor
            }];
        });
        if (rows.length && !items.length) throw new Error("源站返回的番茄评论条目格式异常");
        const page = data?.common_list_info || data;
        const hasMoreFlag = data?.has_more === true || Number(data?.has_more) === 1 ||
            page?.has_more === true || Number(page?.has_more) === 1;
        const rawNextOffset = data?.next_offset;
        const nextOffsetNum = rawNextOffset === null || rawNextOffset === undefined ? NaN : Number(rawNextOffset);
        const nextCursor = hasMoreFlag && Number.isInteger(nextOffsetNum) && nextOffsetNum > offset
            ? String(nextOffsetNum)
            : (hasMoreFlag && page?.cursor != null && String(page.cursor) !== "" && String(page.cursor) !== String(cursor ?? "")
                ? String(page.cursor)
                : null);
        const totalRaw = data?.comment_cnt ?? data?.count ?? page?.total_count ?? page?.total;
        const totalCount = totalRaw === null || totalRaw === undefined ? undefined : Number(totalRaw);
        if (item == null && Number.isFinite(totalCount)) this._lastReviewCount = { book, totalCount };
        return {
            items,
            hasMore: nextCursor !== null,
            nextCursor,
            totalCount: Number.isFinite(totalCount) ? totalCount : undefined
        };
    }

    novel = {
        loadCommentSummary: async (bookId, chapterId) => {
            const book = this._bookId(bookId);
            const item = this._commentChapterId(chapterId);
            const data = this._commentData(await Network.get(
                this._ugcCommentUrl("list/v/", book, item),
                this._commentHeaders
            ));
            const ideaData = data?.idea_data && typeof data.idea_data === "object" && !Array.isArray(data.idea_data)
                ? data.idea_data : null;
            const rows = data?.paragraph_summaries ?? data?.para_list;
            const counts = data?.data ?? data?.paragraph_counts;
            const explicitTotal = data?.chapter_comment_count;
            if (!ideaData && !Array.isArray(rows) && (!counts || typeof counts !== "object") && explicitTotal == null) {
                throw new Error("源站返回的番茄评论统计格式异常");
            }
            let chapterBucket = null;
            const paragraphSummaries = [];
            if (ideaData) {
                const keys = Object.keys(ideaData);
                for (let i = 0; i < keys.length; i++) {
                    const key = keys[i];
                    const idx = Number(key);
                    const row = ideaData[key];
                    if (!Number.isInteger(idx) || !row || typeof row !== "object") continue;
                    const count = Math.max(0, Number(row.idea_count ?? row.comment_count ?? row.count ?? 0) || 0);
                    if (idx === this._chapterCommentParaIndex) {
                        chapterBucket = count;
                        continue;
                    }
                    if (idx < 0 || idx > this._chapterCommentParaIndex || count <= 0) continue;
                    const anchorId = typeof row.group_id === "string" || Number.isSafeInteger(row.group_id)
                        ? String(row.group_id) : item;
                    paragraphSummaries.push({
                        paragraphIndex: idx,
                        count,
                        anchorId,
                        quoteText: row.para_src_content || row.quote_text,
                        hotPreview: row.hot_preview
                    });
                }
                paragraphSummaries.sort((a, b) => a.paragraphIndex - b.paragraphIndex);
            } else {
                const list = Array.isArray(rows) ? rows.map(row => [row?.para_index, row]) : Object.entries(counts || {});
                for (let i = 0; i < list.length; i++) {
                    const [index, row] = list[i];
                    const paragraphIndex = Number(index);
                    const count = Number(row?.comment_count ?? row?.count ?? 0);
                    if (index == null || !Number.isInteger(paragraphIndex) || paragraphIndex < 0 || !Number.isInteger(count) || count <= 0) continue;
                    const anchorId = typeof row.group_id === "string" || Number.isSafeInteger(row.group_id)
                        ? String(row.group_id) : item;
                    paragraphSummaries.push({
                        paragraphIndex,
                        count,
                        anchorId,
                        quoteText: row.para_src_content || row.quote_text,
                        hotPreview: row.hot_preview
                    });
                }
            }
            const fallbackNeg = ideaData && ideaData["-1"] && typeof ideaData["-1"] === "object"
                ? Number(ideaData["-1"].idea_count ?? 0) || 0 : 0;
            const chapterCommentCount = Math.max(0,
                explicitTotal != null ? Number(explicitTotal) || 0
                    : chapterBucket != null ? chapterBucket : fallbackNeg
            );
            return {
                chapterCommentCount,
                bookReviewCount: data?.comment_cnt ?? (this._lastReviewCount?.book === book ? this._lastReviewCount.totalCount : 0),
                paragraphSummaries,
                notice: !ideaData && explicitTotal == null ? "番茄小说暂未返回章评统计" : null
            };
        },
        loadParagraphComments: async (bookId, chapterId, paraIndex, anchorId, cursor) => {
            if (!Number.isInteger(paraIndex) || paraIndex < 0) throw new Error("番茄段落索引无效");
            return await this._loadCommentList(bookId, chapterId, paraIndex, cursor);
        },
        loadBookReviews: async (bookId, cursor) => {
            return await this._loadCommentList(bookId, null, null, cursor);
        },
        loadChapterComments: async (bookId, chapterId, cursor) => {
            return await this._loadCommentList(bookId, chapterId, this._chapterCommentParaIndex, cursor);
        },
        loadChapter: async (bookId, chapterId) => {
            this._bookId(bookId);
            const itemId = this._text(chapterId);
            if (!/^[0-9]{18,20}$/.test(itemId)) throw new Error("番茄章节地址无效");
            let lastError = null;
            for (let attempt = 0; attempt < 2; attempt++) {
                try {
                    return await this._fetchChapterOnce(itemId);
                } catch (e) {
                    lastError = e;
                }
            }
            throw lastError || new Error("番茄正文接口暂时不可用");
        }
    }
}

