import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from tools import live_audit_all_sources as audit


class AuditProbeModeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.assets = self.root / "assets"
        self.assets.mkdir()
        for name in ("_venera_.js", "source_responses.js", "comic_metadata.js", "discover_bridge.js"):
            (self.assets / name).write_text("// synthetic fixture")
        self.registry = self.root / "samples.json"
        self.registry.write_text('{"schemaVersion": 1, "samples": {}}')
        self.patch = mock.patch.object(audit, "PROBE_SAMPLES", self.registry)
        self.patch.start()
        self.addCleanup(self.patch.stop)
        self.source = {"id": "probe", "kind": "novel", "runtime": "js", "status": "active"}
        self.payload = {
            "search": {"count": 1, "firstId": "fixture", "firstTitle": "A"},
            "detail": {"title": "A", "chapters": 2},
            "discovery": {"status": "passed"},
            "discoveryPagination": {"status": "passed"},
            "searchPagination": {"status": "not_supported"},
        }

    def test_metadata_only_is_default_and_not_a_full_pass(self):
        fake = subprocess.CompletedProcess([], 0, json.dumps(self.payload), "")
        with mock.patch.object(audit.subprocess, "run", return_value=fake) as run:
            result = audit.audit_one(self.source, self.assets, 30)
        self.assertIn("--metadata-only", run.call_args.args[0])
        self.assertNotIn("--sample-id", run.call_args.args[0])
        self.assertEqual("passed", result["checks"]["search"]["status"])
        self.assertEqual("passed", result["checks"]["discovery_pagination"]["status"])
        self.assertEqual("blocked", result["checks"]["online_read"]["status"])
        self.assertEqual("blocked", result["status"])

    def test_reviewed_sample_pins_exact_identity_and_absent_sample_is_blocked(self):
        self.registry.write_text(json.dumps({"schemaVersion": 1, "samples": {"probe": {
            "keyword": "fixture", "id": "authorized-id", "permission": "synthetic owned fixture"
        }}}))
        fake = subprocess.CompletedProcess([], 0, json.dumps({**self.payload, "sampleUnavailable": True}), "")
        with mock.patch.object(audit.subprocess, "run", return_value=fake) as run:
            result = audit.audit_one(self.source, self.assets, 30)
        self.assertEqual(["--sample-id", "authorized-id"], run.call_args.args[0][-2:])
        self.assertEqual("blocked", result["checks"]["content_sample"]["status"])
        self.assertEqual("blocked", result["status"])

    def test_login_and_adult_never_run(self):
        for flag in ("adult", "loginRequired"):
            with self.subTest(flag=flag), mock.patch.object(audit.subprocess, "run") as run:
                outcome = audit.audit_one({**self.source, flag: True}, self.assets, 30)
                run.assert_not_called()
                self.assertEqual("blocked", outcome["status"])

    def test_timeout_is_not_parser_failure(self):
        with mock.patch.object(audit.subprocess, "run", side_effect=subprocess.TimeoutExpired([], 30)):
            outcome = audit.audit_one(self.source, self.assets, 30)
        self.assertEqual("blocked", outcome["status"])

    def test_native_report_requires_pinned_provenance_and_status_only_checks(self):
        native = {"id": "mangadex", "kind": "comic", "runtime": "native"}
        path = self.root / "native.json"
        report = {"schemaVersion": 1, "nativeAppCommit": audit.PINNED_APP_COMMIT,
                  "setupStatus": "passed", "complete": True,
                  "sources": [{**native, "status": "blocked", "checks": {"search": "passed",
                  "detail_and_catalog": "passed", "online_read_or_file": "blocked", "download": "blocked"}}]}
        path.write_text(json.dumps(report))
        checks = audit.load_native_report(path, [native])["mangadex"]
        self.assertEqual("passed", checks["search"])
        report["nativeAppCommit"] = "wrong"
        path.write_text(json.dumps(report))
        with self.assertRaises(ValueError):
            audit.load_native_report(path, [native])
        report["nativeAppCommit"] = audit.PINNED_APP_COMMIT
        report["sources"][0]["checks"]["search"] = {"status": "passed", "raw": "private"}
        path.write_text(json.dumps(report))
        with self.assertRaises(ValueError):
            audit.load_native_report(path, [native])

    def test_native_real_metadata_does_not_mask_untested_read_or_static_failure(self):
        contract = {"id": "mangadex", "runtime": "native", "status": "blocked",
                    "reason": "Native adapter cannot be executed", "checks": {
                        "native_manifest_route": {"status": "passed"},
                        "search": {"status": "blocked"},
                        "online_read_or_file": {"status": "blocked"},
                        "download": {"status": "blocked"},
                    }}
        result = audit.combine_native_result(contract, {"search": "passed", "detail_and_catalog": "passed"})
        self.assertEqual("passed", result["checks"]["search"]["status"])
        self.assertEqual("blocked", result["status"])
        self.assertNotIn("reason", result)
        contract["checks"]["native_manifest_route"]["status"] = "failed"
        result = audit.combine_native_result(contract, {"search": "passed"})
        self.assertEqual("failed", result["status"])

    def test_default_daily_inventory_visits_every_active_and_removed_id(self):
        inventory = audit.discover_sources()
        active = [row for row in inventory if row.get("status") == "active"]
        self.assertTrue(active)
        self.assertTrue(any(row.get("adult") for row in active))
        self.assertTrue(any(row.get("loginRequired") for row in active))
        output = self.root / "all.json"
        def connection(meta, *_args):
            on = meta.get("status") == "active"
            return {"status": "passed" if on else "not_applicable",
                    "reason": "anonymous_head_succeeded" if on else "source_removed",
                    "evidence": {"endpointMapped": on}}
        def operations(meta, *_args):
            return {"id": meta["id"], "kind": meta["kind"], "runtime": meta["runtime"],
                    "status": "blocked" if meta.get("status") == "active" else "not_applicable"}
        with mock.patch.object(audit, "audit_source_connectivity", side_effect=connection) as head, \
             mock.patch.object(audit, "audit_one", side_effect=operations):
            self.assertEqual(0, audit.main(["--assets-dir", str(self.assets), "--output", str(output)]))
        report = json.loads(output.read_text())
        self.assertEqual(len(inventory), head.call_count)
        self.assertEqual({row["id"] for row in inventory}, {row["id"] for row in report["sources"]})
        self.assertEqual({"active": len(active), "attempted": len(active)}, report["connectivity_coverage"])
        self.assertTrue(all("connectivity" in row["checks"] for row in report["sources"]))
        self.assertEqual(0, report["summary"]["passed"])

    def test_pixiv_release_evidence_only_marks_registration(self):
        output = self.root / "pixiv.json"
        verdict = {"status": "passed", "reason": "anonymous_head_succeeded",
                   "evidence": {"endpointMapped": True}}
        with mock.patch.object(audit, "audit_source_connectivity", return_value=verdict):
            self.assertEqual(0, audit.main(["--source", "pixiv_novel",
                "--assets-dir", str(self.assets), "--output", str(output),
                "--pixiv-registration-passed"]))
        row = json.loads(output.read_text())["sources"][0]
        self.assertEqual("pixiv_novel", row["id"])
        self.assertEqual("passed", row["checks"]["native_app_registration"])
        self.assertEqual("blocked", row["status"])
        for check in ("search", "detail_and_catalog", "online_read_or_file", "download", "discovery"):
            self.assertEqual("blocked", row["checks"][check])

    def test_native_workflow_requires_main_for_live_and_keeps_read_only_permissions(self):
        workflow = (Path(__file__).resolve().parents[1] / ".github/workflows/source-health.yml").read_text()
        self.assertIn("NativeRepositoryLiveProbeTest", workflow)
        self.assertIn("github.event_name != 'pull_request' && github.ref == 'refs/heads/main' && '1' || '0'", workflow)
        self.assertIn("needs: [native-runtime, pixiv-registration]", workflow)
        self.assertIn("PixivNovelRegistrationProbeTest", workflow)
        self.assertIn("--pixiv-registration-passed", workflow)
        self.assertIn("--native-report", workflow)
        self.assertNotIn("contents: write", workflow)
        self.assertNotIn("pull-requests: write", workflow)
        self.assertNotIn("secrets.", workflow)

    def test_markdown_json_status_no_detail_content(self):
        result = audit._summarize_result(self.source, {**self.payload, "metadataOnly": True})
        text = json.dumps(audit._report_source(result))
        self.assertNotIn("firstId", text)
        self.assertNotIn("firstTitle", text)
        self.assertNotIn("fixture", text)
        self.assertIn('"discovery_pagination": "passed"', text)


if __name__ == "__main__":
    unittest.main()
