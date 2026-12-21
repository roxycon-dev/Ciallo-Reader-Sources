#!/usr/bin/env python3
"""Run bounded live checks for every source with an executable v6 adapter."""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

ROOT = Path(__file__).resolve().parent.parent
V6_SOURCES = ROOT / "v6" / "sources"
V5_SOURCES = ROOT / "runtime-v5" / "sources"
RUNNER = ROOT / "tools" / "venera_node_runner.mjs"
DEFAULT_ASSETS = Path(os.environ.get("VENERA_APP_ASSETS", ROOT / "tools" / "app-assets"))
MAX_WORKERS = 1
SOURCE_TIMEOUT_SECONDS = 120
# These are search terms, not expected titles. New source IDs are discovered
# from the tree automatically and use the per-kind fallback below.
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
    "js_nineteen": "姐",
    "js_pufei": "斗破",
    "js_vomic": "魔女",
    "js_xipi": "魔女",
}

FALLBACK_KEYWORDS = {
    "novel": "斗破苍穹",
    "comic": "one piece",
    "ebook": "Harry Potter",
}


def _redact_urls(text: str) -> str:
    def replace(match: re.Match[str]) -> str:
        raw = match.group(0)
        parts = urlsplit(raw)
        netloc = parts.netloc.rsplit("@", 1)[-1]
        path = "/".join(
            "[redacted]" if len(segment) > 32 or re.fullmatch(r"[a-fA-F0-9]{24,}", segment) else segment
            for segment in parts.path.split("/")
        )
        if not parts.query:
            return urlunsplit((parts.scheme, netloc, path, "", parts.fragment))
        query = "&".join(f"{item.split('=', 1)[0]}=[redacted]" for item in parts.query.split("&"))
        return urlunsplit((parts.scheme, netloc, path, query, parts.fragment))

    return re.sub(r"https?://[^\s\"'<>]+", replace, text)


def discover_sources() -> list[dict]:
    """Discover the canonical v6 set plus any legacy-only source IDs."""
    inventory: dict[str, dict] = {}
    if V6_SOURCES.is_dir():
        for folder in sorted(V6_SOURCES.iterdir()):
            if not folder.is_dir():
                continue
            meta_path = folder / "meta.json"
            if not meta_path.is_file():
                inventory[folder.name] = {
                    "id": folder.name,
                    "kind": "unknown",
                    "runtime": "unknown",
                    "status": "invalid",
                    "metadata_error": f"missing {meta_path.relative_to(ROOT)}",
                }
                continue
            try:
                meta = json.loads(meta_path.read_text(encoding="utf-8"))
                if not isinstance(meta, dict) or meta.get("id") != folder.name:
                    raise ValueError("metadata ID does not match directory")
                inventory[folder.name] = {
                    "id": folder.name,
                    "kind": meta.get("kind", "unknown"),
                    "runtime": meta.get("runtime", "unknown"),
                    "status": meta.get("status", "active"),
                    "loginRequired": bool(meta.get("loginRequired", False)),
                    "supportsDownload": bool(meta.get("supportsDownload", True)),
                    "supportsInlineArtwork": bool(meta.get("supportsInlineArtwork", False)),
                    "supportsWholeBookEpub": bool(meta.get("supportsWholeBookEpub", meta.get("kind") == "novel")),
                    "version": meta.get("version"),
                }
            except (OSError, ValueError, json.JSONDecodeError) as exc:
                inventory[folder.name] = {
                    "id": folder.name,
                    "kind": "unknown",
                    "runtime": "unknown",
                    "status": "invalid",
                    "metadata_error": str(exc),
                }

    if V5_SOURCES.is_dir():
        for folder in sorted(V5_SOURCES.iterdir()):
            if folder.is_dir() and folder.name not in inventory:
                inventory[folder.name] = {
                    "id": folder.name,
                    "kind": "unknown",
                    "runtime": "runtime-v5-only",
                    "status": "blocked",
                    "blocker": "legacy-only source has no v6 live adapter",
                }
    return [inventory[source_id] for source_id in sorted(inventory)]


def _required_assets_available(assets_dir: Path) -> bool:
    return all((assets_dir / name).is_file() for name in (
        "_venera_.js",
        "source_responses.js",
        "comic_metadata.js",
    ))


def _check(ok: bool, evidence: dict | None = None, reason: str | None = None) -> dict:
    result = {"status": "passed" if ok else "failed"}
    if evidence:
        result["evidence"] = evidence
    if reason:
        result["reason"] = reason
    return result


