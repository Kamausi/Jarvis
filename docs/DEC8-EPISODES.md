# Source-backed episode timelines

In **Memory**, enter a project and a search query and choose **Reconstruct episode**. To anchor the timeline to a particular event, search notes and select **Open timeline** on a result. Each entry shows the event time, verbatim evidence, its relationship to the anchor and a link to its source. **Edit episode links** lets the owner set the historical time and label the people, devices or other entities involved. Event time defaults to the note's capture time.

This adapts the query-time organization in [Zhu, Mei and Byrne's REMMI paper](https://arxiv.org/abs/2612.09750). JARVIS uses its existing project retriever and source store. It assembles a deterministic timeline from current project notes, including reviewed material already captured as notes. It does not ingest a new mailbox, image collection or camera feed. Research scores for REMMI's agent on ATM-Bench are separate from JARVIS's local tests.

## Reconstruction and limits

A query first calls the project's configured retrieval profile, backed by the existing lexical retriever and lookup of whole entity labels. The first available matching note anchors the event. An explicit note ID skips anchor search. Candidate links come from shared owner-supplied entities, turns in the same reviewed conversation, query matches and immediate neighbors in the project's timeline. Shared labels and recorded conversation membership carry more weight than proximity. A temporal neighbor is explicitly labeled as such, since nearby entries may concern independent events. Recorded timestamps and user-supplied historical event times stay distinct.

By default the time window extends 72 hours to either side of the anchor, temporal-only neighbors must fall within 30 minutes, and each relationship lookup considers up to 24 candidates. Rank selects records for inclusion, then the response orders them by event time. The host enforces an eight-record, 4096-byte default on the **JSON-encoded evidence array**, including attribution and escaping. A source is always included in full or omitted. If the anchor itself exceeds the budget the response contains no evidence. The envelope and anchor labels sit outside this budget.

The owner SQLite database and exact project key scope every source and label lookup. Reviewed records also require a live approved proposal and matching original evidence. Corrections, redactions and removal of an original review record make the prior quote unavailable. **Exclude anchor note from episodes** revokes that source across episodic timelines while retaining it for ordinary project recall. The episode table stores event times, labels and exclusion records. It holds no copies of the note or a generated narrative. An owner can inspect or update a correction separately using its new note ID. Results reflect the snapshot read at the returned check time.

## Authenticated host contract

All routes use the ordinary owner bearer credential. The authenticated identity determines the database. Agent intake credentials cannot call these routes.

| POST route | Request body | Result |
| --- | --- | --- |
| `/api/memory/episodes/retrieve` | `project`, `episodeId` or `query`, optional `maxBytes`, `maxItems`, `windowHours` | Timestamped, attributed timeline. The search query may accompany an explicit anchor. |
| `/api/memory/episodes/annotate` | `project`, `sourceId`, `expectedRevision`, `entities`, optional `occurredAt` | Replaces the anchor's labels and event time. An initial entry has revision zero. Stale writes receive 409. |
| `/api/memory/episodes/revoke` | `project`, `sourceId` | Idempotently excludes this source from future episodic retrieval. |

The read-only specialist uses `retrieveEpisode(config, authenticatedUid, input)`. The legal byte budget is 2–16384, the record count is 1–12, and the window is 1–720 hours on each side. Up to eight labels of up to 60 characters each are accepted. Historical event times use UTC ISO 8601 with seconds. Unknown or unavailable explicit anchors receive 404. A query with no available anchor returns an empty array and `verified: false`.

Each evidence item contains `sourceId` (note ID), `kind`, `originId`, `occurredAt`, `recordedAt`, `ageSeconds`, `links` and `text`. The envelope includes the anchor ID, project, title, check time, label revision, entities, byte count and number omitted by the response budget. `verified: true` means the returned quotes resolved to current sources. It makes no independent claim about factual accuracy or whether two events were causally related.

## Verification

Run `node --test test/memory-episodes.test.js`. HTTP tests compare single-note lexical recall with three linked source records in a controlled fixture. They cover event order, unrelated dates and projects, UTF-8 bytes, context truncation, identity isolation, optimistic edits, corrections, owner exclusion, redaction and withdrawal of an approved source record. This fixture tests retrieval mechanics rather than downstream model answer quality.
