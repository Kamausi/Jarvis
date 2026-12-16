# Theta on the JARVIS host

JARVIS can compare two trained networks by their weights and make separate reconstruction candidates for evaluation. These operations run on the computer hosting the API. A browser can compare exported vectors without an encoder. The static site and mobile client never need PyTorch or a model download for those comparisons.

## Try it on a phone or desktop

Expand **Dashboard**, open **Training Lab**, then find **Checkpoint comparison**.

- **Compare examples** loads three vectors computed with the released Theta-200M weights. Select a different reference or tap a result to recalculate the ranking. **Reconstruction test** shows the scores from the measured experiment below. This works even when the dashboard says API OFFLINE.
- **Inspect files** reads one or more local SafeTensors files in 1 MiB chunks. It compares SHA-256 hashes, tensor layouts and a 65-bin signed histogram of floating-point weight magnitudes. Identical files collapse into a single record. It uses no network service. The inspector supports a 4 MiB header and files up to 16 GiB, subject to device and browser limits. It rejects unknown or unsafe formats, overlapping data and nonfinite weights. The histogram loses positional information and cannot identify a task. It is scored separately from learned embeddings.
- **Import JSON** accepts a worker report or an exported collection. A collection can hold 128 reports. Only vectors from the same encoder and layer store are compared. Imported identities are unverified. **Export** downloads names, hashes, measurements and vectors without model weights. The browser index clears on reload, clear or account change.
- **Encode with Theta** connects to a separately configured API host. Select **Check Theta host**, choose a file and press **Encode on host**. No upload is necessary. This host accepts one active job and retains its most recent result for retrieval for up to 15 minutes or until the next run. The deadline for a job is ten minutes. Use **Refresh host** to resume checking after a reload. **Cancel** stops the current encoding attempt.

For a desktop running the optional backend, follow the setup below, then run `npm ci` and `npm start` in the project root with your existing host authentication. Open the app served by that host and connect under **Security & connections**. The static hosted dashboard can inspect local files and import exported vectors without backend access. The browser never starts a reconstruction.

## Measured on a CPU

