import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from tools import build_v6


class TestUnifiedV6Manifest(unittest.TestCase):
    def test_sources_compile_and_manifest_matches(self):
        import hashlib
        payload = build_v6.build_sources_payload(normalize=False)
        self.assertGreaterEqual(len(payload), 39)
        ids = {entry["id"] for entry in payload}
        by_id = {entry["id"]: entry for entry in payload}
        self.assertEqual("comic", by_id["pixiv"]["kind"])
        self.assertEqual("novel", by_id["pixiv_novel"]["kind"])
        self.assertTrue(by_id["pixiv_novel"]["loginRequired"])
        for key in ("pixiv_novel", "alicesw"):
            self.assertTrue(by_id[key]["supportsInlineArtwork"])
            self.assertTrue(by_id[key]["supportsWholeBookEpub"])
        for required in ("alicesw", "auto_novel", "fanqie", "wenku8_library", "mangadex", "js_copy_manga", "zlibrary", "pixiv_novel"):
            self.assertIn(required, ids)

        novel = next(entry for entry in payload if entry["id"] == "pixiv_novel")
        self.assertEqual(("novel", "native", "active"), (novel["kind"], novel["runtime"], novel["status"]))
        for field in ("loginRequired", "supportsWholeBookEpub", "supportsInlineArtwork", "supportsSearch", "supportsDownload"):
            self.assertTrue(novel[field], field)
        self.assertNotIn("script", novel)
        self.assertEqual("comic", next(entry for entry in payload if entry["id"] == "pixiv")["kind"])

        for entry in payload:
            if entry["runtime"] == "js" and entry["status"] != "removed":
                raw = (build_v6.V6_DIR / entry["script"]).read_bytes()
                self.assertNotIn(b"\r", raw, f"{entry['script']} must use LF line endings")
                self.assertEqual(len(raw), entry["size"])
                self.assertEqual(hashlib.sha256(raw).hexdigest(), entry["sha256"])

        if build_v6.MANIFEST_PATH.is_file():
            raw_manifest = build_v6.MANIFEST_PATH.read_bytes()
            self.assertNotIn(b"\r", raw_manifest, "v6/manifest.json must use LF line endings")
            manifest = json.loads(raw_manifest.decode("utf-8"))
            self.assertEqual(manifest["schema"], build_v6.SCHEMA_V6)
            self.assertEqual(manifest["sources"], payload)
            if build_v6.DIRECT_ROUTES_PATH.is_file():
                raw_routes = build_v6.DIRECT_ROUTES_PATH.read_bytes()
                self.assertNotIn(b"\r", raw_routes, "v6/direct-routes.json must use LF line endings")
                expected_ref = build_v6.validate_direct_routes_bytes(raw_routes)
                self.assertEqual(manifest.get("directRoutes"), expected_ref)

    def test_scan_rules_detect_dynamic_code_secrets_and_external_hosts(self):
        script = (
            'class Demo extends ComicSource {\n'
            '  key = "demo"\n'
            '  url = "https://example.com"\n'
            '  eval(resp.body)\n'
            '  new Function("return " + data)\n'
            '  apiKey = "ABCDEF123456"\n'
            '  relay = "https://relay.thirdparty.net/api"\n'
            "  packed = 'eval(function(p,a,c,k,e,d){})'\n"
            '}\n'
        )
        findings = build_v6.scan_script_text("demo", script)
        rules = {(f["rule"], f["match"]) for f in findings}
        self.assertIn(("dynamic-eval", "eval("), rules)
        self.assertIn(("new-function", "new Function("), rules)
        self.assertIn(("hardcoded-secret", 'apiKey = "ABCDEF123456"'), rules)
        self.assertIn(("external-host", "relay.thirdparty.net"), rules)
        self.assertNotIn(("external-host", "example.com"), rules)
        self.assertEqual(1, sum(1 for f in findings if f["rule"] == "dynamic-eval"))

    def test_repository_scripts_have_no_unapproved_findings(self):
        baseline = build_v6.load_scan_baseline()
        self.assertTrue(baseline)
        for entry in build_v6.build_sources_payload(normalize=False):
            if entry["runtime"] != "js" or entry["status"] == "removed":
                continue
            text = (build_v6.V6_DIR / entry["script"]).read_text(encoding="utf-8")
            for finding in build_v6.scan_script_text(entry["id"], text):
                self.assertIn(
                    (finding["id"], finding["rule"], finding["match"]),
                    baseline,
                    finding,
                )


