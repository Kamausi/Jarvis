# JARVIS OS Pass 40 — Orb + Bust Neural Core

## Scope

- The original Pass 33 dashboard is preserved.
- The front-facing Pass 39 approved neural bust renderer is unchanged (39,000-point mesh, eyes/ears removed, lips mapped).
- Two live SVG orb decorations are constructed by the existing neural renderer only when `#hudCore` initializes: a globe behind the real point cloud and a subtle orbit plane in front. The original Pass 33 dashboard markup is unchanged.
- 456+ sparkle/rim points, globe meridians, latitude traces, toroidal paths and restrained glowing orbital lines. No external assets, libraries, images or network requests are required for the orb.
- CSS increases core brightness and clips surplus bust particles outside the orbital framing; it does not change model geometry.
- Title remains above the head. Bust orientation is locked; ripple/activity reactions remain dynamic. Orb particle luminosity responds to the existing `--hud-energy` signal and respects reduced-motion settings.
- Everything outside the Neural Data Core is unchanged.

## Run

Open `index.html` for an offline UI preview. For runtime features: install dependencies using `npm install`, then `npm start` (see main README). Live telemetry is sourced from the existing JARVIS runtime; no data is fabricated in the integration.

## Validation

`npm test` — full application suite.

`python3 tests/browser_pass40.py` — responsive dashboard render checks; screenshots in `docs/pass40-orb-bust-mobile.png` and `docs/pass40-orb-bust-desktop.png`.

`docs/rollback-pass39-title-above-bust.html` preserves the exact incoming baseline for rollback. The Pass 40 tests verify that subtracting the two new SVG nodes and the new CSS block reproduces the original HTML byte-for-byte.
