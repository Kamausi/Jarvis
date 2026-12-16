"""Always run the process guards. Use the Theta environment to exercise the real pipeline."""
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest


ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "runtime" / "theta" / "engine.py"
_spec = importlib.util.spec_from_file_location("jarvis_theta_worker", SCRIPT)
engine = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(engine)


class WorkerGuards(unittest.TestCase):
    def test_padding_budget_accounts_for_short_rows_and_empty_tensors(self):
        self.assertEqual(engine.token_count((10, 512)), 20)
        self.assertEqual(engine.token_count((10,)), 1)
        self.assertEqual(engine.token_count((130, 2)), 2)
        self.assertEqual(engine.token_count((5, 0, 10)), 0)
        self.assertEqual(engine.token_count(()), 1)
        self.assertEqual(engine.token_count((3, 3, 3, 32)), 6)
        self.assertGreater(engine.token_count((150000, 3)), engine.MAX_TOKENS)

    def test_model_content_and_lape_bind_identity_without_local_paths(self):
        with TemporaryDirectory() as tmp:
            files = []
            for i in range(5):
                f = Path(tmp) / str(i)
                f.write_bytes(bytes([i]))
                files.append(f)
            ref = engine.identity(files)
            self.assertEqual(len(ref), 64)
            files[2] = files[2].rename(Path(tmp) / "another-config")
            self.assertEqual(ref, engine.identity(files))
            for i, f in enumerate(files):
                f.write_bytes(b"changed")
                self.assertNotEqual(ref, engine.identity(files))
                f.write_bytes(bytes([i]))

    def test_missing_checkpoint_never_resolves_remote_and_prints_only_reason(self):
        with TemporaryDirectory() as tmp:
            r = subprocess.run([sys.executable, "-I", "-B", str(SCRIPT), "embed",
                                "--model", "weightspacelabs/theta-200M", "--input", "private.safetensors"],
                               cwd=tmp, capture_output=True, text=True, timeout=10)
            self.assertEqual((r.returncode, r.stdout, r.stderr), (1, "", "theta_model\n"))
            self.assertEqual(list(Path(tmp).iterdir()), [])

    def test_output_cannot_overwrite_source_or_symlink(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            for f in (engine.MODEL_FILES + engine.LAPE_FILES):
                (root / f).parent.mkdir(parents=True, exist_ok=True)
                (root / f).touch()
            source = root / "source.safetensors"
            source.write_bytes(b"protected bytes")
            link = root / "new.safetensors"
            link.symlink_to(source)
            for output in (source, link):
                args = SimpleNamespace(model=root, lape=root, input=source,
                                       operation="reconstruct", output=output)
                with self.assertRaisesRegex(engine.Rejected, "theta_output"):
                    engine.run(args)
            self.assertEqual(source.read_bytes(), b"protected bytes")


@unittest.skipUnless(importlib.util.find_spec("theta"), "Run in the optional wsl-theta environment")
class PipelineTests(unittest.TestCase):
    def setUp(self):
        import torch
        from safetensors.torch import save_file
        from theta import ThetaConfig, ThetaModel
        from theta.lape import LAPE_CONFIG, layer_string
        torch.manual_seed(1181)
        torch.set_num_threads(2)
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        pre, model = root / "preprocessing", root / "model"
        pre.mkdir()
        model.mkdir()
        self.root = root
        cfg = {"d_model": 128, "num_layers": 1}
        weights = ThetaModel(ThetaConfig(**cfg))
        (model / "config.json").write_text(json.dumps(cfg))
        save_file(weights.state_dict(), model / "model.safetensors")
        self.state = {"fc.weight": torch.randn(10, 512), "counter": torch.tensor(3)}
        (pre / "lape_config.json").write_text(json.dumps(LAPE_CONFIG))
        (pre / "lape_index.json").write_text(json.dumps([layer_string("fc.weight", (10, 512))]))
        save_file({"embeddings": torch.randn(1, 512)}, pre / "lape.safetensors")
        save_file(self.state, root / "sample.safetensors")
        self.args = SimpleNamespace(model=root, input=root / "sample.safetensors", device="cpu",
                                    operation="embed", lape=None)

    def test_real_architecture_runs_without_hub_and_refines_only_latents(self):
        import torch
        from safetensors.torch import load_file
        reference = engine.digest(self.args.input)
        a, b = engine.run(self.args), engine.run(self.args)
        self.assertEqual(a["vector"], b["vector"])
        self.assertEqual(a["checkpointId"], reference)
        self.assertEqual((len(a["vector"]), a["tokens"], a["windows"]), (128, 20, 1))
        self.assertAlmostEqual(sum(v*v for v in a["vector"]), 1)
        self.args.operation, self.args.steps = "reconstruct", 2
        self.args.output = self.root / "candidate.safetensors"
        result = engine.run(self.args)
        self.assertLessEqual(result["bestTokenMSE"], result["initialTokenMSE"])
        self.assertEqual(engine.digest(self.args.input), reference)
        self.assertEqual(engine.digest(self.args.output), result["candidateId"])
        self.assertEqual(result["encoderId"], a["encoderId"])
        candidate = load_file(self.args.output)
        self.assertEqual(candidate["counter"].item(), 3)
        self.assertTrue(torch.isfinite(candidate["fc.weight"]).all())
        self.assertEqual(candidate["fc.weight"].shape, (10, 512))
        with self.assertRaisesRegex(engine.Rejected, "theta_output"):
            engine.run(self.args)

    def test_padding_never_skews_pooling_across_windows(self):
        import torch
        windows = [SimpleNamespace(mask=torch.tensor([[True], [True]])),
                   SimpleNamespace(mask=torch.tensor([[True], [False]]))]
        first, second = torch.zeros(2, 128), torch.zeros(2, 128)
        first[:, 0], second[0, 1], second[1, 2] = 1, 1, 900
        result = engine.pooled(windows, [first, second], 3)
        self.assertAlmostEqual(result[0] / result[1], 2.0)
        self.assertEqual(result[2], 0.0)

    def test_missing_exact_layer_nonfinite_and_missing_encoder_rejected(self):
        import torch
        from safetensors.torch import save_file
        save_file({"fc.weight": torch.ones(11, 512)}, self.args.input)
        with self.assertRaisesRegex(engine.Rejected, "theta_lape"):
            engine.run(self.args)
        save_file({"fc.weight": torch.tensor([float("nan")])}, self.args.input)
        with self.assertRaisesRegex(engine.Rejected, "theta_input"):
            engine.run(self.args)
        save_file(self.state, self.args.input)
        save_file({"fake": torch.ones(1)}, self.root / "model/model.safetensors")
        with self.assertRaisesRegex(engine.Rejected, "theta_model"):
            engine.run(self.args)


if __name__ == "__main__":
    unittest.main()
