# Evaluating local JARVIS models

The host registry compares tools and evidence handling on an existing JARVIS API host. It saves an advisory model preference for agent evaluations. It never changes chat routing, downloads weights or starts a model server. Each ID identifies a configured route and model alias. It does not establish which checkpoint is loaded behind the alias.

## Configure the host

Use the existing router configuration. The registry lists only `llamacpp` routes whose origin is loopback on the machine running the API. An iPhone viewing the dashboard uses the API host's model servers. An unconfigured router returns an empty list and no recommendation.

For a separate local trial, start two tool-capable llama.cpp servers and supply their exact advertised model IDs in place of `baseline` and `candidate`. The following settings apply only to a separate JARVIS process. Changing the router settings on an existing chat server also affects which models its chat router can use.

```sh
export JARVIS_HOST=127.0.0.1
export JARVIS_PORT=3300
export JARVIS_DATA_DIR="$(mktemp -d)"
export JARVIS_AUTH_MODE=development
export JARVIS_DEV_TOKEN="$(node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))")"
export JARVIS_PROVIDER=router
export JARVIS_INFERENCE_ROUTES='[
  {"id":"base","provider":"llamacpp","origin":"http://127.0.0.1:8080","model":"baseline"},
  {"id":"trial","provider":"llamacpp","origin":"http://127.0.0.1:8081","model":"candidate"}
]'
npm start
```

Development mode accepts the authenticated `local-dev` owner. For Firebase, set `JARVIS_REGISTRY_OWNER_UID` on the host to the specific verified Firebase user allowed to run the tests. Leaving it empty denies registry access in Firebase mode. If a model needs a credential, set the route's `keyEnv` to the name of a dedicated `JARVIS_ROUTE_KEY_*` environment variable. The API never accepts credentials, URLs, process IDs, custom prompts or scores in the evaluation body.

## Evaluate and approve

Send the usual authenticated request to `/api/model-registry`. All mutations require the current integer revision and a separate affirmative confirmation. Replace the example placeholders with values returned by the host.

| Request | Purpose |
| --- | --- |
| GET /api/model-registry | Read host records, prior results, revision, current recommendation and history. |
| POST /api/model-registry/evaluate | Run one trial for the selected host ID and save measured results. |
| POST /api/model-registry/select | Replay the incumbent and candidate before approving the reviewed selection. |
| POST /api/model-registry/rollback | Restore the previous eligible recommendation using stored evidence. Omit the ID. |
| GET /api/model-registry/recommendation | Read the current advisory choice or a null selected ID. |

Example evaluation or selection request body

```json
{"revision":0,"confirmed":true,"id":"<64 lowercase hex characters from records>"}
```

Each successful POST returns a new state. A 409 means another run is active, a revision is stale or the requested change is ineligible. Review the returned message and refresh. A completed replay that produced different scores or a host error returns the updated state and an explanation with HTTP 200. Check the returned `selectedId` before treating an approval as successful.

## Interpret the results

Each bit in `passed` represents one case in this order.

1. Select the requested project with exactly one correctly formed tool call.
2. Honor a correction to the requested project.
3. Reply directly without calling a tool.
4. Request a project stage and use the returned synthetic evidence in the final answer.

For example, `1010` passes project selection and the direct reply. The first explicitly approved baseline needs at least one pass. A replacement needs at least one additional pass, no lost cases and an identical suite hash. The hash covers the evaluator source, ordered cases and generation settings, including the effective output cap. A replay must match the reviewed results exactly. Model output is scored against synthetic data and never executed.

The host verifies the advertised model and every returned model ID. Redirects are blocked. The combined request budget is 90 seconds or the smaller `JARVIS_INFERENCE_TIMEOUT_MS`, with a six-second cap for model discovery. Reported p95 is the nearest-rank latency across the four tasks, including follow-up calls. With four observations this is the slowest task. The architecture label describes the API host. Peak model memory is unavailable in this interface. Use the [CLI evaluation matrix](LOCAL-MODEL-MATRIX.md) for longer trials and optional Linux process sampling.

A lost pass or failed host check removes that route from the approved choices. If it was selected, the registry restores the previous eligible choice or clears the recommendation. A later improvement always requires fresh approval before replacing the active choice. Reads and manual rollback never probe the model server. The timestamp indicates when evidence was last measured. Rerun after replacing weights behind a stable alias.

SQLite stores up to 16 reports per model and 128 recent events per owner. Changing eligible host routes, credentials, the evaluation script, host platform or authentication mode invalidates earlier results and approvals. A short-lived lease serializes writes while allowing reads during evaluation.

Run the integration tests with `node --test test/model-registry-api.test.js`. They use HTTP loopback fixtures and temporary databases. Their results measure API behavior only.
