#!/usr/bin/env python3
"""Package the exact Venera runtime files bundled in a pinned Ciallo Reader checkout."""

from __future__ import annotations

import argparse
import hashlib
import json
import stat
import subprocess
import sys
import zipfile
from pathlib import Path

APP_COMMIT = "e4f98f19c466584eb886e45e58c826d1d449ced1"
ASSET_DIRECTORY = Path("app/src/main/assets/venera")
ASSET_BLOBS = {
    "_venera_.js": "004fcd1d947e91bdc75bb5ade318040c33944018",
    "source_responses.js": "d62443b17ccbd6f25711eb753622d515a98614be",
    "comic_metadata.js": "d8be42387161a108684d0fa195bdf578f9abd28f",
    "discover_bridge.js": "d0851a4b01ebc514d870619fa8c77a750a469726",
    "wnacg_info.js": "2a3b19ffbd57a14c38675e99c65be16ad2d1bb74",
    "jm_response.js": "8097c264928e049ff5e4f18392c1c33104f2ee87",
}


def _git(app_checkout: Path, *args: str) -> str:
    return subprocess.run(
        ["git", "-C", str(app_checkout), *args],
        check=True,
        capture_output=True,
        text=True,
    ).stdout.strip()


def create_archive(app_checkout: Path, archive_path: Path, assets_dir: Path) -> dict:
    if _git(app_checkout, "rev-parse", "HEAD") != APP_COMMIT:
        raise ValueError(f"Ciallo Reader checkout must be pinned to {APP_COMMIT}")

    assets = {}
    for name, expected_blob in ASSET_BLOBS.items():
        relative_path = (ASSET_DIRECTORY / name).as_posix()
        if _git(app_checkout, "rev-parse", f"HEAD:{relative_path}") != expected_blob:
            raise ValueError(f"Authorized app asset does not match the pinned commit: {relative_path}")
        source = app_checkout / relative_path
        if source.is_symlink() or not source.is_file():
            raise ValueError(f"Authorized app asset is missing or not a regular file: {relative_path}")
        assets[name] = source.read_bytes()

    archive_path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(archive_path, "w", compression=zipfile.ZIP_STORED) as archive:
        for name, content in assets.items():
            entry = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            entry.create_system = 3
            entry.external_attr = (stat.S_IFREG | 0o644) << 16
            entry.compress_type = zipfile.ZIP_STORED
            archive.writestr(entry, content)

    assets_dir.mkdir(parents=True, exist_ok=True)
    for name, content in assets.items():
        (assets_dir / name).write_bytes(content)

    return {
        "appVersion": "1.9.15",
        "appVersionCode": 320,
        "appRevisionKind": "unreleased_pr19_candidate",
        "appCommit": APP_COMMIT,
        "assets": {
            name: hashlib.sha256(content).hexdigest()
            for name, content in assets.items()
        },
        "archiveSha256": hashlib.sha256(archive_path.read_bytes()).hexdigest(),
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--app-checkout", type=Path, required=True)
    parser.add_argument("--archive", type=Path, required=True)
    parser.add_argument("--assets-dir", type=Path, required=True)
    args = parser.parse_args(argv)
    try:
        print(json.dumps(create_archive(args.app_checkout, args.archive, args.assets_dir), indent=2))
    except (OSError, ValueError, subprocess.CalledProcessError) as exc:
        print(f"Unable to package pinned Ciallo Reader runtime assets: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
