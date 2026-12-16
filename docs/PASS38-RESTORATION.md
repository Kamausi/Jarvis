# JARVIS OS — Pass 38, correctly integrated into the original Pass 33 dashboard

## What changed (and what did not)

**The uploaded October 14 Pass 33 `index.html` is the authoritative homepage and has not been edited.** Its Command Center layout, circular neural data core, widgets, live telemetry, navigation, colour palette, and existing application actions remain intact. Compare `index.html` with the original archive or run `npm run test:pass38` to verify the pinned checksum.

The full-screen particle bust, with eyes and ears removed and lip mapping retained, is deliberately a **separate** visualizer. The MCP / Agent Tasks workbench is deliberately a **separate** tool page. Neither replaces or restyles the homepage or adds new elements to the original navigation.

| URL after starting integrated launcher | Purpose |
| --- | --- |
| `http://127.0.0.1:3000/` | **Original Pass 33 JARVIS dashboard** (untouched HTML) |
| `http://127.0.0.1:3000/workbench/` | Pass 38 MCP catalog, connections, workflows, and agent tasks |
| `http://127.0.0.1:3000/neural-bust/` | Approved Pass 35 sculpted neural bust |
| `http://127.0.0.1:3000/agent-api/health` | Access-controlled proxy to Pass 38 gateway health |

The existing Pass 33 API routes, file vault, apps, widgets, chat and trust code are preserved. Pass 38 runs in the same Node process as a loopback sidecar and is available via an isolated `/agent-api/` bridge with its original permission checks.

## Run in Termux / Linux

From the extracted `jarvis-pass33-unified` directory:

```sh
# For Termux, install from the phone shell as needed:
pkg install nodejs-lts python

# Optional remote MCP connections need the official SDK, bundled in package.json:
npm install

# Choose a private token. The same token works in JARVIS Setup and the Workbench.
export JARVIS_DEV_TOKEN="$(node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))")"

npm run start:integrated
```

Open `http://127.0.0.1:3000/` in Chrome on the **same device**. To open the agent tools without rearranging your dashboard, enter `http://127.0.0.1:3000/workbench/` in a new tab. Connect using your `JARVIS_DEV_TOKEN` when prompted. Configuration stays on the server.

For installed models, preserve your existing llama.cpp/Termux inference configuration; this package does not download weights or change your model settings.

## Real MCP server connection

Copy `extensions/pass38/servers.local.example.json` to `extensions/pass38/servers.local.json` and edit only the server-side copy. The SDK supports Streamable HTTP; allowlists are explicit. **Do not put bearer tokens into HTML.** Remote MCP tools require an actual configured endpoint and installation of npm dependencies. The built-in curated catalog is not proof of connection. No autonomous spending or mutations are enabled by default.

## Test commands

```sh
npm test                   # Original Pass 33 plus layout preservation checks
npm run test:pass38        # MCP / workflow security tests and layout checks
npm run check
```

## Safety and recovery

- Original homepage checksum is pinned in `docs/pass33-index.sha256` and the regression test. Stop integration if it changes without express approval.
- Original Pass 33 source is preserved; no GitHub or Firebase files were modified by this package.
- HTTP integration binds to loopback only; the MCP approval policy remains deny by default.
- Uncertain tool execution after process restart is **not automatically retried**.
- No Android APK is built or deployed; this is a mobile-local browser/Termux development package.
- Existing Pass 33 user data is not automatically migrated. Preserve your `JARVIS_DATA_DIR` when moving between installations.

## Source map

- `index.html` — **original Pass 33** unchanged
- `src/server.js` — narrow integration hook for additional routes; original endpoints remain
- `src/pass38-bridge.mjs` — same-origin static page adapter + protected loopback API proxy
- `scripts/start-integrated.mjs` — launches both original API and MCP gateway
- `public/workbench.html` — Pass 38 workbench routed to `/agent-api/`
- `public/neural-bust.html` — original approved Pass 35 neural bust
- `extensions/pass38/` — MCP SDK client, catalog, workflow executor, permission code, and tests
- `tests/pass38-dashboard-preservation.test.mjs` — checksum, route, auth, and isolation tests
