# JARVIS OS · December 7, 2026 research implementation

The December 7 edition of Friday Odysseus AI Research identified five developments. This release extends JARVIS version 5 at source commit 0ba42314e0a0572bfa0afb1c28586a85e87ed687. The private web dashboard serves the interface. The user's JARVIS Node host runs inference requests, memory writes and MCP operations. Model services, storage benchmarks and Android practice control run on the configured host. [Original research conversation](https://chatgpt.com/c/6abba899-0058-83ea-af95-1d679d8a76e3) · [Integrated host setup](AUTONOMOUS-INTELLIGENCE-CORE.md)

| Research | Implemented in this release | Where to use it | Evidence and limits |
|---|---|---|---|
| Microsoft Sico-GUI | A selected screenshot and instruction produce a structured proposed next action. A JARVIS-owned Android activity on a selected emulator or USB device supports user-reviewed taps and a fresh state check after each tap. A paired benchmark compares two model servers on four identical test images. | Operations → Device → Android action review | Local HTTP tests verify frame delivery, action format, stale-state refusal and result checks with a controlled Android bridge. Other applications use manual review. A real Android run and real Sico model accuracy are outstanding. [Android action guide](DEC7-ANDROID-ACTIONS.md) |
| llama.cpp pipelined expert reads | The paired benchmark launches matching llama.cpp processes with expert direct reads forced off and on. It records individual startup, prefill, decode, memory and storage measurements and checks the runtime's diagnostics. | npm run benchmark:storage on the model host | Controlled processes exercised both settings and the missing-diagnostic case. The speedup on the user's storage and GPU remains unmeasured. [Storage experiment](DEC7-SKILLS-AND-STORAGE.md) |
| OpenClaw recoverable execution and plugin authority | JARVIS reserves each tool write before dispatch, persists its outcome, and reconciles ambiguous results when the external service supports it. Plugin credentials have individually granted reads tied to the inspected tool contract. | Local MCP workbench and gateway configuration | In two process-kill tests, an independent service applied a change before the reply was received. Each service counted one write after restart. Universal exactly-once delivery requires guarantees from the service receiving the change. [Recovery and plugin guide](DEC7-EFFECTS-AND-PLUGINS.md) |
| DoubtMem | Proposed additions and corrections carry the statement, project, source, speaker and verification state. Matching evidence and owner review are required before admission. Source conflicts and unconfirmed assistant proposals remain outside recall. | Local long-term memory → Review proposed memories, or an individual hosted conversation turn | Authenticated tests cover false attribution, unsupported sentences, conflicting records, scoped intake and redaction. Phrase matching and owner review do not establish general factual truth. [Memory review guide](DEC7-MEMORY-WRITES.md) |
| CompactSkills | The draft planner selects versioned textual instructions and dependencies for the requested task. It assembles stable prefixes, records the versions used and displays cache counts only when the model reports them. | Agent Fleet → Open procedure workbench → Agent tasks, or npm run benchmark:skills | Six fixed requests used 2,530 bytes of skill guidance with selection and 8,190 with all eligible skills. These are text sizes. Quality, latency and cached-token gains depend on the real model. The paper's latent steering modules were deferred in the original recommendation. [Skill loader and benchmark](DEC7-SKILLS-AND-STORAGE.md) |

## Source and validation

The final run passed 269 primary Node tests, nine project Python tests and four Android wrapper tests. The Android web assets built successfully. The dashboard opened in Chrome and exposed the Android action review and memory review through normal navigation. Physical phone operation, real-weight inference and model-host storage speed remain unmeasured.

The original briefing informed the five implementation choices. The upstream implementation documents the expert direct-I/O switch and its platform conditions. Sico's model card describes the action format. DoubtMem and CompactSkills describe trained research systems. Their reported benchmark values are separate from the JARVIS tests.

- [Microsoft Sico-GUI model card](https://huggingface.co/microsoft/Sico-GUI-0.8B)
- [llama.cpp upstream change](https://github.com/ggml-org/llama.cpp/pull/33698)
- [OpenClaw v2026.12.3](https://github.com/openclaw/openclaw/releases/tag/v2026.12.3)
- [DoubtMem](https://arxiv.org/abs/2612.06943)
- [CompactSkills](https://arxiv.org/abs/2612.07134)

```sh
npm run check
npm test
npm run test:python
npm run test:android
npm run --silent benchmark:skills -- --context-only
```
