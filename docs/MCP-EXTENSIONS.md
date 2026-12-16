# Inspect MCP server extensions

Start `npm run start:integrated` on the local host with the existing development token and MCP connections configuration. Open `http://127.0.0.1:3000/workbench/`, enter the gateway token in **Setup center**, then open **Connections** and select **Inspect extensions** beside a configured server. The server must speak protocol revision `2026-07-28` over Streamable HTTP. **Inspect tools** continues to use the existing SDK connector.

## Capabilities and reviewed files

The extension inspector calls `server/discover`. It records the negotiated protocol, reported server identity, advertised tools, resources, Skills and Tasks features, observation time, and a version that advances when the detected identity or capabilities change. **Capability history** shows the last twelve distinct revisions. Credentialed connections use server-side environment variables. A changed service origin or credential gets a separate registry.

**List skills** fetches metadata. Enter a known skill URI to inspect its manifest directly. Choosing **Review** retrieves one file from the same configured MCP server and checks its byte length and SHA-256 digest. A changed manifest requires a new review. Entry-file review also compares the frontmatter fields with the manifest metadata. The workbench displays text as plain text, with its origin. Reviewed instructions are never routed into an agent or executed.

The review UI accepts fixed manifests of up to 512 files. Each reviewed file may contain up to 128 KiB of UTF-8 text. Entry frontmatter supports simple, flat, unquoted string fields. Complex YAML and dynamically generated skills can be inspected as metadata. **List resources** lets the operator preview a specifically listed text item from the selected service. A digest displayed for an ordinary resource describes the received bytes. Only the skill review path verifies the bytes against a previously reviewed manifest.

## Asynchronous operations and elicitation

**Run read-only tool** checks both the administrator's `allowReadOnlyTools` list and the tool's freshly advertised annotations. The workbench currently supports tools without custom `x-mcp-header` input annotations. Select a tool, review its JSON arguments, then run it. The server decides whether to return an immediate result or a remote task handle. **Recent operations** reopens the last 100 operations for this connection. Active visible tasks poll on the server's interval, and can be refreshed or cancelled manually. Cancellation is a request. The UI displays the outcome reported by the server.

An elicitation form displays the remote source, prompt and choices. The operator selects the values and clicks **Send selected answers**, **Decline questions**, or **Cancel questions**. Supported forms use boolean or predefined string choices. Forms requesting arbitrary text or other unsupported fields can be declined or cancelled. URL elicitation, uploads, sampling requests and access to local roots are outside this adapter. The gateway does not treat a form decision as permission to mutate an application.

The client supports ordinary multi-round-trip tool calls and input requested after a remote task has started. It retains the server's opaque continuation state for a synchronous question. Before sending a task answer, it checks the current question, tool contract and permission. After a network interruption it can poll a known task handle. A response whose delivery is uncertain requires operator review. No tool call or user answer is retried automatically. Operation state and registry revisions are saved in the local gateway's private SQLite database beside its job store. Without a durable store they last for the gateway process.

## Protocol verification

```sh
node --test extensions/pass38/test/extensions-wire.test.mjs
```

The tests send actual HTTP requests through the authenticated gateway to a controlled local MCP server. They cover JSON and SSE, capability changes, digests, stale manifests, remote task IDs after restart, result retrieval, cancellation, form validation and stale-question handling. Production server behavior and latency depend on the configured service.

The November announcement describes the rollout in Claude. The interoperable wire formats come from the [Skills extension](https://modelcontextprotocol.io/extensions/skills/overview), [Tasks extension](https://github.com/modelcontextprotocol/ext-tasks/blob/main/specification/2026-07-28/tasks.md), [elicitation specification](https://modelcontextprotocol.io/specification/2026-07-28/client/elicitation), and [HTTP transport specification](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http).