def _summarize_result(meta: dict, data: dict) -> dict:
    source_id = meta["id"]
    kind = meta["kind"]
    checks: dict[str, dict] = {}
    search = data.get("search") or {}
    detail = data.get("detail") or {}
    read = data.get("read") or {}
    download = data.get("download") or {}
    trace = data.get("requestTrace", [])[:40]
    challenge_page = bool(read.get("challengePage"))
    blocker_evidence = []
    for request in trace:
        status = request.get("status")
        preview = str(request.get("preview") or "")
        error = str(request.get("error") or "")
        if status in {401, 403, 429} or isinstance(status, int) and status >= 500:
            blocker_evidence.append({
                "statusCode": status,
                "url": request.get("url"),
                "reason": "Authentication, access restriction, rate limit, or upstream server error",
            })
        elif re.search(r"captcha|verify you are human|sign[ -]?in|required login|login required|验证码|安全验证|请先登录|登录后阅读", preview, re.I):
            blocker_evidence.append({
                "statusCode": status,
                "url": request.get("url"),
                "reason": "Response appears to be a login, verification, or CAPTCHA page",
            })
        elif re.search(r"ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|fetch failed|socket hang up", error, re.I):
            blocker_evidence.append({
                "url": request.get("url"),
                "reason": "Network transport failed",
            })

    checks["search"] = _check(
        isinstance(search.get("count"), int)
        and search["count"] > 0
        and bool(search.get("firstId"))
        and bool(search.get("firstTitle")),
        {"resultCount": search.get("count", 0), "page": 1},
        "No non-empty, identified search result",
    )
    checks["detail_and_catalog"] = _check(
        bool(detail.get("title")) and int(detail.get("chapters") or 0) > 0,
        {
            "titlePresent": bool(detail.get("title")),
            "chapterCount": detail.get("chapters", 0),
            "volumeCount": detail.get("chapterGroups", 0),
        },
        "Detail title or chapter catalog is empty",
    )

    if kind == "novel":
        if read.get("challengePage"):
            checks["online_read"] = {
                "status": "blocked",
                "reason": "Reader returned a login, verification, or CAPTCHA page",
            }
        else:
            checks["online_read"] = _check(
                bool(read.get("ok")) and int(read.get("length") or 0) > 20 and bool(read.get("sha256")),
                {"characterCount": read.get("length", 0), "sha256": read.get("sha256")},
                "Reader returned no verifiable text",
            )
        if challenge_page:
            checks["original_download"] = {
                "status": "blocked",
                "reason": "Reader returned a login, verification, or CAPTCHA page",
            }
        elif meta.get("supportsDownload", True):
            valid_download = (
                download.get("mode") == "direct"
                and download.get("status") == 200
                and int(download.get("bytes") or 0) > 0
                and bool(download.get("validEpub"))
            )
            checks["original_download"] = _check(
                valid_download,
                {
                    "statusCode": download.get("status"),
                    "bytes": download.get("bytes", 0),
                    "format": download.get("format"),
                    "containerValid": bool(download.get("validEpub")),
                    "sha256": download.get("sha256"),
                },
                "No valid source-provided EPUB was downloaded",
            )
        else:
            checks["original_download"] = {
                "status": "not_supported",
                "reason": "Source metadata declares download unsupported",
            }
    elif kind == "comic":
        images = int(read.get("images") or 0)
        checks["online_read"] = _check(
            images > 0,
            {"pageCount": images},
            "Chapter returned no image pages",
        )
        image_info = download.get("imageInfo") or {}
        checks["original_image_download"] = _check(
            images > 0
            and download.get("status") == 200
            and bool(download.get("validImage"))
            and int(download.get("bytes") or 0) >= 512,
            {
                "statusCode": download.get("status"),
                "bytes": download.get("bytes", 0),
                "imageFormat": image_info.get("format"),
                "dimensions": [image_info.get("width"), image_info.get("height")] if image_info.get("width") else None,
                "sha256": download.get("sha256"),
            },
            "Downloaded page is not a complete, non-empty image response",
        )
        checks["original_image_quality"] = {
            "status": "blocked",
            "reason": "A generic image fetch cannot prove the source returned the original rather than a high-resolution thumbnail",
        }
    else:
        checks["online_read_or_file"] = {
            "status": "blocked",
            "reason": f"No live adapter for source kind {kind!r}",
        }

    optional = data.get("optionalFeatures") or {}
    if optional.get("discovery") or optional.get("pagination") or meta.get("supportsInlineArtwork"):
        checks["optional_features"] = {
            "status": "blocked",
            "reason": "Source advertises or implements optional features not exercised by this runner",
            "evidence": {
                "discovery": bool(optional.get("discovery")),
                "pagination": bool(optional.get("pagination")),
                "inlineArtwork": bool(meta.get("supportsInlineArtwork")),
            },
        }

    if data.get("error"):
        checks["runtime"] = {
            "status": "failed",
            "reason": _redact_urls(str(data["error"]))[:500],
        }
    if blocker_evidence:
        checks["access_or_upstream"] = {
            "status": "blocked",
            "reason": "Do not attempt an automated repair for an access or upstream blocker",
            "evidence": blocker_evidence[:8],
        }
        for check in checks.values():
            if check["status"] == "failed":
                check["status"] = "blocked"
                check["reason"] = "Access or upstream availability prevented this check"

    statuses = {check["status"] for check in checks.values()}
    if blocker_evidence or challenge_page:
        overall = "blocked"
    elif statuses & {"failed"}:
        overall = "failed"
    elif statuses & {"blocked"}:
        overall = "blocked"
    else:
        overall = "passed"
    return {
        "id": source_id,
        "kind": kind,
        "version": meta.get("version"),
        "runtime": meta.get("runtime"),
        "supportsDownload": bool(meta.get("supportsDownload", True)),
        "supportsInlineArtwork": bool(meta.get("supportsInlineArtwork", False)),
        "status": overall,
        "checks": checks,
        "requestTrace": trace,
    }


