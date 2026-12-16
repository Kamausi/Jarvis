"""Exercise the importer against disposable Git repositories and small ZIPs."""
from importlib import import_module
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile

release = import_module("import")


class ImportTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name) / "repo"
        self.root.mkdir()
        self.archive = self.root.parent / "sample.zip"
        self.contents = {"index.html": b"updated\n", "dist/speech/sample.bin": b"\x00\xff"}
        self.files = {
            path: dict(path=path, git_mode="100644", size_bytes=len(data),
                       sha256=release.digest(data))
            for path, data in self.contents.items()
        }
        with ZipFile(self.archive, "w") as z:
            for name, data in self.contents.items():
                z.writestr("export/" + name, data)
        config = patch.multiple(release, ROOT=self.root, ARCHIVE_SIZE=self.archive.stat().st_size,
                                ARCHIVE_SHA=release.digest(self.archive.read_bytes()))
        config.start()
        self.addCleanup(config.stop)
        release.git("init", "-q", "-b", release.BRANCH)
        (self.root / "index.html").write_bytes(b"preview")
        (self.root / "firebase.json").write_bytes(b"{}")
        release.git("add", ".")
        release.git("-c", "user.name=Test", "-c", "user.email=test@example.org",
                    "commit", "-qm", "preview")

    def test_preserves_other_files_and_stages_exact_bytes(self):
        release.stage(self.archive, self.files)
        self.assertEqual(release.git("show", ":firebase.json"), b"{}")
        self.assertEqual(release.git("show", "HEAD:index.html"), b"preview")
        for name, data in self.contents.items():
            self.assertEqual(release.git("show", ":" + name), data)
            self.assertEqual((self.root / name).read_bytes(), data)

    def test_bad_entry_does_not_stage_earlier_files(self):
        self.files["dist/speech/sample.bin"]["sha256"] = "0" * 64
        with self.assertRaisesRegex(SystemExit, "Digest mismatch"):
            release.stage(self.archive, self.files)
        self.assertEqual(release.git("status", "--porcelain"), b"")
        self.assertEqual((self.root / "index.html").read_bytes(), b"preview")

    def test_refuses_dirty_checkout(self):
        (self.root / "index.html").write_bytes(b"local edit")
        with self.assertRaisesRegex(SystemExit, "clean checkout"):
            release.stage(self.archive, self.files)
        self.assertEqual((self.root / "index.html").read_bytes(), b"local edit")

    def test_refuses_changed_zip(self):
        with self.archive.open("ab") as f:
            f.write(b"changed")
        with self.assertRaisesRegex(SystemExit, "original"):
            release.stage(self.archive, self.files)
        self.assertEqual(release.git("status", "--porcelain"), b"")

    def test_refuses_other_branch(self):
        release.git("switch", "-qc", "other")
        with self.assertRaisesRegex(SystemExit, "Check out"):
            release.stage(self.archive, self.files)


if __name__ == "__main__":
    unittest.main()
