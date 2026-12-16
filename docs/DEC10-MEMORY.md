# Project memory, validity and context recovery

Open **Memory** on the connected JARVIS host. Enter the project name before reviewing notes or opening a bookmark.

## Validity and conflicting evidence

Expand **Note validity and conflicts** and choose **Review project notes**. Each note has a validity interval, a host-recorded revision time and a review state. Leave an interval boundary empty for an open end. A fact applies at the start of its interval and expires at the end. Enter a UTC timestamp such as `2026-12-10T16:00:00Z`.

Use **Conflict** to suspend disputed facts, then set **Accepted** after review. Changes require the revision displayed when the note was opened. Scheduled, expired, disputed, redacted and superseded records are excluded from ordinary Chat recall, lexical retrieval, current context bindings, vector search and episode reconstruction. A summary containing an ineligible citation is excluded as a whole. A conflicting proposal still goes through the review queue. This release uses explicit owner decisions for conflicts.

The two optional query fields separate when a fact was effective from when JARVIS recorded it. Historical review can show a previous revision as the owner knew it at that cutoff, including an earlier note before its correction. Historical queries are for inspection. Live Chat always evaluates the current record. Redaction removes the record from historical inspection and invalidates affected bookmarks.

## Content-addressed context

1. Search for a fact, select **Add to bookmark** on one to eight results, then open **Context bookmarks** and choose **Save selected notes**.
2. **Preview** restores the originals and checks the source, project, validity and SHA-256 digest. **Use these notes in Chat** enables the bookmark for the signed-in session. It is resolved afresh before each generation and can follow a provider change. The ordinary Chat budget still limits the evidence actually sent. Check the reply's cited sources.
3. **Export JSON** creates a portable `jarvis.context.v1` file containing the selected verbatim evidence and its source metadata. **Check and import** restores the selection against the authenticated owner's existing original records. It rejects changed, missing or withdrawn sources. A file can be read by another provider or user-controlled client. Importing into a new empty host requires the original records to have been restored there first.

A bookmark stores source IDs and digests separately from their evidence. Its identifier hashes the versioned manifest in source order. A changed validity revision, correction or redaction invalidates the previous selection. Each export is restricted to 24 KiB of compact JSON. Downloaded copies are independent files controlled by their owner.

For selected notes linked to tasks and preferences, each source entry in the manifest pins the slot digest, kind, revision and state. Completing or cancelling a task, withdrawing a preference, or assigning its slot to another note makes the prior bookmark stale. Preview, import and Chat all recheck these references. A changed selection needs a new bookmark after review. Unrelated slots can change independently. Existing bookmarks for notes with no binding history still resolve.

The export excludes permission grants, credentials and raw app or slot names. Only quoted note evidence enters the Chat prompt. A new host needs matching approved source records and binding history to validate the file.

## Regression checks

Choose **Memory regression checks** and **Run checks**. Nine synthetic cases exercise the real SQLite note store, local retrieval and task bindings in isolated databases. The suite scores evidence availability, retrieval of the expected ID, current task state, and the resulting choice to resume, stop or ask. It exercises completion, cancellation, expiry, conflict, redaction, correction, supersession and a different project. Each stage reports the number of fixtures that matched its expected state. These checks measure deterministic decisions on synthetic tasks, without invoking a language model or operating a device.

## Authenticated host interface

All requests use POST under `/api/memory/` with the normal owner's bearer token. Inputs include the selected `project` except for the synthetic action checks.

| Endpoint | Fields |
| --- | --- |
| `validity/query` | Optional `validAt`, `recordedAt`, `source`, `offset` |
| `validity/revise` | `source`, `expectedRevision`, `state`, `valid_from`, `valid_until` |
| `bookmarks/create` | `sources`, an ordered list of approved local IDs |
| `bookmarks/list` | Optional `offset` |
| `bookmarks/restore`, `bookmarks/remove` | `id`, a SHA-256 digest |
| `bookmarks/import` | `bundle`, the object previously returned by restore |
| `action-checks` | Empty object |

The regular assistant and streaming routes accept `memoryProject` with the optional `memoryBookmark` digest. These routes use the existing quoted evidence format and report the included IDs in the generation receipt.

The implementation adapts the project brief's recommendations from [GuardMem](https://arxiv.org/abs/2612.12439), [Recoverable Context Compression](https://arxiv.org/abs/2612.12493) and [CATCH](https://arxiv.org/abs/2612.15367).
