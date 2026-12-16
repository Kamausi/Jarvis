# Search approved files by meaning

On the Node-served JARVIS app, open **Local Files** and select an approved vault file to index. A text search such as “forest beside a river” can return a related photo or video. A selected file can also act as a query. Search results include the vault reference, source name, modality and cosine similarity. A score ranks neighbors within one encoder's vector space.

## Configure the encoder on a computer

The included HTTP companion loads a trusted local copy of [Mistral's Clipstral model snapshot](https://huggingface.co/mistralai/Mistral-Multimodal-Embed-1B) with its tokenizer, processor and Python model code. Install PyTorch, Transformers, Pillow, NumPy and OpenCV using [the upstream environment](https://github.com/mistral/mistral-multimodal-embed#installation) for your platform. The upstream release describes Python 3.13, CPU float32 and NVIDIA bfloat16 inference. The companion follows its Transformers methods and uses 16 ordered frames for short videos. This build's model-quality, thermal and device performance still require a physical benchmark.

On the encoder machine, using that Python environment and the JARVIS repository:

```bash
python runtime/evidence/clipstral_service.py --model-dir /absolute/path/to/clipstral-snapshot
```

The service reads local files only when loading the model. At startup it hashes the snapshot contents, including weights, tokenizer and model code, then loads the model once into memory. Startup time includes this sequential disk read. A health response becomes available after load succeeds. Set the following on the JARVIS **Node backend** and restart it:

```dotenv
JARVIS_EVIDENCE_URL=http://127.0.0.1:28420
```

For a separate machine, bind the companion to its private address using `--host`, set the same **distinct** `JARVIS_EVIDENCE_TOKEN` on the companion and JARVIS, and configure the private service origin on Node. A trusted LAN or encrypted private connection is needed for file content. JARVIS accepts a loopback address, RFC1918 literal IPv4 address or unique-local IPv6 address. For IPv6 access to this Python companion, use a local proxy serving the IPv6 endpoint. Each index or file-query action sends that selected file's bytes to the configured encoder. A text query sends the entered text. Mobile clients use the authenticated JARVIS app; its Node host keeps the embeddings in the vault SQLite database. Copying the static HTML onto a phone supplies the interface only.

## Supported inputs and retrieval

Text files (TXT or MD) can contain up to 16 KiB. The companion additionally limits tokenized text to 4,096 tokens. Typed queries support 4 KiB. JPEG, PNG and WebP images support up to 8 MiB and 20 megapixels. Single-clip MP4 inputs support up to 32 MiB, 60 seconds and 4K frame resolution. Each UID can index 512 sources and request up to 30 matches. OCR, code semantics and long-video retrieval would need separate evaluation.

Each stored record contains a UID, opaque file reference, source-version fingerprint, embedding-space identity, modality, timestamp and normalized vector. The companion temporarily writes the current video to a private directory for decoding. After encoding, JARVIS rechecks the grant and current source version inside the SQLite transaction. Files changed, revoked or deleted during the request cannot produce a committed index entry. Search resolves current grants and verifies the source version again. Editing a file excludes its former entry from results until you index it again. An explicit vault root revocation removes its vectors, including vectors from earlier model revisions. Removing an individual index entry keeps its original file available. A new snapshot has a distinct vector space; index selected files again to compare them in that space.

## Interchangeable embedding services

The bundled Clipstral companion implements a JARVIS protocol. Another local encoder can supply the same protocol. Configure its exact `JARVIS_EVIDENCE_MODEL` and `JARVIS_EVIDENCE_DIMENSIONS` (1–4096). The default values are `mistralai/Mistral-Multimodal-Embed-1B` and `1024`. Providers should use a unique revision whenever weights, tokenizer or preprocessing change.

- `GET /health` returns `model`, `revision` (40–64 lowercase hex characters), and integer `dimensions`.
- `POST /embed` accepts one raw UTF-8 text, image or video body with its media type. It responds with the same metadata and a finite, nonzero `embedding` array of exactly that many dimensions.

JARVIS rejects redirects and constrains response size. Browser callers can choose an approved vault reference or enter a text query. Server configuration determines which encoder receives the content.

## Verification

`node --test test/evidence.test.js` exercises the authenticated HTTP routes, SQLite vault persistence and cosine ranking against a fixture service. It covers owner isolation, changing sources, revocation, encoder replacement and invalid vectors. The companion can also be smoke-tested with a fixture encoder before loading real weights. Actual Clipstral retrieval quality and latency on the selected hardware require the installed model.
