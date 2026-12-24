#!/usr/bin/env python3
"""Audit the v6 native-source ownership boundary without making site requests.

The v1.9.15-based App candidate fetches/materializes JS entries only; a companion script next
to a native meta.json is therefore not the installed adapter. Exact, reviewed
Git blob identities for that App's native registration code are checked before
reporting a static contract pass. This cannot prove Android execution, search,
reading, discovery or downloads; the live checks always remain blocked here.
"""

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

PINNED_APP_COMMIT = "e4f98f19c466584eb886e45e58c826d1d449ced1"
JAVA = "app/src/main/java/com/example/"
APP_BLOBS = {
    "library/LibraryViewModel.kt": "039eea598324590cdf74adf18cd59bf7deab6a29",
    "source/SourceManager.kt": "f51eb9205dad31aac706050593a0d1d02ae4ce8a",
    "source/sync/UnifiedSourceRepoFetcher.kt": "9ae4170803a1f97e063999b647d6602edabf986a",
    "source/sync/UnifiedSourceRepoRegistry.kt": "09e4664c56edbf989c336a99c1604a5e56a5a27f",
    "source/sync/ManagedSourceCatalog.kt": "906a26ed2c3ace562dd726bb75e5d9711fedcf76",
    "source/impl/AliceSwSource.kt": "f7a1f4fa6629b8a7fc9ece7426eccd09e4f8eb3a",
    "source/impl/AutoNovelSource.kt": "2334033bdc68227654aedc252bf6b1106128efa0",
    "source/impl/IxdzsSource.kt": "942797994e714b1345b1a5a51430aa866fdef73c",
    "source/impl/MangaDexSource.kt": "a3bf820be2268fa9e226119a13e27421524ba720",
    "source/impl/PixivSource.kt": "e002c84937dd499e14884b7e1cd4f48e9ece7f9a",
    "source/impl/PublicNovelSource.kt": "cd2c72e52e660fb3e21747761d7f3e484e923537",
    "source/impl/WebNovelSource.kt": "584226d13e935b6fadc5802700c6b9d45335cffe",
    "source/impl/Wenku8LibrarySource.kt": "9120207b1a02aa486adc42855e695a3fc3b1f86a",
    "source/impl/XbookcnSource.kt": "146906880d86516b7afc34acd659b6f38f453972",
    "source/zlibrary/ZLibrarySource.kt": "5307515a35544f336d03f60fd45e40fd8f4ffad9",
}
COMMON = (
    "library/LibraryViewModel.kt",
    "source/SourceManager.kt",
    "source/sync/UnifiedSourceRepoFetcher.kt",
    "source/sync/UnifiedSourceRepoRegistry.kt",
    "source/sync/ManagedSourceCatalog.kt",
)
# Reviewed against the exact blobs above: LibraryViewModel registers direct
# native classes plus PublicNovelSources.all and additionalNovelSources;
# the latter calls WebNovelSources.all. These are NOT JS adapters.
NATIVE_REGISTRATION = {
    "alicesw": ("novel", "source/impl/AliceSwSource.kt"),
    "auto_novel": ("novel", "source/impl/AutoNovelSource.kt"),
    "biquge_co": ("novel", "source/impl/WebNovelSource.kt"),
    "dingdian888": ("novel", "source/impl/WebNovelSource.kt"),
    "ihuaben": ("novel", "source/impl/PublicNovelSource.kt"),
    "ixdzs8": ("novel", "source/impl/IxdzsSource.kt"),
    "mangadex": ("comic", "source/impl/MangaDexSource.kt"),
    "pixiv": ("comic", "source/impl/PixivSource.kt"),
    "quanben": ("novel", "source/impl/PublicNovelSource.kt"),
    "sfacg": ("novel", "source/impl/PublicNovelSource.kt"),
    "sudugu": ("novel", "source/impl/WebNovelSource.kt"),
    "wenku8_library": ("novel", "source/impl/Wenku8LibrarySource.kt"),
    "xbookcn": ("novel", "source/impl/XbookcnSource.kt"),
    "zlibrary": ("ebook", "source/zlibrary/ZLibrarySource.kt"),
}


