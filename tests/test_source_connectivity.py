"""Offline tests for anonymous source connectivity policy and actual HEAD transport."""
from __future__ import annotations

import ipaddress
import json
import ssl
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from tools import source_connectivity as connectivity

ROOT = Path(__file__).resolve().parent.parent / "v6" / "sources"
PUBLIC_IP = "93.184.216.34"  # injected fixture, never a live request


class TestOriginInventory(unittest.TestCase):
    def test_every_current_active_source_maps_its_service_origin(self):
        inventory = [json.loads(p.read_text(encoding="utf-8"))
                     for p in ROOT.glob("*/meta.json")]
        self.assertGreaterEqual(len(inventory), 38)
        mapped = {}
        for meta in inventory:
            if meta.get("status", "active") == "active":
                with self.subTest(source=meta["id"]):
                    resolved = connectivity.resolve_source_origin(meta, ROOT)
                    self.assertIsNotNone(resolved)
                    host, provenance = resolved
                    self.assertEqual(host, connectivity._hostname("https://" + host))
                    self.assertIn(provenance, ("script_origin", "reviewed_default", "pinned_app_config"))
                    self.assertNotIn(host, connectivity.PACKAGE_HOSTS)
                    mapped[meta["id"]] = host
        self.assertEqual("comick.art", mapped["js_comick"])
        self.assertEqual(mapped["js_copy_manga"], mapped["js_copy_manga_multi_accounts"])
        self.assertEqual("app-api.pixiv.net", mapped["pixiv"])
        self.assertEqual(mapped["pixiv"], mapped["pixiv_novel"])
        self.assertEqual("z-lib.sk", mapped["zlibrary"])

    def make_source(self, root: Path, body: str, **fields):
        source = root / "new_fixture"
        source.mkdir()
        (source / "script.js").write_text(body, encoding="utf-8")
        return {"id": source.name, "status": "active", "runtime": "js",
                "adult": False, "loginRequired": False, **fields}

    def test_later_public_static_source_has_dynamic_mapping(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            meta = self.make_source(root, '''class NewFixture extends NovelSource {
    name = "Fixture"
    url = "https://cdn.jsdelivr.net/gh/fixture/source.js"
    baseUrl = "https://fiction.example-fiction.org/search"
}''')
            self.assertEqual(("fiction.example-fiction.org", "script_origin"),
                             connectivity.resolve_source_origin(meta, root))

    def test_unknown_sensitive_or_account_source_requires_reviewed_origin(self):
        for flags in ({"adult": True}, {"loginRequired": True}, {"adult": None}):
            with self.subTest(flags=flags), tempfile.TemporaryDirectory() as temp:
                root = Path(temp)
                meta = self.make_source(root, '''class NewFixture extends ComicSource {
    url = "https://fiction.example-fiction.org"
}''', **flags)
                resolver = mock.Mock()
                result = connectivity.audit_source_connectivity(meta, root, resolver=resolver, cache={})
                self.assertEqual("blocked", result["status"])
                self.assertEqual("reviewed_origin_unavailable", result["reason"])
                resolver.assert_not_called()

    def test_unsafe_config_does_not_resolve_or_send(self):
        for url in ("http://public-fixture.org", "https://127.0.0.1", "https://[::1]",
                    "https://public-fixture.org:8443", "https://private.internal",
                    "https://alice:secret@public-fixture.org",
                    "https://public-fixture.org?credential=foo",
                    "https://localhost", "https://cdn.jsdelivr.net/pkg"):
            with self.subTest(url=url), tempfile.TemporaryDirectory() as temp:
                root = Path(temp)
                meta = self.make_source(root, f'''class NewFixture extends NovelSource {{
    url = "{url}"
}}''')
                resolver = mock.Mock()
                result = connectivity.audit_source_connectivity(meta, root, resolver=resolver, cache={})
                self.assertEqual("blocked", result["status"])
                resolver.assert_not_called()

    def test_removed_and_invalid_status_dont_probe(self):
        for status, expected in (("removed", "not_applicable"), ("invalid", "blocked")):
            resolver = mock.Mock()
            result = connectivity.audit_source_connectivity({"id": "js_comick", "status": status},
                                                           ROOT, resolver=resolver, cache={})
            self.assertEqual(expected, result["status"])
            resolver.assert_not_called()


class TestBoundedConnectivity(unittest.TestCase):
    @staticmethod
    def meta(source_id="js_comick"):
        return json.loads((ROOT / source_id / "meta.json").read_text(encoding="utf-8"))

    def audit(self, resolver, head, source_id="js_comick", cache=None):
        return connectivity.audit_source_connectivity(self.meta(source_id), ROOT,
                                                     resolver=resolver, head=head,
                                                     cache={} if cache is None else cache)

    def test_all_active_sources_receive_check_using_one_transport_per_host(self):
        resolver = mock.Mock(return_value=[PUBLIC_IP])
        head = mock.Mock(return_value=200)
        cache = {}
        active = 0
        for file in ROOT.glob("*/meta.json"):
            meta = json.loads(file.read_text(encoding="utf-8"))
            if meta.get("status", "active") != "active":
                continue
            active += 1
            result = connectivity.audit_source_connectivity(meta, ROOT, resolver=resolver,
                                                           head=head, cache=cache)
            self.assertEqual("passed", result["status"])
            self.assertTrue(result["evidence"]["tlsVerified"])
            self.assertNotIn(connectivity.resolve_source_origin(meta, ROOT)[0], json.dumps(result))
        self.assertEqual(len(cache), head.call_count)
        self.assertEqual(len(cache), resolver.call_count)
        self.assertLess(len(cache), active)  # shared upstream variants never duplicate a HEAD

    def test_private_or_mixed_dns_results_never_connect(self):
        denied = ["127.0.0.1", "10.0.0.1", "192.168.1.2", "169.254.169.254",
                  "0.0.0.0", "224.1.1.1", "::1", "fc00::1", "fe80::1",
                  "::ffff:127.0.0.1", "64:ff9b::a00:1", "2002:7f00:1::1"]
        for value in denied:
            with self.subTest(address=value):
                head = mock.Mock()
                result = self.audit(mock.Mock(return_value=[PUBLIC_IP, value]), head)
                self.assertEqual("unsafe_dns_address", result["reason"])
                self.assertEqual("blocked", result["status"])
                head.assert_not_called()

    def test_public_dns_connects_to_one_validated_ip_only(self):
        resolver = mock.Mock(return_value=["2606:4700:4700::1111", PUBLIC_IP])
        head = mock.Mock(return_value=204)
        result = self.audit(resolver, head)
        resolver.assert_called_once_with("comick.art")
        head.assert_called_once_with("comick.art", ipaddress.ip_address(PUBLIC_IP))
        self.assertEqual("passed", result["status"])
        self.assertEqual("success", result["evidence"]["responseCategory"])

    def test_restricted_redirect_rate_limit_and_head_unsupported_are_not_pass(self):
        for status, reason in ((301, "redirect_not_followed"), (403, "access_restricted"),
                               (401, "access_restricted"), (429, "upstream_rate_limited"),
                               (405, "head_not_supported"), (501, "head_not_supported"),
                               (503, "upstream_error"), (404, "entry_route_unavailable")):
            with self.subTest(status=status):
                head = mock.Mock(return_value=status)
                result = self.audit(mock.Mock(return_value=[PUBLIC_IP]), head)
                self.assertEqual("blocked", result["status"])
                self.assertEqual(reason, result["reason"])
                self.assertTrue(result["evidence"]["tlsVerified"])
                head.assert_called_once()  # no redirect or GET fallback
                self.assertNotIn("comick.art", json.dumps(result))
                self.assertNotIn(str(status), json.dumps(result))

    def test_network_tls_and_dns_failures_are_distinguished_without_raw_error_text(self):
        private_detail = "https://not-published.invalid/?credential=secret"
        for resolver_error, head_error, reason in (
            (TimeoutError(private_detail), None, "dns_timeout"),
            (OSError(private_detail), None, "dns_resolution_failed"),
            (None, TimeoutError(private_detail), "https_timeout"),
            (None, ssl.SSLCertVerificationError(private_detail), "tls_certificate_invalid"),
            (None, ssl.SSLError(private_detail), "tls_handshake_failed"),
            (None, OSError(private_detail), "https_connection_failed"),
        ):
            with self.subTest(reason=reason):
                resolver = (mock.Mock(side_effect=resolver_error) if resolver_error else
                            mock.Mock(return_value=[PUBLIC_IP]))
                head = mock.Mock(side_effect=head_error) if head_error else mock.Mock(return_value=200)
                result = self.audit(resolver, head)
                self.assertEqual(reason, result["reason"])
                self.assertNotIn("secret", json.dumps(result))
                if resolver_error:
                    head.assert_not_called()

    def test_sensitive_existing_source_uses_anonymous_head_only(self):
        for source in ("js_picacg", "pixiv", "pixiv_novel", "zlibrary", "alicesw"):
            with self.subTest(source=source):
                head = mock.Mock(return_value=401)
                result = self.audit(mock.Mock(return_value=[PUBLIC_IP]), head, source_id=source)
                self.assertEqual("blocked", result["status"])
                self.assertEqual("access_restricted", result["reason"])
                head.assert_called_once()

    def test_actual_head_bytes_sni_pinned_destination_and_only_status_line_read(self):
        host = "public-fixture.org"
        ip = ipaddress.ip_address(PUBLIC_IP)
        status_line = b"HTTP/1.1 302 Found\r\n"
        # Any data after the first line is deliberately untrusted (redirect,
        # cookies, body). The implementation must stop before reading it.
        socket_handle = mock.MagicMock()
        socket_handle.__enter__.return_value = socket_handle
        tls = mock.MagicMock()
        tls.__enter__.return_value = tls
        tls.recv.side_effect = [bytes([octet]) for octet in status_line] + [AssertionError("read past status line")]
        context = mock.Mock()
        context.wrap_socket.return_value = tls
        with mock.patch.object(connectivity.socket, "socket", return_value=socket_handle) as socket_ctor, \
             mock.patch.object(connectivity.ssl, "create_default_context", return_value=context), \
             mock.patch.object(connectivity.socket, "getaddrinfo", side_effect=AssertionError("second DNS lookup")):
            result = connectivity._head_request(host, ip)
        self.assertEqual(302, result)
        socket_ctor.assert_called_once_with(connectivity.socket.AF_INET, connectivity.socket.SOCK_STREAM)
        socket_handle.connect.assert_called_once_with((PUBLIC_IP, 443))
        context.wrap_socket.assert_called_once_with(socket_handle, server_hostname=host)
        sent = tls.sendall.call_args.args[0]
        self.assertTrue(sent.startswith(b"HEAD / HTTP/1.1\r\nHost: public-fixture.org\r\n"))
        self.assertNotIn(b"Authorization:", sent)
        self.assertNotIn(b"Cookie:", sent)
        self.assertEqual(len(status_line), tls.recv.call_count)
        self.assertTrue(all(call.args == (1,) for call in tls.recv.call_args_list))


if __name__ == "__main__":
    unittest.main()
