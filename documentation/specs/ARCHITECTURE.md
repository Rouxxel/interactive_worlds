# System Architecture

> Status: **APPROVED (2026-12-20).**

A static single-page app. One world data pack per world (today only `public/data/battleworld/`) is the single source of geometry and lore; the app is world-generic (§5 "Worlds"): a new world is data, one registry entry and an optional theme. **Both views draw from the same data**: the 3D globe paints fills to a generated equirectangular texture, and the 2D map renders SVG paths through a d3 projection. Picking in both views goes through one shared pure function on `(lon, lat)`, so the two views can never disagree about which domain sits under the cursor. No precomputed ID texture or PNG asset exists.

## 1. Directory & File Map
```text
/
├── index.html
├── package.json / package-lock.json / .nvmrc
├── vite.config.ts                 # React + Tailwind plugins (view chunks come from React.lazy imports)
├── tsconfig.json / tsconfig.app.json / tsconfig.node.json
├── tsconfig.e2e.json              # playwright.config.ts + tests/e2e (DOM libs)
├── eslint.config.js
├── vitest.config.ts               # jsdom env for *.test.tsx, node env for *.test.ts
├── playwright.config.ts           # webServer: vite preview --port 4197
├── .github/workflows/ci.yml
├── README.md
├── LICENSE.md                     # PolyForm Noncommercial 1.0.0 + Required Notice lines (do not edit the license text)
├── .gitignore
├── public/
│   └── data/battleworld/          # one folder per world: public/data/<slug>/ (§5)
│       ├── world.json             # world manifest (§5 contract)
│       ├── map.geojson            # domain geometry (RFC 7946, lon/lat)
│       └── domains.json           # domain metadata + lore
├── scripts/
│   └── check-bundle-size.ts       # fails build if a chunk exceeds its gzip budget (TECH_STACK)
├── tools/trace/                   # dev-only authoring pipeline (never imported by src/)
│   ├── worlds/battleworld/        # one folder per world: worlds/<slug>/
│   │   ├── calibration.json       # pixel <-> lon/lat correction mesh (the reference grid defines lon/lat; see tools/trace/README.md)
│   │   └── seeds.json             # one seed pixel (x,y) + fill tolerance per domain id
│   ├── trace.ts                   # JPEG -> per-domain masks -> contours -> draft GeoJSON; --world <slug> (default battleworld)
│   ├── trace.test.ts              # unit tests on synthetic in-memory images
│   ├── d3-geo-projection.d.ts     # minimal local typings (package ships none)
│   ├── image-data.d.ts            # minimal DOM ImageData typing for @types/d3-array (tsconfig.node has no DOM lib)
│   └── README.md                  # authoring workflow + hand-correction in geojson.io
├── src/
│   ├── main.tsx
│   ├── App.tsx                    # layout shell: Header, active view, Inspector, DomainList; exports PlanetDataContext + usePlanetData()
│   ├── App.test.tsx
│   ├── index.css                  # Tailwind entry: token names (@theme) with neutral defaults, shared values, theme imports
│   ├── themes/                    # one token file per theme, scoped by [data-world="<slug>"] on <html>
│   │   └── battleworld.css        # the Battleworld "war-room" theme, incl. the F-11 domain palette
│   ├── worlds/
│   │   ├── registry.ts            # WORLDS + WORLD_NAMES + DEFAULT_WORLD; the only src/ file a new world touches
│   │   ├── WorldContext.ts        # WorldManifestContext + useWorldManifest() (header title, boot line, switcher name)
│   │   └── registry.test.ts       # fixture world loads + passes integrity via a test-only registry override
│   ├── data/
│   │   ├── schema.ts              # zod schemas + inferred types (contract below), incl. WorldManifestSchema
│   │   ├── loadPlanet.ts          # loadWorld(slug): fetch + validate + normalize (rewind) -> WorldData
│   │   ├── loadPlanet.test.ts
│   │   ├── worldIntegrity.ts      # test-only integrity checks; reads theme palettes from src/themes/<theme>.css
│   │   └── integrity.test.ts      # cross-file checks on every registered world pack
│   ├── geo/                       # pure, framework-free, fully unit-tested
│   │   ├── coords.ts              # lonLatToVec3 / vec3ToLonLat / uvToLonLat
│   │   ├── winding.ts             # rewind RFC 7946 rings to d3 spherical winding
│   │   ├── pick.ts                # pickDomain(lonLat, data, toleranceDeg) -> id | null
│   │   ├── fillTexture.ts         # paint equirectangular canvas (fills + unclaimed)
│   │   ├── borders.ts             # densified border polylines (great-circle interpolated)
│   │   └── *.test.ts
│   ├── state/
│   │   ├── store.ts               # selection/hover/view store (useSyncExternalStore)
│   │   ├── urlSync.ts             # ?domain= & ?view= <-> store (replaceState); resolveWorld() reads ?world=
│   │   └── *.test.ts
│   ├── views/
│   │   ├── globe/                 # lazy chunk "globe" (three / r3f)
│   │   │   ├── GlobeView.tsx      # Canvas, auto-rotate, reduced-motion
│   │   │   ├── useOrbitControls.ts # wraps three/addons OrbitControls (no drei)
│   │   │   ├── useOrbitControls.test.ts
│   │   │   ├── PlanetMesh.tsx     # sphere + fill texture + highlight overlay + raycast pick
│   │   │   ├── BorderLines.tsx    # LineSegments at R + 0.002
│   │   │   ├── ShieldWall.tsx
│   │   │   ├── Markers3D.tsx      # tiny-domain label markers: DOM overlay + in-canvas projector (no drei)
│   │   │   ├── Markers3D.test.tsx
│   │   │   ├── cameraFocus.ts     # eased camera move to a lon/lat (<= 800 ms)
│   │   │   └── cameraFocus.test.ts
│   │   └── map/                   # lazy chunk "map" (svg + d3-zoom)
│   │       ├── MapView.tsx        # SVG, geoNaturalEarth1, d3-zoom 1x-8x, pan-to-domain
│   │       ├── MapView.test.tsx
│   │       ├── mapTransform.ts    # projection factory, cubic-bezier easing, d3-zoom binding
│   │       ├── DomainPaths.tsx
│   │       └── Markers2D.tsx
│   └── ui/
│       ├── Header.tsx             # title from the manifest, WorldSwitcher, SearchBox trigger, ViewToggle
│       ├── WorldSwitcher.tsx      # hidden while WORLDS.length < 2; names from WORLD_NAMES (+ WorldSwitcher.test.tsx)
│       ├── ViewToggle.tsx
│       ├── SearchBox.tsx          # combobox (ARIA 1.2 pattern)
│       ├── search.ts              # normalize + substring match (pure)
│       ├── DomainList.tsx
│       ├── Inspector.tsx          # drawer >= 768px, bottom sheet < 768px
│       ├── Tooltip.tsx
│       ├── LoadingState.tsx / ErrorState.tsx
│       ├── Header.test.tsx / ViewToggle.test.tsx / Inspector.test.tsx
│       ├── LoadingState.test.tsx / ErrorState.test.tsx
│       └── *.test.tsx             # further component tests
├── tests/e2e/
│   ├── smoke.spec.ts              # load, both views render, toggle keeps selection
│   └── domains.spec.ts            # every id reachable via list + deep link, for every registered world
├── tests/fixtures/worlds/sample/  # synthetic test-only world: world.json, domains.json, map.geojson
└── documentation/
    ├── specs/                     # PRD, ARCHITECTURE, TECH_STACK, AESTHETICS (shared rules)
    │   └── worlds/<slug>/AESTHETICS.md  # per-world theme spec (battleworld exists)
    ├── guides/adding-a-world.md   # step-by-step checklist for adding a world
    └── references/<slug>.<ext>    # local-only reference images, git-ignored, never shipped
```
Unit tests sit next to the files they test (`*.test.ts(x)`). E2E tests live in `tests/e2e/`. `documentation/references/` holds local-only reference material: it is excluded from git, and only `tools/trace/` may read it.

