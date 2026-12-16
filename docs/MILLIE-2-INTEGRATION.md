# Millie 2 inference and device measurements

JARVIS can use an existing Millie 2 desktop chat server through its authenticated Node backend. Select this provider explicitly. On the JARVIS host, retain your usual authentication configuration and start the backend with these additional settings.

```sh
export JARVIS_PROVIDER=millie
export JARVIS_MILLIE_URL=http://127.0.0.1:28297
npm start
```

The example assumes both servers run on the same machine. Millie’s desktop launcher binds to loopback. An existing authenticated private proxy can supply a different origin. `JARVIS_MILLIE_API_KEY` is an optional proxy credential. `JARVIS_MODEL` is optional and, when supplied, must match the loaded model. JARVIS discovers the active alias from `/props` and `/v1/models` and checks `/health` before generation. Open the Node-served JARVIS interface and use **Runtime** to check the connection. The static hosted interface alone does not provide a model server.

## Chat behavior

The upstream server accepts streaming requests with text deltas in `choices[0].delta.content`. JARVIS sends `stream: true` for both chat modes. Normal chat collects the stream into one reply. Live chat forwards deltas as they arrive. A successful reply requires text, a supported finish reason and `[DONE]`. Incomplete streams return an error. The upstream release controls sampling. Its published server accepts up to 4,096 generated tokens, while the JARVIS chat control currently permits 1–2,048. The adapter supplies text messages, with model tool execution continuing through existing approval controls elsewhere in the app.

Runtime reports the discovered context window and the backend’s attention mode, compute backend, and expert/KV placement when supplied. Metal and Vulkan can have different cache behavior. On the released Vulkan server, expert backing can be disk, RAM or GPU. The optional telemetry comes from the running server configuration. A capacity such as 1M is a model/server setting. JARVIS’s own prompt and history limits still apply.

## Benchmark a connected server

With the JARVIS backend running, give the benchmark the usual development token via `JARVIS_DEV_TOKEN`, or supply a valid JARVIS bearer token via `JARVIS_BENCH_TOKEN`. `JARVIS_BENCH_URL` defaults to the local JARVIS Node origin on port 3000. The harness sends fixed text through the normal authenticated chat route, records the timings, and emits JSON. It omits response text and credentials.

```sh
node scripts/benchmark-millie.mjs --runs 3 --max-tokens 128
```

Use `--prompt-file ./known-prompt.txt` for repeatable prompts up to 4,000 characters. Repeat a prompt to observe whether Millie reuses its prefix. `cachedPromptTokens` measures that reuse. A zero count says nothing about the OS page cache. `elapsedMs` measures the full HTTP request through JARVIS. `firstContentAtBackendMs` starts immediately before the backend contacts the inference server and ends at the first nonempty text. Both include upstream prompt processing. For separate prefill and decode times, use the native runner’s instrumentation. HTTP throughput in the report divides measured output tokens by the entire client request time.

For a startup measurement, record the UTC process start time on a synchronized clock while bringing up Millie. Point the harness at a running JARVIS backend. `--launched-at <ISO-timestamp> --wait-seconds 180` reports the interval to the first sampled ready response as an upper bound. A server already running without that timestamp has no cold-start measurement. `--runs 20` gives a sequence of samples for sustained use. Record device, model variant, context size, output cap, power source, cooling and previous cache state when comparing runs.

The following optional readings apply to the machine running the harness. Run it on the inference device when making device claims. Choose files that expose the indicated units.

| Switch | Measurement |
| --- | --- |
| `--storage-file PATH` | Reads at most 64 MiB sequentially from an existing file after the chat runs. Records bytes and elapsed time. The OS may serve cached pages. This measures a buffered read, distinct from the engine’s random expert reads. |
| `--temperature-mc-file PATH` | Samples an integer sensor in millidegrees Celsius immediately before and after each request and records Celsius. Thermal throttling requires separate device evidence. |
| `--battery-uwh-file PATH` | Samples a remaining-energy counter in micro-watt-hours before and after each request. `netBatteryDecreaseWh` is the signed whole-device difference in watt-hours. A positive value indicates net discharge. |

For Apple native runs, the upstream `profile_decode` option reports decode I/O and thermal states. Use the native report alongside JARVIS measurements when profiling those effects. A cold document prefill, restored prefix, and already resident server are distinct test conditions.

## Source and hardware scope

The source review covered [`llmsforall/millie-runtime` at 129d546](https://github.com/llmsforall/millie-runtime/tree/129d546dae5d58fc459722ced173c084b2bfe0b1), particularly [the shared HTTP implementation](https://github.com/llmsforall/millie-runtime/blob/129d546dae5d58fc459722ced173c084b2bfe0b1/tools/millie2/ChatHTTP.hpp) and [the platform guide](https://github.com/llmsforall/millie-runtime/blob/129d546dae5d58fc459722ced173c084b2bfe0b1/tools/millie2/README.md). The desktop chat process and the iPhone/REDMAGIC native runners have different entry points. The documented Android runner targets REDMAGIC NX819J with Hexagon v85. The released guide does not establish Pixel 6 Pro compatibility. A compatible runner and measurements on that phone would be needed to confirm it. The 4 GB Gateway Chromebook and the iPhone can access the JARVIS interface served by a reachable Node host.

The paper reports 14.1 tokens/s on iPhone 18 Pro and 9.6 on REDMAGIC 12 Pro for its short Q3 configurations at expert bias +1.5. Long runs at that bias report 9.9 and 7.2 respectively. The long-context timings start after restoring a 989,693-token document prefix and processing the question. The table reports the fastest measured run per configuration, with fan cooling in specified runs. These results describe the authors’ devices. [Paper, section 4.6 and Table 9](https://arxiv.org/html/2611.41874v2).

Protocol tests exercise live loopback HTTP fixtures, cache accounting and unit conversions. Physical phone, model weight, prefill, decode-only, storage, thermal and battery performance remain unmeasured on the user’s hardware.
