# Pass 39 — Neural Core title positioned above the bust

Starting from **Pass 39 Static Neural Core** (approved front-facing, earless, eyeless, lip-mapped 39K-point bust), this is a narrow visual correction to the **actual dashboard HTML**:

- Move the existing **J A R V I S / NEURAL DATA CORE** label from `top:74%` to `top:8%` within the existing `.hud-core-center` overlay.
- Slightly shift and zoom out the bust within its **existing canvas only** so the top of the head clears the label. Both GPU and Canvas2D renderers use matching camera parameters.
- Preserve the full original Pass 33 dashboard markup, navigation, microphone, widgets, status cards, and activity logic.
- Keep bust rotation locked while neural-color and ripple activity remain animated.
- Preserve original Pass 33 HTML at `docs/pass33-original-index.html` for rollback.

## Verification

`npm test` and `python tests/browser_pass39.py`. The corresponding desktop and mobile screenshots in `docs/` are renders of the running HTML, **not** image mockups.

Only this dashboard's bust has the new camera framing. The separate `/neural-bust/` view remains unchanged. No GitHub or Firebase files are deployed by this build.
