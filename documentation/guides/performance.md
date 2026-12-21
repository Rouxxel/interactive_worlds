# Performance and accessibility measurements

This guide records the measured values for every numeric criterion in PRD §4. It also gives the commands to repeat each measurement.

The first part is the M4-06 baseline (2026-12-20). F-05 (2026-12-21) optimised the globe's start-up and re-measured Lighthouse; see "F-05 re-measurement" below. F-08 (2026-12-21) closed the remaining Time to Interactive gap; see "F-08 re-measurement". The PRD §4 table at the end holds the current values.

## Run details

| Item | Value |
| --- | --- |
| Date | 2026-12-20 |
| Commit measured | `b17491d` (main after M4-03) plus this issue's test files, no app changes |
| Machine | Acer Aspire A517-53, Intel Core i7-1255U, Intel Iris Xe Graphics (integrated), 16 GB RAM, 60 Hz display, Windows |
| Browser | Google Chrome 159.0.8154.59 (installed Chrome, found by Lighthouse CI) |
| Lighthouse | 13.8.0 via `@lhci/cli` 0.17.0 |
| Target | Local production build: `npm run build`, then `vite preview --port 4197 --strictPort`, URL `http://localhost:4197/` (globe view, the default) |

**Scope:** Vercel is not connected yet (H1), so the hosted preview and production URLs could not be measured. Lighthouse ran against a local production preview instead, as the user decided. Rerun the same config against the Vercel preview URL once H1 is done (see "Repeating the measurements").

## Lighthouse (mobile preset, simulated throttling)

Config: `lighthouserc.json`. It uses the default mobile preset (412 px Moto G Power screen emulation, simulated 4G at 150 ms RTT and 1.6 Mbps, 4× CPU slowdown) with 3 runs. Assertions use the median run: Performance ≥ 0.85 and Accessibility ≥ 0.95.

Headless Chrome on this machine renders WebGL on the real Iris Xe GPU (ANGLE D3D11), so the config passes no SwiftShader flags. With `--use-angle=swiftshader --enable-unsafe-swiftshader` the GPU work runs on the CPU and blocks the main thread. Total Blocking Time then rose to 5.1–6.2 s and Performance fell to 0.64–0.67. Those numbers do not represent real devices.

### Scores (3 runs, `npx lhci autorun`)

| Category | Run 1 | Run 2 | Run 3 | Median | Threshold | Result |
| --- | --- | --- | --- | --- | --- | --- |
| Performance | 0.76 | 0.82 | 0.80 | **0.80** | ≥ 0.85 | **FAIL** |
| Accessibility | 1.00 | 1.00 | 1.00 | **1.00** | ≥ 0.95 | PASS |
| Best Practices | 0.96 | 0.96 | 0.96 | 0.96 | none | n/a |

Best Practices loses points only on `errors-in-console`: the missing `/favicon.ico` returns 404.

### Key metrics (median of the 3 runs)

| Metric | Run 1 | Run 2 | Run 3 | Median |
| --- | --- | --- | --- | --- |
| First Contentful Paint | 0.77 s | 0.76 s | 0.76 s | 0.76 s |
| Largest Contentful Paint | 0.77 s | 0.76 s | 0.76 s | 0.76 s |
| Total Blocking Time | 1,157 ms | 719 ms | 825 ms | 825 ms |
| Cumulative Layout Shift | 0.003 | 0.003 | 0.003 | 0.003 |
| Speed Index | 2.61 s | 2.47 s | 2.50 s | 2.50 s |
| Time to Interactive | 5.50 s | 5.32 s | 5.34 s | 5.34 s |
| Max Potential FID | 730 ms | 546 ms | 573 ms | 573 ms |

Assertion output:

```
1 result(s) for http://localhost:4197/ :

  ×  categories.performance failure for minScore assertion
        expected: >=0.85
           found: 0.8
      all values: 0.8

Assertion failed. Exiting with status code 1.
```