## 2. Module Boundaries & Responsibilities
- **Data (`src/data/`):** The only code that fetches. `loadWorld(slug): Promise<WorldData>` fetches and validates `world.json`, `domains.json` and `map.geojson` with zod, rewinds geometry, indexes domains by id, and rejects with a typed `PlanetLoadError` on failure (§5.3). It depends on `geo/winding` and the `src/worlds/registry.ts` slugs only.
- **Geo core (`src/geo/`):** Pure functions with no React, three or DOM, except `fillTexture.ts`, which needs a `CanvasRenderingContext2D`-compatible target that is passed in. This is the shared logic of both views:
  - `pickDomain` uses `geoContains` for polygons and `geoDistance` to the line for The Shield (tolerance in degrees, supplied by the caller from its CSS-px tolerance at the current zoom);
  - unclaimed land returns `null`.
- **State (`src/state/`):** One store holding `{ view: "globe" | "map", selectedId: string | null, hoveredId: string | null }`, plus `select(id)`, `hover(id)` and `setView(v)`. `urlSync` is the only code touching `window.location` or `history`. Views and UI read and write the store and never talk to each other directly.
- **Globe view (`src/views/globe/`):** Rendering and input for 3D. A raycast hit on the sphere gives a UV, then `uvToLonLat`, then `pickDomain`. Highlight is an overlay texture or shader uniform for the hovered or selected id; the base texture is never repainted on hover. `Markers3D` renders its labels as a DOM overlay above the canvas (`MarkerLayer`); an in-canvas `MarkerProjector` projects each anchor and writes the overlay element transforms every frame (`useFrame`), with no drei. Lazy-loaded; imports `three`, `three/addons`, `@react-three/fiber` and `geo/*`.
- **Map view (`src/views/map/`):** Rendering and input for 2D. Each domain is an SVG `<path>` with `data-domain-id`, so hover and click come straight from the element and `pickDomain` serves tests and the Shield tolerance only. `projection.invert` exists for parity tests. `mapTransform.ts` holds the view-transform helpers: the projection factory (`createMapProjection`), cubic-bezier easing (`cubicBezier`, `easeOutExpoLike`), focus/interpolation transforms and the d3-zoom binding (`bindZoom`, 1×–8×). Lazy-loaded; must not import `three`.
- **UI (`src/ui/`):** DOM chrome. It may import `state/`, `data/` types and `ui/search.ts`, never `views/*`. `Inspector` and `DomainList` render from `PlanetData` plus the store only.
- **App (`src/App.tsx`):** Loads the world (resolves it from `?world=` and the registry, calls `loadWorld`, provides the manifest through `WorldManifestContext`, and sets `data-world` on `<html>` from the manifest slug), owns loading and error states, lazy-mounts the active view with `React.lazy`, and wires `urlSync` at startup. It provides the loaded data through `PlanetDataContext`; components read it with `usePlanetData()` (both exported from `src/App.tsx`).
- **Authoring tools (`tools/trace/`):** Dev-only Node scripts, which run through Node's built-in TypeScript type stripping. They output draft GeoJSON to stdout or to a file. A human hand-corrects the draft in geojson.io and then commits `public/data/<slug>/map.geojson` (`--world <slug>` picks the world, §5.7). `src/` never imports `tools/`.
- **Dependency direction:** `ui`, `views` → `state`, `data`, `geo` (with `data` → `geo`). `geo` and `state` import nothing app-internal except types from `data/schema.ts`.

