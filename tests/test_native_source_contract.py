import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from tools import native_source_contract as contract


class NativeSourceContractTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.manifest = self.root / "v6" / "manifest.json"
        self.manifest.parent.mkdir()
        self.native = {"id": "mangadex", "kind": "comic", "runtime": "native", "status": "active"}
        self.write_manifest([self.native])

    def write_manifest(self, entries):
        self.manifest.write_text(json.dumps({"schema": "ciallo-source-repo/v6", "sources": entries}))

    def test_companion_is_never_executed_and_all_live_checks_blocked(self):
        src = self.manifest.parent / "sources" / "mangadex"
        src.mkdir(parents=True)
        (src / "script.js").write_text("throw new Error('must not execute')")
        result = contract.audit_native_contract(self.native, self.manifest)
        self.assertEqual(result["status"], "blocked")
        self.assertEqual(result["checks"]["native_manifest_route"]["status"], "passed")
        self.assertEqual(result["checks"]["native_companion_script_live"]["status"], "not_supported")
        self.assertEqual(result["checks"]["native_app_registration_contract"]["status"], "blocked")
        for name in ("search", "detail_and_catalog", "online_read_or_file", "download", "discovery"):
            self.assertEqual(result["checks"][name]["status"], "blocked")

    def test_native_entry_with_script_fields_or_changed_kind_fails(self):
        for entry in [
            {**self.native, "script": "sources/mangadex/script.js"},
            {**self.native, "kind": "novel"},
            {**self.native, "runtime": "js"},
        ]:
            with self.subTest(entry=entry):
                self.write_manifest([entry])
                self.assertEqual(contract.audit_native_contract(self.native, self.manifest)["status"], "failed")
        self.write_manifest([self.native, self.native])
        self.assertEqual(contract.audit_native_contract(self.native, self.manifest)["status"], "failed")

    def test_static_app_registration_requires_exact_reviewed_blobs(self):
        app = self.root / "app"
        files = (*contract.COMMON, contract.NATIVE_REGISTRATION["mangadex"][1])
        synthetic_blobs = {}
        for name in files:
            target = app / contract.JAVA / name
            target.parent.mkdir(parents=True, exist_ok=True)
            raw = name.encode()
            target.write_bytes(raw)
            synthetic_blobs[name] = contract.git_blob_id(raw)
        with patch.dict(contract.APP_BLOBS, synthetic_blobs):
            result = contract.audit_native_contract(self.native, self.manifest, app)
            self.assertEqual(result["checks"]["native_app_registration_contract"]["status"], "passed")
            self.assertEqual(result["status"], "blocked")
            self.assertEqual(result["checks"]["search"]["status"], "blocked")
            (app / contract.JAVA / files[0]).write_text("unreviewed change")
            result = contract.audit_native_contract(self.native, self.manifest, app)
            self.assertEqual(result["checks"]["native_app_registration_contract"]["status"], "blocked")

    def test_login_and_removed_metadata(self):
        result = contract.audit_native_contract({**self.native, "loginRequired": True}, self.manifest)
        self.assertIn("Authentication", result["checks"]["download"]["reason"])
        removed = contract.audit_native_contract({**self.native, "status": "removed"}, self.manifest)
        self.assertEqual(removed["status"], "not_applicable")
        paused = contract.audit_native_contract({**self.native, "status": "paused"}, self.manifest)
        self.assertEqual(paused["status"], "blocked")


if __name__ == "__main__":
    unittest.main()
