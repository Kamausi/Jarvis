# Local supervisor and review inbox

The Node host runs three read-only observers. They start paused. A waiting goal subscribes to just the checks it needs, so you can use a goal without switching on recurring notices. Once the host has checked the state, it sleeps until another relevant event arrives. You can close the browser and return later.

## Example

1. Create a goal named “Release readiness” with mode `ready` in the JARVIS project.
2. Review its blockers. Pending workspace tasks and missing verified project evidence appear separately.
3. Complete the tasks in the workspace and mark a source verified in the research index after reviewing it. Either order works.
4. The supervisor rechecks both conditions. A completed goal keeps its evidence receipt, including the workspace revision and up to four verified source IDs and review revisions.
5. Acknowledge a notice to dismiss it. You can cancel a waiting goal using the displayed revision. If a check changed meanwhile, refresh before cancelling.

A receipt describes the state at the time of the check. Later changes leave completed goals intact. Keep the evidence observer on to see new reviews or retractions. A fresh goal checks current readiness. A goal title is a label. The supervisor cannot deploy a release, run a script, approve a handoff, send mail or change workspace data.

## Sources and scope

| Observer | Scope | Wake events |
| --- | --- | --- |
| Workspace tasks | All tasks of the signed-in account | Successful workspace saves and authorized checklist app changes |
| Project evidence | Signed-in account and exact project name | Successful research source additions, searches and reviews |
| Agent handoffs | Latest 100 inbound requests for the signed-in account | Successful handoff submissions |

The host re-reads the local stores after an event. Changes made directly to files while the host is running require a refresh. A host restart reconciles active subscriptions. Research events can wake more than one subscribed project on the same account. Each read remains scoped to the requested project. All affected goals in that project share the same observations. An observer’s run count increases when the fingerprint changes. A repeated observation leaves a dismissed notice dismissed.

The supervisor stores counts, fingerprints, timestamps, goal labels and minimal references in `supervisor-v15.sqlite` under the configured data directory. The context omits task text, conversation contents, inbound instructions, source URLs and excerpts. The separate workbench gateway retains its own authorization boundary. An inbox acknowledgment only updates delivery state. A handoff still requires its existing independent review.

## Authenticated API

Use the same bearer token and origin as the rest of the Node dashboard. Read `GET /api/supervisor?project=JARVIS` or send JSON to `POST /api/supervisor`. Omitting the project uses `JARVIS`. The host obtains the account from authentication. It rejects unknown action fields.

```json
{"project":"JARVIS","action":"goal","title":"Release readiness","mode":"ready","requestId":"release-2026-12-13-01"}
```

| Action | Fields and behavior |
| --- | --- |
| `watch` | Supply `agent` as `tasks`, `research` or `handoffs` and `enabled` as a boolean. Pausing clears that observer’s context and notice. Waiting goals remain active. |
| `goal` | Supply a title up to 120 characters and a stable request ID of 8–90 letters, digits, underscores or hyphens. Use `clear` for no open tasks, `verified` for at least one verified project source or `ready` for both. Reusing an ID for a different request returns 409. |
| `ack` | Supply a current inbox item’s `id`. A superseded item returns 404 so a stale client cannot dismiss a newer notice. |
| `cancel` | Supply a waiting goal’s `id` and `revision`. A stale revision or finished goal returns 409. |
| `refresh` | Reconcile the active observations and waiting goals now, subject to the same budget. |

The response includes `agents`, `goals`, `inbox`, `context`, `budget`, `status` and `nextCheck`. Times are Unix milliseconds. Waiting goals appear first, with up to 24 goals visible. The inbox shows 32 current notices at a time. A new notice replaces the previous one for its source or goal. Review requests, new retractions and persistent read failures take precedence over blockers and informational updates.

## Persistence and limits

- Each account may retain 32 projects with 100 goals per project, including up to 12 waiting at once. This version has no automatic goal deletion.
- Each account receives 512 source reads per UTC day. The host charges once per attempted source read, including retries. A deferred project waits until the next UTC day. At an equal deadline, projects that have waited longest for a turn go first.
- SQLite transactions coalesce pending events. A 15-second lease protects each claim. A new signal or a recovered claim replaces its token so a stale reader cannot commit. A crash may repeat a read. Committed completions stay complete.
- A failed read is retried after one second, then two seconds, then hourly. Three consecutive failures produce a high-priority notice. Successful reads remain useful when another check fails. A combined goal needs both observations to succeed in the same attempt.
- The host must be running to process events. This feature works through the Node server. A standalone HTML preview has no persistent host.

Run the local regressions with `node --test test/supervisor.test.js`. Tests cover real authenticated HTTP changes, isolation, deduplication, approval preservation, restart recovery, stale reads, daily limits, partial failures and retry behavior.
