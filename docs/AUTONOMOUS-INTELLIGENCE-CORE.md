# JARVIS Autonomous Intelligence Core

December 4, 2026

The private HTTPS site opens the JARVIS dashboard on an iPhone. To use local inference, the evidence index, or the procedure workbench, open the copy served by your JARVIS Node host. Dashboard API calls use the same origin as the page. The current integrated workbench runs on loopback on that host. A phone opening the private site cannot access another computer's loopback service.

## Local entry points

Use Node 22.13 or newer and Python 3 for the File Vault. From the extracted source directory, install the npm dependencies if this is a new installation. Use your existing private development token or generate one for a fresh local shell.

```sh
npm install
export JARVIS_DEV_TOKEN="${JARVIS_DEV_TOKEN:-$(node -p "require('node:crypto').randomBytes(32).toString('hex')")}"
npm run start:integrated
```

Open `http://127.0.0.1:3000/` on the host. **Security & connection** accepts the local development token. The workbench has its own **Setup center** token field. It uses the configured gateway token, which defaults to the local development token. The launcher listens on loopback with development authentication. A gateway tool connection must be configured before recording a real job.

| From the app | What you can do |
| --- | --- |
| **More tools → Runtime** | Check the active model, read its reported settings, and inspect the last request. To activate Millie, set `JARVIS_PROVIDER=millie` in the Node process environment before launch and start a compatible model server. The default origin is `http://127.0.0.1:28297`. See the [Millie setup and benchmark guide](MILLIE-2-INTEGRATION.md). |
| **More tools → Agent Fleet → Open procedure workbench** | On the connected local host, open **Agent tasks → Versioned procedures**. Register a successful tool trace, reserve another as a held-out case, evaluate a correction, and promote or roll back the version. See the [procedure guide](VERSIONED-PROCEDURES.md). |
| **Local Files → Search by meaning** | Start the optional encoder, configure its origin on Node, and choose which approved files to index. Search with text or a second file. The [embedding service guide](MULTIMODAL-EVIDENCE.md) contains input limits, authorization behavior, and deployment requirements. |

## Roadmap status

| Development area | Implemented and exercised in this release | Remaining evidence or engineering |
| --- | --- | --- |
| 1. Inference | Millie adapter with model discovery, streaming, final reply assembly and request measurements alongside the existing inference providers. | Hardware results for real weights, cold startup and sustained use. |
| 2. Persistent workers | The existing worker checkpoints procedure steps, preserves completed observations and identifies interrupted jobs after restart. | Distributed workers across the phone, Chromebook and desktop. |
| 3. Adaptive orchestration | A restricted workflow format supports named input bindings and dependency validation. The executor processes steps in a valid order. | Model-directed planning for novel workflows and evidence of gains on real projects. |
| 4. Procedural memory | SQLite retains project policy, procedure revisions, original job references, frozen cases and promotion history across restarts. Policy changes require fresh reference runs. | Performance across a prolonged sequence of changing project requirements. |
| 5. Multimodal intelligence | Authenticated file selection, cosine retrieval, provider revision isolation, and stale-source or revoked-grant checks. A Python companion implements the Clipstral inference methods. | Measured retrieval quality, memory use and latency with real model weights on the chosen host. |
| 6. Tool execution | Procedures use configured read-only tools. Structured result checks can fail a run when the returned value differs from the expected value. Ordinary mutation jobs retain separate approvals. | A trial with the operator's configured tool servers and real application state. |
| 7. Self-improvement | Observed runs can produce a corrected candidate. Replacement promotion requires improvement on the recorded baseline, a passing distinct held-out case and no regression on any frozen case. Rollback is recorded. | Task-level effectiveness outside the recorded cases and optional desktop adapter training. |
| 8. Integration and measurement | API, policy, persistence and UI regression tests plus an inference benchmark command. | Actual phone, Chromebook and GPU trials, including prompt prefill, battery and sustained thermal behavior. |

## Interpreting the measurements

The Millie protocol tests use a local fixture matching the upstream streaming server. Its published context capacity and the JARVIS request limits are separate. The benchmark records time to first visible text, prompt-cache counts when reported, output counts and client elapsed time. A rate calculated from a whole request includes time spent waiting for generation. The paper's million-token demonstration used a prepared context cache. Use a newly started service and separately documented prompt ingestion when measuring a cold workload.

Procedure evaluation compares predicted tool calls with accepted traces. A successful replay does not establish that future tools will have the same data. An active procedure makes fresh calls and can check fields in their structured responses. The test encoder supplies controlled vectors for known examples. Its scores test ranking, persistence and access control. Measuring semantic match quality requires real files, real Clipstral weights, and relevance judgments.

## Verification commands

```sh
npm run check
npm test
npm run test:python
npm run benchmark:millie -- --runs 3 --max-tokens 128
```

The benchmark requires a running JARVIS backend, an active Millie model, and the local JARVIS token in the shell. The hosted dashboard includes the original face, sphere and live renderer. The release tests pin their source and compare the dashboard layout with the approved original.
