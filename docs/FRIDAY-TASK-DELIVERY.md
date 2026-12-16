# Recover job results and verify targets

The local procedure workbench stores a job and its event journal together. Disconnecting a client leaves the job running on the host. After a gateway restart a previously executing job becomes interrupted, because the outcome of a tool call may be uncertain.

## Read and acknowledge events

Under **Agent tasks**, select a job and choose **Read task events**. **Mark displayed events reviewed** records the highest displayed sequence for this browser. A second client has its own cursor. Repeating a read after losing a network response returns the same unacknowledged events. Old acknowledgments cannot move the cursor backward. The application uses a random browser ID which carries no authentication rights.

Clients with the gateway token can use these endpoints. From the Node dashboard use its same-origin `/agent-api` prefix in place of the gateway's `/api`.

- `POST /api/jobs` accepts an optional `requestId` of 12–96 letters, digits, underscores or hyphens. Retrying the same specification returns the original job. Sending a different specification with the same ID returns HTTP 409.
- `GET /api/jobs/<id>/events?client=<client-id>&limit=50` returns ascending event sequence numbers from the client's last acknowledged position. Use `after=<next>` to page through events already offered. The maximum page size is 100.
- `POST /api/jobs/<id>/ack` accepts `{"client":"desktop-123","through":7}`. An acknowledgment past the highest sequence offered to this client is refused. Reading or acknowledging a job never starts, resumes or repeats it.
- The host retains the latest 1,024 events per job and up to 32 clients per job. For a client behind the retention boundary, the response includes `reconcile:true`, current step states and the earliest surviving events. Migrated jobs identify their pre-upgrade history as `retained-legacy-events`. A shared gateway token represents one trusted workspace. It does not provide separate user accounts within the workbench.

Event rows record the tool and step, policy and contract digest, argument digest, result digest and verification when available. Raw arguments and results are available in the authenticated job record. A journal alone cannot prove what a third-party service actually did.

## Choose a scheduling policy

The default is FIFO. Set `JARVIS_QUEUE_POLICY=tool-aware` before launching the gateway to dispatch the queued job with the shortest estimated remaining work. Estimates use the median elapsed time for completed steps on the same server/tool; an unknown step starts at 1,000 ms. Jobs waiting at least 30 seconds take precedence in arrival order when the worker next becomes free. An in-flight tool is allowed to finish. `GET /api/jobs/schedule` shows both orders, computed from the same pending jobs. The estimates are predictions. The single job worker preserves existing approval and execution order within each job.

## Bind an action to the target the operator reviewed

A manually composed mutating step can include an `intent`. Both the action and its read-only verifier use the same configured MCP server. Example step for an operator's own project-note service:

```json
{
  "id": "labelNote",
  "serverId": "notes",
  "toolName": "setLabel",
  "args": {"ref":"n1","expectedRevision":4,"label":"review"},
  "intent": {
    "lookup":"lookup","lookupArgument":"ref",
    "targetArgument":"ref","targetPointer":"/id",
    "revisionArgument":"expectedRevision","revisionPointer":"/revision"
  }
}
```

The host calls the allowlisted lookup with the target ID, checks the structured response, and records the result before displaying the approval. It repeats the check before dispatch. Changing the ID, revision, read authorization or approved tool contract stops the call or requires fresh review. For atomic protection against a change **during** the external write, the tool must enforce its supplied expected revision. Post-operation reads can verify the result. Rollback is available only where the underlying tool supplies a compensating operation.

## Use the fast task read

In the dashboard's **Reasoning & Routing** screen, enter “How many open tasks do I have?” and evaluate the route. Choose **Read task counts** to retrieve the signed-in user's actual totals. This path uses the workspace store and requires no model. A receipt can be reused to retrieve the same result. Other reads require a separately selected source. The decision form has no authority to send messages, edit files, run commands or spend. It keeps up to 250 routing receipts per user and omits the prompt text.
