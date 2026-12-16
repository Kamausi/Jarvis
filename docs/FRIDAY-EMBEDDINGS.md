# Use EmbeddingGemma 2 with the JARVIS evidence index

On a local computer with a trusted installed `google/embeddinggemma-2` snapshot, compatible PyTorch, Pillow, Transformers and Sentence Transformers, run the evidence companion:

```sh
python3 runtime/evidence/clipstral_service.py --encoder embeddinggemma2 --model-dir /path/to/embeddinggemma-2
```

Set these variables on the JARVIS Node host before launch:

```sh
export JARVIS_EVIDENCE_URL=http://127.0.0.1:28420
export JARVIS_EVIDENCE_MODEL=google/embeddinggemma-2
export JARVIS_EVIDENCE_DIMENSIONS=768
```

Open **Local Files → Search by meaning**. Index a selected text or image file, then search by text or a second image. Documents and queries receive their corresponding model prompts. Images use an unprefixed visual input. The companion disables the audio encoder for this profile. The Clipstral profile continues to support short MP4s. The Node host verifies the model, snapshot digest and dimensions before storing a vector. Each model/revision has its own index. Changing providers requires re-indexing the selected sources. Live results still require an active File Vault grant.

Only the selected bytes are sent to the configured companion. The accompanying tests use a local HTTP fixture and an encoder double. The release includes no downloaded weights and makes no claim about retrieval quality or throughput on the Pixel. [Google model card](https://huggingface.co/google/embeddinggemma-2) · [Existing File Vault setup](MULTIMODAL-EVIDENCE.md)
