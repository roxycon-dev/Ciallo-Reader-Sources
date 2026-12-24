#!/usr/bin/env python3
"""Fetch a hash-pinned Venera runtime archive for live source checks."""

from __future__ import annotations

import hashlib
import io
import os
import re
import sys
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

MAX_ARCHIVE_BYTES = 128 * 1024 * 1024
MAX_ASSET_BYTES = 16 * 1024 * 1024
REQUIRED_ASSETS = (
    "_venera_.js",
    "source_responses.js",
    "comic_metadata.js",
    "discover_bridge.js",
    "wnacg_info.js",
    "jm_response.js",
)


def _read_archive(url: str, expected_hash: str, token: str | None) -> bytes:
    if not url.startswith("https://"):
        raise ValueError("Venera runtime archive URL must use HTTPS")
    if not re.fullmatch(r"[a-fA-F0-9]{64}", expected_hash):
        raise ValueError("VENERA_APP_ASSETS_SHA256 must be a 64-character SHA-256 digest")
    headers = {"User-Agent": "Ciallo-Reader-Sources-health-check"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    request = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(request, timeout=60) as response:
        if not response.geturl().startswith("https://"):
            raise ValueError("Archive redirected to a non-HTTPS URL")
        chunks = bytearray()
        while chunk := response.read(1024 * 1024):
            chunks.extend(chunk)
            if len(chunks) > MAX_ARCHIVE_BYTES:
                raise ValueError("Venera runtime archive exceeds the 128 MiB limit")
    actual_hash = hashlib.sha256(chunks).hexdigest()
    if actual_hash.lower() != expected_hash.lower():
        raise ValueError("Venera runtime archive SHA-256 does not match the configured digest")
    return bytes(chunks)


def extract_assets(archive: bytes, destination: Path) -> None:
    with zipfile.ZipFile(io.BytesIO(archive)) as bundle:
        entries: dict[str, list[zipfile.ZipInfo]] = {name: [] for name in REQUIRED_ASSETS}
        for info in bundle.infolist():
            name = Path(info.filename).name
            if name in entries and not info.is_dir():
                entries[name].append(info)

        missing = [name for name, matches in entries.items() if len(matches) != 1]
        if missing:
            raise ValueError(f"Archive must contain exactly one copy of each required asset: {', '.join(missing)}")

        destination.mkdir(parents=True, exist_ok=True)
        for name, matches in entries.items():
            info = matches[0]
            mode = (info.external_attr >> 16) & 0o170000
            if mode == 0o120000:
                raise ValueError(f"Refusing symbolic-link runtime asset: {name}")
            if info.file_size > MAX_ASSET_BYTES:
                raise ValueError(f"Runtime asset exceeds 16 MiB limit: {name}")
            content = bundle.read(info)
            if len(content) != info.file_size:
                raise ValueError(f"Runtime asset size mismatch: {name}")
            (destination / name).write_bytes(content)


def main() -> int:
    url = os.environ.get("VENERA_APP_ASSETS_URL", "")
    digest = os.environ.get("VENERA_APP_ASSETS_SHA256", "")
    if not url or not digest:
        print("Venera runtime archive is not configured; live checks will be reported as blocked.", file=sys.stderr)
        return 2
    try:
        archive = _read_archive(url, digest, os.environ.get("VENERA_APP_ASSETS_TOKEN"))
        destination_value = os.environ.get("VENERA_APP_ASSETS", "")
        if not destination_value:
            raise ValueError("VENERA_APP_ASSETS must point to a destination directory")
        destination = Path(destination_value)
        extract_assets(archive, destination)
    except urllib.error.URLError:
        print("Unable to download the configured Venera runtime archive.", file=sys.stderr)
        return 1
    except (OSError, ValueError, zipfile.BadZipFile) as exc:
        print(f"Unable to prepare Venera runtime assets: {exc}", file=sys.stderr)
        return 1
    print(f"Loaded hash-verified Venera runtime assets into {destination}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