Accessibility passed, so it does not appear in the output.

### What costs the Performance score

FCP, LCP and CLS score near-perfectly: the boot overlay paints in under 0.8 s, and nothing shifts. Total Blocking Time (30 % of the score) and Speed Index lose the points. Both come from the globe chunk:

1. **The three.js chunk.** `GlobeView-*.js` is 257 KB gzip (973 KB raw). Under simulated 4G it takes about 1.3 s to download. Parsing and initialising it is the longest main-thread task: 546–730 ms at 4× CPU slowdown, starting at about 4.8 s.
2. **Serial loading.** The view chunk is requested only after `map.geojson` (154 KB transfer) and `domains.json` arrive. Together with the shell (95 KB), about 520 KB load one after another before the globe can render.
3. **Scene build.** A second long task of 344–395 ms in the shell chunk (React and R3F committing the scene) runs just before the globe chunk's task.

For comparison, the same build at `http://localhost:4197/?view=map` (map view, 21 KB chunk; diagnostic only, not part of the assertion) scored Performance 1.00 in 3 of 3 runs. TBT was 0–50 ms and Time to Interactive 0.8–3.4 s (median 1.4 s). The shell and the data pack are not the problem; the globe's three.js cost is.

Possible follow-ups (for triage; this issue does not change app code):
- start the view-chunk download in parallel with the data fetch, instead of after it;
- defer three.js until after first interaction, or default mobile visitors to the map view;
- reduce the globe chunk below 257 KB gzip (three.js r187 plus R3F is about 246 KB on its own, per the PRD spike);
- split the scene build into smaller tasks.

## F-05 re-measurement (globe start-up)

| Item | Value |
| --- | --- |
| Date | 2026-12-21 |
| Commit measured | branch `feat/F-05-globe-load-perf` (main `3b6bf2a` plus the F-05 changes) |
| Machine, browser, Lighthouse | as above (Iris Xe, Chrome 159, Lighthouse 13.8.0 via `@lhci/cli` 0.17.0) |
| Config | `lighthouserc.json` unchanged (mobile preset, simulated throttling, 3 runs, median-run assertions). The preview ran on port 4198 and the URL was overridden to match, because 4197 was in use by another worker. |
| Production | `https://interactive-worlds-jet.vercel.app/`, same config, read-only, 3 runs. It serves current `main`, so it is the hosted **baseline**; the F-05 build reaches production only after merge. |

### Results (3 runs each)

| Target | Performance (runs → median) | Accessibility | TBT median | Speed Index median | TTI (runs → median) | Max potential FID median |
| --- | --- | --- | --- | --- | --- | --- |
| Local preview, `main` before F-05 | 0.81 / 0.83 / 0.82 → **0.82** | 1.00 | 712 ms | 2.42 s | 5.37 / 5.25 / 5.22 s → **5.25 s** | 510 ms |
| Production URL, `main` before F-05 | 0.81 / 0.82 / 0.78 → **0.81** | 1.00 | 711 ms | 3.36 s | 4.26 / 4.03 / 4.02 s → **4.03 s** | 499 ms |
| Local preview, F-05 | 1.00 / 1.00 / 1.00 → **1.00** | 1.00 | 32 ms | 1.93 s | 2.88 / 4.51 / 2.90 s → **2.90 s** | 85 ms |

FCP and LCP stay at 0.76 s locally (the boot overlay) and CLS at 0.003. `npx lhci autorun` passes its assertions (Performance ≥ 0.85, Accessibility ≥ 0.95) with the F-05 build. Across about 20 further 3-run sets during the work, every F-05 median was 1.00 and the TTI medians were 2.83–2.96 s.

### What F-05 changed, and why

The M4-06 diagnosis blamed parsing three.js. A trace showed otherwise: evaluating the `GlobeView` chunk takes about 5 ms. The long tasks were in starting the scene:

