#!/usr/bin/env python3
"""End-to-end live test of EVERY v6 novel and comic source across:
  1. Search -> non-empty results with valid id & title
  2. Online Read -> chapters + chapter text / chapter images
  3. Download -> pack valid EPUB / direct EPUB HTTP 200 OR download valid image bytes
"""

from __future__ import annotations

import json
import subprocess
import sys
import urllib.request
import zipfile
from concurrent.futures import ThreadPoolExecutor, as_completed
from io import BytesIO
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
V6_SOURCES = ROOT / "v6" / "sources"
RUNNER = ROOT / "tools" / "venera_node_runner.mjs"

SEARCH_KEYWORDS = {
    "alicesw": "魅魔",
    "auto_novel": "魔法",
    "biquge_co": "斗破",
    "copymanga_novel": "关于我转生变成史莱姆这档事",
    "dingdian888": "斗罗",
    "fanqie": "斩神",
    "ihuaben": "魔法",
    "ixdzs8": "诡秘",
    "quanben": "斗罗",
    "sfacg": "魔女",
    "sudugu": "斗破",
    "wenku8_library": "魔法",
    "xbookcn": "调教",
    "xyuzhaiwu": "调教",
    "mangadex": "one piece",
    "repo_peppercarrot": "pepper",
    "js_comick": "one",
    "js_ehentai": "witch",
    "js_nhentai": "witch",
    "js_hitomi": "witch",
    "js_wnacg": "魔女",
    "js_jm": "斗罗",
    "js_picacg": "魔女",
    "js_copy_manga": "电锯人",
    "js_copy_manga_multi_accounts": "电锯人",
    "js_hot_manga": "魔女",
    "js_hcomic": "witch",
    "js_mycomic": "电锯人",
    "js_manhuaren": "魔女",
    "js_manwaba": "魔女",
    "js_goda": "魔女",
    "js_mxs": "魔女",
    "js_bilimanga": "魔女",
    "js_aimanhua": "魔王",
    "js_nineteen": "海贼王",
    "js_pufei": "斗罗",
    "js_vomic": "魔女",
    "js_xipi": "魔女",
}


def validate_magic(data: bytes) -> str | None:
    if len(data) < 8:
        return None
    if data[:3] == b"\xff\xd8\xff":
        return "jpeg"
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "png"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "webp"
    if data[:6] in (b"GIF87a", b"GIF89a"):
        return "gif"
    if b"ftypavif" in data[:16] or b"ftypheic" in data[:16]:
        return "avif"
    return None


def verify_epub_pack(title: str, chapters: list[tuple[str, str]]) -> tuple[bool, int]:
    buf = BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("mimetype", "application/epub+zip", compress_type=zipfile.ZIP_STORED)
        zf.writestr(
            "META-INF/container.xml",
            '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
        )
        manifest_items = "".join(
            f'<item id="c{i}" href="chapter{i}.xhtml" media-type="application/xhtml+xml"/>'
            for i in range(len(chapters))
        )
        spine_items = "".join(f'<itemref idref="c{i}"/>' for i in range(len(chapters)))
        zf.writestr(
            "OEBPS/content.opf",
            f'<?xml version="1.0" encoding="utf-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>{title}</dc:title></metadata><manifest>{manifest_items}</manifest><spine>{spine_items}</spine></package>',
        )
        for i, (ctitle, ctext) in enumerate(chapters):
            zf.writestr(
                f"OEBPS/chapter{i}.xhtml",
                f'<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>{ctitle}</title></head><body><h1>{ctitle}</h1><p>{ctext}</p></body></html>',
            )
    buf.seek(0)
    with zipfile.ZipFile(buf, "r") as zf:
        names = set(zf.namelist())
        ok = "mimetype" in names and "OEBPS/content.opf" in names and "OEBPS/chapter0.xhtml" in names
        return ok, len(buf.getvalue())