## 3. Data Models & API Contracts
```ts
// src/data/schema.ts — zod schemas are authoritative; these are the inferred types.
export type DomainKind = "region" | "wall";          // "wall" = The Shield (LineString)
export type LoreStatus = "unverified" | "verified";

export interface Domain {
  id: string;                    // kebab-case slug, matches /^[a-z0-9]+(-[a-z0-9]+)*$/
  legendNumber: number;          // 1..legendSize (Battleworld: 1..41), number on the reference legend
  name: string;                  // display name, e.g. "Doomstadt"
  kind: DomainKind;
  ruler?: string;
  sourceUniverse?: string;       // e.g. "Earth-616"
  summary: string;               // original prose, 40–120 words
  tags: string[];                // e.g. ["Capital"]
  color: string;                 // /^#[0-9a-f]{6}$/ — fill (region) or stroke (wall); wall domains use the
                                 // accent #e10600 and are excluded from the tone-adjacency check
  center: { lat: number; lon: number }; // label/focus point; inside geometry
  notableLocations?: string[];
  tiny?: boolean;                // true -> label marker with >= 44px hit target
  loreStatus: LoreStatus;
}

export interface DomainsFile { planet: string; version: 1; domains: Domain[] }
// planet: any kebab-case slug, must equal the pack's folder name (checked by loadWorld);
// legendNumber: 1..manifest.legendSize (Battleworld: 1..41).

// map.geojson — RFC 7946 FeatureCollection, coordinates [lon, lat] in degrees.
// Feature.id === Domain.id for claimed land; feature.properties.kind:
//   "region"    -> Polygon | MultiPolygon (MultiPolygon for antimeridian/edge-split domains:
//                  domain-of-apocalypse, the-deadlands, limbo)
//   "wall"      -> LineString | MultiLineString (the-shield)
//   "unclaimed" -> Polygon | MultiPolygon, id "unclaimed-<n>", no domains.json entry

export interface PlanetData {
  domains: Domain[];
  byId: ReadonlyMap<string, Domain>;
  features: GeoJSON.FeatureCollection;   // rewound to d3 spherical winding
}
export interface WorldData extends PlanetData { manifest: WorldManifest } // returned by loadWorld (§5.3)

// src/geo/pick.ts
export function pickDomain(p: { lon: number; lat: number }, data: PlanetData,
                           wallToleranceDeg: number): string | null;

// URL contract: ?domain=<Domain.id>&view=map  (view omitted = globe)
//               + &world=<slug>  (world omitted = DEFAULT_WORLD; unknown slug dropped). See §5.4.
```
**Geometry invariants (enforced by `src/data/integrity.test.ts` for every registered world; checks in `src/data/worldIntegrity.ts`):**
- Claimed feature ids and `domains.json` ids are the same set, with no duplicates.
- After rewinding, every polygon's `geoArea` is < 2π.
- Every `center` is inside its own geometry, or within 1° of The Shield's line.
- `legendNumber` values are exactly 1..`legendSize` of the world's manifest (Battleworld: 1..41).
- No two claimed polygons overlap by more than 0.01 % of the smaller one's area, sampled on a 0.5° grid.

