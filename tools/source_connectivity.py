#!/usr/bin/env python3
"""Bounded, anonymous HTTPS entry-origin connectivity (no content requests).

This is a connectivity signal, not evidence of search/read/download success.
It never executes a source script, obtains session credentials, follows a redirect,
or reads response body content. Source identifiers with a shared origin reuse the
same transport result in a single scheduled audit.
"""
from __future__ import annotations

import ipaddress
import queue
import re
import socket
import ssl
import threading
import time
from pathlib import Path
from urllib.parse import urlsplit

DNS_TIMEOUT = 4.0
REQUEST_TIMEOUT = 8.0
MAX_SCRIPT_BYTES = 2 * 1024 * 1024
MAX_STATUS_LINE = 1024

# Exact current source identities. For sources exposing a package/CDN URL,
# the reviewed endpoint is their *service* origin, not a code download host.
# Domain defaults were reviewed against the actual script at source tree
# 7b47a532b108af19f5bc2ba9838daf67fc071257. No link-discovery requests or source
# execution are necessary. For sensitive/account sources the reviewed origin
# alone is allowed, and only the anonymous site root receives a HEAD.
REVIEWED_SCRIPT_ORIGINS = {
    "alicesw": "www.alicesw.homes",
    "auto_novel": "n.novelia.cc",
    "biquge_co": "www.biquge.com.co",
    "copymanga_novel": "api.copy202601.com",
    "dingdian888": "www.dingdian888.com",
    "fanqie": "fanqienovel.com",
    "ihuaben": "www.ihuaben.com",
    "ixdzs8": "ixdzs8.com",
    "js_aimanhua": "www.alipaypay.com",
    "js_bilimanga": "www.bilimanga.net",
    "js_comick": "comick.art",  # baseUrl getter
    "js_copy_manga": "api.copy202601.com",  # static defaultApiUrl
    "js_copy_manga_multi_accounts": "api.copy202601.com",  # static defaultApiUrl
    "js_ehentai": "e-hentai.org",  # declared public domain setting
    "js_goda": "baozimh.org",  # domains setting default
    "js_hcomic": "h-comic.com",
    "js_hitomi": "hitomi.la",  # configured referer
    "js_hot_manga": "mapi.hotmangasd.com",  # static defaultApiUrl
    "js_jm": "www.cdnbtd.me",  # first configured apiDomains entry
    "js_manhuaren": "www.manhuaren.com",  # baseUrl getter
    "js_manwaba": "www.manwacs.cc",  # configured API
    "js_mxs": "www.mxshm.top",  # configured domain default
    "js_mycomic": "mycomic.com",  # BASE_URL constant
    "js_nhentai": "nhentai.net",
    "js_nineteen": "www.19manhua.com",
    "js_picacg": "picaapi.picacomic.com",  # static defaultApiUrl
    "js_pufei": "www.pufeimanhua.com",
    "js_vomic": "www.vomicmh.com",
    "js_wnacg": "www.wnacg.com",  # default domain0 and canonicalization in base getter
    "js_xipi": "m.hipmh.com",
    "mangadex": "api.mangadex.org",
    "quanben": "www.quanben.io",
    "sfacg": "m.sfacg.com",
    "sudugu": "www.sudugu.cc",
    "wenku8_library": "wenku8.ywy.moe",
    "xbookcn": "xbookcn.app",
    "xyuzhaiwu": "m.xyuzhaiwu7.com",
}

# Native entries without a repository script. Fixed values verified against
# Ciallo Reader v1.9.15 at f939bd3aa5f031400e5dd33af0e2c14c3e676937:
# PixivAuth.API_BASE and ZLibraryNodeManager.DEFAULT_NODE, respectively.
# Do not refresh endpoint lists, use account credentials, or discover mirrors.
PINNED_NATIVE_ORIGINS = {
    "pixiv": "app-api.pixiv.net",
    "pixiv_novel": "app-api.pixiv.net",
    "zlibrary": "z-lib.sk",
}

