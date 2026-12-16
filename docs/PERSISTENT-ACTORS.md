# Persistent monitors in JARVIS

Start the local integrated JARVIS service and open **Workbench → Agent Tasks → Persistent monitors**. The gateway requires its access token and a durable job store. Select **Job queue monitor** or **Procedure review monitor** and choose **Enable or resume**. A newly installed monitor starts paused. **Refresh** retrieves its current checkpoint. **Observe now** queues one extra read. The panel shows the time of the last successful observation, recent events and links to items needing review.

The job monitor observes the existing local workflow queue. It reports running and queued job counts and lists jobs blocked, interrupted, failed or awaiting approval. The procedure monitor reports which saved procedures require review under current project policy. The monitors subscribe to gateway change notifications and take a fresh snapshot every minute while active. When the gateway returns from an outage it reconciles current state. A large gap results in one fresh read. The actor has no history of events that took place outside the gateway while it was offline.

## Checkpoints and supervision

The gateway creates a private SQLite database beside the configured job store. A transaction claims one pending observation per actor. A second transaction commits the result, advances its checkpoint and marks the same message complete. If the process dies between these steps, a new gateway can reclaim the read after its ten-second lease expires. A late response from the old worker cannot commit over the new checkpoint. Read-only observations may execute more than once after a crash. Each committed event advances the checkpoint once.

Transient observation errors allow two retries with one- and two-second backoffs. A third failure suspends that monitor. Its sibling keeps running. Enable it again after fixing the failing store. Pausing invalidates an outstanding claim, so a late read cannot advance its checkpoint. Active and paused states persist across restarts. Scheduled and change-triggered observations coalesce during bursts of activity. The 128 most recent terminal events per monitor are retained. Reusing an operator request ID within the retained history returns the existing event.

Job execution and approvals use the existing workbench controls. The monitors' compiled-in handlers can only read the local job and procedure inventories and write their own observations. An observation never runs a tool, resumes an interrupted job, or grants approval. These are built-in monitors. The operator can transfer one monitor between two running gateways using the handoff below. Code generation, MQTT brokerage and remote worker installation require other infrastructure.

## Verify and integrate

Run `node --test extensions/pass38/test/actors.test.mjs extensions/pass38/test/actor-handoff.test.mjs` from the repository root on Node 22.13 or newer. The suite terminates a child Node process with an observation in progress, restarts the worker from the same store and verifies its checkpoint. Other cases cover independent supervision, stale-worker fencing, pause, retry deduplication and authenticated HTTP integration.

The local gateway uses `/api/actors`. The integrated JARVIS origin exposes the same endpoints through `/agent-api/actors`. All endpoints require the gateway's normal bearer token.

| Method | Path relative to the actors endpoint | Result |
| --- | --- | --- |
| GET | empty path | Both monitors, recent observations and checkpoints |
| GET | `/job-monitor` or `/procedure-monitor` | One monitor |
| POST | `/<id>/resume` or `/<id>/pause` | Enable or pause, using an empty JSON object |
| POST | `/<id>/observe` | Queue a read using a caller-supplied `requestId`. Reuse the same ID for a retried request. |

The implementation adapts the long-lived actor and independent supervision concepts described by the Wactorz authors. Its local Node and SQLite architecture reuses the existing JARVIS worker data. [Paper](https://arxiv.org/abs/2611.29619) · [Upstream Wactorz project](https://github.com/waldiez/wactorz)

## Evaluating Wactorz as an alternate backend

Wactorz supplies Python actors, MQTT topic subscriptions, per-node supervision and a migration protocol. Its paper describes keeping the source copy until the destination acknowledges startup. Those capabilities are relevant when an automation must actually move between machines. Bringing in the upstream runtime would add a broker, node configuration and separate Python actor state alongside JARVIS's current Node gateway, permissions and frozen procedure evidence.

For the two bundled monitors, JARVIS already owns the authoritative queue and policy records on one host. Reading them inside the gateway keeps each observation inside that authorization boundary and makes recovery testable with the existing launcher. JARVIS now supports an explicit transfer of either built-in monitor over two authenticated gateway connections. The integration test starts independent gateway processes, kills both after source release, restarts them, and completes and reverses the transfer. Testing on two physical devices and deploying upstream MQTT nodes are separate milestones. The authors’ under-four-minute demonstration and reported model cost apply to their upstream system.

## Transfer a monitor between two gateways

Use this when the responsibility for watching local JARVIS activity should move to a second machine. Each host needs this release and its own initialized gateway store. The destination starts observing its own jobs and policy records. Only the monitor identity, lineage, generation and count of successfully committed observations travel. Task contents, local findings, privileges and credentials stay on their respective hosts. An inbound transfer requires either a never-used target monitor or the return of that same monitor lineage.

Configure two trusted connections in the operator shell. Both endpoints below are loopback ports. For separate machines, forward their workbench ports over your trusted SSH connections first. Set `JARVIS_ACTOR_SOURCE_TOKEN` and `JARVIS_ACTOR_TARGET_TOKEN` using the existing gateway token for each host. Tokens stay in the environment.

```sh
export JARVIS_ACTOR_SOURCE_URL=http://127.0.0.1:3200/api
export JARVIS_ACTOR_TARGET_URL=http://127.0.0.1:4200/api
node scripts/handoff-actor.mjs stage job-monitor
```

**Stage** pauses the source and fences in-flight reads. It returns the transfer ID and persistent source and destination fingerprints. The destination records a signed receipt and remains inactive. Review the two identities, then use the returned ID with one of these commands.

```sh
node scripts/handoff-actor.mjs status job-monitor
node scripts/handoff-actor.mjs activate job-monitor TRANSFER_ID
```

**Activate** asks the source to verify the destination's receipt and permanently release this generation. The destination verifies the signed release before it accepts ownership and computes its first local observation. Retrying the same activation is idempotent. To cancel a staged handoff before release, run `node scripts/handoff-actor.mjs cancel job-monitor TRANSFER_ID`. If the destination refused staging, **status** shows the transfer ID required to restore the source. After release, restarting the two gateways and repeating activation resumes the handoff. If a host is lost, its durable store or a previously retained signed release may be necessary for recovery.

Each gateway generates an Ed25519 key in its private actor database. Signed messages bind both host identities, the monitor, its lineage and generation, the transferred count and a unique transfer ID. The CLI authenticates to each gateway separately. Access to the original private stores defines the trust boundary. Copying a live store to a second running gateway or restoring an older database snapshot can invalidate ownership guarantees. The CLI performs no host discovery and transfers no executable code.

The tests use two independently running gateway processes with separate tokens, identities, job stores and SQLite databases on the development machine. They cover endpoint binding, tamper rejection, cancellation, lost processes, return transfer and replay of an old signed activation. Two physical machines and an actual interrupted LAN connection remain field tests.
