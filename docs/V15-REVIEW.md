# Workbench review and action limits

Each workflow step now records a local review decision. Open the job in the workbench and choose **View evaluation trace**. The trace includes per-step decisions and aggregate action counts. It excludes tool argument values, raw responses and approval material. Checks run locally without asking a second model to interpret the result.

| Decision | Evidence |
| --- | --- |
| `verified` | A read satisfied the exact JSON Pointer and scalar value in `verify`. |
| `observed` | The tool responded, supplied typed fields or returned a write receipt. The intended final state still needs a read-back assertion. |
| `rejected` | A deterministic check failed, the tool reported an error or a budget was exhausted. |
| `escalated` | Evidence was ambiguous, incomplete, malformed, inconsistent with advertised fields or the effect outcome was uncertain. The job stopped. |

## A reviewed read

The following job expects an administrator-configured server named `local` with an allowlisted read-only tool named `lookup`. Substitute a server and tool configured on your host.

```json
{
  "title": "Confirm the saved revision",
  "budget": {"calls": 3, "writes": 0},
  "steps": [
    {
      "id": "confirm",
      "serverId": "local",
      "toolName": "lookup",
      "args": {"id": "n1"},
      "verify": {"pointer": "/revision", "equals": 2}
    }
  ]
}
```

A missing field or string `"2"` cannot pass the numeric assertion. The engine checks required inputs and outputs and validates declared fields for its supported flat scalar subset. Complex schemas receive structural checks only. Unselected output fields stay out of workflow bindings. A domain field can legitimately contain a negative value. Use an explicit assertion to state what the job must observe.

## Owner review and resumption

1. Inspect the stopped job, its evaluation trace and any external effect. Use the existing receipt check when the server advertises a receipt reader.
2. Correct the cause or cancel the job. If retrying is appropriate, choose **Review & resume**. The corresponding API requires `acknowledgeSideEffects` set to the boolean `true`.
3. The failed step runs its checks again. Completed dependencies remain checkpointed. A mutation requires a fresh one-use approval. A lost reply still follows the effect ledger's reconciliation and idempotency rules. Review cannot override failed verification or authorize replay of an uncertain unkeyed write.

## Scope of the limits

A job allows up to 48 call reservations, including at most 12 writes. A plan or procedure may lower these limits using `budget`. One workbench job store shares a rolling limit of 120 calls including 24 writes per minute. The embedded orchestrator constructor accepts lower limits through `sharedBudget`. Limits count main tool calls, target and revision checks, and receipt reads. They exclude inventory discovery, chat lookups and direct calls outside the workflow executor.

Reservations persist before dispatch, even when a call fails or the process crashes. Retries reuse the job's budget. If the rolling limit expires, the owner can review and retry. A job whose lifetime allowance is spent cannot dispatch further calls. Before submitting another job, reconcile outstanding effects at their source. Existing job files begin tracking reservations after upgrade. Use one active orchestrator per job file.

## Chat response checks

Chat accepts one completed response envelope. OpenAI-compatible responses must explicitly finish with `tool_calls` for calls or `stop` for prose. Ollama must report `done: true` and a normal stop when it supplies a reason. Incomplete, conflicting, truncated or ambiguous replies return the original router-approved observations. The fallback completes only outstanding reads, keeps completed reads and preserves sign-in challenges.

## Regression tests

```sh
node --test test/typed-review.test.js test/chat-automatic.test.js test/chat-tool-loop.test.js extensions/pass38/test/*.test.mjs
```
