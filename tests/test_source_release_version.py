"""Mixed-version repository publication and exact-byte compatibility tests."""

import hashlib
import json
import tempfile
import unittest
from datetime import date, datetime, timezone
from pathlib import Path
from unittest import mock

from tools import build_v6, runtime_v5, source_release_version as labels

DAY = date(2026, 12, 24)
NEXT_DAY = date(2026, 12, 25)
PREV_DAY = date(2026, 12, 23)


class DisplayVersionTests(unittest.TestCase):
    def test_beijing_clock_crosses_utc_midnight_offset(self):
        before = datetime(2026, 12, 23, 15, 59, tzinfo=timezone.utc)
        after = datetime(2026, 12, 23, 16, 0, tzinfo=timezone.utc)
        with mock.patch.object(labels, "datetime") as clock:
            clock.now.side_effect = lambda tz: before.astimezone(tz)
            self.assertEqual(labels.beijing_date(), PREV_DAY)
            clock.now.side_effect = lambda tz: after.astimezone(tz)
            self.assertEqual(labels.beijing_date(), DAY)

    def test_first_same_day_next_day_and_no_op(self):
        first = labels.publication_label(None, changed=True, today=DAY)
        self.assertEqual(first, "2026.12.24.01")
        self.assertEqual(labels.publication_label(first, changed=False, today=NEXT_DAY), first)
        self.assertEqual(labels.publication_label(first, changed=True, today=DAY), "2026.12.24.02")
        self.assertEqual(labels.publication_label(first, changed=True, today=NEXT_DAY), "2026.12.25.01")

    def test_clock_rollback_and_zero_padding(self):
        self.assertEqual(labels.publication_label("2026.12.24.08", changed=True, today=PREV_DAY),
                         "2026.12.24.09")
        self.assertEqual(labels.publication_label("2026.12.24.09", changed=True, today=DAY),
                         "2026.12.24.10")
        self.assertEqual(labels.publication_label("2026.12.31.99", changed=True, today=date(2027, 1, 1)),
                         "2027.01.01.01")
        with self.assertRaises(ValueError):
            labels.publication_label("2026.12.24.99", changed=True, today=DAY)
        self.assertEqual(labels.publication_label("2026.12.24.99", changed=False, today=DAY),
                         "2026.12.24.99")

    def test_grammar_rejects_malformed_metadata(self):
        self.assertEqual(labels.parse_display_version("2024.02.29.01"), (date(2024, 2, 29), 1))
        for bad in (None, 1, "0000.01.01.01", "2025.02.29.01", "2026.00.24.01",
                    "2026.12.32.01", "2026.12.24.00", "2026.12.24.100",
                    "2026.12.24.1", " 2026.12.24.01", "２０２６.12.24.01"):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                labels.parse_display_version(bad)