## 4. Shared / High-Contention Files
Edit these serially. Never let two in-flight issues touch them at once:
- `package.json` / `package-lock.json`: dependency changes.
- `src/data/schema.ts`: the data contract; every view and test depends on it.
- `public/data/battleworld/map.geojson` and `domains.json` (and every `public/data/<slug>/` pack): data issues must split by **domain id ranges** and land one at a time per file.
- `src/worlds/registry.ts`: one entry per world; new worlds register one at a time.
- `src/state/store.ts`: the store shape.
- `src/App.tsx`: the layout shell.
- `src/index.css`: global tokens.
- `vite.config.ts`, `eslint.config.js`, `tsconfig*.json`, `vitest.config.ts`, `playwright.config.ts`, `.github/workflows/ci.yml`: toolchain config.
- `tools/trace/worlds/<slug>/seeds.json` and `calibration.json`: one pair per world; edits to one world's pair must land one at a time.

## 5. Worlds
> Multi-world readiness (PRD "Delta: Multi-world readiness"). Specified by F-13 and built in F-14…F-20. Adding a world is **data + one registry entry (slug and name) + an optional theme**, with no change to views, UI components or tests.

### 5.1 World pack: `public/data/<slug>/`
| File | Contents |
| --- | --- |
| `world.json` | The manifest (contract below) |
| `domains.json` | `DomainsFile` (§3); `planet` equals `<slug>`; `legendNumber` is exactly 1..`legendSize` |
| `map.geojson` | RFC 7946 FeatureCollection under the same rules and integrity invariants as §3 |

