"""Draft boundaries without optional OCR or speech packages."""
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "skills/proofclimb/scripts"))
import knowledge_media as media


class MediaTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.base = Path(folder.name)
        self.root, self.model = self.base / "project", self.base / "local"
        self.root.mkdir()
        self.model.mkdir()
        self.source = self.root / "photo.png"
        self.source.write_bytes(b"fixture")
        self.out = self.base / "report.txt"

    def test_draft_and_preserve(self):
        with patch.object(media, "_ocr", return_value="read this") as mock:
            result = media.draft("ocr", self.root, self.source, self.out, self.model)
            self.assertEqual(result["status"], "needs-review")
            self.assertEqual(self.out.read_bytes(), b"read this\n")
            self.assertEqual(len(result["source_sha256"]), 64)
            with self.assertRaises(ValueError):
                media.draft("ocr", self.root, self.source, self.out, self.model)
            mock.assert_called_once()

    def test_boundaries(self):
        for target in (self.root / "bad.txt", self.model / "bad.txt", self.base / "bad.json"):
            with self.assertRaises(ValueError):
                media.draft("ocr", self.root, self.source, target, self.model)
            self.assertFalse(target.exists())
        with self.assertRaises(ValueError):
            media.draft("ocr", self.model, self.source, self.out, self.root)

    def test_incomplete_local_models(self):
        for key in ("model.bin", "config.json"):
            (self.model / key).touch()
        with self.assertRaisesRegex(ValueError, "tokenizer"):
            media.draft("speech", self.root, self.source, self.out.with_suffix(".vtt"), self.model)
        with self.assertRaisesRegex(ValueError, "tessdata"):
            media.draft("ocr", self.root, self.source, self.out, self.model, "../eng")

    def test_vtt_content(self):
        seg = SimpleNamespace(start=62.125, end=64.234, text="one\n\n --> <two> & three")
        self.assertEqual(media._vtt([seg]), "WEBVTT\n\n00:01:02.125 --> 00:01:04.234\n"
                                            "one --&gt; &lt;two&gt; &amp; three\n")
        seg.start = 65
        with self.assertRaises(ValueError):
            media._vtt([seg])

    def test_empty_or_failed_draft_leaves_no_file(self):
        for value in ("", "  ", "\x00", "x" * 250001):
            with patch.object(media, "_ocr", return_value=value), self.assertRaises(ValueError):
                media.draft("ocr", self.root, self.source, self.out, self.model)
            self.assertFalse(self.out.exists())


if __name__ == "__main__":
    unittest.main()
