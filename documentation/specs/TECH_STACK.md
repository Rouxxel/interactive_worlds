# Tech Stack & Verification Commands

> Status: **APPROVED (2026-12-20).** Versions were read from the npm registry on 2026-12-20. Each one is the newest stable release published at least 7 days earlier.
> **Dependency spike passed (2026-12-20):** a throwaway project installed every package below in one go and passed `tsc` (`skipLibCheck: false`), ESLint, Vitest (jsdom), `vite build` and the Node-run trace tool. Spike findings are folded into the entries below.

## 1. Stack & Key Dependencies
- **Language / Runtime:** TypeScript `6.0.3` (strict), Node.js `24` LTS in CI and on Vercel (`.nvmrc` = `24`; `engines.node` = `>=22.12`). Local machine runs Node `26.15.0`, which is also supported by every tool below.
  - TypeScript stays on 6.0.x because `typescript-eslint@8.76.0` supports only `typescript >=4.8.4 <6.1.0`. Do not upgrade to TS 7 until typescript-eslint supports it.
- **Package manager:** npm (lockfile `package-lock.json`, installs via `npm ci`).
- **Build / dev server:** Vite `8.4.2` + `@vitejs/plugin-react` `6.3.1`.
- **UI:** React `19.3.1` + React DOM `19.3.1` (`@react-three/fiber` requires `react >=19 <19.4`).
- **3D:** three `0.187.0` + `@react-three/fiber` `9.8.2`. Orbit controls come from `three/addons/controls/OrbitControls.js`, wrapped in a small hook.
  - **No `@react-three/drei`.** The spike showed its `three-stdlib` typings fail `tsc` against `@types/three@0.187.0` with `skipLibCheck: false`, and we only needed `OrbitControls` from it.
- **Geo:** `d3-geo` `3.1.2` (projections, `geoContains`, `geoArea`, `geoPath`, `geoInterpolate`). `d3-zoom` `3.0.1` + `d3-selection` `3.0.1` handle 2D pan/zoom.
- **Styling:** Tailwind CSS `4.3.5` via `@tailwindcss/vite` `4.3.5`.
- **Fonts (self-hosted, latin subset, only the weights in `AESTHETICS.md`):** `@fontsource/rajdhani` `5.3.1` and `@fontsource/jetbrains-mono` `5.3.1`. Import the `latin-<weight>.css` files only; the plain `<weight>.css` import also ships the Devanagari subset (+ 80 KB).
- **Data validation:** zod `4.6.7`, imported as **`zod/mini`** (the spike measured ≈ 18 KB gzip saved over the classic API). Used for runtime validation of `domains.json` and `map.geojson` at load and in tests.
- **Testing:**
  - Vitest `5.1.2` for unit, data-integrity and component tests, with `jsdom` `31.3.0` as the environment for components.
  - `@playwright/test` `1.66.0` for end-to-end tests (Chromium only; WebGL via SwiftShader in headless CI).
- **Lint:** ESLint `10.17.0` (flat config) + `typescript-eslint` `8.76.0` + `eslint-plugin-react-hooks` `7.1.1` + `globals` `17.15.0`.
- **Types:** `@types/three` `0.187.0`, `@types/react` `19.3.3`, `@types/react-dom` `19.3.0`, `@types/d3-geo` `3.1.1`, `@types/d3-zoom` `3.0.9`, `@types/node` `24`, `@types/d3-contour` `3.0.6`. `d3-geo-projection` has no published types; `tools/trace/d3-geo-projection.d.ts` declares only the functions the tool uses.
- **TypeScript config:** `strict: true`, `skipLibCheck: false` (the spike passes without it).
- **Authoring tools (dev-only, never shipped):** `jpeg-js` `0.4.4`, `d3-contour` `4.0.3` and `d3-geo-projection` `4.0.1`. Used by `tools/trace/`, which turns a world's local, uncommitted reference image into draft GeoJSON (JPEG through `jpeg-js`; PNG through a small built-in decoder on `node:zlib`).
- **Performance audit:** `@lhci/cli` `0.17.0` (Lighthouse CI, run on demand against a preview or production URL).
- **Database / Infra:** None. Static assets only. Hosting on **Vercel** through its GitHub integration on `Rouxxel/interactive_worlds`: PRs get preview deployments and `main` deploys to production. Agents hold no Vercel credentials. CI is GitHub Actions.

## 2. Canonical CLI Commands
All commands run from the repo root. On this Windows machine under Git Bash, call `npm.cmd`/`npx.cmd` when `npm` fails to resolve (see `.factory/LEARNINGS.md`).

- **Install:** `npm ci`
- **Dev server:** `npm run dev` (Vite default port `5173` is reserved for the user; workers use `npm run dev -- --port 5197 --strictPort`)
- **Build / Typecheck:** `npm run build` (= `tsc -b && vite build && node scripts/check-bundle-size.ts`). The budget is checked per chunk, gzip: shell ≤ 110 KB, `globe` ≤ 280 KB, `map` ≤ 40 KB. Spike baseline with no app code: shell 82 KB, globe 246 KB, map 18 KB. Typecheck only: `npm run typecheck` (= `tsc -b --noEmit`).
- **Lint / Format:** `npm run lint` (= `eslint . --max-warnings=0`)
- **Test (Single File/Slice):** `npx vitest run <path/to/file.test.ts>`
- **Test (Full Suite):** `npm test` (= `vitest run`, including the data-integrity tests in `src/data/*.test.ts`)
- **E2E:** `npm run test:e2e` (= `playwright test`; starts `vite preview --port 4197 --strictPort` itself). First run on a machine: `npx playwright install chromium`.
- **Data trace (authoring, local only):** `npm run trace -- [--world <slug>] calibrate` and `npm run trace -- [--world <slug>] extract <id|--all> [--out <path>]` (`--world` defaults to `battleworld`). Requires `documentation/references/<slug>.(jpeg|jpg|png)` on disk; per-world inputs live in `tools/trace/worlds/<slug>/`.
- **Lighthouse (on demand):** `npx lhci autorun --collect.url=<deployed-url>`
- **CI (GitHub Actions, every PR and push to `main`):** three jobs, detailed in §3. The single required status is still `ci`.

## 3. CI Layout
CI runs on every PR and push to `main`. The branch rules and the factory hub watch one status, `ci`, which is an aggregate job rather than a test runner.

- **`checks`** is the fast gate for everything except e2e: `npm ci` → `npm run lint` → `npm run typecheck` → `npm test` → `npm run build` (including the bundle-size budgets). It uploads `dist/` as a short-lived artifact so the application is built exactly once per run.
- **`e2e`** is a matrix of 4 shards with `fail-fast: false`. Each shard installs dependencies, downloads the same `dist/` artifact, sets `E2E_PREBUILT=1`, caches Chromium under a key containing the exact `@playwright/test` version, and runs `npx playwright test --shard=<N>/4`. A failed shard uploads its own HTML report artifact.
- **`ci`** `needs: [checks, e2e]` and runs with `if: always()`. It succeeds only when both upstream jobs succeed, so one failing shard turns the required status red even while the other shards continue to completion.

Local e2e runs are unchanged: `E2E_PREBUILT` is unset, so `npm run test:e2e` still builds before starting `vite preview`. Every e2e test still runs on every PR; sharding changes only which runner executes each test, never whether it runs.
