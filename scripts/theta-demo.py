"""Train three tiny, synthetic CPU checkpoints for the JARVIS weight comparison demo.

Run with the Theta Python environment and a new output directory. The named
linear layers match entries in the Theta-200M layer embedding store. The two
MLP checkpoints come from one training run. Use --evaluate FILE to score an
original or reconstructed demo checkpoint on the same held-out examples.
"""
import argparse
import hashlib
import json
from collections import OrderedDict
from pathlib import Path

import torch
from safetensors.torch import load, save
from torch import nn


def fixture(family):
    torch.manual_seed(1771 if family == "mlp" else 1772)
    if family == "mlp":
        inputs = 320
        model = nn.Sequential(OrderedDict([
            ("fc1", nn.Linear(inputs, 50)),
            ("act", nn.ReLU()),
            ("fc2", nn.Linear(50, 10)),
        ]))
        checkpoints = {1: "mlp-early", 12: "mlp-late"}
    else:
        inputs = 512
        model = nn.Sequential(OrderedDict([("fc", nn.Linear(inputs, 10))]))
        checkpoints = {6: "linear"}

    centers = torch.randn(10, inputs) * 0.2
    labels = torch.arange(10).repeat(96)
    rows = centers[labels] + torch.randn(labels.numel(), inputs)
    # The final 160 examples are reserved for evaluation at each checkpoint.
    return model, rows, labels, checkpoints


def score(model, rows, labels):
    model.eval()
    with torch.no_grad():
        scores = model(rows[800:])
        if not torch.isfinite(scores).all():
            raise ValueError("Nonfinite predictions")
        return int((scores.argmax(dim=1) == labels[800:]).sum())


def evaluate(path):
    if not path.is_file() or path.stat().st_size > 262144:
        raise ValueError("Expected a small demo checkpoint")
    with path.open("rb") as stream:
        raw = stream.read(262145)
    state = load(raw)
    family = "mlp" if "fc1.weight" in state else "linear"
    model, rows, labels, _ = fixture(family)
    if any(not t.is_floating_point() or not torch.isfinite(t).all() for t in state.values()):
        raise ValueError("Expected finite floating-point weights")
    model.load_state_dict(state, strict=True)
    correct = score(model, rows, labels)
    return {"name": path.name, "family": family, "correct": correct, "heldOut": 160,
            "accuracy": correct / 160, "sha256": hashlib.sha256(raw).hexdigest()}


def train(directory, family):
    model, rows, labels, checkpoints = fixture(family)
    optimizer = torch.optim.Adam(model.parameters(), lr=0.002, foreach=False)
    for epoch in range(1, max(checkpoints) + 1):
        model.train()
        for ids in torch.randperm(800).split(64):
            optimizer.zero_grad(set_to_none=True)
            loss = nn.functional.cross_entropy(model(rows[ids]), labels[ids])
            loss.backward()
            optimizer.step()
        if epoch in checkpoints:
            correct = score(model, rows, labels)
            raw = save(model.state_dict())
            path = directory / (checkpoints[epoch] + ".safetensors")
            with path.open("xb") as out:
                out.write(raw)
            yield {"name": path.name, "epoch": epoch, "correct": correct,
                   "heldOut": 160, "sha256": hashlib.sha256(raw).hexdigest()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, nargs="?", help="A new directory to create")
    parser.add_argument("--evaluate", type=Path, metavar="FILE", help="Score one demo checkpoint")
    args = parser.parse_args()
    if bool(args.output) == bool(args.evaluate):
        parser.error("Choose either an output directory or --evaluate FILE")
    torch.set_num_threads(1)
    torch.use_deterministic_algorithms(True)
    if args.evaluate:
        print(json.dumps(evaluate(args.evaluate), indent=2))
        return
    args.output.mkdir(parents=True, exist_ok=False)
    reports = list(train(args.output, "mlp"))
    reports.extend(train(args.output, "linear"))
    print(json.dumps(reports, indent=2))


if __name__ == "__main__":
    main()
