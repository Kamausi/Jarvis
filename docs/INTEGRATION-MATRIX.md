# Pass 33 integration evidence matrix

The labels here refer only to the **shipped Pass 33 source archive**, not the user's installed phone or a GitHub branch.

| Capability | Classification | Concrete evidence / boundary |
|---|---|---|
| Pass 6 service / core chat | Integrated code | `src/server.js`, `src/inference.js`, `src/store.js`, `test/api.test.js` |
| Pass 13 File Vault | Integrated API/runtime | `src/file-vault-api.js`, `runtime/vault/jarvis_vault.py`; real save/search/preview integration test |
| Pass 14 Trust | Partial integration | `src/trust-api.js`, `runtime/trust/jarvis_trust.py`; read-only status tested, broad native permission broker not audited |
| Pass 15–23 Neural Dashboard/operations | UI preserved, partial backend | `index.html`; real API-host status; native telemetry and permissions not hardware tested |
| Pass 24–26 LAN nearby/Android native file bridge | Not consolidated | Remain earlier source packages; no Kotlin/APK in this release |
| Pass 27 Setup Center | Frontend preserved, backend not fully consolidated | Buttons may require services not installed in this archive |
| Pass 28 Invite Mode | Frontend preserved, native sharing not consolidated | Catalog page does not prove native package sender exists |
| Pass 29 Apps and Widgets | **New working backend + frontend** | `src/apps-core.mjs`, `src/apps-api.mjs`, `src/apps-ui.js`, apps/core/api/browser tests |
| Pass 30 Downloads | Integrated engine+API+UI | `src/download-*.mjs`, `index.html`, inherited download and TLS tests |
| Pass 31 Neural Core/Game Agent Lab | Integrated UI and agent logic | `index.html`, `src/game-{adapter,engine}.mjs`, browser checks |
| Pass 32 Intelligence/Recovery | Integrated backend+UI | `src/intelligence-api.mjs`, `src/rl*`, `src/mcp-client.mjs`, `src/backup-core.mjs`; 12+ inherited tests |
| Multimodal embedding/STT | Candidate only | EmbeddingGemma 2/Whisper sources researched; model weights and adapters not shipped |
| Browser automation / third-party game control | Candidate only | No generic remote browser authorization, third-party game input or external-key handling enabled |
| Plugin ecosystem | 40 curated catalog entries | `src/apps-core.mjs`; prices need current per-provider review; no `connected=true` listings |
| Repository deployment | Not done | No GitHub write, no native build, no cloud deployment |

### Practical acceptance criteria

- **Implemented** = code exists and executes locally in the same service with tests.
- **Integrated UI** = controls invoke the same authenticated service and update persistent state.
- **Candidate** = useful research/reference only; never displayed as installed.
- **Device tested** = validated on a physical compatible phone; **none of Pass 33's Android-specific integrations qualify**.

A green regression suite here does not validate unintegrated functionality from prior archives.
