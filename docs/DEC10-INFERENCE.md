# Local inference, December 9–10

## Use the Chat controls

Under **Security & connections**, enable **Chat on this API host only** when a chat must stay on the computer running the JARVIS API. This option applies to the main Chat view. Host means the API machine, which can be a different device from the phone displaying the dashboard. The separate Conversation archive retains its reviewed model handoff controls.

**Compact chat history · 4 KiB** uses a short system message and as many contiguous, complete recent question-and-answer pairs as fit. The API counts UTF-8 message content, including project-memory passages. The current user message is mandatory. A request that cannot fit receives HTTP 413. Compact-mode usage exposes the actual content byte count. Model template and HTTP overhead are additional. This is a context budget inspired by the FreeHand brief. It is independent of native action permissions.

The authenticated assistant and streaming routes accept `"inferenceScope":"host"` and `"promptMode":"compact"`. An API caller can mark an expendable request with `"inferencePriority":"background"`. On a shared endpoint, interactive traffic aborts such a request during prefill, before its first response text. The caller receives `inference_preempted` and may retry it. Already-started text, foreground work and other endpoints are protected. This application-level scheduling is process-local. A provider decides when its GPU releases cancelled work. A busy single-request appliance can reject overlapping work.

## Endpoint policy

The standalone providers, configured inference router, model handoffs, screenshot model, evidence service and local evaluation tools use loopback or explicitly configured private IP origins. The text gateway refuses public hosts, URL credentials, redirects and known cloud-backed Ollama tags. A missing host-only route fails before prompt transmission. If automatic discovery has a local provider and a LAN alternative, a host-scoped turn probes only the local candidate.

An operator should set `OLLAMA_NO_CLOUD=1` on the Ollama **server** for a local-only deployment. JARVIS can check the destination and the server's declared metadata. A private proxy's own forwarding configuration is controlled by its operator. [Ollama local-only setting](https://github.com/ollama/ollama/blob/main/docs/faq.mdx)

## Evaluate a coding model

The following optional profiles are available in the inference router and model evaluator. The context token settings apply to the local concurrency launcher. Model-server launch parameters govern actual token capacity. Route limits are measured in UTF-8 bytes and can be lowered by the operator.

| Profile | Default tasks | Input bytes | Output cap | Launcher context per slot |
| --- | --- | ---: | ---: | ---: |
| openfrognano-4b | Coding | 4,096 | 512 | 4,096 tokens |
| qwen4-35b-a3b | Coding | 8,192 | 512 | 8,192 tokens |

Add either object to the existing `JARVIS_INFERENCE_ROUTES` JSON array on a host running `JARVIS_PROVIDER=router`. Replace the example loopback origins and aliases with the exact values advertised at `/v1/models`. Retain your general chat route for other tasks.

```json
[
  {"id":"frog","profile":"openfrognano-4b","provider":"llamacpp","origin":"http://127.0.0.1:8081","model":"frog-local"},
  {"id":"qwen","profile":"qwen4-35b-a3b","provider":"llamacpp","origin":"http://127.0.0.1:8082","model":"qwen-local"}
]
```

These profiles provide conservative trial budgets. They cannot attest to the weight file, quantization or build. Use a locally available conversion compatible with the installed runtime. Test the exact tool calls, corrections, abstention and use of returned evidence before selecting a default. Qwen4 requires a compatible MoE build. [OpenFrogNano report](https://arxiv.org/abs/2612.14924) · [Qwen4 GGUF release](https://huggingface.co/ggml-org/Qwen4-35B-A3B-GGUF) · [Model scoring](LOCAL-MODEL-MATRIX.md)

```sh
node scripts/evaluate-local-model.mjs --route frog --runs 3
node scripts/evaluate-local-model.mjs --route qwen --runs 3
```

## Measure checkpoint behaviour

On a host with a compatible, operator-installed llama-server and local GGUF, choose the matching profile and set the executable and weight paths. The optional build label records the operator's declaration. The report also includes the executable SHA-256, file size and modification time for the weights, architecture and platform. Use a build which accepts the checkpoint and metrics switches. [llama.cpp server controls and metrics](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md)

```sh
node scripts/benchmark-concurrency.mjs --binary "$LLAMA_BINARY" --weights "$LOCAL_GGUF" --model frog-local --profile openfrognano-4b --sessions 2 --rounds 2 --build "$LLAMA_BUILD"
```

Each round starts separate loopback-only processes with zero or eight checkpoints per slot. Order alternates between rounds. Both arms use a minimum 256-token checkpoint interval and issue concurrent, synthetic prime, recall and changed-branch requests. A result includes per-turn time to first text, reported cache hits, wall time, exact-answer checks, available provider metrics and Linux RSS samples. The runner suppresses relative timing claims when answers fail or executable and weight metadata change. A requested checkpoint count alone cannot establish how many checkpoints the runtime actually created. Missing metrics stay absent. Cache-hit token counts and total KV allocation measure different properties.

The tests exercise the launcher with local HTTP protocol fixtures. Measurements on a real Android ARM64 device, released builds or model weights require those devices and assets. The release supplies an evaluation path for the checkpoint and KV-cache recommendations. It leaves MFlashKV and other model-specific compression experiments dependent on measurements.
