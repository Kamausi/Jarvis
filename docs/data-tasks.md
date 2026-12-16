# Local data tasks

Open **Training Lab → Local data tasks** in the connected dashboard. For a first run, keep the two example rows and select **Run and verify**. The expected result is `{"value":5}`. **Recent results** displays up to 30 receipts for the authenticated user. The API host performs the work, so an iPhone can use the feature without installing a model or interpreter.

## Host setup

Use a POSIX host supporting `RLIMIT_AS`, Python 3 with `venv`, and the existing JARVIS Node runtime. From the project root, install the pinned QuickJS Python binding in a dedicated environment and start the API with that interpreter.

```sh
python3 -m venv .venv-data-tasks
.venv-data-tasks/bin/python -m pip install -r runtime/data-tasks/requirements.txt
export JARVIS_DATA_TASK_PYTHON="$PWD/.venv-data-tasks/bin/python"
"$JARVIS_DATA_TASK_PYTHON" -I -B runtime/data-tasks/worker.py --probe
npm start
```

A successful probe prints `{"engine":"QuickJS"}`. Use `npm run start:integrated` if that is your usual launcher. `GET /api/data-tasks` reports current host availability, cached for one minute. Missing dependencies produce an `engine_unavailable` receipt. Once installed, execution works offline.

## Authenticated API

`POST /api/data-tasks` accepts an optional caller-chosen `id` (1–80 letters, digits, `_` or `-`, starting with a letter or digit), a field name and up to 256 JSON records. Each row may contain up to 16 named columns with scalar values. Integer magnitude is limited to one billion and strings to 256 UTF-16 units. The normalized request limit is 64 KiB. A repeated ID and matching input returns the existing receipt. Different input under a retained ID returns HTTP 409.

| Operation | Additional input | Verified result |
| --- | --- | --- |
| `sum` | Select an integer column | `{ "value": 5 }` |
| `sort` | Select an integer column and optional `direction` (`asc` or `desc`) | Row indices in stable sort order |
| `filter` | `value`, a JSON scalar | Zero-based matching row indices in input order |
| `group-count` | Select a scalar column | Groups of `{key,count}` in first-observed order |

Fetch `GET /api/data-tasks/:id` to follow a run and `POST /api/data-tasks/:id/cancel` to cancel. Run states are `queued`, `running`, `completed`, `failed`, and `cancelled`. Only a `completed` receipt is verified. A matching task ID is scoped to its authenticated user. The latest 100 finished receipts per owner are retained as new tasks arrive. Input rows are cleared from the active job record on terminal transitions. Results (including group keys) are retained as part of the receipt.

## Runtime and recovery

Each run starts a separate Python process and a fresh QuickJS context. The host passes JSON as a string and evaluates a shipped transformation. The guest receives no file, network, model, process or tool callbacks. Guest limits are 8 MiB heap, 128 KiB stack, and 250 ms interpreter CPU time. The child has a one-second CPU ceiling and a 192 MiB address-space limit. The host kills it after 2.5 seconds and caps output. These bounds apply to the host task process. They are independent of conversation budgets.

SQLite independently recomputes the result from the original rows using aggregation, grouping, comparison or sorting. The host publishes a result only after an exact structural match. SQLite also stores task identities, ownership, deadlines and execution leases. On a restart, an expired lease can be recovered once within the original 30-second task deadline. Fenced writes discard late or cancelled results. Queue admission allows up to eight outstanding tasks per user, 64 overall, and two running tasks across API processes sharing the database.

Run the engine-backed regression tests with the same `JARVIS_DATA_TASK_PYTHON` setting used at startup.

```sh
node --test test/data-tasks.test.js
```
