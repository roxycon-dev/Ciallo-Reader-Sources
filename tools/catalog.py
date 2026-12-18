#!/usr/bin/env python3
"""Build and check the signed, data-only Ciallo source channel. Python 3.10+."""
from __future__ import annotations

import argparse
import base64
import binascii
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import unicodedata

KEY_ID = "stable-rsa-2026-01"
SIGN_CONTEXT = b"CIALLO-SOURCES-V1\n"
MAX_ENVELOPE = 384 * 1024
MAX_PAYLOAD = 256 * 1024
MAX_SIGNATURE = 384
MAX_INT = 2147483647
MAX_SOURCES = 128
ENGINE_VERSION = 1
CATALOG_NAME = "catalog-v1.json"
ID_PATTERN = re.compile(r"[a-z][a-z0-9_-]{0,63}", flags=re.ASCII)
ROOT = Path(__file__).resolve().parents[1]
PUBLIC_KEY = ROOT / "keys" / f"{KEY_ID}.pem"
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

def b64(blob):
    return base64.b64encode(blob).decode("ascii")

def decode64(value, max_length):
    require(isinstance(value, str) and 0 < len(value) <= (max_length + 2) // 3 * 4, "invalid base64 size")
    try:
        decoded = base64.b64decode(value, validate=True)
    except (ValueError, binascii.Error) as exc:
        raise Invalid("invalid base64") from exc
    require(len(decoded) <= max_length and b64(decoded) == value, "non-canonical base64")
    return decoded

def parse_envelope(blob):
    obj = strict_json(blob, MAX_ENVELOPE)
    exact(obj, ("format", "keyId", "payload", "signature"))
    require(integer(obj, "format") == 1 and obj["keyId"] == KEY_ID, "unknown format or key ID")
    payload = decode64(obj["payload"], MAX_PAYLOAD)
    signature = decode64(obj["signature"], MAX_SIGNATURE)
    require(len(signature) == MAX_SIGNATURE, "invalid signature size")
    return payload, signature

def read_limit(path, limit):
    with Path(path).open("rb") as stream:
        content = stream.read(limit + 1)
    require(0 < len(content) <= limit, f"file size limit ({Path(path).name})")
    return content

def openssl_path():
    found = shutil.which("openssl")
    if not found and sys.platform == "win32":
        found = Path(os.environ.get("ProgramFiles", "C:/Program Files")) / "Git/usr/bin/openssl.exe"
        require(found.is_file(), "OpenSSL not found")
    require(found, "OpenSSL not found")
    return str(found)

def openssl(arguments, **kwargs):
    return subprocess.run([openssl_path(), *arguments], check=False, **kwargs)

def validate_key(path):
    data = read_limit(path, 8192)
    require(data.strip().startswith(b"-----BEGIN PUBLIC KEY-----") and
            data.strip().endswith(b"-----END PUBLIC KEY-----"), "X.509/SPKI public key required")
    result = openssl(["rsa", "-pubin", "-in", str(path), "-text", "-noout"], capture_output=True)
    require(result.returncode == 0 and re.search(rb"(?m)^(?:RSA )?Public-Key: \(3072 bit\)\r?$", result.stdout),
            "RSA-3072 public key required")
    if Path(path).resolve() == PUBLIC_KEY.resolve():
        der = openssl(["pkey", "-pubin", "-in", str(path), "-outform", "DER"], capture_output=True)
        require(der.returncode == 0 and hashlib.sha256(der.stdout).hexdigest() == PINNED_SPKI_SHA256,
                "repository public key does not match the APK trust anchor")

def verify_envelope(blob, key=PUBLIC_KEY, scratch=None):
    payload, signature = parse_envelope(blob)
    validate_key(key)
    with tempfile.TemporaryDirectory(prefix="verify-", dir=scratch) as tmp:
        sig = Path(tmp) / "signature.bin"
        sig.write_bytes(signature)
        result = openssl(["dgst", "-sha256", "-verify", str(key), "-signature", str(sig),
                          "-sigopt", "rsa_padding_mode:pkcs1"],
                         input=SIGN_CONTEXT + payload, capture_output=True)
    require(result.returncode == 0, "signature verification failed")
    return validate_payload(payload)

def check_transition(previous, candidate):
    if previous is None:
        require(candidate["revision"] == 1, "first release must be revision 1")
        return
    require(candidate["revision"] > previous["revision"], "revision must strictly increase")
    old_sources = {source["id"]: source["kind"] for source in previous["sources"]}
    new_sources = {source["id"]: source["kind"] for source in candidate["sources"]}
    require(all(new_sources.get(sid) == kind for sid, kind in old_sources.items()),
            "do not remove or change the kind of an existing source ID")

def create_envelope(payload, private_key, public_key, previous_blob=None, scratch=None):
    candidate = validate_payload(payload)
    previous = verify_envelope(previous_blob, public_key, scratch) if previous_blob else None
    check_transition(previous, candidate)
    with tempfile.TemporaryDirectory(prefix="sign-", dir=scratch) as tmp:
        to_sign = Path(tmp) / "payload.bin"
        sig = Path(tmp) / "signature.bin"
        to_sign.write_bytes(SIGN_CONTEXT + payload)
        result = openssl(["dgst", "-sha256", "-sign", str(private_key), "-out", str(sig),
                          "-sigopt", "rsa_padding_mode:pkcs1", str(to_sign)])
        require(result.returncode == 0, "offline signing failed")
        signature = read_limit(sig, MAX_SIGNATURE)
    envelope = {"format": 1, "keyId": KEY_ID, "payload": b64(payload), "signature": b64(signature)}
    blob = (json.dumps(envelope, ensure_ascii=True, separators=(",", ":")) + "\n").encode("ascii")
    verify_envelope(blob, public_key, scratch)
    return blob

def git_previous(ref):
    require(bool(re.fullmatch(r"[0-9a-f]{40}", ref)), "before must be a full Git SHA")
    if ref == "0" * 40:
        return None
    result = subprocess.run(["git", "-C", str(ROOT), "show", f"{ref}:{CATALOG_NAME}"], capture_output=True)
    require(result.returncode == 0 and 0 < len(result.stdout) <= MAX_ENVELOPE,
            "cannot read previous signed channel artifact")
    return result.stdout

def assert_catalog_location(path):
    require(path.resolve() != (ROOT / "catalog" / "source.json").resolve(), "output would replace the source catalog")

def cli():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    validate = sub.add_parser("validate", help="validate an unsigned authoring catalog")
    validate.add_argument("input", type=Path)
    verify = sub.add_parser("verify", help="validate a signed catalog through the Android-equivalent protocol")
    verify.add_argument("input", type=Path)
    verify.add_argument("--public-key", type=Path, default=PUBLIC_KEY)
    prior = verify.add_mutually_exclusive_group()
    prior.add_argument("--previous", type=Path)
    prior.add_argument("--before", help="full SHA of the previously published stable branch (push CI)")
    sign = sub.add_parser("sign", help="create a signed catalog without any network or Git changes")
    sign.add_argument("input", type=Path)
    sign.add_argument("--private-key", type=Path, required=True)
    sign.add_argument("--public-key", type=Path, default=PUBLIC_KEY)
    sign.add_argument("--previous", type=Path)
    sign.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    if args.command == "validate":
        result = validate_payload(read_limit(args.input, MAX_PAYLOAD))
    elif args.command == "verify":
        result = verify_envelope(read_limit(args.input, MAX_ENVELOPE), args.public_key)
        if args.previous is not None or args.before is not None:
            prior_blob = read_limit(args.previous, MAX_ENVELOPE) if args.previous else git_previous(args.before)
            check_transition(verify_envelope(prior_blob, args.public_key) if prior_blob else None, result)
    else:
        require(not args.private_key.resolve().is_relative_to(ROOT.resolve()),
                "private signing key must be stored outside the repository")
        assert_catalog_location(args.out)
        require(not args.out.exists(), "output already exists; choose a new candidate output")
        old = read_limit(args.previous, MAX_ENVELOPE) if args.previous else None
        blob = create_envelope(read_limit(args.input, MAX_PAYLOAD), args.private_key, args.public_key, old)
        # The candidate is never published implicitly; exclusive creation avoids overriding existing artifacts.
        with args.out.open("xb") as out:
            out.write(blob)
            out.flush()
            os.fsync(out.fileno())
        result = verify_envelope(blob, args.public_key)
    print(f"OK stable revision {result['revision']}, {len(result['sources'])} sources")

if __name__ == "__main__":
    try:
        cli()
    except (Invalid, OSError) as exc:
        print(f"Catalog rejected: {exc}", file=sys.stderr)
        raise SystemExit(1)

