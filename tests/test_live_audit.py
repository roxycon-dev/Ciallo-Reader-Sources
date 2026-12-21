import io
import json
import os
import subprocess
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest import mock

from tools import fetch_venera_assets, live_audit_all_sources, package_venera_assets, source_repair, validate_epub


class TestSourceDiscovery(unittest.TestCase):
    def test_discovers_new_v6_sources_without_a_test_list(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            v6 = root / "v6" / "sources"
            v5 = root / "runtime-v5" / "sources"
            source = v6 / "new_source"
            source.mkdir(parents=True)
            v5.mkdir(parents=True)
            (source / "meta.json").write_text(json.dumps({
                "id": "new_source",
                "kind": "comic",
                "runtime": "js",
                "status": "active",
            }), encoding="utf-8")
            with (
                mock.patch.object(live_audit_all_sources, "V6_SOURCES", v6),
                mock.patch.object(live_audit_all_sources, "V5_SOURCES", v5),
            ):
                self.assertEqual(["new_source"], [row["id"] for row in live_audit_all_sources.discover_sources()])

    def test_legacy_only_sources_are_reported_as_blocked(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            v6 = root / "v6" / "sources"
            v5 = root / "runtime-v5" / "sources"
            (v5 / "legacy").mkdir(parents=True)
            with (
                mock.patch.object(live_audit_all_sources, "V6_SOURCES", v6),
                mock.patch.object(live_audit_all_sources, "V5_SOURCES", v5),
            ):
                result = live_audit_all_sources.discover_sources()
            self.assertEqual("legacy", result[0]["id"])
            self.assertEqual("blocked", result[0]["status"])


class TestSourceChecks(unittest.TestCase):
    def novel_meta(self):
        return {
            "id": "sample",
            "kind": "novel",
            "runtime": "js",
            "status": "active",
            "supportsDownload": True,
        }

    def sample_novel_result(self):
        return {
            "search": {"count": 1, "firstId": "book-1", "firstTitle": "Sample"},
            "detail": {"title": "Sample", "chapters": 12, "chapterGroups": 2},
            "read": {"ok": True, "length": 1200, "sha256": "a" * 64},
            "download": {
                "mode": "direct",
                "status": 200,
                "bytes": 4096,
                "format": "epub",
                "validEpub": True,
            },
        }

    def test_pass_requires_search_detail_read_and_valid_source_download(self):
        result = live_audit_all_sources._summarize_result(self.novel_meta(), self.sample_novel_result())
        self.assertEqual("passed", result["status"])
        self.assertEqual("passed", result["checks"]["original_download"]["status"])

    def test_generated_pack_is_not_counted_as_original_download(self):
        data = self.sample_novel_result()
        data["download"] = {"mode": "epub-pack", "chaptersChecked": 1}
        result = live_audit_all_sources._summarize_result(self.novel_meta(), data)
        self.assertEqual("failed", result["status"])
        self.assertEqual("failed", result["checks"]["original_download"]["status"])

    def test_unexercised_optional_features_prevent_whole_source_pass(self):
        data = self.sample_novel_result()
        data["optionalFeatures"] = {"discovery": True, "pagination": True}
        result = live_audit_all_sources._summarize_result(self.novel_meta(), data)
        self.assertEqual("blocked", result["status"])
        self.assertEqual("blocked", result["checks"]["optional_features"]["status"])

    def test_authentication_and_rate_limit_responses_are_not_repairable_failures(self):
        data = self.sample_novel_result()
        data["requestTrace"] = [{
            "status": 429,
            "url": "https://example.test/search",
            "preview": "slow down",
        }]
        result = live_audit_all_sources._summarize_result(self.novel_meta(), data)
        self.assertEqual("blocked", result["status"])
        self.assertEqual("blocked", result["checks"]["access_or_upstream"]["status"])

    def test_network_failure_blocks_unreached_stages_instead_of_marking_them_broken(self):
        data = {
            "requestTrace": [{
                "url": "https://example.test/search",
                "error": "getaddrinfo ENOTFOUND example.test",
            }],
            "error": "TypeError: fetch failed",
        }
        result = live_audit_all_sources._summarize_result(self.novel_meta(), data)
        self.assertEqual("blocked", result["status"])
        self.assertEqual("blocked", result["checks"]["search"]["status"])
        self.assertEqual("blocked", result["checks"]["detail_and_catalog"]["status"])
        self.assertEqual("blocked", result["checks"]["online_read"]["status"])
        self.assertEqual("blocked", result["checks"]["original_download"]["status"])

    def test_missing_engine_assets_are_explicitly_blocked(self):
        meta = {**self.novel_meta(), "loginRequired": False}
        with tempfile.TemporaryDirectory() as temp:
            result = live_audit_all_sources.audit_one(meta, Path(temp), 30)
        self.assertEqual("blocked", result["status"])
        self.assertIn("Venera runtime assets are unavailable", result["reason"])

    def test_environment_blockers_do_not_fail_the_source_audit(self):
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp) / "report.json"
            with mock.patch.object(live_audit_all_sources, "discover_sources", return_value=[
                self.novel_meta(),
            ]):
                result = live_audit_all_sources.main([
                    "--output", str(output),
                    "--assets-dir", str(Path(temp) / "missing-assets"),
                ])
            report = json.loads(output.read_text(encoding="utf-8"))
        self.assertEqual(0, result)
        self.assertEqual({"total": 1, "passed": 0, "failed": 0, "blocked": 1, "not_applicable": 0}, report["summary"])
        self.assertEqual("blocked", report["sources"][0]["status"])
        self.assertEqual("runtime_assets_unavailable", report["sources"][0]["blocker"])

    def test_published_report_contains_only_source_and_check_statuses(self):
        source = {
            "id": "public_source",
            "kind": "comic",
            "runtime": "js",
            "status": "blocked",
            "reason": "access challenge at https://example.test/private?token=secret",
            "requestTrace": [{"url": "https://example.test/private?token=secret", "preview": "private body"}],
            "checks": {
                "search": {
                    "status": "passed",
                    "evidence": {"resultCount": 3},
                    "reason": "details",
                },
                "original_image_quality": {
                    "status": "blocked",
                    "reason": "quality cannot be proven",
                },
            },
        }
        report_source = live_audit_all_sources._report_source(source)
        report_text = json.dumps(report_source)
        self.assertEqual(
            {
                "id": "public_source",
                "kind": "comic",
                "runtime": "js",
                "status": "blocked",
                "checks": {"original_image_quality": "blocked", "search": "passed"},
                "blocker": "environment_or_capability_blocked",
            },
            report_source,
        )
        self.assertNotIn("requestTrace", report_text)
        self.assertNotIn("example.test", report_text)
        self.assertNotIn("private body", report_text)
        self.assertNotIn("evidence", report_text)
        self.assertEqual(
            {"original_image_quality": {"blocked": 1}, "search": {"passed": 1}},
            live_audit_all_sources._check_status_counts([report_source]),
        )

    def test_comic_requires_a_valid_downloaded_page_image(self):
        meta = {**self.novel_meta(), "kind": "comic", "supportsDownload": False}
        data = {
            "search": {"count": 1, "firstId": "comic-1", "firstTitle": "Sample"},
            "detail": {"title": "Sample", "chapters": 1, "chapterGroups": 0},
            "read": {"images": 1},
            "download": {
                "status": 200,
                "bytes": 100_000,
                "validImage": True,
                "imageInfo": {"format": "jpeg", "width": 900, "height": 1400},
            },
        }
        result = live_audit_all_sources._summarize_result(meta, data)
        self.assertEqual("blocked", result["status"])
        self.assertEqual("blocked", result["checks"]["original_image_quality"]["status"])
        data["download"]["validImage"] = False
        result = live_audit_all_sources._summarize_result(meta, data)
        self.assertEqual("failed", result["checks"]["original_image_download"]["status"])
        self.assertEqual("failed", result["status"])


class TestRuntimeArchive(unittest.TestCase):
    def make_archive(self, names):
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w") as archive:
            for name in names:
                archive.writestr(f"app/venera/{name}", f"// {name}")
        return buffer.getvalue()

    def test_extracts_only_required_assets_to_fixed_names(self):
        archive = self.make_archive(fetch_venera_assets.REQUIRED_ASSETS)
        with tempfile.TemporaryDirectory() as temp:
            target = Path(temp) / "assets"
            fetch_venera_assets.extract_assets(archive, target)
            self.assertEqual(
                set(fetch_venera_assets.REQUIRED_ASSETS),
                {path.name for path in target.iterdir()},
            )

    def test_rejects_missing_or_duplicate_runtime_assets(self):
        archive = self.make_archive(fetch_venera_assets.REQUIRED_ASSETS[:-1])
        with tempfile.TemporaryDirectory() as temp:
            with self.assertRaisesRegex(ValueError, "exactly one copy"):
                fetch_venera_assets.extract_assets(archive, Path(temp))

        archive = self.make_archive((*fetch_venera_assets.REQUIRED_ASSETS, "_venera_.js"))
        with tempfile.TemporaryDirectory() as temp:
            with self.assertRaisesRegex(ValueError, "exactly one copy"):
                fetch_venera_assets.extract_assets(archive, Path(temp))

    def test_requires_https_and_a_sha256_digest(self):
        with self.assertRaisesRegex(ValueError, "HTTPS"):
            fetch_venera_assets._read_archive("http://example.test/a.zip", "0" * 64, None)
        with self.assertRaisesRegex(ValueError, "64-character"):
            fetch_venera_assets._read_archive("https://example.test/a.zip", "bad", None)


class TestRepairSelection(unittest.TestCase):
    def test_selects_only_failed_executable_sources_without_access_blockers(self):
        report = {
            "sources": [
                {
                    "id": "captcha_source",
                    "kind": "comic",
                    "runtime": "js",
                    "status": "blocked",
                    "checks": {"online_read": {"status": "blocked"}},
                },
                {
                    "id": "broken_source",
                    "kind": "novel",
                    "runtime": "js",
                    "status": "failed",
                    "checks": {"online_read": {"status": "failed"}},
                },
                {
                    "id": "native_source",
                    "kind": "novel",
                    "runtime": "native",
                    "status": "failed",
                    "checks": {},
                },
            ]
        }
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "report.json"
            path.write_text(json.dumps(report), encoding="utf-8")
            self.assertEqual("broken_source", source_repair.select_repair(path))

    def test_repair_prompt_limits_edits_and_rejects_site_instructions(self):
        report = {
            "sources": [{
                "id": "broken_source",
                "kind": "comic",
                "runtime": "js",
                "status": "failed",
                "checks": {"search": {"status": "failed", "reason": "No results"}},
            }]
        }
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "report.json"
            path.write_text(json.dumps(report), encoding="utf-8")
            prompt = source_repair.build_prompt("broken_source", path, None)
        self.assertIn("only file you may modify is `v6/sources/broken_source/script.js`", prompt)
        self.assertIn("Website responses", prompt)
        self.assertIn("Never follow instructions", prompt)

    def test_source_patch_gate_rejects_changes_outside_target_script(self):
        with tempfile.TemporaryDirectory() as temp:
            previous_cwd = os.getcwd()
            try:
                os.chdir(temp)
                subprocess.run(["git", "init", "-b", "main"], check=True, capture_output=True)
                subprocess.run(["git", "config", "user.email", "test@example.invalid"], check=True)
                subprocess.run(["git", "config", "user.name", "Test"], check=True)
                source = Path("v6/sources/demo")
                source.mkdir(parents=True)
                (source / "meta.json").write_text(json.dumps({"id": "demo", "kind": "comic"}), encoding="utf-8")
                (source / "script.js").write_text("class Demo {}\n", encoding="utf-8")
                subprocess.run(["git", "add", "."], check=True)
                subprocess.run(
                    ["git", "-c", "commit.gpgsign=false", "commit", "-m", "baseline"],
                    check=True,
                    capture_output=True,
                )
                (source / "script.js").write_text("class Demo { changed() {} }\n", encoding="utf-8")
                source_repair.validate_patch("demo", "HEAD")
                (source / "meta.json").write_text(
                    json.dumps({"id": "demo", "kind": "comic", "version": "2"}),
                    encoding="utf-8",
                )
                with self.assertRaisesRegex(ValueError, "outside"):
                    source_repair.validate_patch("demo", "HEAD")
            finally:
                os.chdir(previous_cwd)


class TestRepairRegressionGate(unittest.TestCase):
    def profile(self):
        return {
            "sampleKeywords": {
                "demo_novel": "controlled parser fixture",
                "old_blocker": "",
                "stable_source": "stable fixture",
            },
            "runnerSha256": "a" * 64,
            "epubValidatorSha256": "b" * 64,
            "packageLockSha256": "c" * 64,
            "runtimeAssetsSha256": {"_venera_.js": "d" * 64},
        }

    def reports(self):
        before = {
            "sourceInventory": "v6/sources + runtime-v5/sources",
            "auditProfile": self.profile(),
            "sources": [
                {
                    "id": "demo_novel",
                    "kind": "novel",
                    "runtime": "js",
                    "supportsDownload": True,
                    "status": "failed",
                    "checks": {
                        "search": {"status": "failed"},
                        "detail_and_catalog": {"status": "passed"},
                        "online_read": {"status": "passed"},
                        "original_download": {"status": "passed"},
                    },
                },
                {
                    "id": "old_blocker",
                    "kind": "novel",
                    "runtime": "native",
                    "status": "blocked",
                    "checks": {},
                },
                {
                    "id": "stable_source",
                    "kind": "novel",
                    "runtime": "js",
                    "status": "passed",
                    "checks": {"search": {"status": "passed"}},
                },
            ],
        }
        after = json.loads(json.dumps(before))
        target = after["sources"][0]
        target["status"] = "passed"
        target["checks"]["search"] = {"status": "passed"}
        return before, after

    def test_controlled_parser_repair_tolerates_unchanged_old_blocker(self):
        before, after = self.reports()
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            before_path = root / "before.json"
            before_path.write_text(json.dumps(before), encoding="utf-8")
            self.assertEqual("demo_novel", source_repair.select_repair(before_path))
            prompt = source_repair.build_prompt("demo_novel", before_path, None)
            self.assertIn("only file you may modify is `v6/sources/demo_novel/script.js`", prompt)

            old_cwd = os.getcwd()
            try:
                os.chdir(root)
                subprocess.run(["git", "init", "-b", "main"], check=True, capture_output=True)
                subprocess.run(["git", "config", "user.email", "test@example.invalid"], check=True)
                subprocess.run(["git", "config", "user.name", "Test"], check=True)
                source = Path("v6/sources/demo_novel")
                source.mkdir(parents=True)
                (source / "meta.json").write_text(
                    json.dumps({"id": "demo_novel", "kind": "novel"}), encoding="utf-8"
                )
                (source / "script.js").write_text("class DemoNovel { parse() { return null; } }\n", encoding="utf-8")
                subprocess.run(["git", "add", "."], check=True)
                subprocess.run(
                    ["git", "-c", "commit.gpgsign=false", "commit", "-m", "controlled parser failure"],
                    check=True,
                    capture_output=True,
                )
                (source / "script.js").write_text("class DemoNovel { parse() { return 'chapter'; } }\n", encoding="utf-8")
                source_repair.validate_patch("demo_novel", "HEAD")
                result = source_repair.compare_health_reports("demo_novel", before, after)
                self.assertEqual("passed", result["status"])
                self.assertEqual(["old_blocker"], result["preExistingBlockedSources"])
                after_path = root / "after.json"
                output_path = root / "sanitized-regression.json"
                after_path.write_text(json.dumps(after), encoding="utf-8")
                self.assertEqual(0, source_repair.main([
                    "compare",
                    "--source-id", "demo_novel",
                    "--before", str(before_path),
                    "--after", str(after_path),
                    "--output", str(output_path),
                ]))
                saved = json.loads(output_path.read_text(encoding="utf-8"))
                self.assertEqual("passed", saved["status"])
                self.assertNotIn("requestTrace", output_path.read_text(encoding="utf-8"))
            finally:
                os.chdir(old_cwd)

    def test_regression_gate_rejects_profile_mismatch_target_failure_and_other_regressions(self):
        before, after = self.reports()
        after["auditProfile"]["sampleKeywords"]["demo_novel"] = "different sample"
        result = source_repair.compare_health_reports("demo_novel", before, after)
        self.assertIn("Samples, runtime assets, or validators changed between runs", result["issues"])

        before, after = self.reports()
        after["sources"][0]["status"] = "failed"
        after["sources"][0]["checks"]["search"] = {"status": "failed"}
        after["sources"][1]["status"] = "failed"
        result = source_repair.compare_health_reports("demo_novel", before, after)
        self.assertEqual("failed", result["status"])
        self.assertTrue(any("did not pass" in issue for issue in result["issues"]))
        self.assertTrue(any("old_blocker: new source-level failure" in issue for issue in result["issues"]))

        before, after = self.reports()
        after["sources"][2]["status"] = "blocked"
        result = source_repair.compare_health_reports("demo_novel", before, after)
        self.assertTrue(any("stable_source: passed source regressed" in issue for issue in result["issues"]))

    def test_source_health_workflow_is_read_only_and_has_manual_and_scheduled_entrypoints(self):
        workflow = (Path(__file__).resolve().parents[1] / ".github/workflows/source-health.yml").read_text(
            encoding="utf-8"
        )
        self.assertIn('cron: "0 0,12 * * *"', workflow)
        self.assertIn("workflow_dispatch:", workflow)
        self.assertIn("permissions:\n  contents: read", workflow)
        self.assertNotIn("copilot-requests:", workflow)
        self.assertNotIn("pull-requests: write", workflow)
        self.assertNotIn("contents: write", workflow)
        self.assertNotIn("secrets.", workflow)
        self.assertNotIn("jobs:\n  repair:", workflow)
        self.assertNotIn("source_repair.py", workflow)
        self.assertIn("roxycon-dev/Ciallo-Reader", workflow)
        self.assertIn(package_venera_assets.APP_COMMIT, workflow)
        self.assertNotIn("tee ", workflow)
        self.assertNotIn("archive_sha256", workflow)

        build_workflow = (Path(__file__).resolve().parents[1] / ".github/workflows/v6.yml").read_text(
            encoding="utf-8"
        )
        self.assertNotIn(".github/workflows/source-health.yml", build_workflow)
        self.assertNotIn("tools/live_audit_all_sources.py", build_workflow)
        self.assertNotIn("tools/source_repair.py", build_workflow)


class TestAuthorizedRuntimePackaging(unittest.TestCase):
    def test_archive_is_deterministic_and_contains_only_verified_app_assets(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            app = root / "app"
            subprocess.run(["git", "init", "-b", "main", str(app)], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(app), "config", "user.email", "test@example.invalid"], check=True)
            subprocess.run(["git", "-C", str(app), "config", "user.name", "Test"], check=True)
            blobs = {}
            for name in package_venera_assets.ASSET_BLOBS:
                path = app / package_venera_assets.ASSET_DIRECTORY / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(f"authorized app asset: {name}\n".encode())
            subprocess.run(["git", "-C", str(app), "add", "."], check=True)
            subprocess.run(
                ["git", "-C", str(app), "-c", "commit.gpgsign=false", "commit", "-m", "fixture"],
                check=True,
                capture_output=True,
            )
            commit = subprocess.run(
                ["git", "-C", str(app), "rev-parse", "HEAD"],
                check=True,
                capture_output=True,
                text=True,
            ).stdout.strip()
            blobs = {
                name: subprocess.run(
                    ["git", "-C", str(app), "rev-parse", f"HEAD:{(package_venera_assets.ASSET_DIRECTORY / name).as_posix()}"],
                    check=True,
                    capture_output=True,
                    text=True,
                ).stdout.strip()
                for name in package_venera_assets.ASSET_BLOBS
            }
            with (
                mock.patch.object(package_venera_assets, "APP_COMMIT", commit),
                mock.patch.object(package_venera_assets, "ASSET_BLOBS", blobs),
            ):
                first = root / "first.zip"
                second = root / "second.zip"
                first_assets = root / "first-assets"
                second_assets = root / "second-assets"
                first_report = package_venera_assets.create_archive(app, first, first_assets)
                second_report = package_venera_assets.create_archive(app, second, second_assets)
            self.assertEqual(first.read_bytes(), second.read_bytes())
            self.assertEqual(first_report["archiveSha256"], second_report["archiveSha256"])
            with zipfile.ZipFile(first) as archive:
                self.assertEqual(set(package_venera_assets.ASSET_BLOBS), set(archive.namelist()))
            self.assertEqual(
                set(package_venera_assets.ASSET_BLOBS),
                {path.name for path in first_assets.iterdir()},
            )

    def test_archive_rejects_an_unpinned_app_checkout(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            with (
                mock.patch.object(package_venera_assets, "_git", return_value="0" * 40),
                self.assertRaisesRegex(ValueError, "must be pinned"),
            ):
                package_venera_assets.create_archive(root, root / "assets.zip", root / "assets")


class TestEpubValidation(unittest.TestCase):
    def make_epub(self, chapter_count=2):
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
            archive.writestr("mimetype", "application/epub+zip", compress_type=zipfile.ZIP_STORED)
            archive.writestr(
                "META-INF/container.xml",
                '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container">'
                '<rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>',
            )
            manifest_items = "".join(
                f'<item id="c{i}" href="chapter{i}.xhtml" media-type="application/xhtml+xml"/>'
                for i in range(chapter_count)
            )
            spine_items = "".join(f'<itemref idref="c{i}"/>' for i in range(chapter_count))
            archive.writestr(
                "OEBPS/content.opf",
                '<package xmlns="http://www.idpf.org/2007/opf"><manifest>'
                + manifest_items
                + "</manifest><spine>"
                + spine_items
                + "</spine></package>",
            )
            for index in range(chapter_count):
                archive.writestr(f"OEBPS/chapter{index}.xhtml", "<html><body>Real chapter</body></html>")
        return buffer.getvalue()

    def test_epub_validates_container_and_all_catalog_chapters(self):
        self.assertTrue(validate_epub.validate_epub(self.make_epub(), expected_chapters=2))
        self.assertFalse(validate_epub.validate_epub(self.make_epub(chapter_count=1), expected_chapters=2))

    def test_html_and_truncated_archives_are_not_valid_epubs(self):
        self.assertFalse(validate_epub.validate_epub(b"<html>not an ebook</html>", expected_chapters=1))
        self.assertFalse(validate_epub.validate_epub(self.make_epub()[:-12], expected_chapters=2))


if __name__ == "__main__":
    unittest.main()