class V6PublicationTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.path = root / "manifest.json"
        self.source = {"id": "demo", "version": "1.0.0"}
        self.routes = {"path": "direct-routes.json", "revision": 1, "size": 16,
                       "sha256": "0" * 64}
        self.sources_mock = mock.patch.object(build_v6, "build_sources_payload", side_effect=lambda **kwargs:
                                               [self.source.copy()]).start()
        self.routes_mock = mock.patch.object(build_v6, "build_direct_routes_ref", side_effect=lambda **kwargs:
                                              self.routes.copy()).start()
        mock.patch.object(build_v6, "MANIFEST_PATH", self.path).start()
        mock.patch.object(build_v6, "V6_DIR", root).start()
        self.addCleanup(mock.patch.stopall)

    def write(self, manifest):
        self.path.write_bytes((json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode())

    def test_migrates_legacy_manifest_once_and_changes_revision(self):
        # v1.9.11+ clients compare revision and exact digest. An inline label
        # must not be added with the same numeric revision as older bytes.
        legacy = {"schema": build_v6.SCHEMA_V6, "minEngine": build_v6.CURRENT_MIN_ENGINE,
                  "revision": 20, "sources": [self.source], "directRoutes": self.routes}
        self.write(legacy)
        migration = build_v6.build_manifest(normalize=False, publication_date=DAY)
        self.assertEqual(migration["revision"], 21)
        self.assertEqual(migration["displayVersion"], "2026.12.24.01")
        self.assertEqual(migration["sources"], legacy["sources"])
        self.assertEqual(migration["directRoutes"], legacy["directRoutes"])
        self.write(migration)
        raw = self.path.read_bytes()
        with mock.patch.object(labels, "beijing_date", return_value=NEXT_DAY), mock.patch("sys.argv", ["build_v6.py", "--check"]):
            self.assertEqual(build_v6.main(), 0)
        self.assertEqual(build_v6.build_manifest(normalize=False, publication_date=NEXT_DAY), migration)
        self.assertEqual(self.path.read_bytes(), raw)

    def test_changed_source_and_direct_routes_each_advance_label(self):
        first = build_v6.build_manifest(normalize=False, publication_date=DAY)
        self.assertEqual(first["revision"], 1)
        self.write(first)
        self.source["version"] = "1.0.1"
        second = build_v6.build_manifest(normalize=False, publication_date=DAY)
        self.assertEqual(second["revision"], 2)
        self.assertEqual(second["displayVersion"], "2026.12.24.02")
        self.write(second)
        self.routes["revision"] = 2
        third = build_v6.build_manifest(normalize=False, publication_date=NEXT_DAY)
        self.assertEqual(third["revision"], 3)
        self.assertEqual(third["displayVersion"], "2026.12.25.01")
        self.write(third)
        forced = build_v6.build_manifest(bump=True, normalize=False, publication_date=NEXT_DAY)
        self.assertEqual(forced["revision"], 4)
        self.assertEqual(forced["displayVersion"], "2026.12.25.02")

    def test_noncanonical_byte_rewrite_never_reuses_revision(self):
        first = build_v6.build_manifest(normalize=False, publication_date=DAY)
        # Same parsed object, but rewriting this exact file would equivocate.
        self.path.write_text(json.dumps(first), encoding="utf-8")
        with mock.patch.object(labels, "beijing_date", return_value=DAY), mock.patch("sys.argv", ["build_v6.py"]):
            self.assertEqual(build_v6.main(), 0)
        updated = json.loads(self.path.read_text())
        self.assertEqual(updated["revision"], 2)
        self.assertEqual(updated["displayVersion"], "2026.12.24.02")


class V5SidecarTests(unittest.TestCase):
    def setUp(self):
        self.catalog = dict(schema=4, channel="stable", revision=7, minEngine=5,
                            maxEngine=5, sources=[{"id": "demo"}], approvals=[])

    def compile(self, previous, today=DAY):
        return runtime_v5.compile_version_metadata(
            self.catalog, runtime_v5.encode_catalog(self.catalog), previous, publication_date=today,
        )

    def test_legacy_v5_catalog_keeps_exact_keys_revision_and_bytes(self):
        before = runtime_v5.encode_catalog(self.catalog)
        metadata = self.compile(None)
        self.assertEqual(metadata, {"schema": labels.VERSION_SCHEMA, "revision": 7,
                                   "displayVersion": "2026.12.24.01",
                                   "sha256": hashlib.sha256(before).hexdigest()})
        self.assertNotIn("displayVersion", self.catalog)
        self.assertEqual(runtime_v5.encode_catalog(self.catalog), before)
        self.assertEqual(self.compile(metadata, today=NEXT_DAY), metadata)

    def test_second_catalog_same_day_then_day_rollover(self):
        first = self.compile(None)
        self.catalog["revision"] = 8
        self.catalog["sources"].append({"id": "new"})
        second = self.compile(first)
        self.assertEqual(second["displayVersion"], "2026.12.24.02")
        self.assertNotEqual(first["sha256"], second["sha256"])
        self.catalog["revision"] = 9
        self.assertEqual(self.compile(second, today=NEXT_DAY)["displayVersion"], "2026.12.25.01")

    def test_rollback_equivocation_and_wrong_digest_input(self):
        first = self.compile(None)
        self.catalog["sources"].append({"id": "tamper"})
        with self.assertRaises(ValueError):
            self.compile(first)
        self.catalog["revision"] = 6
        with self.assertRaises(ValueError):
            self.compile(first)
        with self.assertRaises(ValueError):
            runtime_v5.compile_version_metadata(self.catalog, b"invalid bytes", None)

    def test_checked_in_sidecar_matches_the_installed_catalog(self):
        catalog_bytes = runtime_v5.OUT.read_bytes()
        catalog = runtime_v5.load(runtime_v5.OUT)
        metadata = runtime_v5.load(runtime_v5.VERSION_OUT)
        self.assertEqual(metadata["revision"], catalog["revision"])
        self.assertEqual(metadata["sha256"], hashlib.sha256(catalog_bytes).hexdigest())
        self.assertNotIn("displayVersion", catalog)
        self.assertEqual(runtime_v5.compile_version_metadata(
            catalog, catalog_bytes, metadata, publication_date=NEXT_DAY), metadata)


if __name__ == "__main__":
    unittest.main()
