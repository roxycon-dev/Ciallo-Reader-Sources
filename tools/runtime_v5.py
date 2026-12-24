"""Compile one immutable, bounded release. Removed IDs remain reserved and paused."""
import argparse
import hashlib
import json
import re
from pathlib import Path
from datetime import date

try:
    from .source_release_version import VERSION_SCHEMA, parse_display_version, publication_label
except ImportError:  # Invoked directly as python tools/runtime_v5.py.
    from source_release_version import VERSION_SCHEMA, parse_display_version, publication_label

ROOT = Path(__file__).resolve().parents[1]
LIVE = ROOT / "runtime-v5"
OUT = LIVE / "catalog.json"
VERSION_OUT = LIVE / "version.json"


def unique(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError("duplicate JSON field")
    return obj


def load(path):
    return json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=unique)


def check(ok, message):
    if not ok:
        raise ValueError(message)


def validate_directory(config, key):
    check(re.fullmatch(r"https://(?:[a-z0-9-]+\.)+[a-z]{2,63}", config["origin"]), key)
    feeds = config.get("discover", [])
    if "discover" in config:
        check(1 <= len(feeds) <= 16 and len({f["id"] for f in feeds}) == len(feeds), key)
        check(any(f["kind"] in ("ranking", "updates") for f in feeds), key)
    for feed in feeds:
        check(feed.keys() <= {"id","kind","range","label","path","entries","pagination","sortQuery","sortValue"}, key)
        check(feed["kind"] in ("ranking","updates","category","recommend"), key)
        check(feed["path"].startswith("/") and not feed["path"].startswith("//"), key)
        check("sortValue" in feed if "sortQuery" in feed else "sortValue" not in feed, key)
        pagination = feed.get("pagination")
        check(feed["path"].count("{page}") == int((pagination or {}).get("mode") == "path"), key)
        if pagination:
            check(2 <= pagination["maxPages"] <= 8, key)
            mode = pagination.get("mode")
            if mode == "local":
                check(1 <= pagination["pageSize"] <= 20, key)
            else:
                check(pagination["next"] and (mode == "path" or pagination["query"]), key)
        if "search" not in config:
            check({"rows","title","link"} <= feed["entries"].keys(), key)
    if "jsonList" in config:
        mapping = config["jsonList"]
        check({"use","rows","title"} <= mapping.keys() and mapping["use"] in ("both","search","discover"), key)
        check(("link" in mapping) != ("path" in mapping) and ("id" in mapping) == ("path" in mapping), key)


HOST_RE = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$")
TLD_RE = re.compile(r"^[a-z][a-z0-9-]{1,23}$")
BLOCKED_TLDS = {"local", "localhost", "internal", "lan", "home", "onion", "test", "invalid", "example"}


def validate_alicesw_list(name, value, key):
    items = value.split(",")
    check(1 <= len(items) <= (32 if name == "hosts" else 8), key)
    check(len(items) == len(set(items)), key)
    for item in items:
        host = item if name == "hosts" else item.removeprefix("https://").removesuffix("/")
        check(bool(HOST_RE.fullmatch(host)) and bool(TLD_RE.fullmatch(host.rsplit(".", 1)[1]))
            and host.rsplit(".", 1)[1] not in BLOCKED_TLDS, key)
        if name == "publish":
            check(item.startswith("https://") and item.endswith("/"), key)


