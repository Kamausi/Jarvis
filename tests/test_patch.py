import importlib.util
import pathlib
import tempfile
import unittest
from unittest.mock import patch

ROOT = pathlib.Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("pass32_patch", ROOT / "scripts/patch-pass32.py")
upgrade = importlib.util.module_from_spec(spec)
spec.loader.exec_module(upgrade)


class PatchTest(unittest.TestCase):
    def test_html_preserves_game_and_downloads(self):
        # The standalone Pass 32 installer expected its two fragments beside the
        # old web directory. Supply that layout explicitly in the consolidated tree.
        original = (
            "<html><head></head><body><script>\n"
            "// PASS31_NEURAL_GAME\n// JARVIS_DOWNLOADS_PASS30\n"
            "render();probe();\n</script></body></html>"
        )
        with tempfile.TemporaryDirectory() as directory:
            base = pathlib.Path(directory)
            (base / "web").mkdir()
            (base / "web/intelligence.css").write_text(".fixture { display: block; }")
            (base / "web/intelligence.js").write_text("attachIntelligenceControls();")
            with patch.object(upgrade, "BASE", base):
                updated = upgrade.patch_html(original)
                self.assertEqual(upgrade.patch_html(updated), updated)
        for marker in ("PASS31_NEURAL_GAME", "JARVIS_DOWNLOADS_PASS30", "PASS32_INTELLIGENCE",
                       ".fixture { display: block; }", "attachIntelligenceControls();"):
            self.assertIn(marker, updated)

    def test_server_adds_hook_after_authentication(self):
        source = "async function handle(req, res) {\n  const user = await authenticate(req, config);\n}\n"
        updated = upgrade.patch_server(source)
        self.assertIn("await handleIntelligence(req,res,url,user,config)", updated)
        self.assertEqual(upgrade.patch_server(updated), updated)
        self.assertLess(updated.index("const user = await authenticate"), updated.index("await handleIntelligence"))

    def test_unknown_html_rejected(self):
        with self.assertRaises(ValueError):
            upgrade.patch_html("<html></html>")


if __name__ == "__main__":
    unittest.main()