PACKAGE_HOSTS = {
    "github.com", "raw.githubusercontent.com", "cdn.jsdelivr.net",
    "gitlab.com", "raw.gitmirror.com", "gitee.com", "registry.npmjs.org",
}
FORBIDDEN_SUFFIXES = (
    ".local", ".localhost", ".internal", ".home", ".lan", ".test",
    ".invalid", ".example", ".onion", ".arpa",
)
_HOST_LABEL = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$", re.ASCII)
_SOURCE_ID = re.compile(r"^[a-z0-9][a-z0-9_\-]{0,79}$", re.ASCII)
_CLASS_START = re.compile(r"\bclass\s+[A-Za-z_$][\w$]*\s+extends\s+(?:ComicSource|NovelSource)\s*\{")
_STATIC_ORIGIN = re.compile(
    r"""^ {1,8}(?:static )?(baseUrl|url|apiUrl)\s*=\s*(['"])(https://[^'"/\s?#]+(?:/[^'"\s]*)?)\2\s*;?\s*(?://[^\n]*)?$""",
    re.MULTILINE,
)


def _hostname(url: str) -> str | None:
    """Parse a strict HTTPS URL to an ASCII DNS hostname, never a literal IP."""
    try:
        if not isinstance(url, str) or not url.startswith("https://") or len(url) > 2048:
            return None
        if any(ord(c) < 33 or ord(c) > 126 for c in url):
            return None
        parsed = urlsplit(url)
        host = parsed.hostname
        if (
            not host or parsed.scheme != "https" or parsed.username is not None
            or parsed.password is not None or parsed.query or parsed.fragment
            or parsed.port not in (None, 443)
            or parsed.netloc.lower() not in (host.lower(), host.lower() + ":443")
        ):
            return None
        host = host.lower()
        if len(host) > 253 or "." not in host or host.endswith(FORBIDDEN_SUFFIXES):
            return None
        if not all(_HOST_LABEL.fullmatch(label) for label in host.split(".")):
            return None
        if not re.fullmatch(r"[a-z]{2,63}|xn--[a-z0-9-]{2,59}", host.split(".")[-1]):
            return None
        try:
            ipaddress.ip_address(host)
            return None
        except ValueError:
            pass
        if host in PACKAGE_HOSTS:
            return None
        return host
    except (ValueError, TypeError):
        return None


def _read_script(path: Path) -> str | None:
    try:
        # Source directories and script symlinks must never direct a read outside
        # the known catalog tree.
        if path.is_symlink() or path.parent.is_symlink() or not path.is_file():
            return None
        if path.stat().st_size > MAX_SCRIPT_BYTES:
            return None
        with path.open("r", encoding="utf-8") as file:
            return file.read(MAX_SCRIPT_BYTES + 1)
    except (OSError, UnicodeError):
        return None


def resolve_source_origin(meta: dict, v6_sources: Path, app_checkout: Path | None = None) -> tuple[str, str] | None:
    """Internally resolve (host, provenance category); never return host in an audit report."""
    source_id = meta.get("id")
    if (
        not isinstance(source_id, str) or not _SOURCE_ID.fullmatch(source_id)
        or meta.get("status", "active") != "active"
    ):
        return None
    if source_id in PINNED_NATIVE_ORIGINS and meta.get("runtime") == "native":
        host = _hostname("https://" + PINNED_NATIVE_ORIGINS[source_id])
        return (host, "pinned_app_config") if host else None
    script = _read_script(Path(v6_sources) / source_id / "script.js")
    if not script:
        return None
    reviewed = REVIEWED_SCRIPT_ORIGINS.get(source_id)
    sensitive = meta.get("adult") is not False or meta.get("loginRequired") is not False
    # The first part of the class declaration is sufficient for normal literal
    # configuration fields. Never evaluate script code, URLs embedded in chapter
    # loaders, URLs supplied by a remote response, or a user-controlled setting.
    class_match = _CLASS_START.search(script)
    if class_match:
        header = script[class_match.end():class_match.end() + 1600]
        fields = {field: _hostname(value) for field, _, value in _STATIC_ORIGIN.findall(header)}
        for key in ("baseUrl", "url", "apiUrl"):
            host = fields.get(key)
            if host and (not sensitive or host == reviewed):
                return host, "script_origin"
    # A reviewed fallback only remains actionable if its exact host still
    # occurs in the current source, not merely because the ID existed yesterday.
    if reviewed and re.search(r"(?<![A-Za-z0-9.\-])" + re.escape(reviewed) + r"(?![A-Za-z0-9.\-])", script, re.I):
        host = _hostname("https://" + reviewed)
        if host:
            return host, "reviewed_default"
    return None