| Cost (observed, before ×4 CPU slowdown) | Cause | Change |
| --- | --- | --- |
| 125 ms first frame | `getProgramInfoLog` in three's shader error check waits for the driver to finish linking every program | Shaders compile with `renderer.compileAsync()` (KHR_parallel_shader_compile) before the first frame. Production builds turn three's `debug.checkShaderErrors` off; development keeps it on. The uniform tables are read one program per task. |
| serial chunk request | the view chunk was requested only after the data JSON | `App` starts the initial view's chunk (`?view=`, else the globe) alongside `loadPlanet` |
| 30 ms context creation | WebGLRenderer creation and the first R3F commit ran as one task | async `gl` factory: the renderer is created in a task of its own |
| 80 ms fill paint, 40 ms borders | the 4096 × 2048 texture and the border lines were built in one go | both run as short steps (`fillTextureSteps`, `borderPolylineSteps`) over 6 ms slices (`timeSlice.ts`). The scene parts mount one per task. |
| 90 ms GPU copy, then up to 300 ms blocked commit | uploading the 4096 × 2048 GPU canvas kept the GPU busy, so the next frame commit waited for it | The fill is painted on a CPU canvas, cut into 16 tiles (512 × 1024, one sphere patch each) and uploaded one tile per frame, with no flip or alpha conversion. Overlay spheres stay hidden until they show something. |
| 18 ms panels | Domain list and inspector mounting with the overlay removal | the ready state is set in a React transition |

The boot overlay now stays up until the globe's first complete frame (`ViewReadyGate` in `App.tsx`), so the page never shows an empty globe. Before/after screenshots (1440 × 900 and 375 × 812: plain, hover with tooltip, deep-linked selection, The Shield, and a close zoom across a tile edge) differ by at most 20/255 on fewer than 10 pixels. Picking goes through `tileUvToGlobal`, and a unit test checks it against the single sphere's UVs.

### Why TTI stayed above 2.5 s after F-05

F-08 (below) resolved this.


Lighthouse estimates TTI as a mix of two simulations (0.45 × optimistic + 0.55 × pessimistic). The pessimistic one counts every task that takes more than 50 ms at the 4× slowdown, which is 12.5 ms observed. On simulated 4G the globe chunk (258 KB) and the data (164 KB) arrive at about 4.3 s, so any such task after that point lands near 4.5 s. The optimistic estimate is about 0.8 s. Together they give the measured 2.9 s, even though Total Blocking Time is 32 ms.

The tasks that still cross 12.5 ms on this machine are each 13–25 ms:
- WebGL context creation;
- the first tile upload;
- occasionally a paint slice whose single feature takes longer than the slice;
- a 24 ms task in which the main thread waits on the GPU process (0.1 ms of CPU).

Which of them crosses the line varies from run to run (one run in three reached 4.5 s). For a TTI under 2.5 s, no task after the data arrives may exceed 12.5 ms. That would need one of these:
- a smaller globe download (the PRD budget allows up to 280 KB);
- loading three.js after the first interaction;
- moving the texture work off the main thread (OffscreenCanvas in a worker);
- or a different criterion for "first interactive frame" (for example the boot overlay clearing).

## F-08 re-measurement (globe Time to Interactive)

| | |
| --- | --- |
| Date | 2026-12-21 |
| Commit measured | branch `feat/F-08-globe-tti`, on `main` `58cfd74` (set A) and rebased on `main` `aa08e91` (set B) |
| Baseline | `main` at the same commit, built and measured the same way right after the F-08 runs |
| Config | `lighthouserc.json` (mobile preset, simulated throttling) with only the port changed, 5 runs each, Lighthouse 13.8.0, HeadlessChrome 159 |
| Production | `https://interactive-worlds-jet.vercel.app/`, read-only, 3 runs, `npx lighthouse` with the same categories. It serves `main` (before F-08); re-measure after merge. |

