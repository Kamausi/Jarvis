# Recovering tool writes and delegating plugin access

OpenClaw's December 3 release described recovering interrupted actions and retaining the caller's actual permissions when dispatching work. JARVIS applies these principles to its existing local MCP workbench. The code uses JARVIS's gateway, job store and one-use approvals. [OpenClaw v2026.12.3 release notes](https://docs.openclaw.ai/releases/2026.12.3)

## Recover an interrupted write

Open **Agent Fleet → Open procedure workbench → Agent tasks** on the local host. A workflow still needs a separate administrator approval for each mutating tool step. Before the gateway calls that tool, it commits a stable operation ID, argument/contract fingerprint, dispatch count and state to a private SQLite database. The completed response preview and receipt survive a browser disconnect and a gateway process restart.

A workflow uses the job/step identity automatically. A direct MCP caller can provide a 12–96 character `requestId` (letters, digits, hyphen or underscore) when requesting an approval and when submitting the tool call. The workbench tool dialog does this automatically. It retains the pending ID in browser storage alongside a digest of the selected arguments. In the dialog **Check previous outcome** reads that operation's local receipt. The authenticated HTTP equivalent accepts `POST /api/mcp/effect` with `{"requestId":"your-original-request-id"}`. Keep the same ID when an HTTP response is lost. A new ID denotes a separate action. A legacy direct client that omits the ID uses its one-use approval ID as the operation ID for that submission.

- **Confirmed** means the service returned a successful tool result, or its authorized receipt reader confirmed the exact operation ID. A confirmed operation returns the saved result when the same request is reviewed again.
- **Dispatching** means the reservation exists and a reply has not been durably recorded. **Uncertain** means dispatch failed to produce a trustworthy completion. Neither state proves that a write failed externally.
- A service with no configured idempotency support receives at most one dispatch from this gateway for that operation. If the connection drops, further dispatch of that operation is blocked. Review the independent application record. A general acknowledgment or a new approval cannot make an uncertain effect safe to replay.
- A tool that supports provider-side idempotency can accept the same operation key again after renewed approval. Recovery allows at most three total dispatches inside the documented provider retention window. The window starts at the first reservation. If a receipt reader is configured, recovery checks it first. A positive match completes the step, a definitive negative allows a keyed retry, and an invalid or unrelated receipt blocks dispatch. Reading a positive receipt still works after the retry window ends. Without a receipt reader, an explicitly reapproved retry is allowed only under the configured provider contract: identical operation key, arguments and authority, a live retention window, and fewer than three dispatches. The upstream implementation must atomically deduplicate the key and return its prior result; JARVIS cannot independently confirm that behavior.
- A job resumed from an older build with an uncertain legacy mutation has no comparable effect receipt and cannot replay the step. Completed read steps remain checkpointed.

Enable provider-assisted recovery only if the upstream service actually implements the deduplication and the retention you specify. The following example shows a connection in the local gateway config. Replace the service, tool names and retention with actual supported values.

```json
{
  "connections": [{
    "id": "records",
    "url": "http://127.0.0.1:4100/mcp",
    "allowReadOnlyTools": ["get_edit_receipt", "get_status"],
    "effectContracts": [{
      "tool": "set_status",
      "keyArgument": "operationId",
      "receiptTool": "get_edit_receipt",
      "retentionSeconds": 900
    }]
  }]
}
```

Both tools must advertise the key as a string argument. The gateway generates and supplies that value. The receipt reader receives only the operation key and must return MCP `structuredContent` with the same `operationId` and a boolean `applied`. The reader must be independently allowlisted and currently advertised as read-only. Service, credential, selected arguments and tool fingerprints bind the recorded operation. A changed binding prevents reuse. For state-dependent mutations, also use the existing [target/revision checks](FRIDAY-TASK-DELIVERY.md). The resource service is responsible for atomic conditional updates and deduplication of its own external effects.

The integrated launcher uses `<job-store>.effects.sqlite` with mode 0600, SQLite WAL and full synchronous commits. Programmatically embedded workbenches may supply an absolute `effectStore` path. Direct mutation requires durable storage. Keep the effect database with its job store across upgrades and backup restorations. The ledger accepts at most 20,000 distinct operations and never evicts live deduplication evidence to make room. The service records the existing bounded tool response preview, which can contain private data.

## Authorize a plugin separately from installing it

Add a plugin identity to the same local gateway configuration. Registration alone grants zero reads. The owner can inspect a connection through the existing tool list and copy the `contract` hash for the exact tool from the response to `POST /api/mcp/inspect`. Add a grant for that connection, tool and fingerprint. Reload the gateway after changing the manifest. Store a unique secret of at least 16 characters in the named environment variable on the gateway and give only that plugin the matching credential.

```json
{
  "plugins": [{
    "id": "status-panel",
    "tokenEnv": "JARVIS_PLUGIN_STATUS_PANEL",
    "grants": [{
      "serverId": "records",
      "toolName": "get_status",
      "contract": "REPLACE_WITH_THE_64_CHARACTER_INSPECTED_TOOL_HASH"
    }]
  }]
}
```

The plugin authenticates its own calls with `Authorization: Bearer <plugin credential>`. Its routes are `GET /api/plugin/grants` and `POST /api/plugin/call`. A call body has only `serverId`, `toolName` and `args`. The integration supports bounded, flat scalar input schemas. The gateway checks installed identity, operator-delegated read, current allowlisting, current annotation and the pinned tool contract. It rechecks the credential after inspection and before returning the external result. Owner routes, workflow submission, approval issuance and writes reject plugin credentials. A plugin never receives the owner's gateway token, the approval passphrase or an upstream credential. Every successful plugin read is attributed to its own ID in gateway events. Removing a grant and reloading the configuration revokes the delegation.

## Verification

Run `node --test extensions/pass38/test/effect-recovery.test.mjs`. Tests kill the gateway process after an independent HTTP service commits a write but before it returns a response. After restart, both compatible and unkeyed services count one external change. Additional cases exercise conflicting IDs, same-key retries, simultaneous dispatch, retention expiry, invalid remote receipts, token revocation during inspection, and a registered plugin with zero grants. These fixtures do not certify the transactional behavior of a particular third-party MCP server.
