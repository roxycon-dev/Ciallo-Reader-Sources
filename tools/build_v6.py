#!/usr/bin/env python3
"""Compile D:\\...\\Ciallo-Reader-Sources\\v6\\sources\\* into v6\\manifest.json."""

from __future__ import annotations

import argparse
import hashlib
import ipaddress
import json
import re
import sys
from pathlib import Path
from datetime import date

try:
    from .source_release_version import publication_label
except ImportError:  # Invoked directly as python tools/build_v6.py.
    from source_release_version import publication_label

ROOT = Path(__file__).resolve().parent.parent
V6_DIR = ROOT / "v6"
SOURCES_DIR = V6_DIR / "sources"
MANIFEST_PATH = V6_DIR / "manifest.json"
DIRECT_ROUTES_PATH = V6_DIR / "direct-routes.json"
SCAN_BASELINE_PATH = ROOT / "tools" / "v6_scan_baseline.json"

SCHEMA_V6 = "ciallo-source-repo/v6"
DIRECT_ROUTES_SCHEMA = "ciallo-direct-routes/v1"
MAX_DIRECT_ROUTES_BYTES = 256 * 1024
CURRENT_MIN_ENGINE = 6
MAX_SCRIPT_BYTES = 512 * 1024
SAFE_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_]{0,63}$")
SAFE_ROUTE_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")
HOST_LABEL_RE = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$")
IPV4_LITERAL_RE = re.compile(r"^\d{1,3}(?:\.\d{1,3}){3}$")
CLASS_RE = re.compile(r"\bclass\s+[A-Za-z_$][\w$]*\s+extends\s+(?:ComicSource|NovelSource)\b")
SCRIPT_KEY_RE = re.compile(r"\bkey\s*=\s*[\"']([^\"']+)[\"']")
SCRIPT_VERSION_RE = re.compile(r"\bversion\s*=\s*[\"']([^\"']+)[\"']")

KNOWN_META_FIELDS = frozenset({
    "id", "name", "kind", "runtime", "status", "version", "adult", "loginRequired",
    "insecureTls", "supportsWholeBookEpub", "supportsInlineArtwork", "supportsSearch",
    "supportsDownload", "minEngine", "note",
})

# Static scan rules. Existing approved findings live in tools/v6_scan_baseline.json;
# any new finding fails the build until reviewed and explicitly added there.
SCAN_RULES = (
    ("dynamic-eval", re.compile(r"(?<![A-Za-z0-9_$'\"])eval\s*\(")),
    ("new-function", re.compile(r"\bnew\s+Function\s*\(")),
    ("hardcoded-secret", re.compile(
        r"""(?i)\b[A-Za-z0-9_$]*(?:api[_-]?key|secret|appkey|app[_-]?key|password|passwd|token)\s*[:=]\s*["'][A-Za-z0-9_+/=\-]{8,}["']"""
    )),
)
URL_HOST_RE = re.compile(r"https?://([A-Za-z0-9.-]+)")
DECLARED_HOST_RE = re.compile(
    r"\b(?:url|baseUrl|base_url|apiUrl|api_url|apiBase|api_base|siteUrl|site_url|mainUrl|main_url"
    r"|webUrl|homepage|domain|apiDomain|host|origin|base)\s*=\s*[\"']https?://([A-Za-z0-9.-]+)",
    re.IGNORECASE,
)
NON_RUNTIME_HOSTS = frozenset({"cdn.jsdelivr.net", "github.com"})


def _line_of(text: str, offset: int) -> int:
    return text.count("\n", 0, offset) + 1


def scan_script_text(source_id: str, text: str) -> list[dict]:
    """Return rule findings for one active script.

    Rules: dynamic-eval, new-function, hardcoded-secret, and external-host
    (URL hosts not related to hosts the script declares via `name = "https://..."`).
    """
    findings: list[dict] = []
    for rule, pattern in SCAN_RULES:
        for match in pattern.finditer(text):
            normalized = re.sub(r"\s+", " ", match.group(0)).strip()
            findings.append({
                "id": source_id,
                "rule": rule,
                "match": normalized,
                "line": _line_of(text, match.start()),
            })
    declared = {h.lower().rstrip(".") for h in DECLARED_HOST_RE.findall(text) if h}

    def related(host: str) -> bool:
        return any(
            host == d or host.endswith("." + d) or d.endswith("." + host)
            for d in declared if d
        )

    seen_hosts: set[str] = set()
    for match in URL_HOST_RE.finditer(text):
        host = match.group(1).lower().rstrip(".")
        if not host or host in NON_RUNTIME_HOSTS or host in seen_hosts or related(host):
            continue
        seen_hosts.add(host)
        findings.append({
            "id": source_id,
            "rule": "external-host",
            "match": host,
            "line": _line_of(text, match.start()),
        })
    findings.sort(key=lambda f: (f["line"], f["rule"], f["match"]))
    return findings


