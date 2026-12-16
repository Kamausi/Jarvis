# Transaction recovery, decision graphs and evaluation traces

These features run in the local MCP workbench. Start the integrated host using your existing authenticated workbench configuration. Open **Agent Fleet → Open procedure workbench → Agent tasks**. The owner token protects evaluation and reconciliation. Existing one-use administrator approvals still govern every write.

## Check a write after a lost reply

Select a stopped job and choose **Query provider receipt**. For a direct tool in the workbench, reopen the tool and enter the original arguments. **Check previous outcome** looks up its local receipt. **Query provider receipt** asks the configured read-only provider tool about that operation ID.

The gateway rechecks the configured endpoint, tool schema, credential fingerprint, arguments, operation key and read policy. Reconciliation only invokes the configured receipt reader. A positive response must identify the same operation. A successful check updates the ledger, leaving the workflow stopped for review. On resumption a confirmed operation can supply its existing receipt. A missing or ambiguous receipt can require a manual check in the provider. See the [operation key and receipt reader setup](DEC7-EFFECTS-AND-PLUGINS.md) for provider configuration.

| Phase | Evidence |
| --- | --- |
| AUTHORIZED | The gateway has checked the current authority for this attempt. |
| PENDING | A worker reserved the immutable operation and is checking dispatch preconditions. |
| IN_FLIGHT | A durable dispatch record exists and the request may have reached the provider. |
| COMMITTED | A successful tool reply or a matching receipt confirmed the operation. A task can still require an independent state assertion. |
| UNCERTAIN | The send was interrupted, the result was ambiguous, or the receipt reader could not answer. |
| FAILED | A precondition stopped the initial dispatch or the provider explicitly reported that the operation had not been applied. |
| ESCALATED | A receipt was invalid or missing, the deduplication window expired, or the retry limit was reached. |

The SQLite ledger records transitions together with the attempt number, time and reason. Existing clients still receive their legacy state field alongside the new phase. A process ID identifies the local worker holding a reservation. This assumes the workbench workers share the same host and process namespace. A crash after a send records uncertainty during recovery. Retrying a dispatched write requires fresh approval, a supported idempotency contract, the original operation ID, a live retention window and fewer than three prior sends. External deduplication depends on the provider honoring that contract.

The owner can use POST /api/jobs/{id}/reconcile for a stopped job, or POST /api/mcp/reconcile with the original id, toolName, args and requestId for a direct operation. The GET /api/jobs/{id}/trajectory response includes phase history per step. The local direct-operation endpoint POST /api/mcp/effect also returns phase history.

## Branch on a reviewed procedure input

The stored procedure format supports a decision over a single scalar input. A decision picks a subgraph by exact, typed equality. Every listed branch has to include the dependencies of its steps. All steps must be reachable. A missing value or unknown option stops execution before dispatch.

Use **Workflow specification** in a procedure revision. This example uses two allowlisted tools on a hypothetical local research server.

```json
{
  "title": "Select an evidence view",
  "decision": {
    "input": "mode",
    "branches": [
      {"equals": "read", "steps": ["read"]},
      {"equals": "digest", "steps": ["digest"]}
    ]
  },
  "steps": [
    {"id": "read", "serverId": "research", "toolName": "lookup", "args": {"subject": {"$input": "query"}}},
    {"id": "digest", "serverId": "research", "toolName": "summarize", "args": {"subject": {"$input": "query"}}}
  ]
}
```

Freeze successful read-only reference jobs with their inputs, including a distinct held-out case for each branch. For example, save one read example with a query of spring, a held-out read for autumn and a held-out digest for summer. When replay exposes a gap in the active procedure, save the revision above, evaluate it, and check the branch coverage. Promotion requires every frozen reference to pass, a gain over the baseline and no regressions. The job retains the selected branch index and procedure version. The authorization check runs again before each tool call.

## Review a trajectory

Select **View evaluation trace** to inspect the job's version, status, ordered events, step timing, tool contracts, argument and result hashes, assertion results, and transaction phase history. An interrupted or failed attempt remains visible after resuming. The trace excludes raw arguments, payloads, approval secrets, and job titles. Tool and server names, step IDs, timing and fingerprints can still reveal information about local activity. The trace hash supports comparisons of identical records. A complete flag indicates whether the journal still has every event from creation. A migrated or truncated journal reports an incomplete history. The journal retains up to 1,024 events per job.

In **Execution history → Inspect recent tool calls**, the authenticated owner can review direct, plugin and workflow calls with start and finish times, outcome and input/output fingerprints. The gateway records each dispatch before network I/O. An open call has an unresolved outcome. A returned response records transport success separately from any provider confirmation. Host-side retention trims older calls in batches of 128 after 4,096 records. GET /api/mcp/trajectories returns 100 recent calls per page and a before cursor for older pages. Persistence uses the configured workbench SQLite effect store.

The release tests use real SQLite and loopback HTTP with controlled MCP providers. They cover a forced gateway process kill after an upstream write, read-only reconciliation, mismatched receipts, competing worker claims, expired idempotency windows, typed branches, branch coverage and privacy of the evaluation export.

Research references include [A2SI](https://arxiv.org/abs/2612.14773) and [DeciderGraph](https://arxiv.org/abs/2612.12067).
