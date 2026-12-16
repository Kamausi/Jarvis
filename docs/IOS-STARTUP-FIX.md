# iPhone startup fix

The Pass 51 document initially contained an empty application shell. If its hosting view did not execute JavaScript, it displayed a black screen. The user reported black; the exact iPhone preview configuration was not directly inspected.

## Changes

- A visible initial recovery panel has a normal HTTPS link to the private browser version. It works as markup without JavaScript. Successful startup hides it. Script failures and a startup deadline show recovery text and a reload action.
- Neural-renderer initialization and frame failures are contained inside the core panel; the dashboard remains available.
- Health checks use a three-second deadline and guarded AbortController instead of requiring AbortSignal.timeout. The polling busy flag is released in finally.
- Existing dynamic viewport dimensions now have vh fallbacks. Modern supported dimensions are unchanged.
- Private static HTTPS delivery runs the same HTML in a browser instead of relying on an attachment preview.

## Preservation

The renderer script, 39,000-point face data, and dashboardPage() markup are byte-for-byte identical to Pass 51. No face, orb, lighting, animation, navigation, backend, or credential changes were made.

## Verification

The focused Node VM checks cover no-JavaScript markup, normal offline startup, blocked storage, missing AbortSignal.timeout, stalled network deadlines, and unavailable canvas contexts. They mock DOM/canvas/network boundaries and are not Safari hardware tests. Browser QA verified the visible dashboard/core, dashboard-to-chat navigation, a 393 × 852 CSS-pixel iframe, and a sandboxed iframe with script execution disabled that displayed the recovery link. The browser used Chromium; physical iPhone Safari was not tested.

## Hosting scope

This private static site serves the existing frontend and live neural core. The existing Node services remain in the source tree but are not deployed to this static host. API-backed inference, files, agents and tools still require the JARVIS backend; the UI reports the disconnected state.