def load_scan_baseline() -> set[tuple[str, str, str]]:
    path = SCAN_BASELINE_PATH
    if not path.is_file():
        return set()
    data = json.loads(path.read_text(encoding="utf-8"))
    entries = data.get("approved")
    if not isinstance(entries, list):
        raise SystemExit(f"Invalid scan baseline (missing approved list): {path}")
    approved: set[tuple[str, str, str]] = set()
    for entry in entries:
        if not isinstance(entry, dict) or not all(
            isinstance(entry.get(key), str) for key in ("id", "rule", "match")
        ):
            raise SystemExit(f"Invalid scan baseline entry: {entry!r}")
        approved.add((entry["id"], entry["rule"], entry["match"]))
    return approved


def verify_script_scan(source_id: str, text: str, baseline: set[tuple[str, str, str]]) -> None:
    findings = scan_script_text(source_id, text)
    new = [f for f in findings if (f["id"], f["rule"], f["match"]) not in baseline]
    if new:
        for finding in new:
            print(
                f"{source_id}:{finding['line']}: unapproved {finding['rule']} match {finding['match']!r}",
                file=sys.stderr,
            )
        raise SystemExit(
            f"Script scan failed for {source_id}: {len(new)} new finding(s). "
            "Review them and add accepted entries to tools/v6_scan_baseline.json with a reason."
        )


def version_key(version: str) -> tuple[int, ...]:
    head = version.split("-", 1)[0].split("+", 1)[0]
    numbers = [int(part) for part in re.findall(r"\d+", head)]
    if not numbers:
        return (0,)
    while len(numbers) < 4:
        numbers.append(0)
    return tuple(numbers)


def build_sources_payload(normalize: bool = True) -> list[dict]:
    if not SOURCES_DIR.is_dir():
        raise SystemExit(f"Missing sources directory: {SOURCES_DIR}")

    baseline = load_scan_baseline()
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
        if not isinstance(meta, dict):
            raise SystemExit(f"Invalid meta.json in {meta_file}")

        unknown = sorted(set(meta) - KNOWN_META_FIELDS)
        if unknown:
            raise SystemExit(f"Unknown meta field(s) {unknown} in {meta_file}")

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
        if kind == "ebook" and runtime == "js":
            raise SystemExit(f"Unsupported runtime {runtime!r} for kind {kind!r} in {src_id}")

        status = str(meta.get("status", "active")).strip().lower()
        if status not in {"active", "paused", "removed"}:
            raise SystemExit(f"Invalid status {status!r} for {src_id}")

        raw_min_engine = meta.get("minEngine", CURRENT_MIN_ENGINE)
        try:
            if isinstance(raw_min_engine, bool):
                raise ValueError
            min_engine = int(raw_min_engine)
        except (TypeError, ValueError):
            raise SystemExit(f"Invalid minEngine {raw_min_engine!r} for {src_id}")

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
            "minEngine": min_engine,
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
            header = text[:4000]
            key_match = SCRIPT_KEY_RE.search(header)
            if key_match:
                allowed_keys = {src_id, entry["name"]}
                if src_id.startswith("js_"):
                    allowed_keys.add(src_id[3:])
                if key_match.group(1) not in allowed_keys:
                    raise SystemExit(
                        f"{script_file} key {key_match.group(1)!r} does not match source id/name for {src_id}"
                    )
            version_match = SCRIPT_VERSION_RE.search(header)
            if version_match and version_match.group(1) != entry["version"]:
                print(
                    f"warning: {src_id}: meta version {entry['version']} != script version {version_match.group(1)}",
                    file=sys.stderr,
                )
            verify_script_scan(src_id, text, baseline)
            entry["script"] = f"sources/{src_id}/script.js"
            entry["sha256"] = hashlib.sha256(raw).hexdigest()
            entry["size"] = len(raw)

        entries.append(entry)

    if not entries:
        raise SystemExit("No sources found under v6/sources")
    return entries


def check_version_monotonic(sources: list[dict], previous: dict) -> None:
    previous_sources = previous.get("sources") if isinstance(previous, dict) else None
    if not isinstance(previous_sources, list):
        return
    prev_versions = {
        str(entry.get("id")): str(entry.get("version", "0"))
        for entry in previous_sources
        if isinstance(entry, dict)
    }
    for entry in sources:
        old = prev_versions.get(entry["id"])
        if old is not None and version_key(entry["version"]) < version_key(old):
            raise SystemExit(f"Version regression for {entry['id']}: {old} -> {entry['version']}")


