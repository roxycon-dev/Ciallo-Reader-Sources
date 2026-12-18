import json
import unittest
from pathlib import Path

from tools import build_v6


class TestUnifiedV6Manifest(unittest.TestCase):
    def test_sources_compile_and_manifest_matches(self):
        payload = build_v6.build_sources_payload()
        self.assertGreaterEqual(len(payload), 39)
        ids = {entry["id"] for entry in payload}
        for required in ("alicesw", "auto_novel", "fanqie", "wenku8_library", "mangadex", "js_copy_manga", "zlibrary"):
            self.assertIn(required, ids)

        if build_v6.MANIFEST_PATH.is_file():
            manifest = json.loads(build_v6.MANIFEST_PATH.read_text(encoding="utf-8"))
            self.assertEqual(manifest["schema"], build_v6.SCHEMA_V6)
            self.assertEqual(manifest["sources"], payload)


if __name__ == "__main__":
    unittest.main()
