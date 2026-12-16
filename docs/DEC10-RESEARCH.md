# JARVIS OS · December 10, 2026

The December 9–10 changes build on the [December 8 release](DEC8-RESEARCH.md). They preserve the dashboard, animated neural core and schedule settings. The web release contains the interface. The authenticated Node host runs the research index, memory, workflows and model adapters. If the dashboard says **API OFFLINE**, open the dashboard served by the updated host for these features. The private static site does not run a Node process.

## Start the updated host

Keep the current data directory, authentication settings and private server configuration. Back up the host data before starting the new version. Run these commands from the extracted JARVIS_OS directory on the API computer. The example uses the tested Node 24 line with nvm. For an existing Node 22 or 26 installation, use a supported patch on that major instead.

```sh
nvm install
nvm use
npm ci
npm run start:integrated
```

The integrated launcher uses local development authentication, a loopback address and an existing private `JARVIS_DEV_TOKEN` of at least 16 characters. For initial setup see [Run](../README.md#run). Use `npm start` for the standard API alone. Open the app at [the local host](http://127.0.0.1:3000/) on that computer and connect under **Security & connections**. The integrated launcher also serves the [procedure workbench](http://127.0.0.1:3000/workbench/). If you already serve JARVIS to a phone through an authenticated HTTPS host, update the host application and keep using that same address. A loopback address on a phone points to the phone itself. Never place an API key or development token in a published HTML file.

## What changed in each briefing

### Schedule Jarvis Updates · December 10

- The project pins Node 24.24.0 for this build and declares the compatible 22.24, 24.24 and 26.15 patch lines. The pinned MCP client is 2.5.0. Protocol negotiation, structured replies, empty content and redirects have regression tests. An existing OpenTelemetry setup can opt in with `JARVIS_MCP_OTEL=1`. No collector is configured by default.
- **Security & connections → Chat on this API host only** rejects an unavailable local route before sending a prompt elsewhere. The host enforces the restriction. Private LAN routes remain available outside this mode. Verify upstream proxy settings separately. The project has no Firebase browser inference client to upgrade. Its optional Firebase Admin dependency remains on the supported project major. No pre-release Transformers.js, CI checkout or Firebase hosting migration was added.
- [Local inference and benchmarks](DEC10-INFERENCE.md) covers comparing llama.cpp releases, checkpoint settings, latency, concurrency, cache metrics, memory and available thermal readings. Run a baseline and a candidate with the same model and hardware. The release does not replace native llama.cpp binaries or change Android permissions.

### Friday Odysseus AI Research · December 9–10

- **Intelligence & recovery → Connectors** connects to JARVIS Sample Tools. Choose **Find tools offline**, enter “add two numbers”, then review the proposed schema and arguments before running. Tool-Prune widens uncertain matches. The connector rechecks the tool definition when the user submits it. A match never approves execution.
- **Memory → Note validity and conflicts** separates the effective dates of facts from the times they were recorded. **Context bookmarks** saves a checked selection and exports a versioned JSON file. Restore checks current evidence and linked task or preference revisions. Imports cannot grant privileges, install skills or create unverified notes. **Memory regression checks** separates source availability, retrieval, state and action decisions. [Memory guide](DEC10-MEMORY.md)
- **Agent Fleet → Open procedure workbench → Agent tasks** supports versioned conditional procedures, independent test cases per branch, a seven-phase transaction log and recovery through a read-only receipt check. On a lost reply, choose **Query provider receipt** before considering another write. Missing proof can leave a job waiting for review. Inspect the evaluation trace and execution history for retries, outcomes, timing and fingerprints. The evaluation views omit raw arguments and results. [Workflow guide](DEC10-WORKFLOWS.md)
- **Operations → Voice → Background voice task** accepts a reviewed transcript or typed text. Try “sum two and three” and choose **Apply command**. A working local data engine returns a verified 5. Try “sort 3, 2, 1”, “inspect”, “update sum 4 and 5” or “cancel” while a job runs. The host checks the current task revision. The panel reports progress while accepting further commands. Commands are limited to reviewed numeric tasks. Browser speech input depends on device support and browser speech services. It is not continuous two-way audio. [Install the local data worker](data-tasks.md)
- Optional OpenFrogNano-4B and Qwen4-35B-A3B profiles cap prompt and response sizes. Interactive requests can interrupt explicitly marked background prefill on a shared endpoint before answer text starts. See the [configuration examples](DEC10-INFERENCE.md). No weights are bundled or selected automatically.

### Check Email Twice Daily · December 9 morning and afternoon, December 10 morning

- **Agent Fleet → Research evidence** keeps a project-specific source ID, HTTPS reference, exact excerpt, publication and capture times, provider and review revisions. Save a source, search, and mark it verified or retract it. Search excludes retracted records even from cached responses. Clear the query and list saved sources to inspect retractions. Verification is a user decision. Retrieved text is treated as data. This implements the evidence structure locally without a licensed literature feed.
- Local retrieval is the default. To enable the optional Exa adapter, set `JARVIS_EXA_API_KEY` on the host. **Search Exa** shows the query for consent. Approved requests can incur charges. The host sends the query and result options, caches source references for one hour, and limits each account to 10 uncached attempts per UTC day by default. `JARVIS_EXA_DAILY_LIMIT` accepts 1–100. Each query can request 1–8 results, default 5. A missing key, service failure or exhausted budget falls back to local search.
- **Compact chat history · 4 KiB** budgets UTF-8 message content. Tool permissions are enforced separately. MCP connection configuration can grant specific HTTPS origins in `allowedOrigins` and exact HTTPS repository URLs in `allowedGitRemotes`. The gateway checks recognized nested destination and file arguments before dispatch. Local workers receive a restricted environment. Stdio connectors start in a temporary directory. These checks do not isolate an untrusted executable from its operating system. Use trusted providers and the existing host permission controls.
- The offline Agentest exercise runs a real sample MCP call, checks approval denial and verifies that a false success claim fails evaluation. Run in a dedicated Python environment with the installed Node dependencies.

```sh
python3 -m pip install -r scripts/requirements-agentest.txt
python3 scripts/evaluate-agent-traces.py
```

- The optional Cohere Transcribe 2 Nano evaluator measures load time, word errors, exact matches, median latency and peak process memory. It requires a compatible local Transformers and PyTorch installation, local weights and labelled mono 16 kHz PCM16 WAV clips up to 30 seconds. Place clips under the manifest directory. Groups can be command, noisy, paused, interrupted or dictation.

```json
[{"wav":"command.wav","reference":"sum two and three","group":"command"}]
```

```sh
python3 scripts/benchmark-transcription.py /path/to/model /path/to/clips/manifest.json --repeats 3
node scripts/export-figma-component.mjs ./telemetry-sample
```

The second command creates a new directory with an isolated, static telemetry component for optional design review. It contains placeholders and makes no upload. No Figma seat, Exa credits, remote training or cloud inference is required for the local features.

## Release checks

| Area | Verified in this release | Remaining deployment check |
| --- | --- | --- |
| Host | Patched Node 24 on Linux, locked dependencies and local API startup | Restart your API host on the supported patch |
| Inference | Local and LAN routing, redirect rejection, foreground priority and concurrent test servers | Compare real builds and weights on the target device before changing defaults or adopting MFlashKV |
| Workflows | Forced process termination after a write, recovery and branch coverage | Verify the real provider's operation key and receipt contract |
| Memory | Nine synthetic scenarios checked at four stages, stale bookmark rejection | Review project-specific evidence and conflicts |
| Voice | Repeated invalid input tests, task updates and cancellation, verified typed task | Test real microphones and locally installed speech weights |
| Research | User and project separation, source review, cached retraction, simulated Exa budget | Optional live provider configuration |
| Tools | SDK and stdio calls, target checks, denied action and false-completion detection | Review grants for each external connection |
| Interface | Phone-width Chromium at 393 × 852, Android client build and startup tests | Physical iPhone Safari and Android ARM64 hardware |

To repeat the software checks, configure the [QuickJS interpreter](data-tasks.md) first. The download tests also need enough free space for the configured queue reserve.

```sh
npm run check
npm test
npm run test:python
npm run test:android
npm --prefix native/android-client run build
```
