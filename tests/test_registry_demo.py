"""Protect the fixed model registry demonstration and its case-by-case results."""
from datetime import datetime, timezone
import hashlib
import importlib.util
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest


ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("registry_demo", ROOT / "scripts/registry-demo.py")
DEMO = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(DEMO)
DATA = json.loads((ROOT / "runtime/theta/registry-cases.json").read_text())
RECORDS = DATA["records"]
HAS_DEPS = all(importlib.util.find_spec(p) for p in ("torch", "safetensors", "numpy"))


class FrozenReceipts(unittest.TestCase):
    def test_pinned_checkpoints_and_case_identity(self):
        self.assertEqual(DATA["format"], "jarvis.registry.examples.v1")
        self.assertEqual(len(RECORDS), 6)
        first, late, linear = DEMO.read("scores")
        score_rows = [first, late, DEMO.read("evaluation-0"), DEMO.read("evaluation-10"),
                      {"correct": 90, "sha256": "da76b6f3df6c02f289aaaac95c618b1e2e45e39b53bdedd760d5b54c9ce3d277"},
                      linear]
        for r, source in zip(RECORDS, score_rows, strict=True):
            self.assertEqual(r["id"], source["sha256"])
            report = r["report"]
            self.assertEqual(report["passed"].count("1"), source["correct"])
            self.assertRegex(report["passed"], "^[01]{160}$")
            self.assertGreater(report["p95Ms"], 0)
            self.assertGreater(report["peakMiB"], 0)
            self.assertEqual(datetime.fromisoformat(report["at"].replace("Z", "+00:00")).tzinfo, timezone.utc)
        for idx, parent in enumerate([None, 0, 1, 1, None, 4]):
            self.assertEqual(RECORDS[idx]["parentId"], None if parent is None else RECORDS[parent]["id"])
        # Bind each ordered prediction mask to its content and evaluation corpus.
        key = "".join(r["id"] + r["report"]["suiteHash"] + r["report"]["passed"] for r in RECORDS)
        self.assertEqual(hashlib.sha256(key.encode()).hexdigest(),
                         "8e6df5767c60b2c7cbe6851f7af2304373b4b2ae03d877bca0edc4d5c2916e95")

    def test_aggregate_gains_do_not_hide_regressions(self):
        for source, candidate, lost, fixed in [
            (0, 1, [154], 70),
            (1, 2, [27, 35, 43, 55, 96, 112, 123, 141, 158], 2),
            (1, 3, [27, 34, 43, 55, 96, 112, 158], 3),
            (2, 3, [34], 4),
            (4, 5, [37, 113], 65),
        ]:
            a, b = (RECORDS[i]["report"] for i in (source, candidate))
            self.assertEqual(a["suiteHash"], b["suiteHash"])
            outcomes = list(zip(a["passed"], b["passed"], strict=True))
            self.assertEqual([i for i, pair in enumerate(outcomes, 1) if pair == ("1", "0")], lost)
            self.assertEqual(outcomes.count(("0", "1")), fixed)
        self.assertNotEqual(RECORDS[0]["report"]["suiteHash"], RECORDS[5]["report"]["suiteHash"])

    @unittest.skipUnless(HAS_DEPS, "Use the Theta interpreter to replay the seeded checkpoint")
    def test_real_linear_replay_matches_all_held_out_cases(self):
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / DEMO.EARLY_LINEAR
            self.assertEqual(DEMO.linear_child(path), RECORDS[5]["id"])
            measured = DEMO.measure(path, "Linear")
            self.assertEqual(measured["id"], RECORDS[4]["id"])
            for field in ("suiteHash", "passed"):
                self.assertEqual(measured["report"][field], RECORDS[4]["report"][field])


if __name__ == "__main__":
    unittest.main()
