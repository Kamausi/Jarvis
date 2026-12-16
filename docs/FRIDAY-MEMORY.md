# Project evidence, preferences and memory evaluation

Use **Local long-term memory** on the locally served dashboard to save evidence and find its source ID. Every operation below uses the same per-user SQLite store as the dashboard. A new installation starts with the existing retrieval profile. Private notes enter a regression suite only through an explicit list of IDs supplied by its operator.

## Freeze a project comparison

Save a private JSON file on the Node host. Replace the example IDs with IDs from one project. Keep unrelated private material out of the file.

```json
{
  "title": "Dashboard handoff",
  "sources": ["ORIGINAL_ID", "CORRECTION_ID", "DEPLOY_ID", "OTHER_ID"],
  "summaries": [],
  "cases": [
    {"id":"original","split":"development","asOfNote":"ORIGINAL_ID","query":"original camera angle","required":["ORIGINAL_ID"],"maxBytes":1800},
    {"id":"correction","split":"development","query":"accepted camera angle","required":["CORRECTION_ID"],"exclude":["ORIGINAL_ID","OTHER_ID"]},
    {"id":"deployment","split":"holdout","query":"how to start the gateway","required":["DEPLOY_ID"]},
    {"id":"unknown","split":"holdout","query":"unrecorded purple appliance receipt","required":[]}
  ]
}
```

```sh
node scripts/memory-project.mjs freeze --project JARVIS --file private-suite.json
node scripts/memory-project.mjs evaluate --project JARVIS --hash "$SUITE_HASH"
node scripts/memory-project.mjs promote --project JARVIS --hash "$SUITE_HASH"
node scripts/memory-project.mjs rollback --project JARVIS
```

Use the digest printed by **freeze** as `SUITE_HASH`. All commands support `--data-dir` and `--uid`. The host CLI defaults to the development account. A suite stores immutable copies of the selected originals, their capture sequence/times and correction links, the operator's cases and any explicitly selected summaries. A case can only require evidence that existed at its cutoff. When an original has a live correction, select the correction too. A selected correction can stand alone. The historical evaluator builds a fresh FTS index using only the records available at each cutoff; a future word frequency or summary cannot influence a historical result.

The suite compares reverse-chronological lexical search, relevance-ranked top-three and top-one, source-backed summary search, and rank fusion of raw and structured results. It also measures the cost of supplying every current note in the **selected corpus**. Each case checks the first citation, all required IDs, forbidden IDs and its caller-set byte budget. Empty expectations test abstention. Scores use UTF-8 bytes of JSON-encoded source IDs and original text; an empty evidence payload costs zero. Tokenizer counts, runtime energy, model answer quality and total inference cost need separate measurements. Chat applies its own shorter excerpt budget.

Candidate selection sees development results only. Held-out evaluation compares only the original profile, the selected candidate and the full-context baseline. Promotion re-runs both splits against the current active configuration, requires all cases to pass, strict improvement on each split, and no total byte increase on either split. A new correction to a frozen source blocks promotion. The project override takes effect in the connected dashboard's ordinary search and opt-in Chat recall. Rollback restores the previous project revision or resumes inheriting the user's profile. The original synthetic regression command remains available independently.

## Cited summaries

A human can record a short secondary description and the IDs supporting it. Save a JSON file such as `{"text":"Current production launch procedure","sources":["DEPLOY_ID"]}`, then run:

```sh
node scripts/memory-project.mjs summary --project JARVIS --file private-summary.json
```

Use its returned summary ID in a suite's `summaries` list along with every original it cites. Both structured profiles return verbatim original records. Correcting one citation retires the entire derived summary from live retrieval. The hybrid profile uses reciprocal rank fusion of lexical matches on original notes and matches on the source-backed descriptions. The operator can inspect a resulting citation in the existing **Trace** control.

## Scoped preferences and unfinished work

A captured note can support a preference or work item in exactly one project, app and context. Create an input file containing the following:

```json
{"app":"Dashboard","scope":"appearance","kind":"preference","slot":"accent","source":"DECISION_NOTE_ID","state":"active","confidence":1}
```