```ts
// public/data/<slug>/world.json — validated by WorldManifestSchema in src/data/schema.ts.
export type ViewKind = "globe" | "map";

export interface WorldManifest {
  slug: string;          // kebab-case /^[a-z0-9]+(-[a-z0-9]+)*$/; equals the folder name and its registry entry
  name: string;          // display name, e.g. "Battleworld" (world switcher, error wording)
  title: string;         // header title, e.g. "INTERACTIVE WORLDS // BATTLEWORLD"
  bootLine: string;      // loading text, e.g. "ACQUIRING BATTLEWORLD…"
  universe: string;      // e.g. "Marvel — Secret Wars (2015)"
  legendSize: number;    // integer ≥ 1; equals the number of domains; legendNumber values are exactly 1..legendSize
  defaultView: ViewKind; // the view a visitor lands on (Battleworld: "globe")
  theme: string;         // theme id -> src/themes/<theme>.css (Battleworld: "battleworld")
  credits: string;       // reference and IP notice
  projection?: Record<string, unknown>; // optional 2D map projection hints;
                                        // absent = the geoNaturalEarth1 defaults
}
```

### 5.2 Registry: `src/worlds/registry.ts`
```ts
export const WORLDS = ["battleworld"] as const;   // a new world adds exactly one entry here
export type WorldSlug = (typeof WORLDS)[number];
export const WORLD_NAMES: Readonly<Record<WorldSlug, string>> = { battleworld: "Battleworld" }; // = world.json name
export const DEFAULT_WORLD: WorldSlug = "battleworld";
```
- The only `src/` file a new world changes. Tests may inject extra worlds (the fixture world) only through a test-only registry override; production lists real worlds only.
- A world exists only if it is listed here: there is no runtime discovery.

### 5.3 Loader: `loadWorld(slug)`
- `loadWorld(slug: WorldSlug): Promise<WorldData>` (`{ manifest, domains, byId, features }`) in `src/data/loadPlanet.ts` fetches and validates `world.json`, `domains.json` and `map.geojson` from `public/data/<slug>/`, rewinds geometry and indexes domains.
- Rejects with the typed `PlanetLoadError` when: the slug is not registered; `manifest.slug` or `domains.json.planet` differs from the folder slug; a `legendNumber` exceeds `legendSize`; or `legendSize` differs from the number of domains.

### 5.4 URL rule: `?world=`
- `?world=<slug>` selects a registered world; `DEFAULT_WORLD` is omitted from the URL (like `view=globe`).
- An unknown slug falls back to `DEFAULT_WORLD` and the parameter is dropped with `history.replaceState`.
- Combines with `view` and `domain`. Switching worlds (`src/ui/WorldSwitcher.tsx`) sets `?world=`, clears `domain` and loads the new world's data.
- `urlSync` stays the only code touching `window.location`/`history`. No component contains a world name: the header title, boot line and error wording come from the manifest, which components read from context; before load the boot line is the generic `ACQUIRING WORLD…`.