### Results

| Target | Benchmark index | Performance (median) | Accessibility | TBT median | TTI (runs → median) |
| --- | --- | --- | --- | --- | --- |
| A: local preview, `main` `58cfd74` | about 2,700 | 0.99 | 1.00 | 130 ms | 4.61 / 4.73 / 4.78 / 4.69 / 4.64 s → **4.69 s** |
| A: local preview, F-08 | about 2,700 | 1.00 | 1.00 | 17 ms | 1.71 / 1.71 / 1.72 / 1.69 / 1.70 s → **1.71 s** |
| B: local preview, `main` `aa08e91` (idle machine) | about 3,550 | 1.00 | 1.00 | 69 ms | 4.66 / 4.67 / 2.91 / 2.86 / 4.63 s → **4.63 s** |
| B: local preview, F-08 (idle machine) | about 3,600 | 1.00 | 1.00 | 0 ms | 0.77 / 1.72 / 0.77 / 0.77 / 0.77 s → **0.77 s** |
| Production URL, `main` before F-08 | – | 1.00 | 1.00 | 22 ms | 2.46 / 2.27 / 3.28 s → **2.46 s** |

FCP and LCP stay at about 0.77 s locally (the boot overlay); in set B four of the five F-08 runs had no long task at all, so TTI equals FCP. `npx lhci autorun` passes its assertions with the F-08 build.

The result depends on the machine's load, because Lighthouse measures task lengths on the real CPU and only then simulates the slowdown. With the machine busy with other builds (benchmark index about 2,000), a 3-run set of the rebased F-08 build gave 3.14 s: WebGL context creation (about 11 ms on an idle machine), the first `getExtension` call and the R3F root commit then each take 15–18 ms and cross the 12.5 ms line. Measure on an idle machine.

### What F-08 changed, and why

Lighthouse's pessimistic TTI simulation ends at the last task over 12.5 ms observed (50 ms at the 4× slowdown) that depends on the globe download. F-08 removes every such task and lets the globe arrive earlier in the simulation:

| Change | Where | Effect |
| --- | --- | --- |
| The fill texture is painted in a Web Worker on an OffscreenCanvas and returned as one `ImageBitmap` per tile | `textureWorker.ts`, `PlanetMesh.tsx` | no paint slices on the main thread; the old main-thread paint stays as the fallback (jsdom, browsers without OffscreenCanvas) |
| Tile uploads wait for a GPU fence before the next one | `GlobeView.tsx` (`uploadPaced`) | removes a 30 ms stall when copies queue up |
| The canvas gets its final drawing-buffer size before the WebGL context is created; three's extensions are enabled one per task before `new WebGLRenderer`; the pixel ratio is set with `setDrawingBufferSize` | `GlobeView.tsx` (`createRendererLater`) | the antialiased buffer is allocated once (no 10–30 ms resize), and the renderer's constructor no longer waits on `getExtension` round trips |
| The highlight overlays and their sphere are built in short steps with the tiles, not in the planet's first render | `PlanetMesh.tsx` | the planet's first commit drops from about 16 ms to a few ms |
| The scene components mount one task after the canvas | `GlobeView.tsx` (`MountInNextTask`) | R3F's root render inside React DOM's commit (13–16 ms) holds only R3F's set-up |
| Warm-up draws each planet tile alone, one per frame | `GlobeView.tsx` (`drawPartAlone`) | each geometry upload gets a frame of its own |
| The data is validated and rewound in separate tasks | `loadPlanet.ts` | no single long task while the globe chunk loads |
| three.js core, the rest of three.js and R3F are separate chunks of the globe download | `vite.config.ts` (`codeSplitting.groups`) | the four globe chunks download in parallel; in the simulation the chunk that triggers the module evaluation arrives at about 2.4 s instead of 4.3 s |