```sh
node scripts/memory-project.mjs bind-context --project JARVIS --file context.json
node scripts/memory-project.mjs query-context --project JARVIS --file query.json
node scripts/memory-project.mjs history --project JARVIS --file query.json
```

For `query.json`, use `{"app":"Dashboard","scope":"appearance","kind":"preference"}`. The reply returns the verbatim source, source timestamp, binding timestamp, operator-supplied confidence, and current revision. A named `slot` also returns an inactive slot's revision so a subsequent update can explicitly include `previousRevision`. A conflicting override fails. A correction or withdrawal makes the old preference ineligible. The user may bind the new source. A project, app or context mismatch yields no matching preferences. Asking for a known preference twice returns the same current record and preserves its provenance.

For unfinished work set `kind` to `task`, use a stable slot, supply a source, omit confidence and use `open`, `done` or `cancelled`. Querying that context lists only current open items. The chronological history includes closed and withdrawn events with pagination by `after` and `limit`. This implements a working view over durable event history and a scoped preference view over episodic evidence. Dedicated context calls support explicit consumer lookup. Chat continues to use the user's separate per-session project-memory opt-in.

The authenticated local API supports `POST /api/memory/context/bind`, `/api/memory/context/query`, `/api/memory/context/history`, `/api/memory/summary` and `/api/memory/redact`. JSON bodies include the project. A preference changes neither tool permissions nor agent policy. Source text is data; binder state and confidence come only from the structured request.

## Privacy and evaluation limits

```sh
node scripts/memory-project.mjs list --project JARVIS
node scripts/memory-project.mjs forget-suite --project JARVIS --hash "$SUITE_HASH"
node scripts/memory-project.mjs redact --project JARVIS --source "$SOURCE_ID"
```

Redaction removes the original text from application queries, drops all local casebooks and summaries directly referencing that source, and leaves an empty tombstone with its original ID, capture time and correction links. Closed or deleted evidence cannot reactivate an older preference. Evaluation output contains case labels, IDs, retrieval order and counts; it omits private note text and queries. Operator-created inputs, manual exports, independent copies and backups have their own retention. Local database redaction makes no guarantee about forensic erasure of disk media.

Run `node --test test/memory-project.test.js test/memory-harness.test.js test/chat-memory.test.js`. The fixtures exercise two project contexts, changes over time, stale sources, erasure, budget rejection, app-scoped reads, an authenticated running host and the CLI. They provide reproducible contract checks. Measuring end-to-end changes in repeated questions, clarification quality, actual user workflows or long-term cost requires labeled personal cases and the chosen model. No private examples ship with this release.

## Search selected notes with a local encoder

The note index can use the same private Clipstral or EmbeddingGemma service configured for [File Vault evidence](MULTIMODAL-EVIDENCE.md). Indexing is an explicit transfer of **one selected note** to that encoder. A search separately authorizes sending the query. Ordinary memory capture, Chat recall, casebook evaluation and lexical search do not send text to the encoder.

```sh
node scripts/memory-project.mjs index-vector --project JARVIS --file index-request.json
node scripts/memory-project.mjs search-vectors --project JARVIS --file search-request.json
node scripts/memory-project.mjs forget-vector --project JARVIS --source "$SOURCE_ID"
```

Use `{"source":"NOTE_ID","consent":"index-selected-note"}` for the index request and `{"query":"how did the ocean map change?","mode":"hybrid","consent":"embed-query","limit":3}` for search. Authenticated routes are `POST /api/memory/vectors/index`, `/api/memory/vectors/query`, and `/api/memory/vectors/forget` with the same fields plus the project. Each account retains up to 512 selected current note vectors. Retrieval requires the exact configured model, revision and dimension. Semantic mode ranks by cosine similarity; hybrid mode merges qualifying semantic hits with lexical matches among the indexed sources. The minimum cosine is configurable, defaults to 0.25 and applies to the semantic branch. Both modes return the original evidence. A correction, redaction or index revocation invalidates an in-flight indexing request. Re-index selected sources after changing models. The frozen offline raw/summary/hybrid comparison above measures the deterministic lexical/summary profiles; neural retrieval requires a separately configured encoder. Vector regression tests use a controlled HTTP encoder. Model-specific quality on personal evidence remains unmeasured.
