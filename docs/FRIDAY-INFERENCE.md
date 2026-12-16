# Route local chat across devices

Use the router when you have two or more known inference services or want a per-request host-only policy. It is opt-in. With the default provider, JARVIS keeps its existing discovery and chat behavior.

## Set up the host

Set these variables on the Node host and restart the integrated server. Replace the LAN address and both model IDs with your actual deployment. A model must already be loaded and advertised by its service.

```sh
export JARVIS_PROVIDER=router
export JARVIS_INFERENCE_ROUTES='[
  {"id":"mobile","provider":"llamacpp","origin":"http://127.0.0.1:8080","model":"my-compact-model","tasks":["any"],"maxInputBytes":8192,"maxOutputTokens":512},
  {"id":"desktop-code","provider":"ollama","origin":"http://192.168.1.25:11434","model":"my-coder:latest","tasks":["coding","reasoning"],"maxInputBytes":65536,"maxOutputTokens":2048}
]'
```

Use loopback, private IPv4 or unique-local IPv6 literals. Localhost resolves to the Node host. Service discovery checks only the configured addresses. For an authenticated model service add a per-entry `keyEnv` such as `JARVIS_ROUTE_KEY_DESKTOP` and set that variable in the operator environment. Requests use that endpoint's key. The public configuration, authenticated status and chat receipts omit keys and origins. For transport encryption use a trusted HTTPS endpoint. A configured LAN peer can receive the selected message, conversation context and any authorized attachments or project notes on a routed call.

The four supported providers are `llamacpp`, `ollama`, `millie` and `llmasm`. Specify `llmAsmMode:"linux"` for the Linux llm.asm service; its default is bare metal. Duplicate targets are rejected. One llm.asm profile can point to each appliance because the appliance serializes generation.

## Selection and failover

Chat, JSON and SSE use the same policy. Normal prompts are classified locally into general, coding, reasoning, summarization or extraction using simple rules. An API caller may explicitly select a class with `"inferenceTask":"coding"`. Add `"inferenceScope":"host"` to exclude LAN endpoints from both probing and generation for that request. A scope of host means the computer running Node. The reader can inspect the selected endpoint, task, reason and attempt history in `usage.route`. The shared inference status records only routing and performance metadata.

The router filters by location, task, the UTF-8 text bytes in the conversation and requested output tokens. Per-request defaults include a 512-token output allowance. The operator supplies model-specific budgets. These byte limits are conservative application controls; a token window is model-dependent. A specialist ranks before a generalist. Among equally specific endpoints the host wins, then configuration order. Additional optional memory must fit the same input limits and retains its caller-only provenance.

There are at most eight configured endpoints. Parallel health checks have short individual deadlines and coalesce repeated polls for five seconds when healthy or two seconds when unavailable. Only a model reported by discovery is eligible. A chat may send to at most three matching services when busy, offline or failing before output. Any accepted output text binds the request to that endpoint, including a stream that later breaks. Disconnects and the request-wide timeout stop generation. Inspect current readiness in authenticated `GET /api/inference/status`.

## Compare a pair of deployments

Use the same synthetic tool-call benchmark on two existing llama.cpp servers. Each report records the chosen route, advertised model and provider, plus the optional operator-declared engine label. Quality and timing come from the calls performed during that run. This does not change live routing weights. The separate [Bonsai guide](LOCAL-MODEL-MATRIX.md) covers packing and build constraints.

```sh
node scripts/evaluate-local-model.mjs --route compact --runs 3 --engine-label baseline > compact.json
node scripts/evaluate-local-model.mjs --route candidate --runs 3 --engine-label experimental > candidate.json
```

Both route IDs must exist in the operator configuration, use the llama.cpp protocol and serve the named models with native tool-call support. The evaluator checks the model ID on each response. A prose model label cannot establish architecture, provenance, quantization or on-device performance. The test suite exercises the transports with controlled HTTP servers. Hardware quality, latency, energy use and thermal behavior require real models and workloads.

## Compare process-cold and warm performance on hardware

The hardware comparison runner reuses the model evaluator for exact structured actions and the production streaming adapter for time to first visible text. Give it two to eight profiles in a local JSON manifest. The first is the baseline. Supply `route` for an already configured compatible service, or `launch` and `model` to start a separate process on the machine running the comparison. A launched binary must accept the llama-server launch flags and implement its HTTP protocol, including SSE and native tool calls.

```json
[
  {
    "id": "baseline",
    "experiment": "baseline llama.cpp",
    "model": "baseline-gguf",
    "launch": {
      "binary": "/opt/llama-baseline/bin/llama-server",
      "weights": "/models/baseline.gguf",
      "options": {"contextTokens": 4096, "threads": 4, "gpuLayers": 0, "parallel": 1}
    }
  },
  {
    "id": "experiment",
    "experiment": "candidate runtime",
    "model": "candidate-gguf",
    "launch": {
      "binary": "/opt/llama-experiment/bin/llama-server",
      "weights": "/models/candidate.gguf",
      "options": {"contextTokens": 4096, "threads": 4, "gpuLayers": 0, "parallel": 1}
    }
  }
]
```

```sh
node scripts/compare-inference.mjs --manifest my-comparison.json --launch-local --runs 3 > run.json
```

For two existing services, use entries such as `{"id":"baseline","experiment":"stock","route":"compact"}`. Launch fields stay empty in that mode. The cold-start fields in the report are `null` because the harness did not witness a process launch. Aion, ML Drift, MatMoE, DroidPrefill, Hibana or another candidate can be recorded in `experiment` for an actual installation that exposes the required API. Supplying a label does not install an implementation or verify its architecture. For a separate runtime lacking this API, a compatible adapter or its native benchmark is still required.

Each managed profile starts in a dedicated process on loopback, checks the loaded alias and then receives identical synthetic tasks. The launch-to-ready interval includes the readiness check. Launch-to-first-text includes model startup and the first streaming request. Warm repeats use the same prompt. Prompt-cache reuse is recorded when reported by the server. Process-cold measurements do not reset the operating system's file cache. The report includes the hash of the executable and the weight file's name, byte count and modification time. It does not pre-read a multi-gigabyte weight file to calculate a digest before a cold-start measurement.

Four structured-action cases check exact tool selection, arguments, abstention and a tool-result follow-up. A separate two-turn case saves a synthetic exchange to the same JSON workspace-store implementation as JARVIS, opens a fresh instance, replays that history to the model and grades the recalled code. This evaluates continuity across a reopened conversation store. Native GPU KV-cache retention is a separate measurement. Each managed process is stopped before the next profile begins. Existing services are left running.

On Linux the managed service's RSS is sampled after readiness, after each streaming trial and after the suite. For a running co-located route, supply its integer `serverPid` if RSS is wanted. For actual local sensors add paths under `sensors.temperatureMilliC`, `sensors.powerMicrowatts` and/or `sensors.batteryMicroWh` to the profile. For example, an operator can use a thermal-zone temperature counter after verifying its zone label. The harness does not guess a sensor or read workstation CPU readings for a remote phone. Values are sampled points, and battery deltas are whole-device net changes. Record charge state, ambient conditions, device identity and software versions alongside real runs. No output or benchmark score is filled in for absent hardware.

## Set output budgets by task

With the opt-in router, `JARVIS_REASONING_BUDGETS='{"extraction":96,"summarization":256,"reasoning":768}'` sets a default and ceiling for each named class. A smaller caller limit is honored. Routing checks the effective budget against endpoint capacity and the selected server receives that limit. The receipt records the selected task, limit, reported tokens, and measured request time when available. The cap governs emitted tokens. Hidden-state BELT control would require model-runtime support.