def _report_source(source: dict) -> dict:
    checks = {
        name: check.get("status", "blocked")
        for name, check in sorted((source.get("checks") or {}).items())
        if isinstance(check, dict)
    }
    report = {
        "id": source["id"],
        "kind": source.get("kind", "unknown"),
        "runtime": source.get("runtime", "unknown"),
        "status": source["status"],
        "checks": checks,
    }
    reason = str(source.get("reason") or "")
    if "Venera runtime assets are unavailable" in reason:
        report["blocker"] = "runtime_assets_unavailable"
    elif "Native adapter cannot be executed" in reason:
        report["blocker"] = "native_runtime_unavailable"
    elif "requires user authentication" in reason:
        report["blocker"] = "authentication_required"
    elif "legacy-only source" in reason:
        report["blocker"] = "legacy_adapter_unavailable"
    elif "missing" in reason and "meta.json" in reason:
        report["blocker"] = "invalid_metadata"
    elif source["status"] == "blocked" and reason:
        report["blocker"] = "environment_or_capability_blocked"
    return report


def _check_status_counts(sources: list[dict]) -> dict:
    counts: dict[str, dict[str, int]] = {}
    for source in sources:
        for name, status in source.get("checks", {}).items():
            by_status = counts.setdefault(name, {})
            by_status[status] = by_status.get(status, 0) + 1
    return {name: counts[name] for name in sorted(counts)}


def audit_one(meta: dict, assets_dir: Path, timeout: int) -> dict:
    source_id = meta["id"]
    status = meta.get("status", "active")
    if status == "removed":
        return {"id": source_id, "kind": meta["kind"], "status": "not_applicable", "reason": "Source is removed"}
    if status != "active":
        return {"id": source_id, "kind": meta["kind"], "status": "blocked", "reason": f"Source status is {status!r}"}
    if meta.get("runtime") != "js":
        return {
            "id": source_id,
            "kind": meta["kind"],
            "runtime": meta.get("runtime"),
            "status": "blocked",
            "reason": "Native adapter cannot be executed outside the Android app runtime",
        }
    if meta.get("loginRequired"):
        return {
            "id": source_id,
            "kind": meta["kind"],
            "runtime": meta.get("runtime"),
            "status": "blocked",
            "reason": "Source requires user authentication; automated checks will not bypass login",
        }
    if not _required_assets_available(assets_dir):
        return {
            "id": source_id,
            "kind": meta["kind"],
            "runtime": meta.get("runtime"),
            "status": "blocked",
            "reason": "Venera runtime assets are unavailable; set VENERA_APP_ASSETS",
        }

    keyword = SEARCH_KEYWORDS.get(source_id, FALLBACK_KEYWORDS.get(meta["kind"], ""))
    if not keyword:
        return {"id": source_id, "kind": meta["kind"], "runtime": meta.get("runtime"), "status": "blocked", "reason": "No generic search term for source kind"}
    try:
        proc = subprocess.run(
            ["node", str(RUNNER), str(V6_SOURCES / source_id / "script.js"), "e2e", keyword, meta["kind"]],
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=timeout,
            env={**os.environ, "VENERA_APP_ASSETS": str(assets_dir)},
        )
    except subprocess.TimeoutExpired:
        return {"id": source_id, "kind": meta["kind"], "runtime": meta.get("runtime"), "status": "failed", "reason": f"Source run timed out after {timeout}s"}

    if proc.returncode != 0:
        error = proc.stderr.strip() or f"runner exited {proc.returncode}"
        return {
            "id": source_id,
            "kind": meta["kind"],
            "runtime": meta.get("runtime"),
            "status": "failed",
            "reason": _redact_urls(error)[:500],
        }
    try:
        data = json.loads(proc.stdout)
    except json.JSONDecodeError as exc:
        return {
            "id": source_id,
            "kind": meta["kind"],
            "runtime": meta.get("runtime"),
            "status": "failed",
            "reason": f"Runner returned invalid JSON: {exc}",
        }
    return _summarize_result(meta, data)


