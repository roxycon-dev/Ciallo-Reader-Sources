import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import catalog

class CatalogTests(unittest.TestCase):
    def setUp(self):
        self.source = (Path(__file__).resolve().parents[1] / "catalog/source.json").read_bytes()

    def test_initial_unsigned_catalog(self):
        built = catalog.build_public(self.source)
        value = catalog.validate_payload(built)
        self.assertEqual(value["revision"], 1)
        self.assertEqual(len(value["sources"]), 38)
        self.assertNotIn("signature", value)

    def test_no_change_does_not_bump_revision(self):
        previous = catalog.build_public(self.source)
        changed = json.loads(self.source)
        changed["revision"] = 99
        self.assertEqual(catalog.build_public(json.dumps(changed).encode(), previous), previous)

    def test_changed_catalog_bumps_revision(self):
        previous = catalog.build_public(self.source)
        changed = json.loads(self.source)
        changed["sources"][0]["title"] += " test"
        value = catalog.validate_payload(catalog.build_public(json.dumps(changed, ensure_ascii=False).encode(), previous))
        self.assertEqual(value["revision"], 2)

    def test_no_source_deletion_as_part_of_config_update(self):
        previous = catalog.build_public(self.source)
        changed = json.loads(self.source)
        changed["sources"].pop()
        with self.assertRaises(catalog.Invalid):
            catalog.build_public(json.dumps(changed).encode(), previous)

    def test_no_type_changes(self):
        previous = catalog.build_public(self.source)
        changed = json.loads(self.source)
        changed["sources"][0]["kind"] = ("novel" if changed["sources"][0]["kind"] != "novel" else "ebook")
        with self.assertRaises(catalog.Invalid):
            catalog.build_public(json.dumps(changed).encode(), previous)

    def test_rejects_duplicate_and_invalid_json(self):
        for blob in (b'{"schema":1,"schema":2}', b'{"schema":NaN}', b'\xff'):
            with self.assertRaises(catalog.Invalid):
                catalog.validate_payload(blob)

    def test_remote_script_or_arbitrary_endpoint_rejected(self):
        for key,value in (("script","alert(1)"),("endpoint","https://example.org/"),("publicHtml", {"reader":":has(a)"})):
            item = json.loads(self.source)
            item["sources"][0][key] = value
            with self.assertRaises(catalog.Invalid):
                catalog.validate_payload(json.dumps(item).encode())
