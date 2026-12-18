#!/usr/bin/env python3
"""Compile D:\\...\\Ciallo-Reader-Sources\\v6\\sources\\* into v6\\manifest.json."""

from __future__ import annotations

import argparse
import hashlib
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
V6_DIR = ROOT / "v6"
SOURCES_DIR = V6_DIR / "sources"
MANIFEST_PATH = V6_DIR / "manifest.json"

SCHEMA_V6 = "ciallo-source-repo/v6"
CURRENT_MIN_ENGINE = 6
MAX_SCRIPT_BYTES = 512 * 1024
SAFE_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_]{0,63}$")
CLASS_RE = re.compile(r"\bclass\s+[A-Za-z_$][\w$]*\s+extends\s+(?:ComicSource|NovelSource)\b")


def build_sources_payload(normalize: bool = True) -> list[dict]:
    if not SOURCES_DIR.is_dir():
        raise SystemExit(f"Missing sources directory: {SOURCES_DIR}")

    entries: list[dict] = []
    seen_ids: set[str] = set()
    for folder in sorted(SOURCES_DIR.iterdir(), key=lambda p: p.name):
        if not folder.is_dir():
            continue
        meta_file = folder / "meta.json"
        if not meta_file.is_file():
            raise SystemExit(f"Missing meta.json in {folder}")
        meta_raw = meta_file.read_bytes()
        meta_lf = meta_raw.replace(b"\r\n", b"\n").replace(b"\r", b"\n")
        if normalize and meta_raw != meta_lf:
            meta_file.write_bytes(meta_lf)
        meta = json.loads(meta_lf.decode("utf-8"))

        src_id = str(meta.get("id", "")).strip()
        if src_id != folder.name or not SAFE_ID_RE.match(src_id):
            raise SystemExit(f"Invalid source id {src_id!r} in {meta_file}")
        if src_id in seen_ids:
            raise SystemExit(f"Duplicate source id: {src_id}")
        seen_ids.add(src_id)

        kind = str(meta.get("kind", "")).strip().lower()
        if kind not in {"comic", "novel", "ebook"}:
            raise SystemExit(f"Invalid kind {kind!r} for {src_id}")

        runtime = str(meta.get("runtime", "")).strip().lower()
        if runtime not in {"js", "native"}:
            raise SystemExit(f"Invalid runtime {runtime!r} for {src_id}")

        status = str(meta.get("status", "active")).strip().lower()
        if status not in {"active", "paused", "removed"}:
            raise SystemExit(f"Invalid status {status!r} for {src_id}")

        entry = {
            "id": src_id,
            "name": str(meta.get("name", src_id)).strip() or src_id,
            "kind": kind,
            "runtime": runtime,
            "status": status,
            "version": str(meta.get("version", "1.0.0")).strip() or "1.0.0",
            "adult": bool(meta.get("adult", False)),
            "loginRequired": bool(meta.get("loginRequired", False)),
            "insecureTls": bool(meta.get("insecureTls", False)),
            "supportsWholeBookEpub": bool(meta.get("supportsWholeBookEpub", kind == "novel")),
            "supportsInlineArtwork": bool(meta.get("supportsInlineArtwork", False)),
            "supportsSearch": bool(meta.get("supportsSearch", True)),
            "supportsDownload": bool(meta.get("supportsDownload", True)),
            "minEngine": int(meta.get("minEngine", CURRENT_MIN_ENGINE)),
        }
        if meta.get("note"):
            entry["note"] = str(meta["note"])

        if runtime == "js" and status != "removed":
            script_file = folder / "script.js"
            if not script_file.is_file():
                raise SystemExit(f"Missing script.js for JS source {src_id}")
            raw = script_file.read_bytes()
            lf = raw.replace(b"\r\n", b"\n").replace(b"\r", b"\n")
            if normalize and raw != lf:
                script_file.write_bytes(lf)
                raw = lf
            elif not normalize and raw != lf:
                raise SystemExit(f"{script_file} contains CR line endings; run tools/build_v6.py to normalize to LF")
            if len(raw) == 0 or len(raw) > MAX_SCRIPT_BYTES:
                raise SystemExit(f"Invalid script size ({len(raw)} bytes) for {src_id}")
            text = raw.decode("utf-8")
            if not CLASS_RE.search(text):
                raise SystemExit(f"{script_file} does not declare a class extending ComicSource or NovelSource")
            entry["script"] = f"sources/{src_id}/script.js"
            entry["sha256"] = hashlib.sha256(raw).hexdigest()
            entry["size"] = len(raw)

        entries.append(entry)

    if not entries:
        raise SystemExit("No sources found under v6/sources")
    return entries


def build_manifest(bump: bool = False, normalize: bool = True) -> dict:
    sources = build_sources_payload(normalize=normalize)
    previous = {}
    if MANIFEST_PATH.is_file():
        previous = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))

    prev_revision = int(previous.get("revision", 0) or 0)
    prev_sources = previous.get("sources")
    if prev_revision >= 1 and prev_sources == sources and not bump:
        revision = prev_revision
    else:
        revision = max(1, prev_revision + 1)

    return {
        "schema": SCHEMA_V6,
        "minEngine": CURRENT_MIN_ENGINE,
        "revision": revision,
        "sources": sources,
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true", help="Verify manifest.json is up to date")
    parser.add_argument("--bump", action="store_true", help="Force increment manifest revision")
    args = parser.parse_args()

    manifest = build_manifest(bump=args.bump, normalize=not args.check)
    encoded_bytes = (json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode("utf-8")

    if args.check:
        if not MANIFEST_PATH.is_file():
            raise SystemExit(f"Missing {MANIFEST_PATH}")
        current_bytes = MANIFEST_PATH.read_bytes()
        if b"\r" in current_bytes:
            raise SystemExit("v6/manifest.json contains CR bytes; run tools/build_v6.py")
        if current_bytes != encoded_bytes:
            raise SystemExit("v6/manifest.json is out of date; run tools/build_v6.py")
        print(f"OK: {MANIFEST_PATH} matches {len(manifest['sources'])} sources (rev {manifest['revision']})")
        return 0

    V6_DIR.mkdir(parents=True, exist_ok=True)
    MANIFEST_PATH.write_bytes(encoded_bytes)
    print(f"Wrote {MANIFEST_PATH} with {len(manifest['sources'])} sources (rev {manifest['revision']})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
