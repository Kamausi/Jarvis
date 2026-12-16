"""Build per-example receipts for the fixed JARVIS Theta demonstration.

Usage with the pinned v9 demo files and the local Theta Python environment:

  python -I -B scripts/registry-demo.py INPUT_DIRECTORY DIRECT_FILE REFINED_FILE

The only additional checkpoint is the linear classifier at epoch one, from
the same training schedule as the published epoch-six classifier. No test
examples are used to train or pick weights. Reports are written to stdout.
Every evaluation runs in a fresh Python process so one model's peak memory
does not become the next model's measurement.
"""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import platform
from pathlib import Path
import runpy
import subprocess
import sys
from tempfile import TemporaryDirectory
import time

HERE = Path(__file__).resolve()
EXAMPLES = HERE.parents[1] / "runtime/theta/examples"
SPLIT = 800
COUNT = 160
EARLY_LINEAR = "linear-early.safetensors"


def digest(data):
    return hashlib.sha256(data).hexdigest()


def init_cpu():
    import torch
    torch.set_num_threads(1)
    torch.use_deterministic_algorithms(True)
    return runpy.run_path(str(HERE.with_name("theta-demo.py")))["fixture"]


def linear_child(out):
    """Replay the fixed v9 recipe. Save one additional predetermined epoch."""
    import torch
    from safetensors.torch import save
    model, rows, labels, _ = init_cpu()("linear")
    optimizer = torch.optim.Adam(model.parameters(), lr=0.002, foreach=False)
    for epoch in range(1, 7):
        model.train()
        for ids in torch.randperm(SPLIT).split(64):
            optimizer.zero_grad(set_to_none=True)
            loss = torch.nn.functional.cross_entropy(model(rows[ids]), labels[ids])
            loss.backward()
            optimizer.step()
        if epoch == 1:
            with out.open("xb") as stream:
                stream.write(save(model.state_dict()))
    return digest(save(model.state_dict()))


def suite_hash(family, rows, labels):
    """Bind every ordered test item, its label, and the deterministic scorer."""
    if sys.byteorder != "little":
        raise ValueError("Demo evaluation requires a little-endian CPU")
    header = json.dumps(["jarvis.synthetic.top1.v1", family, list(rows.shape),
                         "float32-le", "int64-le", "lowest-index-tie"],
                        separators=(",", ":")).encode()
    return digest(header + rows.contiguous().numpy().tobytes() +
                  labels.contiguous().numpy().tobytes())


def measure(path, family):
    import resource
    import torch
    from safetensors.torch import load
    model, rows, labels, _ = init_cpu()(family.lower())
    if not path.is_file() or path.stat().st_size > 262144:
        raise ValueError("Expected a small SafeTensors checkpoint")
    with path.open("rb") as fh:
        raw = fh.read(262145)
    if len(raw) > 262144:
        raise ValueError("Checkpoint size exceeded")
    tensors = load(raw)
    if any(t.dtype != torch.float32 or not torch.isfinite(t).all() for t in tensors.values()):
        raise ValueError("Expected finite float32 weights")
    model.load_state_dict(tensors, strict=True)
    data, truth = rows[SPLIT:], labels[SPLIT:]
    if data.shape[0] != COUNT or truth.shape != (COUNT,):
        raise ValueError("Unexpected evaluation split")
    suite = suite_hash(family, data, truth)
    passed, timings = [], []
    model.eval()
    with torch.inference_mode():
        for example in rows[:16].split(1):
            model(example)
        for row, target in zip(data.split(1), truth, strict=True):
            started = time.perf_counter_ns()
            scores = model(row)
            prediction = scores.argmax(dim=1).item()
            timings.append(time.perf_counter_ns() - started)
            if not torch.isfinite(scores).all():
                raise ValueError("Nonfinite output")
            passed.append("1" if prediction == target.item() else "0")
    kb = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    rss_mib = kb / (1048576 if sys.platform == "darwin" else 1024)
    return {
        "id": digest(raw), "bytes": len(raw), "parameters": sum(t.numel() for t in tensors.values()),
        "family": family, "role": "classification",
        "report": {
            "suiteHash": suite, "suite": "Synthetic " + family,
            "passed": "".join(passed),
            "p95Ms": sorted(timings)[(COUNT * 95 + 99) // 100 - 1] / 1e6,
            "peakMiB": round(rss_mib, 3),
            "hardware": "CPU " + platform.machine() + " / 1 thread",
            "at": datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        }
    }


def worker(mode, path):
    result = subprocess.run([sys.executable, "-I", "-B", str(HERE), "--worker", mode, str(path)],
                            check=True, capture_output=True, timeout=90, text=True)
    return json.loads(result.stdout)


def read(name):
    return json.loads((EXAMPLES / (name + ".json")).read_text(encoding="utf-8"))


def build(folder, direct, refined):
    early, late, linear = read("scores")
    records = []

    def add(path, family, parent=None, expected=None):
        entry = worker(family, path)
        if expected and (entry["id"] != expected["sha256"] or
                         entry["report"]["passed"].count("1") != expected["correct"] or
                         expected["heldOut"] != COUNT):
            raise ValueError("File hash or score differs from the v9 experiment")
        entry["name"] = expected["name"] if expected else EARLY_LINEAR
        entry["parentId"] = parent
        records.append(entry)
        return entry["id"]

    first = add(folder / early["name"], "MLP", expected=early)
    original = add(folder / late["name"], "MLP", first, late)
    for steps, path in [(0, direct), (10, refined)]:
        provenance = read("refinement-" + str(steps))
        child = add(path, "MLP", original, read("evaluation-" + str(steps)))
        if (provenance["checkpointId"], provenance["candidateId"], provenance["steps"]) != (original, child, steps):
            raise ValueError("Candidate provenance mismatch")
    with TemporaryDirectory() as tmp:
        path = Path(tmp) / EARLY_LINEAR
        if worker("train", path) != linear["sha256"]:
            raise ValueError("The CPU training recipe did not reproduce the v9 linear classifier")
        initial = add(path, "Linear")
    add(folder / linear["name"], "Linear", initial, linear)
    return {"format": "jarvis.registry.examples.v1", "records": records}


if __name__ == "__main__":
    if len(sys.argv) == 4 and sys.argv[1] == "--worker":
        operation, location = sys.argv[2], Path(sys.argv[3])
        print(json.dumps(linear_child(location) if operation == "train" else measure(location, operation)))
    else:
        parser = argparse.ArgumentParser(description=__doc__)
        for arg in ("folder", "direct", "refined"):
            parser.add_argument(arg, type=Path)
        print(json.dumps(build(**vars(parser.parse_args())), indent=2))
