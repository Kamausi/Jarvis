# Draft and run a local workflow

Open **More tools → Agent Fleet → Open procedure workbench → Agent tasks** on the local JARVIS host. The task composer accepts a manually authored plan and can ask a local OpenAI-compatible chat service for a proposal. The operator reviews the JSON, then explicitly saves a draft or runs it. A request for a proposal creates zero jobs and invokes zero tools.

## Configure the optional model

Start the local chat service and set these on the gateway host before starting JARVIS. Substitute the exact model identifier advertised by your service. The planner accepts a literal IPv4 or IPv6 loopback origin and uses the chat completions endpoint on that origin.

```sh
export JARVIS_WORKFLOW_PLANNER_URL=http://127.0.0.1:8080
export JARVIS_WORKFLOW_PLANNER_MODEL=your-local-model-id
npm run start:integrated
```

Use your existing JARVIS gateway token and MCP configuration. For the bundled read-only demo, start `node extensions/pass38/integration/demo-mcp-server.mjs` and set `JARVIS_MCP_CONFIG` to the absolute path of `extensions/pass38/servers.local.demo.json` before starting JARVIS. Install the project dependencies for the production MCP connector.

Under **Draft a workflow with a local model**, select the tool server, enter a goal such as “Confirm whether this service is ready”, then choose **Generate draft for review**. Only the typed goal and supported tool contracts go to the configured model. A stale response cannot overwrite edits to the goal, selected server, or workflow JSON. Manual composition works with the model disabled.

## Data from earlier steps

This example assumes an operator-configured `project_notes` MCP server with the indicated tool contracts. The bundled demo implements the single `get_info` method. The search tool in the example returns a boolean `found` and an integer `id` inside MCP `structuredContent`. The reader accepts an integer `id`.

```json
{
  "title": "Read the release note",
  "steps": [
    {
      "id": "find",
      "serverId": "project_notes",
      "toolName": "search_notes",
      "args": {"query": "release"},
      "verify": {"pointer": "/found", "equals": true}
    },
    {
      "id": "read",
      "serverId": "project_notes",
      "toolName": "get_note",
      "depends_on": ["find"],
      "args": {"id": {"$result": {"step": "find", "pointer": "/id"}}}
    }
  ]
}
```

The executor validates dependencies, enforces ordering and accepts references to one declared top-level scalar. Both tools must belong to the same server and have current operator allowlisting and server read-only annotations. An assertion failure stops the job. At execution the source value is validated against the source and destination contracts. Only referenced structured fields are checkpointed alongside the existing bounded result preview. A resumed consumer reuses a completed producer’s checkpoint and rechecks its current permission and contract. A change to a tool contract pinned at proposal time requires a new draft.

The proposal catalog supports status, time, project, task, document and note reads with flat primitive contracts. Supported argument constraints include enums, constants, numerical ranges and text lengths. Unsupported schema features, unknown keys, undeclared tools, cross-server references, arbitrary programs and non-read operations are rejected. A person can inspect and edit the existing manual job composer under the existing tool authorization rules. No plan or saved execution grants new server permissions.

Run `node --test extensions/pass38/test/friday-workflows.test.mjs` to exercise HTTP proposal review, real local MCP transport, execution, changed permissions, restart, failed assertions, and workflow procedure replay. The model HTTP fixture supplies deterministic proposals. Model quality depends on the operator-selected weights.

## Run a promoted procedure on a schedule

Open **Agent tasks → Versioned procedures**, load a promoted revision and enter its input parameters. Expand **Recurring read-only automation**. Set the interval (1 minute to 7 days) and the occurrence limit (1–60). Choose **Activate recurring procedure**. The first run is due after one full interval while the local gateway is running. **Refresh schedules** shows the cursor, remaining budget, latest job, and any reason for review. **Pause** stops future dispatch, **Resume** revalidates the pinned inputs and permissions, and **Revoke** permanently withdraws this registration. From a finished or revoked record, a separate activation creates a new schedule with the same reviewed settings. Retrying that activation returns the same new schedule.

The registration freezes the procedure revision, active version, project policy and inputs. Every dispatch uses the normal procedure executor, its fresh read-only tool inspection, and its per-step checks. A pause or revocation fences the run before its next tool call and requests cancellation of the job. An external read that has already begun may still finish. The existing job queue and its storage limits apply. Each gateway permits up to 12 live schedules and retains up to 256 registration records in its existing procedure SQLite database.

The occurrence cursor is claimed durably before dispatch. Every occurrence has a distinct submission key and job checkpoint. After a restart the gateway checks that job. An interrupted action, unsuccessful job, lost dispatch checkpoint or changed authorization suspends the schedule for review. The scheduler skips missed periods and never creates a burst of backlogged work. Pausing, restarting or resuming consumes no extra occurrence. The operator may explicitly authorize a future occurrence after reviewing an uncertain prior job. Changing the underlying procedure or policy requires fresh validation and a new registration. Timers run on the local JARVIS host; closing its process stops dispatch until it starts again.

The gateway exposes `GET/POST /api/recurring-procedures` and `POST /api/recurring-procedures/<id>/{pause,resume,revoke}` under its existing token authentication. Each control action supplies the observed schedule epoch to reject stale clicks. `node --test extensions/pass38/test/recurring-procedures.test.mjs` covers persisted schedules, overlapping ticks, finite budgets, renewal, process restart, an interrupted-dispatch simulation, live revocation and policy or tool-contract changes.
