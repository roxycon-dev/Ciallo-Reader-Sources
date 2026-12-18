import json
import unittest
from pathlib import Path

from tools import build_v6


class TestUnifiedV6Manifest(unittest.TestCase):
    def test_sources_compile_and_manifest_matches(self):
        import hashlib
        payload = build_v6.build_sources_payload(normalize=False)
        self.assertGreaterEqual(len(payload), 39)
        ids = {entry["id"] for entry in payload}
        for required in ("alicesw", "auto_novel", "fanqie", "wenku8_library", "mangadex", "js_copy_manga", "zlibrary"):
            self.assertIn(required, ids)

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


if __name__ == "__main__":
    unittest.main()
