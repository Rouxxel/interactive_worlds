# Tech Stack & Verification Commands

> Status: **DRAFT — awaiting user approval.** Versions were read from the npm registry on 2026-12-20. Each one is the newest stable release published at least 7 days earlier, and peer ranges were cross-checked. The dependency spike in `decompose-backlog.md` must still confirm that they install and build together.

## 1. Stack & Key Dependencies
- **Language / Runtime:** TypeScript `6.0.3` (strict), Node.js `24` LTS in CI and on Vercel (`.nvmrc` = `24`; `engines.node` = `>=22.12`). Local machine runs Node `26.15.0`, which is also supported by every tool below.
  - TypeScript stays on 6.0.x because `typescript-eslint@8.76.0` supports only `typescript >=4.8.4 <6.1.0`. Do not upgrade to TS 7 until typescript-eslint supports it.
- **Package manager:** npm (lockfile `package-lock.json`, installs via `npm ci`).
- **Build / dev server:** Vite `8.4.2` + `@vitejs/plugin-react` `6.3.1`.
- **UI:** React `19.3.1` + React DOM `19.3.1` (`@react-three/fiber` requires `react >=19 <19.4`).
- **3D:** three `0.187.0`, `@react-three/fiber` `9.8.2`, `@react-three/drei` `10.7.9` (only `OrbitControls` and small helpers; no heavy loaders).
- **Geo:** `d3-geo` `3.1.2` (projections, `geoContains`, `geoArea`, `geoPath`, `geoInterpolate`). `d3-zoom` `3.0.1` + `d3-selection` `3.0.1` handle 2D pan/zoom.
- **Styling:** Tailwind CSS `4.3.5` via `@tailwindcss/vite` `4.3.5`.
- **Fonts (self-hosted, latin subset, only the weights in `AESTHETICS.md`):** `@fontsource/rajdhani` `5.3.1` and `@fontsource/jetbrains-mono` `5.3.1`.
- **Data validation:** zod `4.6.7` (runtime validation of `domains.json` and `map.geojson` at load and in tests).
- **Testing:**
  - Vitest `5.1.2` for unit, data-integrity and component tests (`jsdom` environment for components).
  - `@playwright/test` `1.66.0` for end-to-end tests (Chromium only; WebGL via SwiftShader in headless CI).
- **Lint:** ESLint `10.17.0` (flat config) + `typescript-eslint` `8.76.0` + `eslint-plugin-react-hooks` `7.1.1` + `globals` `17.15.0`.
- **Types:** `@types/three` `0.187.0`, `@types/react` `19.3.3`, `@types/react-dom` `19.3.0`, `@types/d3-geo` `3.1.1`, `@types/d3-zoom` `3.0.9`.
- **Authoring tools (dev-only, never shipped):** `jpeg-js` `0.4.4`, `d3-contour` `4.0.3` and `d3-geo-projection` `4.0.1`. Used by `tools/trace/`, which turns the local, uncommitted reference JPEG into draft GeoJSON.
- **Performance audit:** `@lhci/cli` `0.17.0` (Lighthouse CI, run on demand against a preview or production URL).
- **Database / Infra:** None. Static assets only. Hosting on **Vercel** through its GitHub integration on `Rouxxel/interactive_worlds`: PRs get preview deployments and `main` deploys to production. Agents hold no Vercel credentials. CI is GitHub Actions.

## 2. Canonical CLI Commands
All commands run from the repo root. On this Windows machine under Git Bash, call `npm.cmd`/`npx.cmd` when `npm` fails to resolve (see `.factory/LEARNINGS.md`).

- **Install:** `npm ci`
- **Dev server:** `npm run dev` (Vite default port `5173` is reserved for the user; workers use `npm run dev -- --port 5197 --strictPort`)
- **Build / Typecheck:** `npm run build` (= `tsc -b && vite build && node scripts/check-bundle-size.ts`). Typecheck only: `npm run typecheck` (= `tsc -b --noEmit`).
- **Lint / Format:** `npm run lint` (= `eslint . --max-warnings=0`)
- **Test (Single File/Slice):** `npx vitest run <path/to/file.test.ts>`
- **Test (Full Suite):** `npm test` (= `vitest run`, including the data-integrity tests in `src/data/*.test.ts`)
- **E2E:** `npm run test:e2e` (= `playwright test`; starts `vite preview --port 4197 --strictPort` itself). First run on a machine: `npx playwright install chromium`.
- **Data trace (authoring, local only):** `npm run trace -- <domain-id|--all>`. Requires `documentation/references/battleworld.jpeg` on disk.
- **Lighthouse (on demand):** `npx lhci autorun --collect.url=<deployed-url>`
- **CI (GitHub Actions, every PR and push to `main`):** `npm ci` → `npm run lint` → `npm run typecheck` → `npm test` → `npm run build` → `npx playwright install --with-deps chromium` → `npm run test:e2e`
