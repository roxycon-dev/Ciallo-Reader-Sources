import json
from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
import catalog

def payload(revision=1, **changes):
    obj = dict(schema=1, channel="stable", revision=revision, minEngine=1, maxEngine=1,
               sources=[dict(id="example", title="\u793a\u4f8b", kind="novel")])
    obj.update(changes)
    return json.dumps(obj, ensure_ascii=False).encode("utf-8")

class CatalogTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.fixture = tempfile.TemporaryDirectory(prefix=".test-catalog-", dir=ROOT)
        cls.addClassCleanup(cls.fixture.cleanup)
        cls.root = Path(cls.fixture.name)
        cls.key, cls.pub = cls.root / "ephemeral.pem", cls.root / "ephemeral.pub.pem"
        for args in (["genpkey", "-algorithm", "RSA", "-pkeyopt", "rsa_keygen_bits:3072", "-out", str(cls.key)],
                     ["pkey", "-in", str(cls.key), "-pubout", "-out", str(cls.pub)]):
            result = catalog.openssl(args, capture_output=True)
            if result.returncode != 0:
                raise RuntimeError("Cannot create ephemeral signing test key")
        cls.signed = catalog.create_envelope(payload(), cls.key, cls.pub, scratch=cls.root)

    def test_signed_roundtrip(self):
        self.assertEqual(1, catalog.verify_envelope(self.signed, self.pub, self.root)["revision"])
        self.assertEqual(self.signed, catalog.create_envelope(payload(), self.key, self.pub, scratch=self.root))

    def test_sign_preserves_exact_bytes(self):
        original = payload() + b"\n "
        signed = catalog.create_envelope(original, self.key, self.pub, scratch=self.root)
        self.assertEqual(original, catalog.parse_envelope(signed)[0])

    def test_bad_signature_and_tampering(self):
        for updated in ({"payload": catalog.b64(payload(2))}, {"signature": catalog.b64(b"\0"*384)}):
            with self.subTest(updated=tuple(updated)), self.assertRaises(catalog.Invalid):
                obj = json.loads(self.signed)
                obj.update(updated)
                catalog.verify_envelope(json.dumps(obj).encode(), self.pub, self.root)

    def test_invalid_envelope(self):
        for blob in (b'{"format":1,"format":1,"payload":"","keyId":"","signature":""}', b'\xff',
                     b'\xef\xbb\xbf{}', b' ' * (catalog.MAX_ENVELOPE + 1),
                     b'{"format":1.0,"payload":"","keyId":"","signature":""}',
                     b'{"format":true,"payload":"","keyId":"","signature":""}'):
            with self.subTest(length=len(blob)), self.assertRaises(catalog.Invalid):
                catalog.parse_envelope(blob)
        obj = json.loads(self.signed)
        for field, val in (("keyId", "other"), ("signature", "AA=="), ("payload", "YR=="),
                           ("payload", "eA"), ("other", "")):
            with self.subTest(field=field, val=val), self.assertRaises(catalog.Invalid):
                catalog.parse_envelope(json.dumps({**obj, field: val}).encode())

    def test_strict_payload_failures(self):
        vectors = (payload(revision=True), payload(revision=0), payload(revision=2**31), payload(minEngine=2),
                   payload(maxEngine=0), payload(schema=2), payload(channel="beta"), payload(extra="value"),
                   payload(sources=[]), payload(sources=[dict(id="bad/one", kind="novel", title="valid")]),
                   payload(sources=[dict(id="one", kind="movie", title="valid")]),
                   payload(sources=[dict(id="one", kind="novel", title="valid", javascript="inert marker")]),
                   payload(sources=[dict(id="one", kind="novel", title="control\u202E")]),
                   payload(sources=[dict(id="one", kind="novel", title="a"),dict(id="one", kind="novel", title="b")]),
                   b' ' * (catalog.MAX_PAYLOAD + 1), b'[' * 4096 + b']' * 4096)
        for blob in vectors:
            with self.subTest(vectors=vectors.index(blob)), self.assertRaises(catalog.Invalid):
                catalog.validate_payload(blob)


        for sid in ("mock", "local", "all", "novel", "comic", "ebook", "js_import_foreign"):
            with self.subTest(reserved=sid), self.assertRaises(catalog.Invalid):
                catalog.validate_payload(payload(sources=[dict(id=sid, kind="novel", title="Example")]))


    def test_revision_and_id_migration(self):
        for candidate in (payload(1), payload(2, sources=[dict(id="another", title="new", kind="novel")]),
                          payload(2, sources=[dict(id="example", title="same id", kind="comic")])):
            with self.subTest(candidate=candidate), self.assertRaises(catalog.Invalid):
                catalog.create_envelope(candidate, self.key, self.pub, self.signed, self.root)
        with self.assertRaises(catalog.Invalid):
            catalog.create_envelope(payload(2), self.key, self.pub, scratch=self.root)
        second = catalog.create_envelope(payload(2), self.key, self.pub, self.signed, self.root)
        self.assertEqual(2, catalog.verify_envelope(second, self.pub, self.root)["revision"])

    def test_no_private_key_as_public(self):
        with self.assertRaises(catalog.Invalid):
            catalog.verify_envelope(self.signed, self.key, self.root)


    def test_production_key_anchor(self):
        catalog.validate_key(catalog.PUBLIC_KEY)

    def test_public_rules_require_known_source_and_safe_selector(self):
        def source(rule, sid="sudugu", kind="novel"):
            return dict(id=sid, title="Example", kind=kind, publicHtml=rule)
        accepted = (dict(catalog="#books > ul li a[href]", reader="div#content.story"),
                    dict(catalog="section.toc a.chapter[href]"), dict(reader="#reader-body"),
                    dict(catalog="#list li a[href]", reader="#reader-body"))
        for rule in accepted:
            with self.subTest(rule=rule):
                blob = payload(sources=[source(rule)])
                self.assertEqual(rule, catalog.validate_payload(blob)["sources"][0]["publicHtml"])
        refused = ({}, {"catalog": "#list li a[href]"}, {"reader": "div.con"},
                   {"reader": "div.con", "catalog": "#list  li a[href]"},
                   {"catalog": "div[href] a[href]"}, {"catalog": "div span[href]"},
                   {"catalog": "form.foo a[href]"}, {"catalog": "p a"}, {"reader": "*"},
                   {"reader": "p"}, {"reader": "script#box"}, {"reader": "a.foo[href]"},
                   {"reader": "#one, #two"}, {"reader": "#one:visited"}, {"reader": "#one\\n.two"},
                   {"reader": "div a b c d e span.qq"}, {"reader": "div\u4e2d"},
                   {"reader": "#a", "search": "#b"}, {"reader": " #foo"}, {"reader": "#foo "},
                   {"catalog": "div a[href],a[href]"}, {"reader": "#foo", "host": "invalid.example"},
                   {"reader": ["#foo"]}, "invalid")
        for rule in refused:
            with self.subTest(rule=rule), self.assertRaises(catalog.Invalid):
                catalog.validate_payload(payload(sources=[source(rule)]))
        for sid in ("sudugu", "biquge_co", "dingdian888"):
            rule = {"reader": "article.reader"}
            with self.subTest(allowlisted=sid):
                self.assertEqual(rule, catalog.validate_payload(
                    payload(sources=[source(rule, sid)]))["sources"][0]["publicHtml"])
            with self.subTest(default=sid), self.assertRaises(catalog.Invalid):
                default = {"catalog": catalog.DEFAULT_PUBLIC_HTML[sid]["catalog"]}
                catalog.validate_payload(payload(sources=[source(default, sid)]))
        for sid, kind in (("other", "novel"), ("xyuzhaiwu", "novel"), ("sudugu", "comic"),
                          ("biquge_co", "ebook"), ("dingdian888", "comic")):
            with self.subTest(sid=sid, kind=kind), self.assertRaises(catalog.Invalid):
                catalog.validate_payload(payload(sources=[source({"reader": "#ok"}, sid, kind)]))



    def test_only_aimanhua_accepts_a_single_public_comic_result_class(self):
        def comic(result, sid="js_aimanhua", kind="comic"):
            return payload(sources=[dict(id=sid, kind=kind, title="Example", comicSearch=result)])
        for token in ("search-results-grid", "shelf-grid", "shelf-a", "search-reading", "result-" + "a" * 25, "result-ab-c"):
            with self.subTest(token=token):
                rule = {"resultClass": token}
                self.assertEqual(rule, catalog.validate_payload(comic(rule))["sources"][0]["comicSearch"])
        rejected = ("featured-card","search-Recommend", "search-popular-box", "result-promos", "shelf-related",
                    "search-featured", "result-recommendation", "search-ads", "result-ad-box",
                    "shelf-hot", "search-card-rank", "result-ranking-list", ".search-results-grid",
                    "search-results grid", "search-results,div", "search-results\n", "search-a[b]",
                    "abc-results", "search-", "search-" + "a"*26, "search-ä", "", None, 42)
        for token in rejected:
            with self.subTest(rejected=token), self.assertRaises(catalog.Invalid):
                catalog.validate_payload(comic({"resultClass": token}))
        for rule in ({}, {"resultClass":"search-books", "selectors":[]}, "search-books", None, [],):
            with self.subTest(rule=rule), self.assertRaises(catalog.Invalid):
                catalog.validate_payload(comic(rule))
        for sid, kind in (("js_aimanhua","ebook"), ("js_pufei","comic"), ("sudugu","novel")):
            with self.subTest(sid=sid, kind=kind), self.assertRaises(catalog.Invalid):
                catalog.validate_payload(comic({"resultClass":"search-books"},sid,kind))



    def test_metadata_uses_android_type_contract_even_without_rules(self):
        known = {"sudugu":"novel", "biquge_co":"novel", "dingdian888":"novel", "js_aimanhua":"comic"}
        for sid, expected in known.items():
            for kind in ("novel","comic","ebook"):
                with self.subTest(sid=sid, kind=kind):
                    blob=payload(sources=[dict(id=sid, title="Example", kind=kind)])
                    if kind == expected:
                        self.assertEqual(kind, catalog.validate_payload(blob)["sources"][0]["kind"])
                    else:
                        with self.assertRaises(catalog.Invalid):
                            catalog.validate_payload(blob)

    def test_titles_reject_internal_unicode_controls_and_separators(self):
        for category,char in (("Cc","\x1b"), ("Cf","\u200b"), ("Cs","\ud800"),
                              ("Zl","\u2028"), ("Zp","\u2029")):
            raw = json.dumps(dict(schema=1, channel="stable", revision=1, minEngine=1, maxEngine=1,
                                  sources=[dict(id="example", kind="novel", title="A"+char+"B")])).encode()
            with self.subTest(category=category),self.assertRaises(catalog.Invalid):
                catalog.validate_payload(raw)
        title = "\U0001f600" * 80
        valid=payload(sources=[dict(id="example", kind="novel", title=title)])
        self.assertEqual(title,catalog.validate_payload(valid)["sources"][0]["title"])
        invalid=payload(sources=[dict(id="example", kind="novel", title=title+"X")])
        with self.assertRaises(catalog.Invalid):
            catalog.validate_payload(invalid)


if __name__ == "__main__":
    unittest.main()