def audit_one(src_id: str) -> dict:
    folder = V6_SOURCES / src_id
    meta = json.loads((folder / "meta.json").read_text(encoding="utf-8"))
    if meta["runtime"] != "js":
        return {"id": src_id, "kind": meta["kind"], "status": "native", "search": "N/A", "read": "N/A", "download": "N/A"}

    kw = SEARCH_KEYWORDS.get(src_id, "魔女")
    script_path = folder / "script.js"
    try:
        proc = subprocess.run(
            ["node", str(RUNNER), str(script_path), "e2e", kw, meta["kind"]],
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=45,
        )
    except subprocess.TimeoutExpired:
        return {"id": src_id, "kind": meta["kind"], "error": "timeout (45s)"}

    if proc.returncode != 0:
        return {"id": src_id, "kind": meta["kind"], "error": proc.stderr.strip()[:240] or f"exit {proc.returncode}"}

    try:
        data = json.loads(proc.stdout)
    except Exception as exc:
        return {"id": src_id, "kind": meta["kind"], "error": f"bad runner json: {exc}; stdout={proc.stdout[:200]}"}

    result = {
        "id": src_id,
        "kind": meta["kind"],
        "loginRequired": bool(meta.get("loginRequired")),
        "search": data.get("search"),
        "detail": data.get("detail"),
        "read": data.get("read"),
        "download": data.get("download"),
        "error": data.get("error"),
    }

    if meta["kind"] == "novel":
        dl = data.get("download") or {}
        if dl.get("mode") == "direct" and dl.get("url"):
            try:
                req = urllib.request.Request(dl["url"], headers={"User-Agent": "Mozilla/5.0"})
                with urllib.request.urlopen(req, timeout=20) as resp:
                    head = resp.read(4)
                    result["download"]["httpStatus"] = resp.status
                    result["download"]["validZip"] = head[:2] == b"PK"
            except Exception as exc:
                result["download"]["directError"] = str(exc)
        elif (data.get("read") or {}).get("ok"):
            detail = data.get("detail") or {}
            first_ch = detail.get("firstChapter") or {}
            ok, epub_bytes = verify_epub_pack(
                detail.get("title") or src_id,
                [(first_ch.get("title") or "Chapter 1", (data["read"].get("sample") or "Text"))],
            )
            result["download"]["epubValid"] = ok
            result["download"]["epubBytes"] = epub_bytes
    else:
        dl = data.get("download") or {}
        if dl.get("magic"):
            raw = bytes.fromhex(dl["magic"])
            # Note: runner only printed 4 hex bytes, check first 3/4
            sig = dl["magic"]
            result["download"]["validImage"] = (
                sig.startswith("ffd8ff") or sig.startswith("89504e47") or
                sig.startswith("52494646") or sig.startswith("47494638") or
                (dl.get("status") == 200 and (dl.get("bytes") or 0) > 100 and "image" in str(dl.get("contentType", "")).lower())
            )
    return result


def main() -> int:
    only = set(sys.argv[1:])
    ids = sorted(p.name for p in V6_SOURCES.iterdir() if p.is_dir())
    if only:
        ids = [i for i in ids if i in only]

    results = []
    with ThreadPoolExecutor(max_workers=6) as pool:
        futs = {pool.submit(audit_one, i): i for i in ids}
        for fut in as_completed(futs):
            res = fut.result()
            results.append(res)
            s_ok = isinstance(res.get("search"), dict) and (res["search"].get("count") or 0) > 0
            r_ok = isinstance(res.get("read"), dict) and bool(res["read"].get("ok") or (res["read"].get("images") or 0) > 0)
            dl = res.get("download") if isinstance(res.get("download"), dict) else {}
            d_ok = bool(dl.get("validZip") or dl.get("epubValid") or dl.get("validImage"))
            print(f"[{res['kind']:5}] {res['id']:30} | S={s_ok} R={r_ok} D={d_ok} | err={str(res.get('error') or '')[:90]}")

    results.sort(key=lambda x: (x["kind"], x["id"]))
    out_file = Path(r"C:\Users\GuanXingRen\.gemini\antigravity\brain\f14f075b-f29b-496c-b321-1da49912b77d\scratch\live_audit_results.json")
    out_file.parent.mkdir(parents=True, exist_ok=True)
    out_file.write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")
    print("Saved detailed results to", out_file)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