def _global_address(value: str):
    """Reject non-public, multicast, scoped, mapped and translation addresses."""
    if not isinstance(value, str) or "%" in value:
        return None
    try:
        address = ipaddress.ip_address(value)
    except ValueError:
        return None
    if not address.is_global or any((address.is_private, address.is_loopback, address.is_link_local,
                                     address.is_multicast, address.is_reserved, address.is_unspecified)):
        return None
    if address.version == 6 and (
        address.ipv4_mapped is not None or address.sixtofour is not None or address.teredo is not None
        or address in ipaddress.ip_network("64:ff9b::/96")
        or address in ipaddress.ip_network("64:ff9b:1::/48")
        or address.is_site_local
    ):
        return None
    return address


def _resolve_dns(host: str, timeout: float = DNS_TIMEOUT) -> list[str]:
    """One DNS lookup with a bounded wait; the worker cannot block process exit."""
    result: queue.Queue = queue.Queue(maxsize=1)

    def resolve():
        try:
            records = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM, proto=socket.IPPROTO_TCP)
            result.put([record[4][0] for record in records])
        except (OSError, ValueError) as error:
            result.put(error)

    threading.Thread(target=resolve, daemon=True).start()
    try:
        value = result.get(timeout=timeout)
    except queue.Empty:
        raise TimeoutError("DNS timeout") from None
    if isinstance(value, Exception):
        raise value
    return value


def _head_request(host: str, address, timeout: float = REQUEST_TIMEOUT) -> int:
    """One connection to an already-validated IP, with TLS SNI and hostname checks.

    Read only the HTTP status line (not headers supplied by the site, and never
    response-body bytes). A single monotonic deadline covers connect, TLS,
    send and status-line receive, including servers that drip-feed bytes.
    """
    if _global_address(str(address)) != address or _hostname("https://" + host) != host:
        raise ValueError("Unsafe endpoint")
    deadline = time.monotonic() + timeout

    def remaining() -> float:
        left = deadline - time.monotonic()
        if left <= 0:
            raise TimeoutError("HEAD timeout")
        return left

    family = socket.AF_INET if address.version == 4 else socket.AF_INET6
    connect_to = (str(address), 443) if address.version == 4 else (str(address), 443, 0, 0)
    # No urllib proxy handling and no second resolver call on connect. The
    # socket receives an IP literal, and TLS still verifies the original host.
    context = ssl.create_default_context()
    context.set_alpn_protocols(["http/1.1"])
    with socket.socket(family, socket.SOCK_STREAM) as raw:
        raw.settimeout(remaining())
        raw.connect(connect_to)
        raw.settimeout(remaining())
        with context.wrap_socket(raw, server_hostname=host) as tls:
            tls.settimeout(remaining())
            tls.sendall(
                f"HEAD / HTTP/1.1\r\nHost: {host}\r\n"
                "User-Agent: Ciallo-Reader-Source-Connectivity/1\r\n"
                "Accept: */*\r\nConnection: close\r\n\r\n".encode("ascii")
            )
            line = bytearray()
            while len(line) < MAX_STATUS_LINE:
                tls.settimeout(remaining())
                octet = tls.recv(1)
                if not octet:
                    break
                line.extend(octet)
                if line.endswith(b"\r\n"):
                    match = re.fullmatch(rb"HTTP/1\.[01] ([1-5][0-9]{2})(?: [^\r\n]*)?\r\n", line)
                    if not match:
                        break
                    return int(match.group(1))
            raise ValueError("Invalid HTTP status line")


