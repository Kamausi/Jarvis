# Optional llm.asm inference for JARVIS

JARVIS can use a running [llm.asm](https://github.com/alesha-pro/llm.asm) server as an optional inference provider. The useful connection is between JARVIS's Node backend and the server's OpenAI-compatible chat API. This integration preserves the dashboard layout and animated neural core. It does not install firmware, replace an operating system, or run the assembly engine inside a browser.

The provider becomes active only after you configure a reachable, running inference server. No physical GPU or real llm.asm endpoint was available for this implementation. Protocol fixtures verify integration behavior; they are not hardware benchmarks.

## Activate the provider

Use **Node.js 22.13 or later** on the machine running the existing JARVIS backend. Its `npm start` command runs `node src/server.js`.

From the project directory:

```sh
npm install
cp -n .env.llmasm.example .env.llmasm
```

Edit `.env.llmasm`: replace the example server address and set `JARVIS_DEV_TOKEN` to your existing JARVIS development token or a new random secret. To generate a new token locally:

```sh
node --input-type=module -e 'import { randomBytes } from "node:crypto"; console.log(randomBytes(32).toString("hex"))'
```

Load the configuration into your shell, then start JARVIS. The existing start script does not automatically load `.env.llmasm`.

```sh
set -a
. ./.env.llmasm
set +a
npm start
```

Open `http://127.0.0.1:3000/` on that machine and use the existing **Connect local JARVIS** action with your development token. A model selection is optional: JARVIS discovers the loaded model rather than assuming a particular Qwen version.

| Setting | Meaning |
| --- | --- |
| `JARVIS_PROVIDER=llmasm` | Selects this provider explicitly. |
| `JARVIS_LLM_ASM_URL` | Required inference-server origin, for example `http://192.168.1.50:8080`. Supply an origin only, without `/v1`, credentials, query parameters or a fragment. |
| `JARVIS_LLM_ASM_MODE=baremetal` | Default upstream bare-metal mode. Set `linux` for upstream's Linux HTTP server. |
| `JARVIS_LLM_ASM_API_KEY` | Optional bearer credential for an authenticated reverse proxy. Bare-metal llm.asm itself does not authenticate requests. This is separate from the browser's JARVIS token. |
| `JARVIS_MODEL` | Optional model ID. When supplied, it must match a model advertised by `/v1/models`; it does not load or switch the upstream model. |
| `JARVIS_DEV_TOKEN` | Required by the existing development authentication mode. Keep it in the backend environment and enter it through the existing connection dialog. |
| `JARVIS_INFERENCE_TIMEOUT_MS` | Existing inference timeout, in milliseconds; the example uses `120000`. |

Use your existing authenticated proxy or private-network setup when accessing JARVIS from the iPhone. The phone must open the **same Node-served JARVIS application** so its relative `/api/` requests reach that backend. The default `127.0.0.1` binding is reachable only on the backend machine; on the iPhone, `127.0.0.1` means the iPhone itself. This guide does not change network exposure or access controls.

A published static Site or a downloaded HTML preview serves the interface only. It does not run this Node backend or automatically gain access to your LAN GPU. The iPhone black-screen/loading fix is separate from this inference integration.

## Request behavior and compatibility limits

Enable the existing **Enable live local model streaming (experimental)** preference in the Dashboard generation controls to use streaming in chat. With that preference off, JSON replies still work. The existing chat interface uses authenticated `POST /api/assistant/stream`. JARVIS handles upstream requests on the server, discovers models with `/v1/models`, and obtains health information from `/health`. Only recognized, validated health values are exposed; missing measurements remain unavailable.

- **Generation:** requests are bounded to 2,048 generated tokens. Bare-metal mode omits sampling-temperature controls the upstream parser does not implement.
- **Prompt size:** bare-metal requests have conservative limits of 15 KiB of decoded message text and 20 KiB of serialized request body. Oversized requests are rejected with an actionable error; this provider does not silently trim them. These transport limits are different from the model's token context window.
- **Busy server:** a generation guard prevents overlapping local generations, and status polling pauses while a request is active. This does not coordinate other applications that may independently use the same inference server.
- **Streaming:** generation has a deadline and client cancellation handling. Discovery runs first with separate 1.5-second health/model probes; an already-cancelled request never starts generation. Closing a stream releases local resources; it does not establish that every upstream build immediately stops GPU computation.
- **Measurements:** absent token-usage data stays absent. JARVIS does not count SSE fragments as tokens or manufacture a tokens-per-second reading.
- **Capabilities:** a compatible text-chat endpoint does not establish tool calling, image input, audio support or a complete OpenAI API implementation.

If discovery fails, check the configured origin and reachability from the **Node host**. If a configured model is rejected, use an advertised ID or clear `JARVIS_MODEL` to discover it. If a prompt exceeds the transport limit, shorten the submitted conversation or use a provider with a larger supported request capacity.

## Verification

The 23 inference integration tests use real local HTTP fixture servers and cover
authentication, model discovery, UTF-8 and CRLF streaming, missing usage,
request limits, model mismatch, busy status, timeouts, cancellation, failure
framing, and existing llama.cpp/Ollama behavior. The broader 57-test run also
passed the API, Apps, File Vault, iPhone startup, and neural-core preservation
checks. Browser preview verified the Runtime screen and expandable setup.

```sh
npm run check
npm run test:inference
```

This verifies the JARVIS adapter and interface. A real GPU performance result
requires a running llm.asm server and its actual model; none was available here.

## What the upstream claims mean

The source review used commit [`2e5203d79786854dc5388ff23b22050958cd31f4`](https://github.com/alesha-pro/llm.asm/tree/2e5203d79786854dc5388ff23b22050958cd31f4). These are upstream reports, not JARVIS measurements.

The advertised **528 KB** is the EFI executable size. The [ISO builder](https://github.com/alesha-pro/llm.asm/blob/2e5203d79786854dc5388ff23b22050958cd31f4/00-engine/baremetal/qwen35/pack_iso.sh) separately includes `GSP.DAT` firmware and appends the GGUF model. The [engine README](https://github.com/alesha-pro/llm.asm/blob/2e5203d79786854dc5388ff23b22050958cd31f4/00-engine/README.md) describes approximately **20.5 GiB** of weights for the 35B model. “Zero Linux” describes its bare-metal execution mode, not zero storage for model weights. Its separate Linux static binaries still use Linux and NVIDIA device interfaces.

The [Qwen3.5 benchmark report](https://github.com/alesha-pro/llm.asm/blob/2e5203d79786854dc5388ff23b22050958cd31f4/00-engine/kernels/sm86/qwen35-moe/REPORT.md) reports **224.55 versus 153.51 tokens/second, +46.3%**, for Qwen3.5-35B-A3B Q4_K_M 64-token decode on one RTX 3090. That comparison used the Linux static executable, three repetitions, warm-up and excluded model loading. The engines used different benchmark input generators. It is not a measured JARVIS latency improvement or proof that removing Linux caused the gain. The report also discloses unresolved logit differences on some raw token prefixes. Its raw timing logs are referenced at paths on the author's rig; they were not present in the inspected committed tree. The exact quoted Qwen3.6 comparison was not independently substantiated by committed raw measurements in this review.

Hardware support varies by execution mode. The [GPU porting guide](https://github.com/alesha-pro/llm.asm/blob/2e5203d79786854dc5388ff23b22050958cd31f4/00-engine/PORTING_GPU.md) and [Ada verification report](https://github.com/alesha-pro/llm.asm/blob/2e5203d79786854dc5388ff23b22050958cd31f4/00-engine/PORTING_SM89.md) distinguish the RTX 3090 bare-metal path from Linux-static Ada verification on an L40S. Bare-metal Ada still has remaining work; Blackwell and AMD are porting targets. A guide naming RTX 4090, RTX 5090 or AMD cards is not a working-port guarantee for each device. The iPhone and Chromebook can be clients of a compatible server; this integration does not add the required NVIDIA hardware to either device.