The globe download grows from 259.8 KB to 264.2 KB gzip in total (four chunks, each named `GlobeView-*` so the budget check classifies them as globe). Shell JS is unchanged at 94.4 KB plus a 0.4 KB `rolldown-runtime` chunk.

Before/after screenshots (1440 × 900 with hover and tooltip, 375 × 812, and a deep-linked selection at both sizes) differ by at most 3/255 per channel. The e2e suite (138 tests) passes.

## Production bundle (gzip, enforced by `npm run build`)

From `scripts/check-bundle-size.ts` at the measured commit:

| Chunk | Kind | Gzip | Budget | Result |
| --- | --- | --- | --- | --- |
| `index-*.js` | shell | 94.4 KB | 110 KB | PASS |
| `Tooltip-*.js` | shell (shared) | 0.7 KB | 110 KB | PASS |
| `GlobeView-*.js` | globe | 256.3 KB (258.6 KB after F-05; after F-08 four chunks: 10.8 + 54.8 + 97.7 + 100.9 = 264.2 KB) | 280 KB | PASS |
| `MapView-*.js` | map | 20.9 KB | 40 KB | PASS |

The shell total (index plus Tooltip) is 95.1 KB. CSS is 6.2 KB gzip. Lighthouse's network log for `/` shows the globe chunk loaded and the map chunk never requested. `smoke.spec.ts` ("loading / requests the globe chunk but never the map chunk") asserts the same.

## Desktop frame rate during orbit

| Run | Interaction | Frames in 10 s | fps | Frame time p50 / p95 / max | Frames > 20 ms |
| --- | --- | --- | --- | --- | --- |
| 1 | continuous drag orbit | 582 | 58.2 | 16.7 / 16.9 / 50.2 ms | 14 |
| 2 | continuous drag orbit | 584 | 58.4 | 16.7 / 16.9 / 50.0 ms | 14 |
| 3 | continuous drag orbit | 588 | 58.8 | 16.7 / 16.9 / 50.2 ms | 11 |
| 4 | auto-rotate (no input) | 600 | 60.0 | 16.7 / 16.9 / 17.0 ms | 0 |

**Method:** a scratch Playwright script launched headed Google Chrome 159 with a 1440 × 900 viewport on the Iris Xe GPU (`ANGLE (Intel, Intel(R) Iris(R) Xe Graphics Direct3D11)`, read from `WEBGL_debug_renderer_info`). It opened `/`, waited 3 s after the boot overlay cleared, and then counted `requestAnimationFrame` callbacks for 10 s. During the drag runs it held the mouse button down and swept the pointer across the globe every 16 ms. R3F renders once per animation frame, so the callback rate is the render rate. The display runs at 60 Hz, so 60 fps is the ceiling. The few slow frames (about 50 ms) came from input-event bursts in the automation. The PRD names the browser performance monitor; the rAF count measures the same quantity and can be scripted.

SwiftShader (the software WebGL used in CI) gives frame rates that do not represent real hardware. Do not use it for this measurement.

## PRD §4 criteria