def git_blob_id(raw: bytes) -> str:
    return hashlib.sha1(b"blob " + str(len(raw)).encode("ascii") + b"\0" + raw).hexdigest()


def _check(status: str, reason: str) -> dict:
    return {"status": status, "reason": reason}


def _entry_for_id(manifest_path: Path, source_id: str) -> dict | None:
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if not isinstance(manifest, dict) or manifest.get("schema") != "ciallo-source-repo/v6":
        raise ValueError("invalid v6 manifest schema")
    entries = manifest.get("sources")
    if not isinstance(entries, list):
        raise ValueError("invalid v6 manifest sources")
    matches = [obj for obj in entries if isinstance(obj, dict) and obj.get("id") == source_id]
    return matches[0] if len(matches) == 1 else None


def audit_native_contract(meta: dict, manifest_path: Path, app_checkout: Path | None = None) -> dict:
    """Return a redaction-safe health result; no network or script execution."""
    source_id, kind = meta["id"], meta["kind"]
    result = {"id": source_id, "kind": kind, "runtime": "native", "status": "blocked", "checks": {}}
    checks = result["checks"]
    if meta.get("status", "active") == "removed":
        return {**result, "status": "not_applicable", "reason": "Source is removed"}
    if meta.get("status", "active") != "active":
        return {**result, "reason": "Source is not active"}
    try:
        entry = _entry_for_id(manifest_path, source_id)
    except (ValueError, OSError):
        checks["native_manifest_route"] = _check("failed", "Invalid or unreadable v6 manifest")
    else:
        if (
            entry is None or meta.get("runtime") != "native"
            or entry.get("kind") != kind or entry.get("runtime") != "native"
            or entry.get("status", "active") != "active"
            or any(field in entry for field in ("script", "sha256", "size"))
        ):
            checks["native_manifest_route"] = _check("failed", "Native metadata and published manifest route disagree")
        else:
            checks["native_manifest_route"] = _check(
                "passed", "Manifest declares native ownership and does not publish a JS script"
            )
    companion = manifest_path.parent / "sources" / source_id / "script.js"
    checks["native_companion_script_live"] = _check(
        "not_supported",
        "Companion script exists but is not loaded by native route"
        if companion.is_file() else "Native route has no companion JS script",
    )
    registration = NATIVE_REGISTRATION.get(source_id)
    if registration is None or registration[0] != kind:
        checks["native_app_registration_contract"] = _check(
            "blocked", "No reviewed native registration for this ID and kind at the pinned App commit"
        )
    elif app_checkout is None:
        checks["native_app_registration_contract"] = _check(
            "blocked", "Pinned App native registration files are not available"
        )
    else:
        try:
            matched = all(
                git_blob_id((app_checkout / JAVA / name).read_bytes()) == APP_BLOBS[name]
                for name in (*COMMON, registration[1])
            )
        except OSError:
            matched = False
        checks["native_app_registration_contract"] = (
            _check("passed", "Pinned native registration and JS-only materializer contract verified (static)")
            if matched else _check("blocked", "Native registration files missing or differ from reviewed App snapshot")
        )
    for name in ("search", "detail_and_catalog", "online_read_or_file", "download", "discovery"):
        checks[name] = _check(
            "blocked",
            "Authentication is required; no credentials or bypass attempted"
            if meta.get("loginRequired") else "Native Android adapter has not been live-executed",
        )
    result["reason"] = "Native adapter cannot be executed outside the Android app runtime"
    if any(check["status"] == "failed" for check in checks.values()):
        result["status"] = "failed"
    return result


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", type=Path, required=True)
    parser.add_argument("--app-checkout", type=Path)
    args = parser.parse_args()
    manifest = json.loads(args.manifest.read_text(encoding="utf-8"))
    results = [
        audit_native_contract(entry, args.manifest, args.app_checkout)
        for entry in manifest["sources"] if entry.get("runtime") == "native"
    ]
    # Keep only reviewed IDs, statuses, and static reason strings in output.
    print(json.dumps({"pinnedAppCommit": PINNED_APP_COMMIT, "sources": results}, indent=2, ensure_ascii=False))
    return int(any(result["status"] == "failed" for result in results))


if __name__ == "__main__":
    raise SystemExit(main())