def compile_rules(directory, baseline, previous):
    old = {x["id"]: x for x in baseline["sources"]}
    builtins = set(old)
    if previous:
        old.update((x["id"], x) for x in previous["sources"])
    rows, scopes = {}, []
    for folder in sorted(directory.iterdir()):
        if folder.name.startswith("."):
            continue
        key = folder.name
        row = load(folder / "rule.json")
        check(row["id"] == key and (key in builtins or re.fullmatch(r"repo_[a-z0-9][a-z0-9_-]{0,57}", key)), key)
        kind = row["kind"]
        check(kind in ("comic", "novel", "ebook") and (key not in old or old[key]["kind"] == kind), key)
        check(0 < len(row["title"]) <= 80 and row["title"].strip() == row["title"], key)
        check(row.get("availability", "active") in ("active", "paused"), key)
        if row.get("availability") == "paused":
            row = {field: row[field] for field in ("id", "title", "kind", "availability")}
        elif "publicAdapter" in row:
            adapter = row["publicAdapter"]
            check(set(row) <= {"id","title","kind","availability","publicAdapter"}, key)
            required = {"novel":{"reader","catalog"}, "comic":{"images","catalog"}, "ebook":{"download"}}[kind]
            check(required <= adapter.keys() and set(adapter) <= required | {"search","origin","detail","discover","jsonList"}, key)
            validate_directory(adapter, key)
            check({"path","rows","title","link"} <= adapter["search"].keys(), key)
            if (folder / "scope.json").exists():
                scope = load(folder / "scope.json")
                check(scope["id"] == key and scope["origin"] == adapter["origin"] and scope["kind"] == kind, key)
                scopes.append(scope)
        else:
            check(key in builtins and set(row) <= {"id","title","kind","availability","scoped",
                "nativeNovel","nativeComic","comicPayload","legacyDefaults","directory","comicSearch","publicHtml","manualVenera"}, key)
            check(any(row.get(field) for field in ("nativeNovel","nativeComic","publicHtml","comicPayload")), key)
            if "directory" in row:
                config = row["directory"]
                validate_directory(config, key)
                check(config["bookId"] in ("number","path") and config["bookPath"].count("{id}") == 1, key)
            if "comicPayload" in row:
                payload = row["comicPayload"]
                check(kind == "comic" and payload["catalogMode"] in ("gallery","episodes"), key)
                check(set(payload) == {"searchRows","searchTitle","detailTitle","catalogRows","chapterTitle",
                    "catalogMode","images","discoverRows","discoverMore"}, key)
            for field in ("nativeNovel","nativeComic","comicPayload","legacyDefaults"):
                values = row.get(field, {})
                check(len(values) <= 24 and all(isinstance(v,str) for v in values.values()), key)
                for name, value in values.items():
                    long_list = key == "alicesw" and field == "nativeNovel" and name in ("hosts","publish")
                    check(1 <= len(value) <= (600 if long_list else 120), key)
                    if long_list:
                        validate_alicesw_list(name, value, key)
        rows[key] = row
    check(rows, "refusing an empty source tree")
    for key, row in old.items():
        if key not in rows:
            rows[key] = dict(id=key, kind=row["kind"], title=row["title"], availability="paused")
    check(1 <= len(rows) <= 128, "source count")
    result = dict(schema=4, channel="stable", minEngine=5, maxEngine=5,
                  revision=previous["revision"] if previous else 1,
                  sources=[rows[k] for k in sorted(rows)], approvals=scopes)
    if previous and result != previous:
        result["revision"] += 1
    return result


def encode_catalog(result):
    return (json.dumps(result, ensure_ascii=False, sort_keys=True, separators=(",", ":"))+"\n").encode()


def compile_version_metadata(catalog, raw, previous, *, publication_date: date | None = None):
    # The installed v5 verifier has exact top-level keys. Publish the date
    # label out of band, bound to the exact catalog bytes rather than adding
    # a field that would invalidate older apps' schema.
    revision = catalog["revision"]
    check(type(revision) is int and revision >= 1, "invalid catalog revision")
    check(raw == encode_catalog(catalog), "version metadata requires canonical catalog bytes")
    digest = hashlib.sha256(raw).hexdigest()
    label = None
    changed = True
    if previous is not None:
        check(set(previous) == {"schema", "revision", "displayVersion", "sha256"} and
              previous["schema"] == VERSION_SCHEMA and
              type(previous["revision"]) is int and previous["revision"] >= 1 and
              isinstance(previous["sha256"], str) and
              re.fullmatch(r"[a-f0-9]{64}", previous["sha256"]) is not None,
              "invalid runtime-v5 version metadata")
        label = previous["displayVersion"]
        parse_display_version(label)
        check(revision >= previous["revision"], "runtime-v5 version metadata would roll back")
        if revision == previous["revision"]:
            check(digest == previous["sha256"],
                  "runtime-v5 same revision has different catalog bytes")
            changed = False

    return dict(schema=VERSION_SCHEMA, revision=revision, sha256=digest,
                displayVersion=publication_label(label, changed=changed, today=publication_date))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    previous = load(OUT) if OUT.exists() else None
    result = compile_rules(LIVE / "sources", load(ROOT / "catalog/source.json"), previous)
    raw = encode_catalog(result)
    if previous and result["revision"] == previous["revision"] and OUT.read_bytes() != raw:
        # Normalizing legacy JSON also changes its installed digest.
        result["revision"] += 1
        raw = encode_catalog(result)
    check(len(raw) <= 262144, "catalog too large")
    previous_version = load(VERSION_OUT) if VERSION_OUT.exists() else None
    version = compile_version_metadata(result, raw, previous_version)
    version_raw = (json.dumps(version, ensure_ascii=False, sort_keys=True, indent=2)+"\n").encode()
    if args.check:
        check(OUT.read_bytes() == raw, "regenerate with python tools/runtime_v5.py")
        check(VERSION_OUT.is_file() and VERSION_OUT.read_bytes() == version_raw,
              "regenerate runtime-v5/version.json with python tools/runtime_v5.py")
    else:
        OUT.write_bytes(raw)
        VERSION_OUT.write_bytes(version_raw)
    print("version", version["displayVersion"], "revision", result["revision"],
          "sources", len(result["sources"]), "bytes", len(raw))


if __name__ == "__main__":
    main()
