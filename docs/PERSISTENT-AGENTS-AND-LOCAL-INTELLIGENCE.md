# Persistent agents and local intelligence

This release applies the November 21–27 research brief to the December 4 JARVIS Autonomous Intelligence Core. It extends the same Node server, MCP workbench, File Vault and inference setup. The dashboard layout, face mesh and live neural renderer come from the approved Emerald build.

## Open JARVIS

The private HTTPS site opens the dashboard on iPhone. The integrated Node launcher serves the dashboard, memory API, optional OCR, and authenticated workbench on a computer running JARVIS. For a fresh checkout, follow the [local launch and authentication instructions](AUTONOMOUS-INTELLIGENCE-CORE.md). Open the locally served copy to use the backend. The hosted static copy can preview a selected screenshot within the browser tab.

| Development area | Working software | What still requires evidence or development |
| --- | --- | --- |
| 1. Persistent agents | Job and procedure monitors process durable local events, checkpoint progress, retry failures, and resume after worker loss. An operator can stage and activate a signed handoff of one monitor between gateways. | Multi-device operation on the intended hardware, general scheduling across hosts and arbitrary actor migration. |
| 2. Universal tool gateway | Compatible servers can advertise resources, skills and task support. The workbench checks skill manifests, follows read-only remote tasks, and asks the operator for supported form input. | Interoperability across vendors and extensions beyond this supported subset. |
| 3. Local inference | Repeatable native tool-call tests for an existing model and for supported Bonsai 2.5 packings, with latency, reported decoding rate and optional co-located process RSS. | Actual speed, task quality and memory measurements on your desktop, LAN or Pixel. |
| 4. Persistent memory | Authenticated per-user SQLite notes, project-scoped recall, traceable corrections, optional Chat recall and versioned retrieval profiles with held-out evaluation and rollback. | Personalized retrieval quality and actual tokenizer or energy savings over a longer workload. |
| 5. Multimodal perception | User-selected screenshots and document images, optional local English OCR, frame comparison, and invalidation when the frame or request changes. The Clipstral evidence index remains available for retrieval. | Continuous scene understanding and device-specific testing. |
| 6. Autonomous execution | Enabled monitors process local job or policy events without a chat prompt. The existing worker executes approved procedures. | Model-generated automations and broad cross-application control. |
| 7. Governance | Scoped server capabilities, content integrity checks, explicit form responses, private backend routes, revision checks and operator-controlled activation. | Isolation and evaluation for future execution of generated code. |
| 8. Integration and validation | Automated browser-startup, API, SQLite, protocol, OCR, regression and recovery checks. | Physical iPhone, Pixel and Chromebook testing and measured real-model results. |

## Where to find each capability

- **Workbench → Agent tasks → Persistent monitors** shows each monitor's state, outstanding work and findings. The local implementation uses JARVIS's existing job store. It draws on Wactorz's supervision model and can operate without a paid reasoning service. [Monitor guide](PERSISTENT-ACTORS.md) · [Wactorz paper](https://arxiv.org/abs/2611.29619)
- **Workbench → Connections → Inspect extensions** exposes extensions on configured compatible servers. The negotiated protocol revision and capability report determine which actions the workbench offers. [MCP workbench guide](MCP-EXTENSIONS.md) · [MCP skills specification](https://modelcontextprotocol.io/extensions/skills/overview) · [MCP tasks specification](https://github.com/modelcontextprotocol/ext-tasks/blob/main/specification/2026-07-28/tasks.md)
- **More tools → Runtime → Compare local models and Bonsai 2.5** shows how to run the evaluation. The four-task comparison uses the same synthetic inputs for each model. [Model evaluation guide](LOCAL-MODEL-MATRIX.md)
- **Local long-term memory** lets you save, search, trace and correct project facts. Enable **Use project memory in Chat** to include relevant notes from one project during this session. The active profile also applies to ordinary memory searches. [Memory guide](MEMORY-HARNESS.md)
- **Operations → Device** lets you choose a screenshot, record a question, read its text and review the result before using it in Chat. [Screenshot review guide](SCREENSHOT-REVIEW.md)

## Reproduce a result

Run `npm test` and `npm run test:python` in the source directory. For the memory comparison, run `npm run memory:evaluate`. The seven held-out cases use authored project facts. Recent-first recall passed six. The three-result relevance-ranked candidate passed seven, with 1,803 serialized context bytes returned by each profile across those cases. The fixed suite identifies relevant evidence and its ranking. It does not measure final answer accuracy or model tokens.

The long-standing unknown-length download test uses a temporary volume with more than 16 GiB free because the download manager reserves its configured maximum. If your default temporary volume is smaller, point `TMPDIR` to an existing local test directory with sufficient capacity.