def _validate_concrete_host(raw: str, context: str) -> str:
    host = raw.strip().rstrip(".").lower()
    if not host or len(host) > 253 or "." not in host:
        raise SystemExit(f"Invalid hostname {raw!r} in {context}")
    if host == "localhost" or host.endswith(".localhost") or host.endswith(".local"):
        raise SystemExit(f"Local hostname {raw!r} is not allowed in {context}")
    if ":" in host or IPV4_LITERAL_RE.match(host):
        raise SystemExit(f"IP literal {raw!r} is not allowed in {context}")
    if not all(HOST_LABEL_RE.match(label) for label in host.split(".")):
        raise SystemExit(f"Invalid hostname label in {raw!r} ({context})")
    return host


def _validate_host_pattern(raw: str, context: str) -> str:
    pattern = raw.strip().rstrip(".").lower()
    if not pattern or pattern == "*":
        raise SystemExit(f"Invalid host pattern {raw!r} in {context}")
    if pattern.startswith("*."):
        suffix = pattern[2:]
        if "*" in suffix:
            raise SystemExit(f"Multiple wildcards are not allowed in {raw!r} ({context})")
        return "*." + _validate_concrete_host(suffix, context)
    if "*" in pattern:
        raise SystemExit(f"Wildcard must be a single leading '*.' label: {raw!r} ({context})")
    return _validate_concrete_host(pattern, context)


def _validate_public_ip(raw: str, context: str) -> str:
    text = raw.strip().lstrip("[").rstrip("]")
    try:
        addr = ipaddress.ip_address(text)
    except ValueError as exc:
        raise SystemExit(f"Invalid IP literal {raw!r} in {context}: {exc}")
    check_addr = addr.ipv4_mapped if isinstance(addr, ipaddress.IPv6Address) and addr.ipv4_mapped else addr
    if (
        not check_addr.is_global
        or check_addr.is_private
        or check_addr.is_loopback
        or check_addr.is_link_local
        or check_addr.is_multicast
        or check_addr.is_reserved
        or check_addr.is_unspecified
    ):
        raise SystemExit(f"Non-public IP address {raw!r} is not allowed in {context}")
    if isinstance(check_addr, ipaddress.IPv4Address) and check_addr in ipaddress.IPv4Network("100.64.0.0/10"):
        raise SystemExit(f"CGNAT IP address {raw!r} is not allowed in {context}")
    return raw.strip()


def validate_direct_routes_bytes(raw: bytes, previous_ref: dict | None = None) -> dict:
    if b"\r" in raw:
        raise SystemExit("v6/direct-routes.json contains CR bytes; run tools/build_v6.py")
    if len(raw) == 0 or len(raw) > MAX_DIRECT_ROUTES_BYTES:
        raise SystemExit(f"Invalid direct-routes.json size ({len(raw)} bytes)")
    try:
        data = json.loads(raw.decode("utf-8"))
    except Exception as exc:
        raise SystemExit(f"Invalid direct-routes.json JSON: {exc}")
    if not isinstance(data, dict):
        raise SystemExit("direct-routes.json root must be an object")
    if data.get("schema") != DIRECT_ROUTES_SCHEMA:
        raise SystemExit(f"Invalid direct-routes schema: {data.get('schema')!r}")
    revision = data.get("revision")
    if isinstance(revision, bool) or not isinstance(revision, int) or revision < 1:
        raise SystemExit(f"Invalid direct-routes revision: {revision!r}")
    if isinstance(previous_ref, dict):
        prev_rev = previous_ref.get("revision")
        if isinstance(prev_rev, int) and not isinstance(prev_rev, bool) and revision < prev_rev:
            raise SystemExit(f"Direct routes revision regression: {prev_rev} -> {revision}")

    routes = data.get("routes")
    if not isinstance(routes, list) or not (1 <= len(routes) <= 128):
        raise SystemExit("direct-routes.json routes must be a non-empty list (1..128)")

    seen_ids: set[str] = set()
    for idx, entry in enumerate(routes):
        if not isinstance(entry, dict):
            raise SystemExit(f"direct-routes.json routes[{idx}] must be an object")
        route_id = entry.get("id")
        if not isinstance(route_id, str) or not SAFE_ROUTE_ID_RE.match(route_id):
            raise SystemExit(f"Invalid route id {route_id!r} at index {idx}")
        if route_id in seen_ids:
            raise SystemExit(f"Duplicate route id {route_id!r}")
        seen_ids.add(route_id)

        if "verifyCertificates" in entry and entry["verifyCertificates"] is not True:
            raise SystemExit(f"Route {route_id!r} cannot disable verifyCertificates")
        mode = entry.get("mode", "fallback")
        if not isinstance(mode, str) or mode.strip().lower() not in {"replace", "fallback"}:
            raise SystemExit(f"Invalid mode {mode!r} for route {route_id!r}")
        quic_enabled = entry.get("quicEnabled", False)
        if not isinstance(quic_enabled, bool):
            raise SystemExit(f"quicEnabled must be boolean for route {route_id!r}")

        hosts = entry.get("hosts")
        if not isinstance(hosts, list) or not (1 <= len(hosts) <= 64):
            raise SystemExit(f"Route {route_id!r} hosts must contain 1..64 strings")
        for h in hosts:
            if not isinstance(h, str) or not h.strip():
                raise SystemExit(f"Route {route_id!r} contains invalid host entry {h!r}")
            _validate_host_pattern(h, f"route {route_id} hosts")

        edge_ips = entry.get("edgeIps")
        if not isinstance(edge_ips, list) or not (1 <= len(edge_ips) <= 16):
            raise SystemExit(f"Route {route_id!r} edgeIps must contain 1..16 strings")
        for ip in edge_ips:
            if not isinstance(ip, str) or not ip.strip():
                raise SystemExit(f"Route {route_id!r} contains invalid edgeIp {ip!r}")
            _validate_public_ip(ip, f"route {route_id} edgeIps")

        if "quicHints" in entry and entry["quicHints"] is not None:
            hints = entry["quicHints"]
            if not isinstance(hints, list) or len(hints) > 64:
                raise SystemExit(f"Route {route_id!r} quicHints must be a list (<=64)")
            for h in hints:
                if not isinstance(h, str) or not h.strip():
                    raise SystemExit(f"Route {route_id!r} contains invalid quicHint {h!r}")
                _validate_concrete_host(h, f"route {route_id} quicHints")

    return {
        "path": "direct-routes.json",
        "revision": revision,
        "sha256": hashlib.sha256(raw).hexdigest(),
        "size": len(raw),
    }