We ran the released [Theta-200M checkpoint](https://huggingface.co/weightspacelabs/theta-200M/tree/1ca50ef01360affdefa2f704371f9d51ba7291d8) with its full layer embedding store. The inputs came from [the seeded demo](../scripts/theta-demo.py), which trains two small classifiers with synthetic data. Each classifier has 800 training examples and 160 reserved evaluation examples. The multilayer perceptron (MLP) was saved at epochs 1 and 12.

| Comparison | Cosine similarity |
| --- | ---: |
| Same MLP at epochs 1 and 12 | 0.9193 |
| Epoch 1 MLP versus linear classifier | 0.8613 |
| Epoch 12 MLP versus linear classifier | 0.8901 |

The two saves of the same MLP were the closest pair. This is a three-file demonstration. Similarity on its own cannot establish ancestry, safety or performance. The [example vectors](../runtime/theta/examples/) are small enough to inspect without downloading weights.

A separate experiment reconstructed the epoch 12 MLP. It has 16,560 floating weights, which Theta packed into 112 valid tokens in one padded window.

| Checkpoint | Weight mean squared error | Correct on 160 reserved examples | Worker elapsed time |
| --- | ---: | ---: | ---: |
| Original | 0 | 140 (87.50%) | — |
| Direct reconstruction | 0.00060504 | 133 (83.13%) | 15.56 seconds |
| Ten steps of latent refinement | 0.00024597 | 136 (85.00%) | 103.10 seconds |

The lowest reconstruction error occurred at step 8. The worker retained this step using only the weight error. That reduced mean squared error by 59.35% compared with direct reconstruction. The refined model still made four more mistakes than the original. JARVIS left the original in place. Times include imports, file hashing, loading, inference and candidate publication, excluding the separate evaluation. They are single measurements on this host. No pretrained chat model, physical phone or CUDA device was benchmarked.

## Set up a local encoder

Run from the extracted JARVIS project on a Linux host. The following example uses Python 3.12, a dedicated environment and the CPU build of PyTorch. The tested model snapshot requires about 2.61 GB of disk space in addition to Python dependencies, inputs, outputs and temporary space. If you already have a local snapshot, point the model variable at it and omit the download.

```sh
python3.12 -m venv "$HOME/.venvs/jarvis-theta"
. "$HOME/.venvs/jarvis-theta/bin/activate"
python -m pip install torch==2.15.0 --index-url https://download.pytorch.org/whl/cpu
python -m pip install -r runtime/theta/requirements.txt
export JARVIS_THETA_PYTHON="$VIRTUAL_ENV/bin/python"
export JARVIS_THETA_MODEL="$HOME/jarvis/models/theta-200M"
export JARVIS_THETA_INPUTS="$HOME/jarvis/theta-demo-inputs"
export JARVIS_THETA_DEVICE=cpu
hf download weightspacelabs/theta-200M --revision 1ca50ef01360affdefa2f704371f9d51ba7291d8 \
  --include "config.json" --include "model/*" --include "preprocessing/*" \
  --local-dir "$JARVIS_THETA_MODEL"
```

To check the pinned files against [the recorded digests](../runtime/theta/manifest-200M.json), run this from the same shell.

```sh
python - <<'PY'
import hashlib, json, os
from pathlib import Path
root = Path(os.environ["JARVIS_THETA_MODEL"])
manifest = json.loads(Path("runtime/theta/manifest-200M.json").read_text())
for name, spec in manifest["assets"].items():
    with (root / name).open("rb") as source:
        if hashlib.file_digest(source, "sha256").hexdigest() != spec["sha256"]:
            raise SystemExit("File mismatch in " + name)
print("Verified", len(manifest["assets"]), "Theta files")
PY
```

Setup uses the network for dependencies and the selected snapshot. The worker subsequently runs with offline model loading, local files, installed classes and strict tensor matching. It never calls a hosted embedding service or executes Python from input checkpoints. The same loader accepts local 1B and 3B snapshots with the published single-file layout. Only the 200M release was run here. Use a compatible PyTorch build and `JARVIS_THETA_DEVICE=cuda` to opt into GPU computation on a suitable host.

## Generate, embed and inspect

Run the demo generator once with a new destination directory. For private inputs, instead set `JARVIS_THETA_INPUTS` to a dedicated folder containing only checkpoints the host owner should be able to view. Keep the input folder separate from the encoder and output folders.

```sh
mkdir -p "$HOME/jarvis"
python -I -B scripts/theta-demo.py "$JARVIS_THETA_INPUTS"
python -I -B tests/test_theta_engine.py -v
python -I -B runtime/theta/engine.py embed --model "$JARVIS_THETA_MODEL" \
  --input "$JARVIS_THETA_INPUTS/mlp-late.safetensors" \
  --device "$JARVIS_THETA_DEVICE" > "$HOME/jarvis/mlp-late.json"
```

The JSON contains one unit-length vector of 128 numbers, source filename, content and encoder hashes, valid token and window counts and elapsed seconds. It lacks raw model weights, but a fingerprint and filename can still identify private work. Share them only intentionally. Compare vectors only when their encoder IDs match. Local hashes detect byte changes. They cannot attest that an imported report was generated by a trusted party.

For the dashboard, use the same environment variables when starting the authenticated JARVIS host. Under Firebase authentication, also set `JARVIS_THETA_OWNER_UID` to the designated owner's UID. Under local development authentication the existing local owner is used. The API exposes only embedding and job control. The command-line experiment below is separate.

## Run an isolated refinement experiment

```sh
original="$JARVIS_THETA_INPUTS/mlp-late.safetensors"
output="$(mktemp -d)"
python -I -B scripts/theta-demo.py --evaluate "$original"
for steps in 0 10
do
  file="$output/candidate-$steps.safetensors"
  python -I -B runtime/theta/engine.py reconstruct --model "$JARVIS_THETA_MODEL" \
    --input "$original" --device "$JARVIS_THETA_DEVICE" --steps "$steps" --output "$file"
  python -I -B scripts/theta-demo.py --evaluate "$file"
done
```

Each experiment writes a new SafeTensors file with an experimental label and origin hashes. The destination must support hard links. Publication fails if the destination already exists. No candidate can change active model settings or replace an existing file. The evaluation script is specific to the demo classifiers. Real inputs require their own held-out task evaluation, and architectures with batch normalization may need recalibration before scoring.

## Method and limits

- The worker uses [wsl-theta 1.0.2](https://pypi.org/project/wsl-theta/1.0.2/), the [released architecture and tokenizer](https://github.com/weightspacelabs/theta) and the embedding and refinement methods in [sections 5.1–5.3 of the research report](https://weightspacelabs.ai/theta/). It sorts tensor names for a stable input order, averages posterior means across real weight tokens, omits fully padded rows, then normalizes for cosine comparison. Partial rows count as one token. Integer buffers are carried through reconstruction unchanged.
- The 256-value tokenizer is row-aware. The worker accepts a single SafeTensors file up to 256 MiB, at most 4,096 tensors, a 4 MiB header and 131,072 valid tokens. The latter caps processing at 64 windows of 2,048 rows. Narrow matrices can reach this limit well below the byte cap. Accepted floating types are FP16, BF16, FP32 and FP64 with finite values representable in FP32. GGUF, pickle files, split checkpoints and models with only integer weights are outside this worker's scope.
- Each nonempty floating parameter requires an exact layer-name and shape match. A missing match returns `theta_lape`. To use a reviewed alternative local layer store, pass `--lape DIRECTORY` to either command. Supply `lape_config.json` with dimension 512, `lape_index.json` containing the ordered strings produced by Theta's `layer_string`, and `lape.safetensors` with an `embeddings` matrix of one 512-value vector per index entry. Use the same store for both models under comparison.
- The encoder ID includes the method, model config, model weights, layer config, index and layer embeddings. The pinned 200M ID is `cc572651310f03bc6d6372baf4aab6a850eca1c4ca91f5f3cde789b27316a386`. A changed store creates a separate comparison space.
- Each requested refinement step updates the latent tensor with Adam at learning rate 0.05 through the frozen decoder. The objective is squared error over valid weights normalized by the window's target energy. Each window retains its lowest-loss state, including step 0. The report separates token-space error and final error after the original tensor types are restored. The implementation caps refinement at ten steps. It does not train against task labels, improve the base language model or promise faster elapsed training.
