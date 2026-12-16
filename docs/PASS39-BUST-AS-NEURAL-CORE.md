# Pass 39 — Approved bust inside the original JARVIS Neural Data Core

## What changed

Only the canvas renderer inside the existing Pass 33 `dashboardPage()` Neural Data Core was replaced. The approved Pass 35 39,000-point sculpt is embedded directly into `index.html`, using the no-eyes, no-ears and lips-mapped version. Its three visual clusters are mapped to existing runtime indicators: MIND = pending inference/host CPU if measured; LANGUAGE (lips) = response streaming/microphone level when explicitly enabled; BODY = reported agent queue length. These are event-driven visualization cues, not measured neural weights.

## What remains unchanged

- Dashboard DOM and layout (`dashboardPage()` return string): **exactly unchanged**.
- Command Center header, navigation, Apps, Chat, Files, Downloads, Settings, and existing widgets.
- Original measured telemetry cards, API latency and system graph, microphone controls, four dashboard action buttons.
- Separate `/workbench/` MCP / agent tools and `/neural-bust/` full-screen bust route.
- No external libraries, CDN calls, new cloud storage or GPU-only dependencies.

The only in-page styling adjustment is scoped to the original neural canvas: the decorative spherical rings are hidden when the bust initializes and the existing JARVIS plaque moves down within the *same panel* so it does not cover the lips.

## Files

- `index.html` — original dashboard with embedded approved point array and renderer.
- `public/neural-bust-core.js` — versioned, self-contained GPU/WebGL2 and Canvas2D fallback renderer source (also embedded in HTML).
- `public/neural-bust-points.json` — source point payload; same payload embedded in HTML for offline use.
- `docs/pass33-original-index.html` — original uploaded Pass 33 HTML kept for exact rollback.
- `tests/pass39-bust-neural-core.test.mjs` — regression tests enforcing the locked dashboard markup and approved 39,000-point geometry.
- `tests/browser_pass39.py` — mobile and desktop Chromium rendering checks.

## Run on Android (Termux)

From the unzipped project directory:

```sh
pkg install nodejs-lts
npm install
export JARVIS_DEV_TOKEN='choose-a-long-local-secret'
npm start
```

Open `http://127.0.0.1:3000` on that same device. To inspect the interface without the API, open the extracted `index.html` in a browser; the bust and controls render locally, while real API telemetry requires your local JARVIS server.

For the MCP workbench, use the provided integration instructions and `npm run start:integrated` if its SDK dependencies are installed/configured.

## QA / limitations

- Node application test suite: **66 tests passing**.
- MCP/workbench integration test suite: **27 tests passing**.
- Browser renderer tests: mobile 393×852 and desktop 1366×900, Canvas2D path verified, no JavaScript errors.
- WebGL2 shader source is included and syntax checked; the software-only headless test browser did not expose WebGL2, so actual mobile GPU rendering still requires device verification.
- Live MCP connections and inference telemetry are not asserted until separately configured.
- Original Pass 33 homepage remains fully recoverable from the archived original file; the targeted change is reversible.
