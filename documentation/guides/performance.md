# Performance and accessibility measurements

This guide records the measured values for every numeric criterion in PRD §4. It also gives the commands to repeat each measurement.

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

## Production bundle (gzip, enforced by `npm run build`)

From `scripts/check-bundle-size.ts` at the measured commit:

| Chunk | Kind | Gzip | Budget | Result |
| --- | --- | --- | --- | --- |
| `index-*.js` | shell | 94.4 KB | 110 KB | PASS |
| `Tooltip-*.js` | shell (shared) | 0.7 KB | 110 KB | PASS |
| `GlobeView-*.js` | globe | 256.3 KB | 280 KB | PASS |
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
| Globe view chunk (gzip) | ≤ 280 KB | 256.3 KB | PASS |
| Map view chunk (gzip) | ≤ 40 KB | 20.9 KB | PASS |
| Only the active view's chunk loads initially | globe only on `/` | Lighthouse network log and `smoke.spec.ts`: the map chunk is not requested | PASS |
| Lighthouse Performance (mobile), local production preview | ≥ 85 | 80 (median; runs 76 / 82 / 80) | **FAIL** |
| Lighthouse Accessibility (mobile), local production preview | ≥ 95 | 100 (all runs) | PASS |
| Lighthouse Performance and Accessibility on the production URL | ≥ 85 / ≥ 95 | not measured | PENDING: Vercel not connected (H1) |
| First interactive frame on simulated mobile 4G | < 2.5 s | Time to Interactive 5.34 s (median, globe view). The map view's median is 1.4 s (diagnostic only). | **FAIL** |
| 3D view fps on a desktop with integrated graphics, 10 s orbit | ≥ 55 fps | 58.2 / 58.4 / 58.8 fps (drag), 60.0 fps (auto-rotate), Iris Xe at 60 Hz | PASS |
| Every interactive control keyboard-reachable with a visible focus indicator | focus ring 2 px (AESTHETICS §8) | `tests/e2e/a11y.spec.ts`: Tab order search → view toggle → domain list → inspector; every focused control has an outline ≥ 2 px (the toggle's ring is measured on its chip) | PASS |
| Domain list and inspector work with a screen reader (roles and labels) | correct roles and labels | `a11y.spec.ts` checks the landmarks banner, main "Battleworld view", navigation "Domains", and the complementary inspector named by its title; Lighthouse Accessibility 100. No manual screen-reader pass was done. | PASS (automated); manual screen-reader check not done |
| Toggling 2D ↔ 3D keeps the selection and updates the URL | automated test | `smoke.spec.ts` ("the view toggle switches globe and map, keeping the selection and the URL in sync"), green in CI | PASS |
| Every merge to `main` deploys to Vercel production; every PR gets a preview | Vercel integration | not connected | PENDING: Vercel not connected (H1) |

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
