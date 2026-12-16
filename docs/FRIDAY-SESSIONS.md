# Resume a conversation on your JARVIS host

Open **Conversation archive → Hosted conversations** in the connected app. Enter a title, create a conversation and send a turn. The Node host accepts the turn, runs generation independently of the browser request, and stores the completed reply in SQLite. Refresh or reopen the conversation to see the result. Suspending a conversation prevents new turns until you resume it. A failed or interrupted final turn can be retried explicitly. Deleting a conversation removes its turns.

These sessions use the host's ordinary configured text inference path, including operator-enabled routing. An active model is required to generate a response. The session database belongs to the Node host at `JARVIS_DATA_DIR/conversation-host.sqlite`. Sessions are owned by the authenticated user. A development-token deployment has one local user. Accessing the same session on another device requires connecting to the same authenticated host. The static site by itself cannot run a host, and a second independent host has its own session data.

## How persistence and caching work

A finished turn stores the submitted text, response, completion metrics and stable identifiers. Each new generation reconstructs a contiguous suffix of the previous completed turn pairs. Stable turn IDs make repeated submission of identical input idempotent. Reusing the ID with different input is rejected. One turn may run per session and four may run across a single host database. A second worker cannot commit an answer after its ownership lease has expired or been replaced.

Up to 32 conversations per user and 100 turns per conversation are retained. Stored text, replayed text, and an inference server's internal state have different limits.

| Setting or metric | Meaning |
| --- | --- |
| `JARVIS_SESSION_CONTEXT_BYTES` | Maximum UTF-8 bytes of prior user/assistant text supplied per turn. Default 12 KiB. Configurable from 1 KiB to 64 KiB. JARVIS considers up to 12 completed pairs and stops before an oversized pair or one that would require shortening by the text adapter. |
| `JARVIS_SESSION_HOST_BYTES` | Total byte reservations for current prompts and reconstructed conversation text across active turns sharing the database. Default 128 KiB. Configurable from 1 KiB to 4 MiB. All workers sharing a database should specify the same limits. |
| `cache.replayedTextBytes` | Actual UTF-8 bytes in the historical message content chosen for this request. The current prompt, adapter system prompt and JSON framing are excluded. |
| `cache.reportedCachedPromptTokens` | Number of cached prompt tokens returned by the model service for a completed turn, when available. A missing measurement is `null`. An explicit zero is preserved. |

When other sessions have reserved space, JARVIS first shortens the replay window by whole pairs. If even the current prompt cannot fit the remaining host allocation, the request can be retried when a slot frees. These text limits control application-managed inputs. A model's tokenizer, native KV cache, GPU memory allocation, prefix reuse policy and cache eviction belong to the inference service. JARVIS restarts can reconstruct conversation history without restoring any model-specific cache pages.

## HTTP interface

All routes require the existing bearer authentication. A session ID and a turn ID are client-generated strings of 12–96 letters, digits, hyphens or underscores. UUIDs work. The same session ID can exist independently for two different authenticated users.

| Request | Operation |
| --- | --- |
| `GET /api/sessions` | List the caller's sessions and configured application budgets. |
| `POST /api/sessions` | Create a session with JSON `id` and `title`. Repeating the same request returns the existing session. |
| `GET /api/sessions/ID` | Retrieve the session and its turns. Add `?after=SEQ` to read newer turn numbers. Refresh the running turn itself to see its terminal state. |
| `POST /api/sessions/ID/turns` | Supply JSON `id` and `message`. The host returns a receipt while generation continues. |
| `POST /api/sessions/ID/retry` | Supply the same turn `id` for the most recent failed or interrupted turn. A retry can encounter different upstream model state. |
| `POST /api/sessions/ID/suspend` or `/resume` | Supply an empty JSON object. An active generation must finish before a state transition. |
| `DELETE /api/sessions/ID` | Delete the session and conversation turns. |

An orderly host shutdown interrupts currently running turns. After a hard crash, a turn's last ownership lease can remain valid for up to 45 seconds. The next session operation recognizes expired work. A stale process that later returns an answer cannot overwrite the new owner's result. A browser disconnect alone allows the accepted turn to finish. The upstream model may already have consumed compute before a crash. JARVIS does not execute tools through this text-session route.

Regression tests exercise the authenticated HTTP API against a local streaming model fixture, kill and restart a Node process against its actual SQLite file, verify resumed history and captured upstream cache metadata, and interleave two independent host owners to check scoped IDs, byte admission and stale completion fencing. They do not measure vendor-native cache speed or physical phone throughput.