### 5.5 Themes: `src/themes/<theme>.css`
- `src/index.css` keeps the Tailwind `@theme` token **names** (AESTHETICS §2) with neutral defaults and imports every theme file.
- Each theme file overrides the token values under `[data-world="<slug>"]` (one selector per world that uses the theme). `data-world` carries the loaded world's slug and sits on `<html>` (decided in F-16): that is where canvas/WebGL code reads tokens (`getComputedStyle(document.documentElement)`), and it also reaches portals, overlays and the body background. `index.html` ships `data-world` set to the default world, so the boot screen is themed before any script runs; `App` sets the loaded manifest's slug before it renders the views, and resets to the default world while loading or after a failed load. Theme files are unlayered, so they win over Tailwind's `@layer theme` defaults. `src/themes/themes.test.tsx` checks the wiring for every registered world and that the Battleworld tokens resolve to its spec values.
- Battleworld's tokens, including the F-11 domain palette, live in `src/themes/battleworld.css`. `src/data/worldIntegrity.ts` reads each theme's `--color-domain-N` palette and `--color-accent` from its file to check domain colours; a theme without domain tokens gets only the generic checks.
- Each world has a theme spec at `documentation/specs/worlds/<slug>/AESTHETICS.md`; the shared rules stay in `documentation/specs/AESTHETICS.md`.

### 5.6 Tests over every world
- `src/data/integrity.test.ts` iterates every registered world, reading legend size and tiny ids from that world's data (no hard-coded slugs or counts); `tests/e2e/domains.spec.ts` iterates every registered world.
- The fixture world `tests/fixtures/worlds/sample/` (`world.json`, `domains.json`, `map.geojson`; 3–4 synthetic domains with original names) is injected through the test-only registry override in `src/worlds/registry.test.ts`. It proves a second world loads through `loadWorld`, renders in both views and passes integrity, with no code changes. It is never registered in production.

### 5.7 Authoring tools per world
- `npm run trace -- --world <slug> <calibrate|extract …>`; `--world` defaults to `battleworld`.
- Inputs per world: `tools/trace/worlds/<slug>/calibration.json` and `seeds.json`.
- Reference image: `documentation/references/<slug>.<ext>` (`jpeg`, `jpg` or `png`), local-only and git-ignored as now. `extract` writes drafts outside `public/`. A missing reference, seeds file or calibration exits `2` naming the expected file. The layout and the "tracing a new world" steps are in `tools/trace/README.md`.

### 5.8 What a new world adds, and what it must never change
| A new world adds or changes | A new world must never change |
| --- | --- |
| `public/data/<slug>/world.json`, `domains.json`, `map.geojson` (add) | `src/views/**` (globe and map views) |
| One entry in `src/worlds/registry.ts`: slug in `WORLDS`, name in `WORLD_NAMES` (change) | `src/ui/**` (header, switcher, inspector, list, loading/error states) |
| `src/themes/<theme>.css` (add, optional: may reuse an existing theme id by adding its `[data-world="<slug>"]` selector); a new theme also adds its `@import` line to `src/index.css` (change) | `src/state/**`, `src/geo/**`, `src/App.tsx` |
| `documentation/specs/worlds/<slug>/AESTHETICS.md` (add, with a new theme) | `src/data/schema.ts`, `src/data/loadPlanet.ts` (the loader) |
| `tools/trace/worlds/<slug>/calibration.json`, `seeds.json` (add) | Tests: `src/**/*.test.ts(x)`, `tests/e2e/**`, `tests/fixtures/**` (they iterate every registered world) |
| `documentation/references/<slug>.<ext>` (local only, never committed) | `tools/trace/trace.ts`, other worlds' packs and themes, the shared `documentation/specs/AESTHETICS.md` |

If adding a world seems to need a change in the right-hand column, that is a bug in the generic layer: raise it through Triage Mode instead of patching it inside the world's PR. A new theme needs no test or integrity-check change: the palette checks read the tokens from the theme file (§5.5). The step-by-step checklist is [`documentation/guides/adding-a-world.md`](../guides/adding-a-world.md).
