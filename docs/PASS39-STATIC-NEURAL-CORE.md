# Pass 39 — Static Neural Core

This is a narrowly scoped update to the original Pass 33 JARVIS OS dashboard with the approved Pass 39 bust.

- The 39,000-point bust remains inside the existing dashboard Neural Data Core panel.
- Auto-rotation and pointer-driven rotation of the **dashboard bust** are disabled. The bust stays at its original front-facing orientation.
- Neural activity coloring, ripple deformation, microphone and inference indicators remain dynamic.
- The older Pass 33 dashboard structure, layout, navigation, and other modules are unchanged.
- A separate optional `/neural-bust/` experience is included unchanged; this patch only locks the main dashboard renderer.
- `public/neural-bust-core.js` is synchronized with the embedded renderer in `index.html`.

Verification: `npm test` passes 69/69. New test simulates changing rotation angles and confirms the rendered point positions remain identical at a fixed timestamp; another test ensures the ripple still changes over time.

Source package includes the original dashboard snapshot for rollback at `docs/pass33-original-index.html`.
