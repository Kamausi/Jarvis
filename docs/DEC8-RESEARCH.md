# December 8 JARVIS research implementation

The December 8 Odysseus briefing recommended five changes. The private dashboard exposes the controls. Run the updated JARVIS Node service on the host that holds your workspace, sign in, and open the relevant screen. The standalone HTML and static website can display the dashboard without a connection. Tasks, stored evidence, routing decisions and model conversations run on the connected host.

| Briefing item | Where to try it | What the host does |
| --- | --- | --- |
| Qwen Code | Training Lab → Local data tasks | Sums, sorts, filters or groups supplied JSON in a fresh QuickJS context. SQLite independently computes the expected output before marking a receipt verified. |
| REMMI | Memory → Reconstruct episode, or Open timeline on a source | Reconstructs dated project evidence from original records. Shows the text, source and reason each record was included. |
| CrossReplay | Conversation archive → Hosted conversations → Model handoff | Reviews and pins the destination. Rebuilds the selected, budgeted conversation prefix from text. Enables ordinary prompt caching when the same endpoint and its deployment fingerprints match. |
| Agent-as-a-Tool | Agent Fleet → Delegate to a specialist | Runs a direct read or data task, or delegates project research to episodic memory. Each result carries the original instruction, actual tool calls and the kind of verification performed. |
| OAK-Forge | Agent Fleet → Delegate to a specialist → Evaluate a routing change | Tests data-only specialist aliases against the current policy. Saves each evaluated outcome, can replay the recorded observations, and restores the preceding revision if its successor fails a later audit. |

For host setup, memory controls, LAN consent and the prefix-cache benchmark, see [Local data tasks](data-tasks.md), [Memory episodes](DEC8-EPISODES.md) and [Model handoff](DEC8-MODEL-HANDOFF.md).

## Try a verified task

In Training Lab, select **Local data tasks** and run the prefilled sum. With QuickJS installed on the host it should return a verified value of 5. A failed or cancelled task has a distinct receipt. The queue can recover an interrupted job after the host restarts.

To try the specialist gateway without any model or optional dependency, open **Agent Fleet**, expand **Delegate to a specialist**, keep **Workspace diagnostics** and submit. The result includes your workspace revision, task and message counts. A research request can combine up to three live episode anchors from the same project and returns a deduplicated chronological list. Choose **Review an Android screenshot** to send one manually selected frame to the configured private GUI model. Its answer is a proposed action for review. The existing practice and approval controls handle device actions separately.

## Inspect a routing change

Open **Evaluate a routing change**. The version-zero example maps “workspace health” to workspace diagnostics. The candidate can add phrases to the five registered specialist IDs. A request matching multiple specialists asks the caller to specify one. Candidates cannot change tool permissions, evaluation labels, thresholds or host code.

The bundled suite contains seven development cases, seven held-out cases and eight audit cases. Evaluator version 1 alternates the order of candidate and baseline observations across four passes. Each split must show a gain in correct routing with zero previously correct cases lost. The candidate's 95th-percentile routing time must be at most 5 ms. A single observation over 50 ms makes that measurement inconclusive. Times cover route selection only. These are local regression thresholds and small demonstration sets.

Each account has five held-out attempts per suite fingerprint. The host checks development cases first. Only candidates that clear this stage can spend a held-out attempt. The candidate must then pass the independent audit before use. The host checks the active revision's recorded integrity and current audit cases again on automatic routing. Rollback and promotion are transactional and account-scoped.

For an independent deployment evaluation, set `JARVIS_SPECIALIST_EVALUATION_FILE` to a host-owned JSON file with the same schema as `runtime/specialists/verification-cases.json`. Replace the shipped examples with independently labelled, distinct instructions for your workload, using `null` when a human choice is required. Keep the original versioned file for receipt replay. Clients receive aggregate evaluations. They have no endpoint for submitting labels or evaluator changes. Anyone with access to the source package can read the shipped example sets.

An authenticated client can inspect the catalog at `GET /api/specialists`, call `POST /api/specialists/run`, inspect the active revision at `GET /api/specialists/policy`, and propose aliases at `POST /api/specialists/policy/evaluate` with the revision it reviewed. To recompute the recorded split scores from the stored observations, read `GET /api/specialists/policy/receipts/<receipt-id>/replay` with the original suite available.

## Measurements and scope

The verified data worker ran on a Linux test host with the pinned QuickJS Python binding. The supervised recovery test killed a running host process and verified that a new instance reclaimed the job and produced one checked result. A synthetic memory test found one direct search match and reconstructed three chronological source records. Mobile-width Chromium exercised Agent Fleet promotion and use, and model handoff through authenticated HTTP with test provider endpoints. The release does not establish hardware throughput, Safari performance on a physical iPhone, or a quality or token-saving benchmark on user data.

The paper's learned cross-model cache translation requires a qualified model pair, learned mappings and runtime access to their internal states. This release supplies the handoff protocol, the compatible llama.cpp baseline and a paired host benchmark. It uses bounded, prewritten data operations for QuickJS and applies the independent promotion gate to specialist routing aliases.

## Research sources

- [Qwen Code v0.29.6](https://github.com/QwenLM/qwen-code/releases/tag/v0.29.6)
- [REMMI paper](https://arxiv.org/abs/2612.09750)
- [CrossReplay paper](https://arxiv.org/abs/2612.10955)
- [Agent-as-a-Tool paper](https://arxiv.org/abs/2612.08227)
- [OAK-Forge paper](https://arxiv.org/abs/2612.09760)
