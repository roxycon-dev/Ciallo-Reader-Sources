#!/usr/bin/env python3
"""Build and check the data-only Ciallo source channel. Python 3.10+."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import sys
import unicodedata

MAX_PAYLOAD = 256 * 1024
MAX_INT = 2147483647
MAX_SOURCES = 128
ENGINE_VERSION = 1
ID_PATTERN = re.compile(r"[a-z][a-z0-9_-]{0,63}", flags=re.ASCII)
ROOT = Path(__file__).resolve().parents[1]
PINNED_SPKI_SHA256 = "fdb33861097b0e1b0c76500a2e1a75298c9d837a517d4d57a5ad320a10762b45"

class Invalid(ValueError):
    """Reject malformed, unsupported or untrusted inputs without opening the network."""

def require(ok, message):
    if not ok:
        raise Invalid(message)

def exact(obj, required, optional=()):
    require(isinstance(obj, dict), "object required")
    require(set(required) <= obj.keys() <= set(required) | set(optional), "missing or unknown object fields")

def strict_json(blob, limit):
    require(0 < len(blob) <= limit, "JSON size limit")
    require(not blob.startswith(b"\xef\xbb\xbf"), "BOM not allowed")
    def pairs(values):
        result = {}
        for key, val in values:
            require(key not in result, "duplicate object field")
            result[key] = val
        return result
    def reject(_):
        raise Invalid("non-integer number")
    def integer(value):
        require(len(value) <= 11, "integer size limit")
        return int(value)
    try:
        return json.loads(blob.decode("utf-8", errors="strict"), object_pairs_hook=pairs,
                          parse_constant=reject, parse_float=reject, parse_int=integer)
    except (UnicodeError, json.JSONDecodeError, RecursionError) as exc:
        raise Invalid("invalid UTF-8 JSON") from exc

def integer(obj, key, min_value=1):
    val = obj[key]
    require(type(val) is int and min_value <= val <= MAX_INT, f"invalid {key}")
    return val

def title(text):
    require(isinstance(text, str) and 1 <= len(text) <= 80 and text == text.strip(), "invalid title")
    require(not any(unicodedata.category(c) in {"Cc", "Cf", "Cs", "Zl", "Zp"} for c in text), "invalid title characters")

SELECTOR_PART = re.compile(
    r"(?:[A-Za-z][A-Za-z0-9-]{0,20}(?:[.#][A-Za-z_][A-Za-z0-9_-]{0,31}){0,4}"
    r"|(?:[.#][A-Za-z_][A-Za-z0-9_-]{0,31}){1,4})(?:\[href\])?$", flags=re.ASCII
)
SELECTOR_SPLIT = re.compile(r" *> *| +", flags=re.ASCII)
SELECTOR_TAG = re.compile(r"^[A-Za-z][A-Za-z0-9-]*", flags=re.ASCII)
FORBIDDEN_TAGS = {
    "html", "body", "head", "script", "style", "noscript", "iframe", "form", "object", "embed", "template"
}
DEFAULT_PUBLIC_HTML = {
    "sudugu": {"catalog": "#list li a[href]", "reader": "div.con"},
    "biquge_co": {"catalog": "#ul_all_chapters a[href]", "reader": "article#article, article.content, #article"},
    "dingdian888": {"catalog": ".fen_4 li a[href]", "reader": "#txt"},
}

def selector(value, role):
    require(isinstance(value, str) and 1 <= len(value) <= 120 and value.isascii() and value == value.strip(" "),
            "invalid public HTML selector length or encoding")
    parts = SELECTOR_SPLIT.split(value)
    require(1 <= len(parts) <= 6 and all(SELECTOR_PART.fullmatch(part) for part in parts),
            "invalid public HTML selector syntax")
    def tag(part):
        match = SELECTOR_TAG.match(part)
        return match[0] if match else ""
    require(not any(tag(part).lower() in FORBIDDEN_TAGS for part in parts), "unsafe public HTML selector tag")
    if role == "catalog":
        require(all("[" not in part for part in parts[:-1]) and tag(parts[-1]) == "a" and
                parts[-1].endswith("[href]"), "catalog selector requires a[href] at the end")
    else:
        require(all("[" not in part for part in parts) and any(c in parts[-1] for c in "#."),
                "reader selector requires a class or ID at the end")
    return re.sub(r" *> *", ">", re.sub(r" +", " ", value))

def validate_public_html(obj, site):
    exact(obj, (), ("catalog", "reader"))
    require(bool(obj), "publicHtml must provide a catalog or reader selector")
    selectors = {role: selector(value, role) for role, value in obj.items()}
    require(any(value != DEFAULT_PUBLIC_HTML[site][role] for role, value in selectors.items()),
            "publicHtml must change at least one selector from APK defaults")



COMIC_RESULT_CLASS = re.compile(r"(?:search|shelf|result)-[a-z0-9][a-z0-9-]{0,24}", flags=re.ASCII)
COMIC_NON_RESULT_MARKERS = ("recommend", "related", "popular", "promo", "featured")
COMIC_NON_RESULT_SEGMENTS = {"ad", "ads", "hot", "rank", "ranking"}

def validate_comic_search(obj, source):
    require(source["id"] == "js_aimanhua" and source["kind"] == "comic",
            "comicSearch source is not allowlisted")
    exact(obj, ("resultClass",))
    token = obj["resultClass"]
    require(isinstance(token, str) and COMIC_RESULT_CLASS.fullmatch(token),
            "invalid comic result CSS class token")
    require(not any(marker in token for marker in COMIC_NON_RESULT_MARKERS) and
            COMIC_NON_RESULT_SEGMENTS.isdisjoint(token.split("-")),
            "comic result class cannot refer to recommendation or promotion")

def validate_payload(blob):
    obj = strict_json(blob, MAX_PAYLOAD)
    exact(obj, ("schema", "channel", "revision", "minEngine", "maxEngine", "sources"))
    require(integer(obj, "schema") == 1 and obj["channel"] == "stable", "unsupported schema or channel")
    integer(obj, "revision")
    require(integer(obj, "minEngine") <= ENGINE_VERSION <= integer(obj, "maxEngine"),
            "catalog incompatible with engine v1")
    sources = obj["sources"]
    require(isinstance(sources, list) and 1 <= len(sources) <= MAX_SOURCES, "invalid sources array size")
    ids = set()
    for source in sources:
        exact(source, ("id", "kind", "title"), ("publicHtml", "comicSearch"))
        sid = source["id"]
        require(isinstance(sid, str) and ID_PATTERN.fullmatch(sid), "invalid source id")
        require(sid not in {"mock", "local", "all", "novel", "comic", "ebook"} and not sid.startswith("js_import_"),
                "reserved source id")
        require(sid not in ids, "duplicate source id")
        ids.add(sid)
        require(source["kind"] in ("novel", "comic", "ebook"), "invalid source kind")
        require((sid not in DEFAULT_PUBLIC_HTML or source["kind"] == "novel") and
                (sid != "js_aimanhua" or source["kind"] == "comic"),
                "mismatched built-in source kind")
        title(source["title"])
        if "publicHtml" in source:
            require(sid in DEFAULT_PUBLIC_HTML and source["kind"] == "novel", "publicHtml source is not allowlisted")
            validate_public_html(source["publicHtml"], sid)
        if "comicSearch" in source:
            validate_comic_search(source["comicSearch"], source)
    return obj

def read_limit(path, limit):
    with Path(path).open("rb") as stream:
        content = stream.read(limit + 1)
    require(0 < len(content) <= limit, f"file size limit ({Path(path).name})")
    return content

def check_transition(previous, candidate):
    if previous is None:
        require(candidate["revision"] == 1, "first release must be revision 1")
        return
    require(candidate["revision"] > previous["revision"], "revision must strictly increase")
    old_sources = {source["id"]: source["kind"] for source in previous["sources"]}
    new_sources = {source["id"]: source["kind"] for source in candidate["sources"]}
    require(all(new_sources.get(sid) == kind for sid, kind in old_sources.items()),
            "do not remove or change the kind of an existing source ID")

def build_public(authoring, previous_blob=None):
    source = validate_payload(authoring)
    previous = validate_payload(previous_blob) if previous_blob is not None else None
    source["revision"] = previous["revision"] if previous is not None else 1
    if previous is not None and source == previous:
        return previous_blob
    if previous is not None:
        source["revision"] += 1
    check_transition(previous, source)
    result = (json.dumps(source, ensure_ascii=False, sort_keys=True, separators=(",", ":")) + "\n").encode("utf-8")
    validate_payload(result)
    return result

def cli():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    validate = commands.add_parser("validate")
    validate.add_argument("input", type=Path)
    build = commands.add_parser("build-public")
    build.add_argument("input", type=Path)
    build.add_argument("--previous", type=Path)
    build.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    blob = read_limit(args.input, MAX_PAYLOAD)
    if args.command == "build-public":
        require(args.input.resolve() != args.out.resolve(), "refusing to overwrite the authoring file")
        previous = read_limit(args.previous, MAX_PAYLOAD) if args.previous else None
        blob = build_public(blob, previous)
        with args.out.open("xb") as output:
            output.write(blob)
    result = validate_payload(blob)
    print(f"OK stable revision {result['revision']}, {len(result['sources'])} sources")

if __name__ == "__main__":
    try:
        cli()
    except (Invalid, OSError) as exc:
        print(f"Catalog rejected: {exc}", file=sys.stderr)
        raise SystemExit(1)
