#!/usr/bin/env python3
"""Validate a bounded EPUB archive and its complete chapter spine."""

from __future__ import annotations

import io
import posixpath
import sys
import zipfile
import xml.etree.ElementTree as ET

MAX_TOTAL_UNCOMPRESSED_BYTES = 256 * 1024 * 1024
MAX_MEMBER_BYTES = 32 * 1024 * 1024
MAX_MEMBERS = 10_000


def validate_epub(data: bytes, expected_chapters: int = 0) -> bool:
    if expected_chapters < 0:
        return False
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            members = archive.infolist()
            names = {member.filename for member in members}
            if (
                not members
                or len(members) > MAX_MEMBERS
                or sum(member.file_size for member in members) > MAX_TOTAL_UNCOMPRESSED_BYTES
                or any(member.file_size > MAX_MEMBER_BYTES for member in members)
            ):
                return False
            if (
                members[0].filename != "mimetype"
                or members[0].compress_type != zipfile.ZIP_STORED
                or archive.read("mimetype") != b"application/epub+zip"
                or archive.testzip() is not None
            ):
                return False

            if archive.getinfo("META-INF/container.xml").file_size > 4 * 1024 * 1024:
                return False
            container = ET.fromstring(archive.read("META-INF/container.xml"))
            rootfile = next(item for item in container.iter() if item.tag.endswith("rootfile"))
            opf_path = rootfile.attrib["full-path"]
            if opf_path.startswith("/") or ".." in opf_path.split("/"):
                return False
            if archive.getinfo(opf_path).file_size > 4 * 1024 * 1024:
                return False
            opf_root = ET.fromstring(archive.read(opf_path))
            manifest = {
                item.attrib["id"]: item.attrib["href"]
                for item in opf_root.iter()
                if item.tag.endswith("item") and "id" in item.attrib and "href" in item.attrib
            }
            spine = next(item for item in opf_root.iter() if item.tag.endswith("spine"))
            refs = [item.attrib["idref"] for item in spine if item.tag.endswith("itemref")]
            if not refs or len(refs) < expected_chapters or any(ref not in manifest for ref in refs):
                return False

            base = posixpath.dirname(opf_path)
            for ref in refs:
                href = manifest[ref]
                if href.startswith("/") or ".." in href.split("/"):
                    return False
                member_path = posixpath.normpath(posixpath.join(base, href))
                if member_path not in names:
                    return False
            return True
    except (KeyError, OSError, StopIteration, ET.ParseError, ValueError, zipfile.BadZipFile):
        return False


def main() -> int:
    try:
        expected_chapters = int(sys.argv[1]) if len(sys.argv) > 1 else 0
    except ValueError:
        return 2
    return 0 if validate_epub(sys.stdin.buffer.read(), expected_chapters) else 1


if __name__ == "__main__":
    raise SystemExit(main())
