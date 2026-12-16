> [!IMPORTANT]
> This branch contains a partial v15 import. The dashboard, browser modules and guides are available. The host, Android sources, speech data and full tests still require the [verified ZIP import](release/v15/README.md). The starter package.json does not run the v15 host.
>
> Run `node release/v15/smoke.mjs` to check the available client. To preview it locally, run `python3 -m http.server 3000 --bind 127.0.0.1 --directory dist` and visit http://127.0.0.1:3000/.

# JARVIS OS — Emerald neural core and local inference

## Version 15 · Autonomous core

Open **More → Agent Fleet → Research investigator** to review the December 13 reading list and search saved sources. **Memory → Visual references** compares selected screenshots on this device. Both work on the private site.

The Node host adds resumable goals, a priority inbox, improved execution checks, optional benchmark routing and local model diagnostics. See the [v15 upgrade guide](docs/V15.md), [supervisor](docs/V15-SUPERVISOR.md), [inference service](docs/V15-HOST.md) and [workflow review guide](docs/V15-REVIEW.md) for setup, scope and verification.

## Version 14 · Hands-free English

Open **Dashboard → Open Chat → Start hands-free** and wait for **LISTENING**. Try “What is eighteen times twenty-four?” and then “Divide that by six.” Speak during a reply to interrupt it. Say “Stop listening” to finish. The speech model runs locally after a first download of about 46 MB. General questions require the dashboard served by your JARVIS host with a local model ready. [Voice guide, limits and tests](docs/VOICE.md)

## Version 13 · Local voice

Start with **Dashboard → Open Chat → Hear sample**. For a spoken answer, enter “What's 18 × 24?” and choose **Ask & listen**. In Chat, select **Read aloud** or tap the microphone to dictate a draft. The existing neural core reacts to playback. [Voice guide](docs/VOICE.md) · [VoiceStudio host](docs/VOICE-HOST.md) · [Narration and dubbing](docs/VOICE-MEDIA.md)

## Version 12 · Chat follow-ups and task approvals

Open **Chat** and try **“What’s 18 × 24?”** followed by **“Divide that by 6”**. You can convert units, clarify a city, switch between today's and tomorrow's forecast, and review task changes in place. The same task list appears on the Tasks page. Follow-up details stay in the current conversation for up to five minutes. See the [Chat guide](docs/AUTOMATIC-CHAT.md) for examples and storage details.

## Version 11 · Automatic chat skills

Open **Chat** and try **“How much is 18 × 24 and show my tasks”**. JARVIS selects up to three read-only lookups per message and shows a short status while it works. See [automatic chat skills](docs/AUTOMATIC-CHAT.md) for all ten supported requests and which ones work directly on the website. Calendar and inbox counts use the optional [Google connection on the local host](docs/CHAT-GOOGLE.md).

## Version 10 · Model registry

Open **Dashboard → Training Lab → Model registry** to compare the six measured examples or save your own checkpoint metadata. The [registry guide](docs/MODEL-REGISTRY.md) covers case-level comparisons, benchmark import, lineage and host recommendations. The [host guide](docs/MODEL-REGISTRY-HOST.md) covers owner-only replay and rollback. Chat routing stays unchanged.

## Version 9 · Theta checkpoint comparison

Expand **Dashboard → Training Lab → Checkpoint comparison**. Choose **Compare examples** to rank three measured Theta-200M vectors, or **Inspect files** to compare local SafeTensors hashes and weight distributions. See [Theta setup and measured results](docs/THETA-ENGINE.md) for the optional host encoder and reconstruction experiments. No model is replaced automatically.

## December 10 research implementation

[Open the three-briefing setup guide](docs/DEC10-RESEARCH.md) for the December 9–10 host patches, reviewed research sources, context bookmarks, workflow recovery, offline tool selection and voice tasks. The static dashboard runs the interface. Start the updated API host to use its services.

## December 8 research implementation

JARVIS now supports verified local data tasks, timelines reconstructed from original evidence, reviewed model handoffs, and specialist delegation with evaluated routing changes. [Open the December 8 implementation and setup guide](docs/DEC8-RESEARCH.md).

## December 7 research implementation

[Open the five-item implementation guide](docs/DEC7-RESEARCH.md) for Android action review, paired llama.cpp storage measurements, tool-write recovery, memory source checks and versioned skill retrieval.

## Friday research implementation

The [weekly implementation audit and eight-area tracker](docs/FRIDAY-RESEARCH-AUDIT.md) maps the original October–December proposals to the current code, local operator guides and outstanding hardware or research work.

## Persistent agents and local intelligence

The November research integration adds supervised monitors, MCP extension support, evaluated project memory, a Bonsai-compatible model comparison, and local screenshot OCR. Open the [release guide and eight-area tracker](docs/PERSISTENT-AGENTS-AND-LOCAL-INTELLIGENCE.md) for the app entry points, setup, measurements and remaining hardware checks.

## Autonomous Intelligence Core

