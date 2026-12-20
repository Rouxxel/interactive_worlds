# System Architecture

> Status: **APPROVED (2026-12-20).**

A static single-page app. One planet data pack (`public/data/battleworld/`) is the single source of geometry and lore. **Both views draw from the same data**: the 3D globe paints fills to a generated equirectangular texture, and the 2D map renders SVG paths through a d3 projection. Picking in both views goes through one shared pure function on `(lon, lat)`, so the two views can never disagree about which domain sits under the cursor. No precomputed ID texture or PNG asset exists.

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
│   └── data/battleworld/
│       ├── map.geojson            # domain geometry (RFC 7946, lon/lat)
│       └── domains.json           # domain metadata + lore
├── scripts/
│   └── check-bundle-size.ts       # fails build if a chunk exceeds its gzip budget (TECH_STACK)
├── tools/trace/                   # dev-only authoring pipeline (never imported by src/)
│   ├── calibration.json           # pixel <-> lon/lat correction mesh (the reference grid defines lon/lat; see tools/trace/README.md)
│   ├── seeds.json                 # one seed pixel (x,y) + fill tolerance per domain id
│   ├── trace.ts                   # JPEG -> per-domain masks -> contours -> draft GeoJSON
│   ├── trace.test.ts              # unit tests on synthetic in-memory images
│   ├── d3-geo-projection.d.ts     # minimal local typings (package ships none)
│   ├── image-data.d.ts            # minimal DOM ImageData typing for @types/d3-array (tsconfig.node has no DOM lib)
│   └── README.md                  # authoring workflow + hand-correction in geojson.io
├── src/
│   ├── main.tsx
│   ├── App.tsx                    # layout shell: Header, active view, Inspector, DomainList; exports PlanetDataContext + usePlanetData()
│   ├── App.test.tsx
│   ├── index.css                  # Tailwind entry + AESTHETICS tokens as CSS variables
│   ├── data/
│   │   ├── schema.ts              # zod schemas + inferred types (contract below)
│   │   ├── loadPlanet.ts          # fetch + validate + normalize (rewind) -> PlanetData
│   │   ├── loadPlanet.test.ts
│   │   └── integrity.test.ts      # cross-file checks on the real Battleworld pack
│   ├── geo/                       # pure, framework-free, fully unit-tested
│   │   ├── coords.ts              # lonLatToVec3 / vec3ToLonLat / uvToLonLat
│   │   ├── winding.ts             # rewind RFC 7946 rings to d3 spherical winding
│   │   ├── pick.ts                # pickDomain(lonLat, data, toleranceDeg) -> id | null
│   │   ├── fillTexture.ts         # paint equirectangular canvas (fills + unclaimed)
│   │   ├── borders.ts             # densified border polylines (great-circle interpolated)
│   │   └── *.test.ts
│   ├── state/
│   │   ├── store.ts               # selection/hover/view store (useSyncExternalStore)
│   │   ├── urlSync.ts             # ?domain= & ?view= <-> store (replaceState)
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
│       ├── Header.tsx             # title, SearchBox trigger, ViewToggle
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
└── tests/e2e/
    ├── smoke.spec.ts              # load, both views render, toggle keeps selection
    └── domains.spec.ts            # every id reachable via list + deep link
