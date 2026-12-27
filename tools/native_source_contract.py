#!/usr/bin/env python3
"""Audit the v6 native-source ownership boundary without making site requests.

The released v1.10.5 App materializes native and JS entries separately; a companion script next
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

# Existing live runner still needs the v5-compatible candidate; static
# registration and the Pixiv novel fixture use the actual released App.
PINNED_APP_COMMIT = "e4f98f19c466584eb886e45e58c826d1d449ced1"
CONTRACT_APP_COMMIT = "60cd423d6791ee1e2931a8ab83c8954076490b2a"
JAVA = "app/src/main/java/com/example/"
APP_BLOBS = {
    "library/LibraryViewModel.kt": "6ad2f30e88b42eb6ea5dc3fcee997beace59bda3",
    "source/SourceManager.kt": "f51eb9205dad31aac706050593a0d1d02ae4ce8a",
    "source/sync/UnifiedSourceRepoFetcher.kt": "efdba011980b46c78eef9528ef0ddee7ee5d4d53",
    "source/sync/UnifiedSourceRepoRegistry.kt": "428ceee39bf1ce51bdd62fb709d7c311307fa41c",
    "source/sync/ManagedSourceCatalog.kt": "7669a47f8c13ac9cef3ae02de023802708e06c92",
    "source/impl/AliceSwSource.kt": "fee1c66e2fb7298375759d7a2c3cb6bea26ed980",
    "source/impl/AutoNovelSource.kt": "2334033bdc68227654aedc252bf6b1106128efa0",
    "source/impl/IxdzsSource.kt": "942797994e714b1345b1a5a51430aa866fdef73c",
    "source/impl/MangaDexSource.kt": "6d0c44d93c9830f933c0ce9dda8d5c8fdafa65cd",
    "source/impl/PixivNovelSource.kt": "69916b2fcc84896693c590460bae49ae3a9da7cc",
    "source/impl/PixivSource.kt": "05bbb0f1ff314886c3c2364b0abf1a16ce20269a",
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
# Reviewed against the exact blobs above: UnifiedSourceMaterializer creates
# native classes via createNativeSource, PublicNovelSources and WebNovelSources.
# These are NOT JS adapters.
NATIVE_REGISTRATION = {
    "alicesw": ("novel", "source/impl/AliceSwSource.kt"),
    "auto_novel": ("novel", "source/impl/AutoNovelSource.kt"),
    "biquge_co": ("novel", "source/impl/WebNovelSource.kt"),
    "dingdian888": ("novel", "source/impl/WebNovelSource.kt"),
    "ihuaben": ("novel", "source/impl/PublicNovelSource.kt"),
    "ixdzs8": ("novel", "source/impl/IxdzsSource.kt"),
    "mangadex": ("comic", "source/impl/MangaDexSource.kt"),
    "pixiv": ("comic", "source/impl/PixivSource.kt"),
    "pixiv_novel": ("novel", "source/impl/PixivNovelSource.kt"),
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
            _check("passed", "Pinned native registration and manifest-driven materializer contract verified (static)")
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
    print(json.dumps({"pinnedAppCommit": CONTRACT_APP_COMMIT, "sources": results}, indent=2, ensure_ascii=False))
    return int(any(result["status"] == "failed" for result in results))


if __name__ == "__main__":
    raise SystemExit(main())