JARVIS now supports Millie 2 streaming chat, versioned read-only workflows with held-out regression checks, and text, image and short-video retrieval from approved File Vault sources. The local Node service runs these features. Use the private HTTPS dashboard on iPhone to open the interface. See the [development and activation guide](docs/AUTONOMOUS-INTELLIGENCE-CORE.md) for the software checks, backend setup and hardware measurements still pending.

## Optional llm.asm integration

The Node backend supports an optional llm.asm inference appliance with model
discovery, authenticated streaming chat, bounded requests, cancellation, and
server-reported telemetry in Runtime. Existing llama.cpp and Ollama providers
remain available. The dashboard and face/orb renderer retain their Pass 51 design.

See [the activation guide](docs/LLM-ASM-INTEGRATION.md) and
`.env.llmasm.example`. Run `npm run test:inference` for protocol integration
tests. No model weights, GPU driver, firmware, or assembly engine are bundled.
The static hosted interface does not run the Node backend or a local GPU.

The [iPhone startup fix](docs/IOS-STARTUP-FIX.md) is also included.

## Neural core design — Pass 51

Open `index.html` for the self-contained dashboard. This is a renderer and
core-palette upgrade to the complete Pass 50 application, not a replacement
interface and not an embedded photograph.

## Changes

The round sphere now fills 92.4% of the canvas width when width is the limiting
dimension. In shorter/wider panels it fits the available height, reserving
space for existing HUD labels and the microphone. It is centered vertically,
not shifted into the lower half. Face and sphere use the same layout; neither
is stretched. Ring endpoints adapt to leave a narrow inset rather than clip.

The core has a black background and a narrow edge vignette. Its title, subtitle,
metadata, frame and microphone use emerald, mint and cyan rather than olive.
The palette is scoped to `#hudCore`; other dashboard panels retain their design.

Highlights have increased exposure and cyan-white emission. A steeper shadow
curve retains the dark nose recesses, lip seam and cheek contours. Surface
coordinates, original normals and the fixed pose are unchanged. Static material
values are computed once, not recomputed for all 39,000 points each frame.

There are 10,000 additional deterministic micro-specks: 6,000 anchored to the
original face surface and 4,000 on the three-dimensional sphere. They shimmer
at subpixel scale, with brighter grains becoming cyan-white. They are batched
into 24 drawing groups and respect the existing visibility masks and depth
layers. All particles are computed from coordinates; there are no image assets
in the renderer.

The eye apertures retain their shape and placement. Additional anisotropic
bloom and sharp horizontal flare streaks intensify them without adding eyeball
meshes. Orbital rings are sharper and brighter. Four fine grouped dash tracks
supplement the existing outer tick marks.

## Preserved

- Original dashboard markup, navigation, telemetry and controls.
- Source face geometry, facial proportions, fixed pose, and existing lip response.
- No neck, shoulders, ears, or eyeball meshes.
- Connected 642-vertex / 1,920-edge spherical lattice and all 2,304 boundary grains.
- Live idle motion; reduced-motion preference remains honored.
- Backend, runtime and extension source files; no GitHub or Firebase writes.

## Run

For the local interface and decorative neural display, open the HTML directly.
Existing API-backed features still require their configured local services.
From the extracted project directory, the development server can be started with:

```bash
npm ci
export JARVIS_DEV_TOKEN="$(node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))")"
npm start
```

Open `http://127.0.0.1:3000` on the same device. Keep the development token in the
server environment. The existing `npm run start:integrated` command is retained.
The current dependency lock includes the MCP SDK and offline tool selector.

## Build and verify

```bash
python3 scripts/build-core-html.py
npm test
npm run test:pass38
npm run check
```

Edit `public/neural-bust-core.js` for the renderer. The core-scoped CSS is the
`jarvis-pass51-emerald` style block in `index.html`. The build command re-embeds
the renderer and unchanged model payload into the portable HTML.

### Checks executed for Pass 51

- 122 application tests passed, zero skipped.
- 27 integration tests passed, zero skipped. This suite includes preservation
  checks that also appear in the application suite; do not add the two counts
  as unique tests.
- Renderer and application JavaScript syntax checked.
- Exact HTML rendered in Chromium at 393×852, 412×892, 360×740 and 1366×900.
  Each view retained three live canvases, no embedded images, no horizontal
  overflow, a title above the eye plane, and the three original telemetry cards.
- Recorded time-varying pixels and sphere/ring coordinates at idle; dashboard
  to chat and back resumed animation without duplicate canvases.
- No JavaScript errors or console warnings in the four browser runs.
- Browser tests used Playwright DOM loading because this environment blocks
  browser file and localhost navigation. The Browser plugin skill was absent;
  the installed Chromium/Playwright path was used. The browser chose Canvas2D.
  Separate integration tests exercised the actual local HTTP server routes.
- Actual bundled GLSL compiled, linked and drew all 39,000 original facial points
  in offscreen software OpenGL ES 3.2 (Mesa llvmpipe), with no GL errors and
  measured animation. This does not constitute Android/WebGL browser testing.
- Physical Android GPU behavior and live external inference remain untested here.

Verification logs and hashes are included in `verification/` and the release
manifest. This pass changes lighting, framing and detail; it does not claim a
pixel-identical recreation of the supplied reference artwork.
