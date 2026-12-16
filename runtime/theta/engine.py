"""Offline Theta embedding and isolated reconstruction for local SafeTensors files."""
import argparse
import contextlib
import hashlib
import json
import math
import os
from pathlib import Path
import sys
import tempfile
import time

MAX_BYTES = 256 * 1024 * 1024
MAX_TOKENS = 131072
METHOD = b"jarvis.theta.v1/wsl-theta-1.0.2/keys-sorted/masked-token-mean/l2"
MODEL_FILES = ("model/config.json", "model/model.safetensors")
LAPE_FILES = ("lape_config.json", "lape_index.json", "lape.safetensors")


class Rejected(Exception):
    """Only a controlled reason code crosses the process boundary."""


def require(condition, code):
    if not condition:
        raise Rejected(code)


def digest(path):
    result = hashlib.sha256()
    with path.open("rb") as stream:
        for part in iter(lambda: stream.read(4 * 1024 * 1024), b""):
            result.update(part)
    return result.hexdigest()


def identity(files):
    result = hashlib.sha256(METHOD)
    for f in files:
        result.update(bytes.fromhex(digest(f)))
    return result.hexdigest()


def file_signature(files):
    return [(s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns)
            for s in (path.stat() for path in files)]


def token_count(shape):
    # Theta packs very narrow tensors, but pads wider rows separately.
    count = math.prod(shape)
    if not count:
        return 0
    rows = shape[0] if len(shape) > 1 else 1
    width = count // rows
    if width <= 2:
        return (count + 255) // 256
    return rows * ((width + 255) // 256)


def read_input(path):
    import torch
    from safetensors.torch import load
    require(path.is_file() and 8 < path.stat().st_size <= MAX_BYTES, "theta_input")
    with path.open("rb") as source:
        raw = source.read(MAX_BYTES + 1)
    require(len(raw) <= MAX_BYTES and int.from_bytes(raw[:8], "little") <= 2**22,
            "theta_budget")
    state = dict(sorted(load(raw).items()))
    require(0 < len(state) <= 4096, "theta_budget")
    tokens = 0
    for key, tensor in state.items():
        require(0 < len(key) <= 1024 and tensor.ndim <= 16, "theta_input")
        if tensor.is_floating_point() and tensor.numel():
            require(tensor.dtype in (torch.float16, torch.bfloat16, torch.float32, torch.float64),
                    "theta_input")
            tokens += token_count(tensor.shape)
            require(tokens <= MAX_TOKENS, "theta_budget")
            require(torch.isfinite(tensor.float()).all().item(), "theta_input")
    require(tokens > 0, "theta_input")
    return state, hashlib.sha256(raw).hexdigest(), tokens


def get_lape(state, folder):
    """Select only matching rows. No inference API, network fallback, or zero vectors."""
    import torch
    from theta.lape import layer_string
    from safetensors import safe_open
    config = json.loads((folder / "lape_config.json").read_bytes())
    require(config["dim"] == 512 and config.get("string_format", "lape-v1") == "lape-v1", "theta_lape")
    wanted = {layer_string(k, tuple(v.shape)): k for k, v in state.items()
              if v.is_floating_point() and v.numel()}
    rows = json.loads((folder / "lape_index.json").read_bytes())
    require(isinstance(rows, list), "theta_lape")
    matches = [(wanted[label], i) for i, label in enumerate(rows) if label in wanted]
    require(len(matches) == len(wanted) == len(dict(matches)), "theta_lape")
    n = len(rows)
    del rows
    with safe_open(folder / "lape.safetensors", framework="pt", device="cpu") as table:
        matrix = table.get_slice("embeddings")
        require(matrix.get_shape() == [n, 512], "theta_lape")
        vectors = {name: matrix[i].float() for name, i in matches}
    for vector in vectors.values():
        require(torch.isfinite(vector).all().item() and vector.norm().item() > 0, "theta_lape")
    return config, vectors


def load_pipeline(folder, lape_config, device):
    import torch
    from safetensors.torch import load_file
    from theta import ThetaConfig, ThetaModel, WeightSpacePipeline
    from theta.pipeline_weight_space import PIPELINE_CONFIG
    settings = json.loads((folder / "model/config.json").read_bytes())
    width, layers = settings["d_model"], settings["num_layers"]
    require(type(width) == type(layers) == int and 128 <= width <= 4096
            and width % 128 == 0 and 1 <= layers <= 64, "theta_model")
    # Construct only the installed architecture and require every tensor to match.
    # Metadata from a checkpoint can never choose a Python class or a pickle loader.
    with torch.device("meta"):
        model = ThetaModel(ThetaConfig(d_model=width, num_layers=layers))
    weights = load_file(folder / "model/model.safetensors", device="cpu")
    model.load_state_dict(weights, strict=True, assign=True)
    model.eval().requires_grad_(False).to(device)
    return WeightSpacePipeline(model=model, lape_config=lape_config, **PIPELINE_CONFIG)


def encode_window(pipeline, window):
    return pipeline.model.encode([window.tokens], [window.pos],
                                 signals=[window.signals], batch_size=1)[0]


def pooled(windows, latents, expected):
    import torch
    total, n = torch.zeros(128, dtype=torch.float64), 0
    for window, z in zip(windows, latents, strict=True):
        rows = z[window.mask.any(dim=-1)]
        require(rows.shape[1:] == (128,), "theta_invalid")
        total += rows.sum(dim=0, dtype=torch.float64)
        n += len(rows)
    require(n == expected and n > 0, "theta_invalid")
    mean = total / n
    norm = mean.norm().item()
    require(math.isfinite(norm) and norm > 0, "theta_invalid")
    return (mean / norm).tolist()


def refine_window(pipeline, window, latent, steps):
    """Fit this window's latent to the original floating weights, never the model."""
    import torch
    # batch_encode runs in inference mode. Clone outside it before enabling gradients.
    z = latent.detach().float().clone().requires_grad_(steps > 0)
    optimizer = torch.optim.Adam([z], lr=0.05) if steps else None
    mask = window.mask
    target = window.tokens[mask]
    energy = target.double().square().sum().item()
    scale = max(energy, 1e-12)
    pos = window.pos.unsqueeze(0)
    signals = {key: value.unsqueeze(0) for key, value in window.signals.items()}
    best, initial, best_step = math.inf, None, 0
    for step in range(steps + 1):
        if optimizer:
            optimizer.zero_grad(set_to_none=True)
        values = pipeline.model.decode(z.unsqueeze(0), pos, signals=signals, batch_size=1)[0]
        error = (values.float()[mask] - target).double().square().sum()
        score = error.item()
        require(math.isfinite(score), "theta_invalid")
        if step == 0:
            initial = score
        if score < best:
            best, best_step = score, step
            selected = values.detach().clone()
        if step < steps:
            (error / scale).backward()
            require(z.grad is not None and torch.isfinite(z.grad).all().item(), "theta_invalid")
            optimizer.step()
    return selected, initial, best, best_step, energy


def reconstruct(pipeline, state, windows, latents, steps):
    import torch
    from theta.windowing import Window, to_state_dict
    initial = best = energy = 0.0
    selected_steps, outputs = [], []
    for window, z in zip(windows, latents, strict=True):
        decoded, base, final, selected, original = refine_window(pipeline, window, z, steps)
        initial += base
        best += final
        energy += original
        selected_steps.append(selected)
        outputs.append(Window(tokens=decoded, pos=window.pos, mask=window.mask))
    candidate = to_state_dict(outputs, state, pipeline.tokenizer)
    require(candidate.keys() == state.keys(), "theta_invalid")
    count, squared = 0, 0.0
    for key, value in candidate.items():
        target = state[key]
        require(value.shape == target.shape and value.dtype == target.dtype, "theta_invalid")
        if not target.is_floating_point():
            require(torch.equal(value, target), "theta_invalid")
            continue
        count += target.numel()
        squared += (value.double() - target.double()).square().sum().item()
    require(all(math.isfinite(x) for x in (squared, energy, initial, best)), "theta_invalid")
    return candidate, dict(steps=steps, bestSteps=selected_steps, weights=count,
                           initialTokenMSE=initial / count, bestTokenMSE=best / count,
                           candidateMSE=squared / count, meanSquaredTarget=energy / count)


def write_candidate(path, state, info):
    """Publish an experiment once, atomically. No overwrite even across concurrent jobs."""
    from safetensors.torch import save_file
    fd, tmp = tempfile.mkstemp(dir=path.parent, suffix=".safetensors")
    os.close(fd)
    try:
        save_file(state, tmp, metadata={"jarvis": json.dumps(info, allow_nan=False),
                                       "status": "experimental-unvalidated"})
        candidate_id = digest(Path(tmp))
        os.link(tmp, path)
        return candidate_id
    finally:
        os.unlink(tmp)


def run(args):
    started = time.monotonic()
    folder, path = args.model, args.input
    lape = args.lape or folder / "preprocessing"
    files = [folder / f for f in MODEL_FILES] + [lape / f for f in LAPE_FILES]
    require(all(f.is_file() for f in files[:2]), "theta_model")
    require(all(f.is_file() for f in files[2:]), "theta_lape")
    require(path.is_file() and path.stat().st_size <= MAX_BYTES, "theta_input")
    if args.operation == "reconstruct":
        require(not os.path.lexists(args.output) and args.output.suffix == ".safetensors"
                and args.output.parent.is_dir(), "theta_output")
    stage = "theta_unavailable"
    try:
        import torch
        from importlib.metadata import version
        require(version("wsl-theta") == "1.0.2", stage)
        torch.set_num_threads(min(4, os.cpu_count() or 1))
        torch.manual_seed(0)
        if args.device == "cuda":
            require(torch.cuda.is_available(), "theta_device")
        stage = "theta_input"
        state, checkpoint_id, tokens = read_input(path)
        stage = "theta_lape"
        before = file_signature(files)
        lape_config, vectors = get_lape(state, lape)
        stage = "theta_model"
        encoder_id = identity(files)
        pipeline = load_pipeline(folder, lape_config, args.device)
        stage = "theta_invalid"
        windows = pipeline.prepare_state(state, lape=vectors)
        info = dict(encoderId=encoder_id, checkpointId=checkpoint_id, name=path.name,
                    tokens=tokens, windows=len(windows))
        latents = (encode_window(pipeline, window) for window in windows)
        if args.operation == "embed":
            info.update(format="jarvis.theta.v1", vector=pooled(windows, latents, tokens))
        else:
            candidate, measures = reconstruct(pipeline, state, windows, latents, args.steps)
            info.update(format="jarvis.theta.reconstruction.v1", **measures)
        require(file_signature(files) == before, "theta_model")
        if args.operation == "reconstruct":
            stage = "theta_output"
            info.update(candidateId=write_candidate(args.output, candidate, info))
        info.update(seconds=round(time.monotonic() - started, 6))
        return info
    except Rejected:
        raise
    except (ImportError, ModuleNotFoundError):
        raise Rejected("theta_unavailable") from None
    except MemoryError:
        raise Rejected("theta_resource") from None
    except Exception as exc:
        if "out of memory" in str(exc).lower():
            stage = "theta_resource"
        raise Rejected(stage) from None


def main():
    os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1",
                      HF_HUB_DISABLE_TELEMETRY="1", HF_HUB_DISABLE_PROGRESS_BARS="1",
                      TRANSFORMERS_VERBOSITY="error", TOKENIZERS_PARALLELISM="false")
    parser = argparse.ArgumentParser()
    modes = parser.add_subparsers(dest="operation", required=True)
    for mode in ("embed", "reconstruct"):
        sub = modes.add_parser(mode)
        sub.add_argument("--model", type=Path, required=True)
        sub.add_argument("--input", type=Path, required=True)
        sub.add_argument("--device", choices=["cpu", "cuda"], default="cpu")
        sub.add_argument("--lape", type=Path)
        if mode == "reconstruct":
            sub.add_argument("--steps", type=int, choices=range(11), default=0)
            sub.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    try:
        with contextlib.redirect_stdout(None), contextlib.redirect_stderr(None):
            result = run(args)
        print(json.dumps(result, allow_nan=False, separators=(",", ":")))
    except Rejected as problem:
        print(problem, file=sys.stderr)
        return 1
    except Exception:
        print("theta_invalid", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