| PRD §4 criterion | Target | Measured | Result |
| --- | --- | --- | --- |
| All 41 domains reachable (click/tap in both views, search, list, deep link) | 41 / 41, automated | `tests/e2e/domains.spec.ts` checks all 41 ids from `domains.json` (globe deep link, keyboard list pick, map deep link); green in CI on main | PASS |
| Data integrity: ids 1:1, winding (area < 2π sr), `center` inside the geometry (The Shield within 1°) | all pass in CI | `src/data/integrity.test.ts`, green in CI | PASS |
| App shell JS budget (gzip) | ≤ 110 KB | 95.1 KB (index 94.4 + Tooltip 0.7) | PASS |
| Globe view chunk (gzip) | ≤ 280 KB | 264.2 KB in total over four parallel chunks (F-08) | PASS |
| Map view chunk (gzip) | ≤ 40 KB | 20.9 KB | PASS |
| Only the active view's chunk loads initially | globe only on `/` | Lighthouse network log and `smoke.spec.ts`: the map chunk is not requested | PASS |
| Lighthouse Performance (mobile), local production preview | ≥ 85 | 100 (F-08 median; F-05 all runs 100). Was 80 at M4-06. | PASS |
| Lighthouse Accessibility (mobile), local production preview | ≥ 95 | 100 (all runs) | PASS |
| Lighthouse Performance and Accessibility on the production URL | ≥ 85 / ≥ 95 | 100 / 100 (median of 3, `main` with F-05, measured during F-08; runs 98 / 100 / 100). Was 81 before F-05. | PASS; re-measure after F-08 is deployed |
| First interactive frame on simulated mobile 4G | < 2.5 s | Time to Interactive 0.77 s on an idle machine and 1.71 s on a busier one (F-08 medians of 5; `main` before F-08 4.63 s and 4.69 s under the same conditions; 3.14 s for F-08 on a heavily loaded machine; 2.90 s at F-05; 5.34 s at M4-06). Production before F-08: 2.46 s. The map view's median is 1.4 s (diagnostic only). | PASS |
| 3D view fps on a desktop with integrated graphics, 10 s orbit | ≥ 55 fps | 58.2 / 58.4 / 58.8 fps (drag), 60.0 fps (auto-rotate), Iris Xe at 60 Hz | PASS |
| Every interactive control keyboard-reachable with a visible focus indicator | focus ring 2 px (AESTHETICS §8) | `tests/e2e/a11y.spec.ts`: Tab order search → view toggle → domain list → inspector; every focused control has an outline ≥ 2 px (the toggle's ring is measured on its chip) | PASS |
| Domain list and inspector work with a screen reader (roles and labels) | correct roles and labels | `a11y.spec.ts` checks the landmarks banner, main "Battleworld view", navigation "Domains", and the complementary inspector named by its title; Lighthouse Accessibility 100. No manual screen-reader pass was done. | PASS (automated); manual screen-reader check not done |
| Toggling 2D ↔ 3D keeps the selection and updates the URL | automated test | `smoke.spec.ts` ("the view toggle switches globe and map, keeping the selection and the URL in sync"), green in CI | PASS |
| Every merge to `main` deploys to Vercel production; every PR gets a preview | Vercel integration | connected 2026-12-21; production URL serves `main` | not re-verified by F-05 |

Note on tab order: `main` comes before the header in the DOM, so the globe's focusable tiny-domain markers come before the search box in the Tab sequence. Each marker shows the focus ring. `a11y.spec.ts` allows them and then asserts the header → list → inspector order.

## Repeating the measurements

Lighthouse (builds, starts the preview on 4197, runs 3 times, writes reports to `.lighthouseci/`, which is git-ignored):

```sh
npx lhci autorun
```

Lighthouse CI finds an installed Google Chrome by itself. On a machine without Chrome, point it at Playwright's Chromium:

```sh
# Windows (Git Bash); adjust the revision folder
CHROME_PATH="$LOCALAPPDATA/ms-playwright/chromium-1259/chrome-win/chrome.exe" npx lhci autorun
```

When headless Chrome has no GPU (for example on a CI runner), add `--collect.settings.chromeFlags="--use-angle=swiftshader --enable-unsafe-swiftshader"`. Expect much worse Total Blocking Time; those numbers are not comparable with the table above.

Hosted run (after H1), against the PR's Vercel preview URL. The config still builds and starts the local preview; that is harmless, and only the given URL is audited:

```sh
npx lhci autorun --collect.url=<preview-url>
```

Accessibility e2e only:

```sh
npx playwright test tests/e2e/a11y.spec.ts
```

Frame rate: open `/` in desktop Chrome, open DevTools > Performance monitor (or the FPS meter in Rendering), and drag the globe continuously for 10 s.