def _check(status: str, reason: str, **evidence) -> dict:
    return {"status": status, "reason": reason, "evidence": evidence}


def _connect(host: str, resolver, head) -> dict:
    try:
        answers = resolver(host)
    except TimeoutError:
        return _check("blocked", "dns_timeout", endpointMapped=True)
    except (OSError, ValueError):
        return _check("blocked", "dns_resolution_failed", endpointMapped=True)
    if not answers:
        return _check("blocked", "dns_no_addresses", endpointMapped=True)
    addresses = [_global_address(answer) for answer in answers]
    # Reject an entire DNS answer if any destination is unsafe: no selecting
    # a seemingly public address from an ambiguous private/public set.
    if any(address is None for address in addresses):
        return _check("blocked", "unsafe_dns_address", endpointMapped=True)
    address = min(set(addresses), key=lambda addr: (addr.version, int(addr)))
    try:
        status = head(host, address)
    except ssl.SSLCertVerificationError:
        return _check("failed", "tls_certificate_invalid", endpointMapped=True, tlsVerified=False)
    except ssl.SSLError:
        return _check("blocked", "tls_handshake_failed", endpointMapped=True, tlsVerified=False)
    except TimeoutError:
        return _check("blocked", "https_timeout", endpointMapped=True)
    except OSError:
        return _check("blocked", "https_connection_failed", endpointMapped=True)
    except ValueError:
        return _check("failed", "invalid_http_response", endpointMapped=True)
    if not isinstance(status, int) or not 100 <= status <= 599:
        return _check("failed", "invalid_http_response", endpointMapped=True)
    if 200 <= status < 300:
        state, reason, category = "passed", "anonymous_head_succeeded", "success"
    elif 300 <= status < 400:
        state, reason, category = "blocked", "redirect_not_followed", "redirect"
    elif status in (401, 403):
        state, reason, category = "blocked", "access_restricted", "access_restricted"
    elif status == 429:
        state, reason, category = "blocked", "upstream_rate_limited", "rate_limited"
    elif status in (405, 501):
        state, reason, category = "blocked", "head_not_supported", "method_not_supported"
    elif 400 <= status < 500:
        state, reason, category = "blocked", "entry_route_unavailable", "client_response"
    elif 500 <= status < 600:
        state, reason, category = "blocked", "upstream_error", "server_response"
    else:
        state, reason, category = "blocked", "interim_http_response", "interim"
    return _check(state, reason, endpointMapped=True, tlsVerified=True, responseCategory=category)


# Shared known-origin transports (e.g. the two CopyManga variants) are not
# hammered by identical HEAD requests. The process is a single scheduled audit.
_CONNECTIONS: dict[str, dict] = {}
_CONNECTION_LOCK = threading.Lock()


def audit_source_connectivity(meta: dict, v6_sources: Path, app_checkout: Path | None = None,
                              *, resolver=None, head=None, cache: dict | None = None) -> dict:
    """Return only finite status/evidence categories for the published report."""
    if meta.get("status") == "removed":
        return _check("not_applicable", "source_removed", endpointMapped=False)
    if meta.get("status", "active") != "active":
        return _check("blocked", "source_not_active", endpointMapped=False)
    target = resolve_source_origin(meta, v6_sources, app_checkout)
    if target is None:
        return _check("blocked", "reviewed_origin_unavailable", endpointMapped=False)
    host, provenance = target
    resolver = resolver or _resolve_dns
    head = head or _head_request
    cache = _CONNECTIONS if cache is None else cache
    with _CONNECTION_LOCK:
        reused = host in cache
        if not reused:
            cache[host] = _connect(host, resolver, head)
        result = cache[host]
        return {
            "status": result["status"],
            "reason": result["reason"],
            "evidence": {**result["evidence"], "endpointProvenance": provenance, "sharedOrigin": reused},
        }
