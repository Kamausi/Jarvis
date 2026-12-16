# Review proposed memories

JARVIS checks the source, speaker, statement, project and intended operation before turning an extracted claim into a searchable note. This is a deterministic implementation of the December 7 recommendation. DoubtMem trains a learned policy to evaluate writes, updates and rejections. JARVIS uses recorded sources and explicit owner review. [DoubtMem paper](https://arxiv.org/abs/2612.06943)

## In the app

- In a connected **Conversation archive → Hosted conversations**, choose **Propose memory from your message** or **Review a JARVIS suggestion** on an existing turn. Choose a project and a stable topic such as “interface language”. Submit the full passage or a complete sentence. JARVIS reads the original speaker’s message on the host.
- Open **Customize → Memory → Review proposed memories**. Pick a project, then **Pending** or **Decisions**. Select a proposal to inspect the source and any current topic record. Unsupported statements appear in Decisions with a reason.
- Approve a source-matched user statement or verified task-count observation after reading the original. An assistant suggestion, external report or inference enters quarantine. To adopt it as a decision, the owner must type its exact statement and choose **Adopt as my decision**. The provenance still identifies its original source.
- If a topic already has a current note, open the conflict, read the evidence, and choose **Draft correction to current note** if the new evidence warrants replacement. The old proposal and old note retain their history. Saving the correction rechecks the live record and supersedes it in recall.
- **Record a note** is an explicit owner write. Supply a topic to detect conflicting writes to that slot. Notes from previous releases retain their original IDs. They are labeled as legacy records with unclassified provenance. An explicitly selected prior record can be corrected and assigned a topic.

A sentence match verifies what was written. Interpretation, truth, sarcasm and conflicting facts using unrelated topic names still require judgment. No conversation is scanned automatically. The owner chooses each source and destination. All features run on the authenticated Node host.

## Memory records and retention

Every proposal carries `operation`, `statement`, `source_type`, `source_id`, `verification_status`, `project_scope` and an optional `supersedes` target. Host-recorded sources carry an internal digest checked again during approval. The owner’s SQLite store holds review records separately from project notes, full-text and vector indexes, summaries, context and chat recall. Only an accepted write reaches those systems. Approved notes expose provenance through their evidence trace and note export. Legacy capture clients can continue to supply text, project, role and an optional correction target.

A proposal persists until the owner removes its review record. Deleting a hosted session prevents subsequent approval against that session. A proposal's already-selected statement stays in the review queue until rejected and removed. Approval makes a separate project note under the owner's control. Redacting that note scrubs the approved review's copied statement and external evidence. Other deliberately submitted proposals may still contain similar text. Deleting a review receipt leaves its separately approved project note intact.

## HTTP integration

All owner routes use the existing local development or Firebase authentication.

| Route | Behavior |
| --- | --- |
| POST `/api/memory/proposals` | Stage a proposed write, update or rejection in the signed-in owner’s database. |
| GET `/api/memory/proposals?project=JARVIS&group=open` | Return up to 20 open proposals. Use `group=history` for terminal decisions and the returned `nextOffset` for another page. |
| GET `/api/memory/proposals/ID?project=JARVIS` | Read the recorded source, live conflict check, correction target and current topic head. |
| POST `/api/memory/proposals/ID` | Submit `project_scope` and `decision` (`approve`, `reject` or `confirm`). Confirmation also requires `confirmation` equal to the complete proposed statement. Repeating a terminal decision returns the same receipt. |
| DELETE `/api/memory/proposals/ID?project=JARVIS` | Remove a previously approved or rejected review record. |
| POST `/api/memory/intake` | Receive external reports and inferred candidates using a separate submit-only credential. |

Supported recorded sources are `user_statement` and `assistant_proposal` (source ID is the hosted session ID, slash, turn ID), and `tool_result` (source ID is a completed task-count decision receipt; the source statement is its compact JSON counts). The owner and speaker are checked against the host’s own records. An external caller cannot supply a replacement evidence string for these source types. At approval the chosen statement must match the entire source or one intact sentence after trimming. High-level paraphrase verification requires further work.

External sources use `external_report` or `system_inference`, an origin-provided reference in `source_id`, and `external_evidence`. The reference is a label supplied by the contributor. JARVIS does not resolve it or infer an identity from it. Intake never returns existing notes, private conflicts, the review result or other proposals. Use a unique random intake token distinct from the owner’s API credential. Configure these on the JARVIS host before starting the service:

- `JARVIS_MEMORY_INTAKE_TOKEN` is a separate 32–256-character bearer secret without whitespace.
- `JARVIS_MEMORY_INTAKE_PROJECT` pins the single destination project.
- `JARVIS_MEMORY_INTAKE_UID` pins the Firebase owner. Development authentication defaults to its own local principal.

Example body for the submit-only endpoint:

```json
{
  "operation": "write",
  "topic": "interface language",
  "statement": "Use French labels in the prototype.",
  "source_type": "external_report",
  "source_id": "prototype-review-13",
  "external_evidence": "Use French labels in the prototype."
}
```

The caller supplies its intake token as a bearer credential. Identical proposals are deduplicated while their review record is retained. A project can hold 192 open proposals and up to 256 external or inferred records received through intake before cleanup is required. The owner store is capped at 12,000 review records. Leaving the intake token unset disables external submission. Possession of an owner credential retains owner authority, so an external integration should receive only the intake credential.

## Verification

Run `node --test test/memory-firewall.test.js`. Authenticated HTTP cases verify user/assistant attribution, rejection of an unsupported claim, source deletion, exact user adoption, conflict handling, atomic corrections, private source isolation, controlled tool observations, redaction, capability separation and duplicate submissions. These tests exercise the JARVIS policy. They do not estimate the research model’s hallucination or QA rate.