```
Unit tests sit next to the files they test (`*.test.ts(x)`). E2E tests live in `tests/e2e/`. `documentation/references/` holds local-only reference material: it is excluded from git, and only `tools/trace/` may read it.

## 2. Module Boundaries & Responsibilities
- **Data (`src/data/`):** The only code that fetches. `loadPlanet(slug: "battleworld"): Promise<PlanetData>` validates both files with zod, rewinds geometry, indexes domains by id, and rejects with a typed `PlanetLoadError` on failure. It depends on `geo/winding` only.
- **Geo core (`src/geo/`):** Pure functions with no React, three or DOM, except `fillTexture.ts`, which needs a `CanvasRenderingContext2D`-compatible target that is passed in. This is the shared logic of both views:
  - `pickDomain` uses `geoContains` for polygons and `geoDistance` to the line for The Shield (tolerance in degrees, supplied by the caller from its CSS-px tolerance at the current zoom);
  - unclaimed land returns `null`.
- **State (`src/state/`):** One store holding `{ view: "globe" | "map", selectedId: string | null, hoveredId: string | null }`, plus `select(id)`, `hover(id)` and `setView(v)`. `urlSync` is the only code touching `window.location` or `history`. Views and UI read and write the store and never talk to each other directly.
- **Globe view (`src/views/globe/`):** Rendering and input for 3D. A raycast hit on the sphere gives a UV, then `uvToLonLat`, then `pickDomain`. Highlight is an overlay texture or shader uniform for the hovered or selected id; the base texture is never repainted on hover. `Markers3D` renders its labels as a DOM overlay above the canvas (`MarkerLayer`); an in-canvas `MarkerProjector` projects each anchor and writes the overlay element transforms every frame (`useFrame`), with no drei. Lazy-loaded; imports `three`, `three/addons`, `@react-three/fiber` and `geo/*`.
- **Map view (`src/views/map/`):** Rendering and input for 2D. Each domain is an SVG `<path>` with `data-domain-id`, so hover and click come straight from the element and `pickDomain` serves tests and the Shield tolerance only. `projection.invert` exists for parity tests. `mapTransform.ts` holds the view-transform helpers: the projection factory (`createMapProjection`), cubic-bezier easing (`cubicBezier`, `easeOutExpoLike`), focus/interpolation transforms and the d3-zoom binding (`bindZoom`, 1×–8×). Lazy-loaded; must not import `three`.
- **UI (`src/ui/`):** DOM chrome. It may import `state/`, `data/` types and `ui/search.ts`, never `views/*`. `Inspector` and `DomainList` render from `PlanetData` plus the store only.
- **App (`src/App.tsx`):** Loads the planet, owns loading and error states, lazy-mounts the active view with `React.lazy`, and wires `urlSync` at startup. It provides the loaded data through `PlanetDataContext`; components read it with `usePlanetData()` (both exported from `src/App.tsx`).
- **Authoring tools (`tools/trace/`):** Dev-only Node scripts, which run through Node's built-in TypeScript type stripping. They output draft GeoJSON to stdout or to a file. A human hand-corrects the draft in geojson.io and then commits `public/data/battleworld/map.geojson`. `src/` never imports `tools/`.
- **Dependency direction:** `ui`, `views` → `state`, `data`, `geo` (with `data` → `geo`). `geo` and `state` import nothing app-internal except types from `data/schema.ts`.

## 3. Data Models & API Contracts
```ts
// src/data/schema.ts — zod schemas are authoritative; these are the inferred types.
export type DomainKind = "region" | "wall";          // "wall" = The Shield (LineString)
export type LoreStatus = "unverified" | "verified";

export interface Domain {
  id: string;                    // kebab-case slug, matches /^[a-z0-9]+(-[a-z0-9]+)*$/
  legendNumber: number;          // 1..41, number on the reference legend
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

export interface DomainsFile { planet: "battleworld"; version: 1; domains: Domain[] }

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

// src/geo/pick.ts
export function pickDomain(p: { lon: number; lat: number }, data: PlanetData,
                           wallToleranceDeg: number): string | null;

// URL contract: ?domain=<Domain.id>&view=map  (view omitted = globe)
```
**Geometry invariants (enforced by `src/data/integrity.test.ts`):**
- Claimed feature ids and `domains.json` ids are the same set, with no duplicates.
- After rewinding, every polygon's `geoArea` is < 2π.
- Every `center` is inside its own geometry, or within 1° of The Shield's line.
- `legendNumber` values are exactly 1..41.
- No two claimed polygons overlap by more than 0.01 % of the smaller one's area, sampled on a 0.5° grid.

## 4. Shared / High-Contention Files
Edit these serially. Never let two in-flight issues touch them at once:
- `package.json` / `package-lock.json`: dependency changes.
- `src/data/schema.ts`: the data contract; every view and test depends on it.
- `public/data/battleworld/map.geojson` and `domains.json`: data issues must split by **domain id ranges** and land one at a time per file.
- `src/state/store.ts`: the store shape.
- `src/App.tsx`: the layout shell.
- `src/index.css`: global tokens.
- `vite.config.ts`, `eslint.config.js`, `tsconfig*.json`, `vitest.config.ts`, `playwright.config.ts`, `.github/workflows/ci.yml`: toolchain config.
- `tools/trace/seeds.json` and `calibration.json`: shared by every trace run.