class TestUnifiedV6Validation(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.v6_dir = self.root / "v6"
        self.sources = self.v6_dir / "sources"
        self.sources.mkdir(parents=True)
        self.manifest = self.v6_dir / "manifest.json"
        self.baseline = self.root / "tools" / "v6_scan_baseline.json"
        self.baseline.parent.mkdir(parents=True)
        self.patches = [
            mock.patch.object(build_v6, "V6_DIR", self.v6_dir),
            mock.patch.object(build_v6, "SOURCES_DIR", self.sources),
            mock.patch.object(build_v6, "MANIFEST_PATH", self.manifest),
            mock.patch.object(build_v6, "SCAN_BASELINE_PATH", self.baseline),
        ]
        for patch in self.patches:
            patch.start()
        self.write_source()

    def tearDown(self):
        for patch in reversed(self.patches):
            patch.stop()
        self.tmp.cleanup()

    def write_source(self, meta=None, script=None):
        folder = self.sources / "demo"
        folder.mkdir(exist_ok=True)
        data = {
            "id": "demo", "name": "demo", "kind": "comic", "runtime": "js",
            "status": "active", "version": "1.0.0",
        }
        if meta:
            data.update(meta)
        (folder / "meta.json").write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        text = script if script is not None else (
            'class Demo extends ComicSource {\n  key = "demo"\n  version = "1.0.0"\n}\n'
        )
        (folder / "script.js").write_text(text, encoding="utf-8", newline="\n")

    def test_valid_minimal_source_builds(self):
        payload = build_v6.build_sources_payload(normalize=False)
        self.assertEqual(["demo"], [entry["id"] for entry in payload])

    def test_rejects_unknown_meta_field(self):
        self.write_source(meta={"unexpectedField": True})
        with self.assertRaises(SystemExit):
            build_v6.build_sources_payload(normalize=False)

    def test_rejects_invalid_min_engine(self):
        for value in ("abc", None, True):
            self.write_source(meta={"minEngine": value})
            with self.assertRaises(SystemExit):
                build_v6.build_sources_payload(normalize=False)

    def test_rejects_js_runtime_for_ebook_kind(self):
        self.write_source(meta={"kind": "ebook"})
        with self.assertRaises(SystemExit):
            build_v6.build_sources_payload(normalize=False)

    def test_rejects_script_key_not_matching_source_identity(self):
        self.write_source(script='class Demo extends ComicSource {\n  key = "other"\n  version = "1.0.0"\n}\n')
        with self.assertRaises(SystemExit):
            build_v6.build_sources_payload(normalize=False)

    def test_rejects_unapproved_scan_finding(self):
        self.write_source(script='class Demo extends ComicSource {\n  key = "demo"\n  version = "1.0.0"\n  run() { eval(body) }\n}\n')
        with self.assertRaises(SystemExit):
            build_v6.build_sources_payload(normalize=False)

    def test_rejects_version_regression_against_previous_manifest(self):
        self.write_source(meta={"version": "2.0.0"}, script='class Demo extends ComicSource {\n  key = "demo"\n  version = "2.0.0"\n}\n')
        manifest = build_v6.build_manifest(normalize=False)
        self.manifest.write_text(json.dumps(manifest), encoding="utf-8")
        self.write_source(meta={"version": "1.0.0"})
        with self.assertRaises(SystemExit):
            build_v6.build_manifest(normalize=False)

    def _routes_bytes(self, **overrides):
        data = {
            "schema": build_v6.DIRECT_ROUTES_SCHEMA,
            "revision": 1,
            "routes": [
                {
                    "id": "demo_route",
                    "hosts": ["api.example.com", "*.example.com"],
                    "edgeIps": ["104.18.10.118"],
                    "quicHints": ["api.example.com"],
                    "mode": "fallback",
                    "quicEnabled": True,
                    "verifyCertificates": True,
                }
            ],
        }
        data.update(overrides)
        return (json.dumps(data, ensure_ascii=False) + "\n").encode("utf-8")

    def test_direct_routes_rejects_insecure_tls_and_private_ips(self):
        ok_ref = build_v6.validate_direct_routes_bytes(self._routes_bytes())
        self.assertEqual(ok_ref["revision"], 1)
        self.assertEqual(ok_ref["path"], "direct-routes.json")

        # verifyCertificates: false rejected
        with self.assertRaises(SystemExit):
            build_v6.validate_direct_routes_bytes(self._routes_bytes(routes=[{
                "id": "bad_tls", "hosts": ["api.example.com"], "edgeIps": ["104.18.10.118"],
                "mode": "replace", "quicEnabled": True, "verifyCertificates": False,
            }]))

        # Non-public IPs rejected
        for bad_ip in ("127.0.0.1", "10.0.0.1", "192.168.1.1", "172.16.0.1", "100.64.0.1", "169.254.1.1", "::1", "fc00::1"):
            with self.assertRaises(SystemExit, msg=f"Should reject {bad_ip}"):
                build_v6.validate_direct_routes_bytes(self._routes_bytes(routes=[{
                    "id": "bad_ip", "hosts": ["api.example.com"], "edgeIps": [bad_ip],
                    "mode": "fallback", "quicEnabled": False, "verifyCertificates": True,
                }]))

        # Invalid mode rejected
        with self.assertRaises(SystemExit):
            build_v6.validate_direct_routes_bytes(self._routes_bytes(routes=[{
                "id": "bad_mode", "hosts": ["api.example.com"], "edgeIps": ["104.18.10.118"],
                "mode": "bypass", "quicEnabled": False, "verifyCertificates": True,
            }]))

        # Bare wildcard rejected
        with self.assertRaises(SystemExit):
            build_v6.validate_direct_routes_bytes(self._routes_bytes(routes=[{
                "id": "bad_host", "hosts": ["*"], "edgeIps": ["104.18.10.118"],
                "mode": "fallback", "quicEnabled": False, "verifyCertificates": True,
            }]))

        # Empty routes rejected
        with self.assertRaises(SystemExit):
            build_v6.validate_direct_routes_bytes(self._routes_bytes(routes=[]))

        # Revision regression rejected
        with self.assertRaises(SystemExit):
            build_v6.validate_direct_routes_bytes(self._routes_bytes(revision=1), previous_ref={"revision": 2})


if __name__ == "__main__":
    unittest.main()
