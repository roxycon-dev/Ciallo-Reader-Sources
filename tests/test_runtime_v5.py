import json
import shutil
import tempfile
import unittest
from pathlib import Path
from tools.runtime_v5 import LIVE, OUT, ROOT, compile_rules, load


class RuntimeTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.directory = Path(tmp.name) / "sources"
        shutil.copytree(LIVE / "sources", self.directory)
        self.base = load(ROOT / "catalog/source.json")
        self.old = compile_rules(self.directory, self.base, load(OUT))

    def compile(self, previous=None):
        return compile_rules(self.directory, self.base, previous or self.old)

    def test_add_pause_restore(self):
        self.assertEqual(self.compile(), self.old)
        key = "repo_test_new"
        folder = self.directory / key
        folder.mkdir()
        row = dict(id=key, title="Sample", kind="novel", publicAdapter=dict(
            origin="https://books.example.org", search=dict(path="/search", query="q",
            rows=".book", title="a", link="a[href]"), catalog=dict(rows=".chapter",link="a[href]"),
            reader=dict(content="#text")))
        def write():
            (folder / "rule.json").write_text(json.dumps(row), encoding="utf-8")
        write()
        added = self.compile()
        (folder / "rule.json").unlink()
        folder.rmdir()
        paused = self.compile(added)
        self.assertEqual(next(x for x in paused["sources"] if x["id"] == key)["availability"], "paused")
        folder.mkdir()
        write()
        restored = self.compile(paused)
        self.assertEqual(restored["sources"], added["sources"])
        self.assertEqual(restored["revision"], self.old["revision"] + 3)
        row["kind"] = "comic"
        write()
        with self.assertRaises(ValueError):
            self.compile(restored)


    def test_alicesw_hosts_and_publish_lists(self):
        path = self.directory / "alicesw" / "rule.json"
        original = load(path)
        for key, value in (
            ("hosts", "https://alicesw.homes"),
            ("hosts", "alicesw.homes,"),
            ("hosts", "www.alicesw.homes,www.alicesw.homes"),
            ("publish", "http://alicesw.net/"),
            ("publish", "https://alicesw.net"),
            ("publish", "https://alicesw.net/path/"),
        ):
            broken = json.loads(json.dumps(original))
            broken["nativeNovel"][key] = value
            path.write_text(json.dumps(broken), encoding="utf-8")
            with self.assertRaises(ValueError):
                self.compile()
        path.write_text(json.dumps(original), encoding="utf-8")
        extended = json.loads(json.dumps(original))
        extended["nativeNovel"]["hosts"] = "www.alicesw.homes,www.alicesw5.homes"
        extended["nativeNovel"]["publish"] = "https://alicesw.net/,https://alicesw.click/"
        path.write_text(json.dumps(extended), encoding="utf-8")
        compiled = self.compile()
        row = next(item for item in compiled["sources"] if item["id"] == "alicesw")
        self.assertEqual(row["nativeNovel"]["hosts"], "www.alicesw.homes,www.alicesw5.homes")

    def test_bad_identity(self):
        key = next(self.directory.iterdir()).name
        path = self.directory / key / "rule.json"
        path.write_text(json.dumps(dict(load(path), id="wrong")), encoding="utf-8")
        with self.assertRaises(ValueError):
            self.compile()
