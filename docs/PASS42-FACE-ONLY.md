# JARVIS OS — Pass 42: Live Face + Orb (No Shoulders)

## Updated composition

- The original Pass 33 JARVIS Command Center layout is preserved.
- The Pass 40 **live SVG sphere, orbital rings, filaments, particles and rim accents** remain. No raster reference-image layer is used.
- The stationary neural face uses **39,000 sampled points from the supplied OBJ**, with dedicated `Eyes` mesh excluded, ears trimmed, and all neck/shoulder/torso points absent from the packed geometry.
- Facial area has a curved jawline crop, so the head ends naturally rather than on a flat horizontal cut.
- MIND remains near the forehead, LANGUAGE maps to lips, and tool/body activity now highlights the lateral face instead of a removed shoulder.
- Neural ripples and activity events stay live; no model rotation.

## Geometry note

Rebuilt from `stylized-male-head-demo-only-head.zip` using area-weighted surface sampling, coordinate normalization, symmetric ear removal, front-face selection, and a curved jawline constraint. The final 39K point set is saved in `public/neural-bust-points.json` and embedded in `index.html` for a directly openable preview. No image is used as the neural core.

## Verification

- 80 Node tests pass (`npm test`).
- Mobile 393×852 and desktop 1366×900 browser checks pass (both used Canvas2D fallback in the test browser).
- WebGL2 shader runtime still requires verification on target Android hardware.
- The original Pass 33 dashboard structure, navigation, cards, and controls remain unchanged.

To start the complete local server (optional): `npm install && npm start`. The main dashboard is at `/`.