def build_direct_routes_ref(normalize: bool = True, previous: dict | None = None) -> dict | None:
    if not DIRECT_ROUTES_PATH.is_file():
        return None
    raw = DIRECT_ROUTES_PATH.read_bytes()
    lf = raw.replace(b"\r\n", b"\n").replace(b"\r", b"\n")
    if normalize and raw != lf:
        DIRECT_ROUTES_PATH.write_bytes(lf)
        raw = lf
    prev_ref = previous.get("directRoutes") if isinstance(previous, dict) else None
    return validate_direct_routes_bytes(raw, previous_ref=prev_ref)


def build_manifest(
    bump: bool = False, normalize: bool = True, *, publication_date: date | None = None,
) -> dict:
    sources = build_sources_payload(normalize=normalize)
    previous = {}
    if MANIFEST_PATH.is_file():
        previous = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    check_version_monotonic(sources, previous)
    direct_routes = build_direct_routes_ref(normalize=normalize, previous=previous)

    prev_revision = int(previous.get("revision", 0) or 0)
    prev_sources = previous.get("sources")
    prev_routes = previous.get("directRoutes")
    previous_label = previous.get("displayVersion")
    # Adding a label changes exact manifest bytes. Advance the numeric
    # revision during migration as older clients reject equivocation.
    unchanged = (prev_revision >= 1 and prev_sources == sources and
                 prev_routes == direct_routes and previous_label is not None and
                 previous.get("schema") == SCHEMA_V6 and
                 previous.get("minEngine") == CURRENT_MIN_ENGINE and not bump)
    revision = prev_revision if unchanged else max(1, prev_revision + 1)
    display_version = publication_label(
        previous_label, changed=not unchanged, today=publication_date,
    )

    manifest = {
        "schema": SCHEMA_V6,
        "minEngine": CURRENT_MIN_ENGINE,
        "revision": revision,
        "displayVersion": display_version,
        "sources": sources,
    }
    if direct_routes is not None:
        manifest["directRoutes"] = direct_routes
    return manifest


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
        print(f"OK: {MANIFEST_PATH} matches {len(manifest['sources'])} sources (version {manifest['displayVersion']}, rev {manifest['revision']})")
        return 0

    # A noncanonical rewrite also changes the digest seen by installed
    # clients. Never rewrite a manifest under an already published revision.
    if MANIFEST_PATH.is_file():
        current_bytes = MANIFEST_PATH.read_bytes()
        current_revision = json.loads(current_bytes.decode("utf-8")).get("revision")
        if current_bytes != encoded_bytes and current_revision == manifest["revision"]:
            manifest = build_manifest(bump=True)
            encoded_bytes = (json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode("utf-8")

    V6_DIR.mkdir(parents=True, exist_ok=True)
    MANIFEST_PATH.write_bytes(encoded_bytes)
    print(f"Wrote {MANIFEST_PATH} with {len(manifest['sources'])} sources (version {manifest['displayVersion']}, rev {manifest['revision']})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
