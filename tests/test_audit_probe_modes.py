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

    def test_markdown_json_status_no_detail_content(self):
        result = audit._summarize_result(self.source, {**self.payload, "metadataOnly": True})
        text = json.dumps(audit._report_source(result))
        self.assertNotIn("firstId", text)
        self.assertNotIn("firstTitle", text)
        self.assertNotIn("fixture", text)
        self.assertIn('"discovery_pagination": "passed"', text)


if __name__ == "__main__":
    unittest.main()