def _write_step_summary(report: dict, output: Path) -> None:
    def cell(value: str) -> str:
        return value.replace("|", "\\|").replace("\r", " ").replace("\n", " ").replace("`", "'")

    lines = [
        "## Read-only source health",
        "",
        f"- Sources: **{report['summary']['total']}**",
        f"- Passed: **{report['summary']['passed']}**",
        f"- Failed: **{report['summary']['failed']}**",
        f"- Blocked: **{report['summary']['blocked']}**",
        f"- Not applicable: **{report['summary']['not_applicable']}**",
        "",
        "### Check status counts",
        "",
        "| Check | Passed | Failed | Blocked | Not supported |",
        "| --- | ---: | ---: | ---: | ---: |",
    ]
    for name, counts in report.get("check_status_counts", {}).items():
        lines.append(
            f"| {name} | {counts.get('passed', 0)} | {counts.get('failed', 0)} "
            f"| {counts.get('blocked', 0)} | {counts.get('not_supported', 0)} |"
        )
    lines.extend([
        "",
        "| Source | Kind | Status | Check statuses |",
        "| --- | --- | --- | --- |",
    ])
    for source in report["sources"]:
        details = "; ".join(f"{name}: {status}" for name, status in source.get("checks", {}).items())
        if source.get("blocker"):
            details = source["blocker"]
        lines.append(
            f"| `{cell(str(source['id']))}` | {cell(str(source.get('kind', 'unknown')))} "
            f"| {source['status']} | {cell(details)} |"
        )
    with output.open("a", encoding="utf-8") as file:
        file.write("\n".join(lines) + "\n")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", action="append", default=[], help="Run one source ID (repeatable); default is every discovered source")
    parser.add_argument("--output", type=Path, default=Path("source-health-results.json"))
    parser.add_argument("--assets-dir", type=Path, default=DEFAULT_ASSETS)
    parser.add_argument("--workers", type=int, default=MAX_WORKERS)
    parser.add_argument("--timeout", type=int, default=SOURCE_TIMEOUT_SECONDS)
    args = parser.parse_args(argv)
    if args.workers < 1 or args.workers > 2:
        parser.error("--workers must be between 1 and 2 to limit upstream load")
    if args.timeout < 10 or args.timeout > 180:
        parser.error("--timeout must be between 10 and 180 seconds")

    inventory = discover_sources()
    if args.source:
        wanted = set(args.source)
        known = {item["id"] for item in inventory}
        unknown = wanted - known
        if unknown:
            parser.error(f"unknown source ID(s): {', '.join(sorted(unknown))}")
        inventory = [item for item in inventory if item["id"] in wanted]

    sources: list[dict] = []
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        futures = {
            pool.submit(audit_one, meta, args.assets_dir, args.timeout): meta
            for meta in inventory
            if "blocker" not in meta and "metadata_error" not in meta
        }
        sources.extend(
            {
                "id": meta["id"],
                "kind": meta.get("kind", "unknown"),
                "status": "blocked",
                "reason": meta.get("blocker") or meta.get("metadata_error"),
            }
            for meta in inventory
            if "blocker" in meta or "metadata_error" in meta
        )
        for future in as_completed(futures):
            sources.append(future.result())

    sources.sort(key=lambda result: result["id"])
    summary = {
        "total": len(sources),
        "passed": sum(result["status"] == "passed" for result in sources),
        "failed": sum(result["status"] == "failed" for result in sources),
        "blocked": sum(result["status"] == "blocked" for result in sources),
        "not_applicable": sum(result["status"] == "not_applicable" for result in sources),
    }
    report_sources = [_report_source(source) for source in sources]
    report = {
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "summary": summary,
        "check_status_counts": _check_status_counts(report_sources),
        "sources": report_sources,
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(
        "Source health:",
        f"total={summary['total']}",
        f"passed={summary['passed']}",
        f"failed={summary['failed']}",
        f"blocked={summary['blocked']}",
        f"not_applicable={summary['not_applicable']}",
    )
    step_summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if step_summary:
        _write_step_summary(report, Path(step_summary))
    return 0 if summary["failed"] == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
