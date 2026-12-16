# December 7 · Adaptive skills and local storage experiments

## Adaptive Skill Loader

On the local JARVIS host, open **More tools → Agent Fleet → Open procedure workbench → Agent tasks → Draft a workflow with a local model**. The planner selects relevant instructions from the installed registry, resolves their pinned dependencies and sends a stable instruction prefix to the configured model. The result identifies the exact skill revisions used. A model call proposes a draft. The ordinary executor independently checks tools, permissions, arguments and prerequisites when the operator runs it.

The default registry is [runtime/planner-skills/registry.json](../runtime/planner-skills/registry.json). It covers notes, documents, projects, tasks, clock and service health. Each record carries an ID, integer version, matching terms, applicable tool names, pinned prerequisites and human-readable text. An active list selects the root revisions. The gateway rejects duplicate versions, invalid or cyclic dependencies and missing revisions. It omits an entire candidate group if permissions or the 8 KiB guidance budget exclude a dependency. To change a skill, add a revision, update the active set and restart the gateway. Keep the old entry for rollback. An operator can point JARVIS_PLANNER_SKILL_REGISTRY at an absolute local registry file. Remote MCP skill previews remain separate from installed planner guidance.

JARVIS_PLANNER_SKILL_MODE accepts selected (default), full or off. Full includes all eligible active skills whose dependencies fit. The loader caches assembled text by selection and model. A stable system-message prefix allows the model service to reuse its own prompt cache. On compatible llama.cpp servers, set JARVIS_PLANNER_LLAMA_CACHE=1 to request cache_prompt explicitly. The receipt distinguishes assembly reuse from actual cached prompt tokens reported by the model. A missing count is unknown. Compressed vectors and model-specific steering weights are deferred as recommended in the briefing. [CompactSkills paper](https://arxiv.org/abs/2612.07134)

Run the controlled comparison from the source directory.

```sh
npm run benchmark:skills -- --context-only
# With the existing JARVIS_WORKFLOW_PLANNER_URL and JARVIS_WORKFLOW_PLANNER_MODEL configured
npm run benchmark:skills -- --rounds 3
```

Six fixed read requests exercise all three modes on the same synthetic tool catalog. The live benchmark counts exact draft matches and records elapsed request time and model-reported token counts. It never executes the plans. Mode order rotates between cases and rounds. The offline comparison measures UTF-8 bytes of skill text only. On the bundled registry, the six requests used 2,530 bytes in selected mode and 8,190 bytes in full mode. Those figures exclude the shared system instructions, user text, tool schemas and request envelope.

## Benchmark pipelined expert reads

The upstream llama.cpp change reads CPU-resident, mmap-backed MoE experts into a device cache. For this path the official switch is the **process environment variable** LLAMA_MOE_CACHE_DIRECT_IO. The whole-model --load-mode dio option controls a different part of the loader. JARVIS uses mmap for both arms of the paired expert experiment. Use a compatible llama-server build containing PR 33698 (such as b13024), MoE GGUF weights and a supported device/cache combination. [Upstream implementation and test conditions](https://github.com/ggml-org/llama.cpp/pull/33698) · [Build b13024](https://github.com/ggml-org/llama.cpp/releases/tag/b13024)

```sh
npm run --silent benchmark:storage -- \
  --binary /opt/llama/bin/llama-server --weights /models/your-moe.gguf \
  --model jarvis-test --cache-mib 4096 --gpu-layers 30 \
  --rounds 2 --runs 3 > storage-results.json
```

Choose cache and layer counts that fit the machine. Each round starts the same local server twice with identical model and expert-cache settings. The first round forces expert direct reads off and then on. The next reverses that order. Each process serves the same deterministic native completion with prompt reuse disabled, once after startup and again for warm samples. No live JARVIS instance is restarted. The command does not clear the operating system's page cache.

The report records launch-to-ready time, first visible text, server-reported prefill and decode time and throughput, process peak resident memory and Linux storage-read bytes where visible. Storage bandwidth is the process's accounted physical bytes divided by request time, including compute. Other platforms and unavailable counters yield null. A change in output, a changed binary or weight-file identity, or absent/conflicting runtime confirmation suppresses the percentage comparison. Positive on-mode confirmation requires both an on-mode diagnostic and a file opened for direct I/O. The report retains individual samples for diagnosing unsupported configurations. The identity check hashes the executable and compares the weight filename, size and modification time. For sharded GGUFs, keep all shards fixed throughout and record their hashes separately if evaluating different downloads.

For a broader matrix of quantizations or expert-cache sizes, create independent managed profiles in the [runtime comparison manifest](FRIDAY-INFERENCE.md). Each profile can have its own weight file and launch.storage settings. Allowed load modes are auto, mmap and dio. The expert switch accepts auto, off and on. Explicit off/on requires mmap, cpuMoe true and a positive expertCacheMiB. Use --storage-only with the comparison runner to run just native storage workloads. Interpret each hardware, model and quantization pair separately.

The release tests exercise real process launches and HTTP streams from a controlled server that checks the exact flags, environment and request body. They also check a silent/unsupported runtime. No published upstream speedup is used as a JARVIS result.
