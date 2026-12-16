# Evaluating JARVIS local memory

Open **Local long-term memory** in the connected Node-served JARVIS app. **Record a note** saves explicit L0 evidence and **Search memory** uses the active retrieval configuration for the current project. Results include the full original text and an ID that opens its provenance. Each authenticated user has a separate SQLite database under the Node data directory. The capture service takes explicit notes. The new harness reads a separate synthetic project fixture for evaluation.

The November 25 HoMe paper evaluated changes to the broader memory harness, including construction, retrieval and answer generation. This implementation evaluates the narrower decision of which notes to return for a given project query. Its profiles use SQLite FTS5 and share the same recall function as the app. [HoMe paper](https://arxiv.org/abs/2611.34624) · [ReMe repository](https://github.com/agentscope-ai/ReMe)

## Try the harness

Run these commands on the JARVIS Node host with the same `JARVIS_DATA_DIR` as the running app. The default user is the development account `local-dev`. A host operator can specify `--uid` for another account or `--data-dir` for a separate test store.

```sh
node scripts/memory-harness.mjs status
node scripts/memory-harness.mjs evaluate
node scripts/memory-harness.mjs promote
node scripts/memory-harness.mjs rollback
```

- **Status** shows the current revision and recent activation history.
- **Evaluate** tests the current profile and the other built-in profiles in an independent in-memory database populated with the committed examples. The active configuration stays in effect.
- **Promote** reevaluates against the active revision, activates an eligible replacement in a single transaction, and records its profile, evaluation results, and fixture hash. The next recall request uses the new revision, including on a running server.
- **Rollback** restores the previous active configuration and appends an audit record. Both operations retain original notes and prior evidence.

The release starts with `recent-v1`, which searches for matching terms and returns up to eight notes in reverse capture order. The two alternatives rank matches using FTS5 BM25 and return up to three notes or one note, respectively. The caller's limit can lower any profile's cap. Project filters and correction checks apply to every profile.

## What is measured

The pinned suite contains 20 authored notes and 13 cases. It covers the approved dashboard, deployment, inference endpoints, workflow promotion, source grants, interrupted workers, policy boundaries and an example project handoff. Other cases check project isolation and correct empty results. Its data is committed to `runtime/memory/recall-cases.v1.json` and checked by SHA-256 before promotion. It does not ingest conversations, notes from the operator's machine, or model outputs.

The selector compares configurations on six development cases and picks a candidate before running it against seven held-out cases. A case requires an accepted first result, all required sources, and zero forbidden sources. A no-answer case requires an empty result. The candidate must pass every case, preserve each previously successful case, keep total context bytes within the baseline on each split, and show a strict gain in accuracy or bytes on each split. Automatic selection never inspects held-out results to pick an alternative after failure.

| Split | Initial retrieval | Selected retrieval | Serialized context bytes, initial / selected |
| --- | ---: | ---: | ---: |
| Development | 3/6 | 6/6 | 2,517 / 2,517 |
| Held out | 6/7 | 7/7 | 1,803 / 1,803 |

The selected profile was `ranked-three-v1`. The one-result profile used fewer bytes but missed a case requiring two sources. Byte counts measure actual UTF-8 lengths of the JSON-serialized result arrays in the fixture. Measuring query-time tokens and end-task answer quality requires the target model, tokenizer, prompt formatter, and a separate representative set of project tasks.

## Evidence and corrections

`POST /api/memory/capture` accepts a project, text, and an optional `supersedes` containing the current note's ID. A correction requires the same user and project as the original. Concurrent corrections to the same record yield one successor. The previous note remains traceable and drops out of future searches. `GET /api/memory/nodes/{id}` returns the original record and its immediate predecessor/successor references. `GET /api/memory/export` exports the caller's original notes including correction links. `POST /api/memory/recall` takes a project, query, and optional limit of 1–30. It returns the active profile and revision used for the search.

The tests start the real authenticated Node server, record notes, run the CLI in a separate process, and query the running server across promotion and rollback. They also cover unauthorized requests, isolated users and projects, superseding evidence, and a failed held-out case. Run `node --test test/memory-harness.test.js` to repeat them.

## Use project notes in model chat

The session chat opt-in adds `memoryProject` to a generation request. Both `POST /api/assistant` and `POST /api/assistant/stream` accept it. Omit the property for ordinary chat.

```json
{
  "generate": true,
  "memoryProject": "JARVIS",
  "message": "Which dashboard checkpoint is approved?"
}
```

The server uses the authenticated account, named project, current retrieval revision and first 500 characters of the original user message to look up relevant notes. The recall query excludes attached file excerpts. A deterministic request such as `generate: false` reads no notes. An empty store remains empty. Generation reads through a SQLite read-only handle and never captures or updates notes.

Recalled records are separately quoted with source IDs in a contextual user turn. Trusted system guidance labels them untrusted evidence. The last user turn still contains the current request. At most three note excerpts enter the prompt, each up to 420 Unicode characters plus an ellipsis. Added prompt text, including labels and instructions, has a combined 2,048 UTF-8 byte budget. Optional notes are omitted when an existing provider limit would be exceeded. An already oversized original request receives the provider's usual error. Tokenization and limits internal to a remote model server remain model-dependent.

With recall enabled, JSON replies include `usage.memoryRecall` and the SSE `complete` event contains `memoryRecall`. The record gives `project`, `profile`, `revision`, `sourceIds`, `contextBytes`, and a `reason` of `included`, `no_match` or `budget`. Source identities stay in the originating caller's response. The shared Runtime status retains only inference measurements. When the configured model runs on a LAN host, the selected excerpts travel to that model along with the prompt.

`node --test test/chat-memory.test.js` exercises both response modes, opt-in and opt-out, user/project isolation, strict message/byte limits, and llama.cpp, Ollama, Millie and llm.asm provider requests against controlled local HTTP fixtures.
