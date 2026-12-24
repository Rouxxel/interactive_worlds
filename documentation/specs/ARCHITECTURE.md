# System Architecture

> Status: **APPROVED (2026-12-20).**

A static single-page app. One world data pack per world (today only `public/data/battleworld/`) is the single source of geometry and lore; the app is world-generic (Â§5 "Worlds"): a new world is data, one registry entry and an optional theme. **Both views draw from the same data**: the 3D globe paints fills to a generated equirectangular texture, and the 2D map renders SVG paths through a d3 projection. Picking in both views goes through one shared pure function on `(lon, lat)`, so the two views can never disagree about which domain sits under the cursor. No precomputed ID texture or PNG asset exists.

## 1. Directory & File Map
```text
/
â”œâ”€â”€ index.html
â”œâ”€â”€ package.json / package-lock.json / .nvmrc
â”œâ”€â”€ vite.config.ts                 # React + Tailwind plugins (view chunks come from React.lazy imports)
â”œâ”€â”€ tsconfig.json / tsconfig.app.json / tsconfig.node.json
â”œâ”€â”€ tsconfig.e2e.json              # playwright.config.ts + tests/e2e (DOM libs)
â”œâ”€â”€ eslint.config.js
â”œâ”€â”€ vitest.config.ts               # jsdom env for *.test.tsx, node env for *.test.ts
â”œâ”€â”€ playwright.config.ts           # webServer: vite preview --port 4197
â”œâ”€â”€ .github/workflows/ci.yml
â”œâ”€â”€ README.md
â”œâ”€â”€ LICENSE.md                     # PolyForm Noncommercial 1.0.0 + Required Notice lines (do not edit the license text)
â”œâ”€â”€ .gitignore
â”œâ”€â”€ public/
â”‚   â””â”€â”€ data/battleworld/          # one folder per world: public/data/<slug>/ (Â§5)
â”‚       â”œâ”€â”€ world.json             # world manifest (Â§5 contract)
â”‚       â”œâ”€â”€ map.geojson            # domain geometry (RFC 7946, lon/lat)
â”‚       â”œâ”€â”€ domains.json           # domain metadata + lore
â”‚       â””â”€â”€ submaps/manhattan/     # sub-map pack: submap.json + planar map.geojson (Â§6)
â”œâ”€â”€ scripts/
â”‚   â””â”€â”€ check-bundle-size.ts       # fails build if a chunk exceeds its gzip budget (TECH_STACK)
â”œâ”€â”€ tools/trace/                   # dev-only authoring pipeline (never imported by src/)
â”‚   â”œâ”€â”€ worlds/battleworld/        # one folder per world: worlds/<slug>/
â”‚   â”‚   â”œâ”€â”€ calibration.json       # pixel <-> lon/lat correction mesh (the reference grid defines lon/lat; see tools/trace/README.md)
â”‚   â”‚   â”œâ”€â”€ seeds.json             # one seed pixel (x,y) + fill tolerance per domain id
â”‚   â”‚   â””â”€â”€ submaps/manhattan.json # --submap crop rectangle, layers + seeds (Â§6.8)
â”‚   â”œâ”€â”€ trace.ts                   # JPEG -> per-domain masks -> contours -> draft GeoJSON; --world <slug> (default battleworld)
â”‚   â”œâ”€â”€ overlay.ts                 # before/after geometry review overlays (--changed-only)
â”‚   â”œâ”€â”€ overlay.test.ts            # overlay crop/colour/argument unit tests
â”‚   â”œâ”€â”€ trace.test.ts              # unit tests on synthetic in-memory images
â”‚   â”œâ”€â”€ d3-geo-projection.d.ts     # minimal local typings (package ships none)
â”‚   â”œâ”€â”€ image-data.d.ts            # minimal DOM ImageData typing for @types/d3-array (tsconfig.node has no DOM lib)
â”‚   â””â”€â”€ README.md                  # authoring workflow + hand-correction in geojson.io
â”œâ”€â”€ src/
â”‚   â”œâ”€â”€ main.tsx
â”‚   â”œâ”€â”€ App.tsx                    # layout shell: Header, active view, Inspector, DomainList; exports PlanetDataContext + usePlanetData()
â”‚   â”œâ”€â”€ App.test.tsx
â”‚   â”œâ”€â”€ index.css                  # Tailwind entry: token names (@theme) with neutral defaults, shared values, theme imports
â”‚   â”œâ”€â”€ themes/                    # one token file per theme, scoped by [data-world="<slug>"] on <html>
â”‚   â”‚   â””â”€â”€ battleworld.css        # the Battleworld "war-room" theme, incl. the F-11 domain palette
â”‚   â”œâ”€â”€ worlds/
â”‚   â”‚   â”œâ”€â”€ registry.ts            # WORLDS + WORLD_NAMES + DEFAULT_WORLD; the only src/ file a new world touches
â”‚   â”‚   â”œâ”€â”€ WorldContext.ts        # WorldManifestContext + useWorldManifest() (header title, boot line, switcher name)
â”‚   â”‚   â””â”€â”€ registry.test.ts       # fixture world loads + passes integrity via a test-only registry override
â”‚   â”œâ”€â”€ data/
â”‚   â”‚   â”œâ”€â”€ schema.ts              # zod schemas + inferred types (contract below), incl. WorldManifestSchema
â”‚   â”‚   â”œâ”€â”€ loadPlanet.ts          # loadWorld(slug): fetch + validate + normalize (rewind) -> WorldData
â”‚   â”‚   â”œâ”€â”€ loadPlanet.test.ts
â”‚   â”‚   â”œâ”€â”€ loadSubmap.ts          # loadSubmap(world, domainId): lazy fetch + validate -> SubmapData (Â§6.4)
â”‚   â”‚   â”œâ”€â”€ loadSubmap.test.ts    
â”‚   â”‚   â”œâ”€â”€ worldIntegrity.ts      # test-only integrity checks; reads theme palettes from src/themes/<theme>.css
â”‚   â”‚   â””â”€â”€ integrity.test.ts      # cross-file checks on every registered world pack
â”‚   â”œâ”€â”€ geo/                       # pure, framework-free, fully unit-tested
â”‚   â”‚   â”œâ”€â”€ coords.ts              # lonLatToVec3 / vec3ToLonLat / uvToLonLat
â”‚   â”‚   â”œâ”€â”€ winding.ts             # rewind RFC 7946 rings to d3 spherical winding
â”‚   â”‚   â”œâ”€â”€ pick.ts                # pickDomain(lonLat, data, toleranceDeg) -> id | null
â”‚   â”‚   â”œâ”€â”€ fillTexture.ts         # paint equirectangular canvas (fills + unclaimed)
â”‚   â”‚   â”œâ”€â”€ borders.ts             # densified border polylines (great-circle interpolated)
â”‚   â”‚   â”œâ”€â”€ labels.ts              # region-name placement: inside-first, water-preferring leader-line, zoom gate, ±180 pairs
â”‚   â”‚   â””â”€â”€ *.test.ts
â”‚   â”œâ”€â”€ state/
â”‚   â”‚   â”œâ”€â”€ store.ts               # selection/hover/view store (useSyncExternalStore)
â”‚   â”‚   â”œâ”€â”€ urlSync.ts             # ?domain= & ?view= <-> store (replaceState); resolveWorld() reads ?world=
â”‚   â”‚   â””â”€â”€ *.test.ts
â”‚   â”œâ”€â”€ views/
â”‚   â”‚   â”œâ”€â”€ globe/                 # lazy chunk "globe" (three / r3f)
â”‚   â”‚   â”‚   â”œâ”€â”€ GlobeView.tsx      # Canvas, auto-rotate, reduced-motion
â”‚   â”‚   â”‚   â”œâ”€â”€ useOrbitControls.ts # wraps three/addons OrbitControls (no drei)
â”‚   â”‚   â”‚   â”œâ”€â”€ useOrbitControls.test.ts
â”‚   â”‚   â”‚   â”œâ”€â”€ PlanetMesh.tsx     # sphere + fill texture + highlight overlay + raycast pick
â”‚   â”‚   â”‚   â”œâ”€â”€ BorderLines.tsx    # LineSegments at R + 0.002
â”‚   â”‚   â”‚   â”œâ”€â”€ ShieldWall.tsx
â”‚   â”‚   â”‚   â”œâ”€â”€ Markers3D.tsx      # tiny-domain label markers: DOM overlay + in-canvas projector (no drei)
â”‚   â”‚   â”‚   â”œâ”€â”€ Markers3D.test.tsx
â”‚   â”‚   â”‚   â”œâ”€â”€ cameraFocus.ts     # eased camera move to a lon/lat (<= 800 ms)
â”‚   â”‚   â”‚   â””â”€â”€ cameraFocus.test.ts
â”‚   â”‚   â”œâ”€â”€ map/                   # lazy chunk "map" (svg + d3-zoom)
â”‚   â”‚   â”‚   â”œâ”€â”€ MapView.tsx        # SVG, geoNaturalEarth1, d3-zoom 1x-8x, pan-to-domain
â”‚   â”‚   â”‚   â”œâ”€â”€ MapView.test.tsx
â”‚   â”‚   â”‚   â”œâ”€â”€ mapTransform.ts    # projection factory, cubic-bezier easing, d3-zoom binding
â”‚   â”‚   â”‚   â”œâ”€â”€ DomainPaths.tsx
â”‚   â”‚   â”‚   â”œâ”€â”€ Markers2D.tsx
â”‚   â”‚   â”‚   â””â”€â”€ ZoomControls.tsx   # +/- buttons (+ ZoomControls.test.tsx); reused by the sub-map overlay
â”‚   â”‚   â””â”€â”€ submap/                # lazy chunk "submap" (svg + d3-geo geoIdentity), Â§6.6
â”‚   â”‚       â”œâ”€â”€ SubmapOverlay.tsx  # dialog panel / phone sheet: breadcrumb, layer toggle, district pane + list (+ test)
â”‚   â”‚       â””â”€â”€ SubmapPaths.tsx    # planar district paths, tiny-district markers, ghosted default-layer outline
â”‚   â””â”€â”€ ui/
â”‚       â”œâ”€â”€ Header.tsx             # title from the manifest, WorldSwitcher, SearchBox trigger, ViewToggle
â”‚       â”œâ”€â”€ WorldSwitcher.tsx      # hidden while WORLDS.length < 2; names from WORLD_NAMES (+ WorldSwitcher.test.tsx)
â”‚       â”œâ”€â”€ ViewToggle.tsx
â”‚       â”œâ”€â”€ SearchBox.tsx          # combobox (ARIA 1.2 pattern)
â”‚       â”œâ”€â”€ search.ts              # normalize + substring match (pure)
â”‚       â”œâ”€â”€ DomainList.tsx
â”‚       â”œâ”€â”€ Inspector.tsx          # drawer >= 768px, bottom sheet < 768px
â”‚       â”œâ”€â”€ Tooltip.tsx
â”‚       â”œâ”€â”€ CompassRose.tsx       # 8-point floating compass rose + shared floating placement hook (F-47); globe ring counter-rotates via an in-canvas projector
â”‚       â”œâ”€â”€ LoadingState.tsx / ErrorState.tsx
â”‚       â”œâ”€â”€ Header.test.tsx / ViewToggle.test.tsx / Inspector.test.tsx
â”‚       â”œâ”€â”€ LoadingState.test.tsx / ErrorState.test.tsx
â”‚       â””â”€â”€ *.test.tsx             # further component tests
â”œâ”€â”€ tests/e2e/
â”‚   â”œâ”€â”€ smoke.spec.ts              # load, both views render, toggle keeps selection
â”‚   â”œâ”€â”€ domains.spec.ts            # every id reachable via list + deep link, for every registered world
â”‚   â””â”€â”€ submaps.spec.ts            # every flagged domain's districts: open, click, list, layer, deep link, Esc
â”œâ”€â”€ tests/fixtures/worlds/sample/  # synthetic test-only world: world.json, domains.json, map.geojson
â”‚                                  # + submaps/<domain-id>/ fixture sub-map
â””â”€â”€ documentation/
    â”œâ”€â”€ specs/                     # PRD, ARCHITECTURE, TECH_STACK, AESTHETICS (shared rules)
    â”‚   â””â”€â”€ worlds/<slug>/AESTHETICS.md  # per-world theme spec (battleworld exists)
    â”œâ”€â”€ guides/adding-a-world.md   # step-by-step checklist for adding a world
    â”‚   â””â”€â”€ world-geometry-and-labels.md  # world-building playbook: trace pipeline + label contract
    â””â”€â”€ references/<slug>.<ext>    # local-only reference images, git-ignored, never shipped
```
Unit tests sit next to the files they test (`*.test.ts(x)`). E2E tests live in `tests/e2e/`. `documentation/references/` holds local-only reference material: it is excluded from git, and only `tools/trace/` may read it.

## 2. Module Boundaries & Responsibilities
- **Data (`src/data/`):** The only code that fetches. `loadWorld(slug): Promise<WorldData>` fetches and validates `world.json`, `domains.json` and `map.geojson` with zod, rewinds geometry, indexes domains by id, and rejects with a typed `PlanetLoadError` on failure (Â§5.3). It depends on `geo/winding` and the `src/worlds/registry.ts` slugs only. `loadSubmap(world, domainId)` lazily fetches and validates one domain's sub-map the first time it opens (Â§6.4).
- **Geo core (`src/geo/`):** Pure functions with no React, three or DOM, except `fillTexture.ts`, which needs a `CanvasRenderingContext2D`-compatible target that is passed in. This is the shared logic of both views:
  - `pickDomain` uses `geoContains` for polygons and `geoDistance` to the line for The Shield (tolerance in degrees, supplied by the caller from its CSS-px tolerance at the current zoom);
  - unclaimed land returns `null`.
  - `labels.ts` is the region-name placement engine (Â§2 Labels): pure lon/lat in, label placements out — inside-first, then outside on a leader line that only ever covers water/unclaimed land, with a zoom gate and ±180 seam pairs. It never sees DOM, three or React.
- **State (`src/state/`):** One store holding `{ view: "globe" | "map", selectedId: string | null, hoveredId: string | null }`, plus `select(id)`, `hover(id)` and `setView(v)`. It holds the open sub-map state (open, district id, layer id; Â§6.7). `urlSync` is the only code touching `window.location` or `history`. Views and UI read and write the store and never talk to each other directly.
- **Globe view (`src/views/globe/`):** Rendering and input for 3D. A raycast hit on the sphere gives a UV, then `uvToLonLat`, then `pickDomain`. Highlight is an overlay texture or shader uniform for the hovered or selected id; the base texture is never repainted on hover. `Markers3D` renders its labels as a DOM overlay above the canvas (`MarkerLayer`); an in-canvas `MarkerProjector` projects each anchor and writes the overlay element transforms every frame (`useFrame`), with no drei. Lazy-loaded; imports `three`, `three/addons`, `@react-three/fiber` and `geo/*`. Region labels for all domains ride the same projector: F-31 placements projected per frame, facing-camera culled and greedily de-collided.
- **Map view (`src/views/map/`):** Rendering and input for 2D. Each domain is an SVG `<path>` with `data-domain-id`, so hover and click come straight from the element and `pickDomain` serves tests and the Shield tolerance only. Region labels render in a screen-space HTML layer driven by `labels.ts` placements, font size following the zoom transform; tiny domains keep dot hit-targets without name text. `projection.invert` exists for parity tests. `mapTransform.ts` holds the view-transform helpers: the projection factory (`createMapProjection`), cubic-bezier easing (`cubicBezier`, `easeOutExpoLike`), focus/interpolation transforms and the d3-zoom binding (`bindZoom`, 1Ã—â€“8Ã—). Lazy-loaded; must not import `three`.
- **Sub-map overlay (`src/views/submap/`):** The district-map dialog over the active view (Â§6.6). Planar SVG paths through d3 `geoIdentity`, with `data-district-id` on each path; it reuses `ZoomControls`. Lazy chunk "submap", mounted by `App` only while a sub-map is open; must not import `three` or the globe/map view modules (other than `ZoomControls`).
- **UI (`src/ui/`):** DOM chrome. It may import `state/`, `data/` types and `ui/search.ts`, never `views/*`. `Inspector` and `DomainList` render from `PlanetData` plus the store only.
- **First paint and progressive rendering:** The entry HTML draws the requested empty atlas before JavaScript initializes. React uses the same SVG symbols during data loading and until each lazy renderer releases its own first-frame gate. Pack requests stay parallel. The inspector, search and view toggle run independently of drawing. The 2D renderer yields between batches of paths and label inputs. The globe reveals geographic regions with worker and main-thread texture paths. Both use stable domain IDs, prioritize the selected region, pause hidden work, and retain completed regions across camera changes, resize and return visits.
- **App (`src/App.tsx`):** Loads the world (resolves it from `?world=` and the registry, calls `loadWorld`, provides the manifest through `WorldManifestContext`, and sets `data-world` on `<html>` from the manifest slug), owns loading and error states, lazy-mounts the active view with `React.lazy`, and wires `urlSync` at startup. It provides the loaded data through `PlanetDataContext`; components read it with `usePlanetData()` (both exported from `src/App.tsx`).
- **Authoring tools (`tools/trace/`):** Dev-only Node scripts, which run through Node's built-in TypeScript type stripping. They output draft GeoJSON to stdout or to a file. A human hand-corrects the draft in geojson.io and then commits `public/data/<slug>/map.geojson` (`--world <slug>` picks the world, Â§5.7). `src/` never imports `tools/`.
- **Dependency direction:** `ui`, `views` â†’ `state`, `data`, `geo` (with `data` â†’ `geo`). `geo` and `state` import nothing app-internal except types from `data/schema.ts`.

## 3. Data Models & API Contracts
```ts
// src/data/schema.ts â€” zod schemas are authoritative; these are the inferred types.
export type DomainKind = "region" | "wall";          // "wall" = The Shield (LineString)
export type LoreStatus = "unverified" | "verified";

export interface Domain {
  id: string;                    // kebab-case slug, matches /^[a-z0-9]+(-[a-z0-9]+)*$/
  legendNumber: number;          // 1..legendSize (Battleworld: 1..41), number on the reference legend
  name: string;                  // display name, e.g. "Doomstadt"
  kind: DomainKind;
  ruler?: string;
  sourceUniverse?: string;       // e.g. "Earth-616"
  summary: string;               // original prose, 40â€“120 words
  tags: string[];                // e.g. ["Capital"]
  color: string;                 // /^#[0-9a-f]{6}$/ â€” fill (region) or stroke (wall); wall domains use the
                                 // accent #e10600 and are excluded from the tone-adjacency check
  center: { lat: number; lon: number }; // label/focus point; inside geometry
  notableCharacters?: string[];  // optional lore, inspector row "Notable characters"
  notableLocations?: string[];
  tiny?: boolean;                // true -> label marker with >= 44px hit target
  loreStatus: LoreStatus;
  submap?: boolean;              // true <=> public/data/<slug>/submaps/<id>/ exists (Â§6)
}

export interface DomainsFile { planet: string; version: 1; domains: Domain[] }
// planet: any kebab-case slug, must equal the pack's folder name (checked by loadWorld);
// legendNumber: 1..manifest.legendSize (Battleworld: 1..41).

// map.geojson â€” RFC 7946 FeatureCollection, coordinates [lon, lat] in degrees.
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
export interface WorldData extends PlanetData { manifest: WorldManifest } // returned by loadWorld (Â§5.3)

// src/geo/pick.ts
export function pickDomain(p: { lon: number; lat: number }, data: PlanetData,
                           wallToleranceDeg: number): string | null;

// URL contract: ?domain=<Domain.id>&view=map  (view omitted = globe)
//               + &world=<slug>  (world omitted = DEFAULT_WORLD; unknown slug dropped). See Â§5.4.
//               + &submap=1&district=<District.id>&layer=<SubmapLayer.id>  . See Â§6.7.
```
**Geometry invariants (enforced by `src/data/integrity.test.ts` for every registered world; checks in `src/data/worldIntegrity.ts`):**
- Claimed feature ids and `domains.json` ids are the same set, with no duplicates.
- After rewinding, every polygon's `geoArea` is < 2Ï€.
- Every `center` is inside its own geometry, or within 1Â° of The Shield's line.
- `legendNumber` values are exactly 1..`legendSize` of the world's manifest (Battleworld: 1..41).
- No two claimed polygons overlap by more than 0.01 % of the smaller one's area, sampled on a 0.5Â° grid.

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
- (S-02...S-04) `public/data/<slug>/submaps/<domain-id>/` (`submap.json`, `map.geojson`) and `tools/trace/worlds/<slug>/submaps/<domain-id>.json`: one sub-map per issue; adding a sub-map also flips `submap: true` in that world's `domains.json`, so it serializes with other `domains.json` edits.

## 5. Worlds
> Multi-world readiness (PRD "Delta: Multi-world readiness"). Specified by F-13 and built in F-14â€¦F-20. Adding a world is **data + one registry entry (slug and name) + an optional theme**, with no change to views, UI components or tests.

### 5.1 World pack: `public/data/<slug>/`
| File | Contents |
| --- | --- |
| `world.json` | The manifest (contract below) |
| `domains.json` | `DomainsFile` (Â§3); `planet` equals `<slug>`; `legendNumber` is exactly 1..`legendSize` |
| `map.geojson` | RFC 7946 FeatureCollection under the same rules and integrity invariants as Â§3 |

```ts
// public/data/<slug>/world.json â€” validated by WorldManifestSchema in src/data/schema.ts.
export type ViewKind = "globe" | "map";

export interface WorldManifest {
  slug: string;          // kebab-case /^[a-z0-9]+(-[a-z0-9]+)*$/; equals the folder name and its registry entry
  name: string;          // display name, e.g. "Battleworld" (world switcher, error wording)
  title: string;         // header title, e.g. "INTERACTIVE WORLDS // BATTLEWORLD"
  bootLine: string;      // loading text, e.g. "ACQUIRING BATTLEWORLDâ€¦"
  universe: string;      // e.g. "Marvel â€” Secret Wars (2015)"
  legendSize: number;    // integer â‰¥ 1; equals the number of domains; legendNumber values are exactly 1..legendSize
  defaultView: ViewKind; // the view a visitor lands on (Battleworld: "globe")
  theme: string;         // theme id -> src/themes/<theme>.css (Battleworld: "battleworld")
  credits: string;       // reference and IP notice
  projection?: Record<string, unknown>; // optional 2D map projection hints;
                                        // absent = the geoNaturalEarth1 defaults
  rumouredRegions?: { name: string; summary: string }[]; // optional lore-only regions without
                                        // geometry: a text-only "Rumoured regions" list group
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
- `urlSync` stays the only code touching `window.location`/`history`. No component contains a world name: the header title, boot line and error wording come from the manifest, which components read from context; before load the boot line is the generic `ACQUIRING WORLDâ€¦`.

### 5.5 Themes: `src/themes/<theme>.css`
- `src/index.css` keeps the Tailwind `@theme` token **names** (AESTHETICS Â§2) with neutral defaults and imports every theme file.
- Each theme file overrides the token values under `[data-world="<slug>"]` (one selector per world that uses the theme). `data-world` carries the loaded world's slug and sits on `<html>` (decided in F-16): that is where canvas/WebGL code reads tokens (`getComputedStyle(document.documentElement)`), and it also reaches portals, overlays and the body background. `index.html` ships `data-world` set to the default world, so the boot screen is themed before any script runs; `App` sets the loaded manifest's slug before it renders the views, and resets to the default world while loading or after a failed load. Theme files are unlayered, so they win over Tailwind's `@layer theme` defaults. `src/themes/themes.test.tsx` checks the wiring for every registered world and that the Battleworld tokens resolve to its spec values.
- Battleworld's tokens, including the F-11 domain palette, live in `src/themes/battleworld.css`. `src/data/worldIntegrity.ts` reads each theme's `--color-domain-N` palette and `--color-accent` from its file to check domain colours; a theme without domain tokens gets only the generic checks.
- Each world has a theme spec at `documentation/specs/worlds/<slug>/AESTHETICS.md`; the shared rules stay in `documentation/specs/AESTHETICS.md`.

### 5.6 Tests over every world
- `src/data/integrity.test.ts` iterates every registered world, reading legend size and tiny ids from that world's data (no hard-coded slugs or counts); `tests/e2e/domains.spec.ts` iterates every registered world.
- The fixture world `tests/fixtures/worlds/sample/` (`world.json`, `domains.json`, `map.geojson`; 3â€“4 synthetic domains with original names) is injected through the test-only registry override in `src/worlds/registry.test.ts`. It proves a second world loads through `loadWorld`, renders in both views and passes integrity, with no code changes. It is never registered in production.

### 5.7 Authoring tools per world
- `npm run trace -- --world <slug> <calibrate|extract â€¦>`; `--world` defaults to `battleworld`.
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

If adding a world seems to need a change in the right-hand column, that is a bug in the generic layer: raise it through Triage Mode instead of patching it inside the world's PR. A new theme needs no test or integrity-check change: the palette checks read the tokens from the theme file (Â§5.5). The step-by-step checklist is [`documentation/guides/adding-a-world.md`](../guides/adding-a-world.md).

## 6. Sub-maps
> PRD "Delta: Sub-maps" (approved 2026-12-21). Specified by S-01 and built in S-02â€¦S-07; completed through S-07. A sub-map is a flat 2D map of **one domain's districts**, opened from the inspector in an overlay panel (AESTHETICS Â§5 "Overlay panel"). It is generic: any world, any domain, added through **data only**. Districts are not domains: they never enter `domains.json`, the domain list, search, `?domain=` or the main globe and map.

### 6.1 Data layout Data layout
| Path | Contents |
| --- | --- |
| `public/data/<slug>/domains.json` | The owning domain carries `submap: true` (optional field, Â§3; absent = no sub-map) |
| `public/data/<slug>/submaps/<domain-id>/submap.json` | `SubmapFile` (Â§6.2): layers and district entries |
| `public/data/<slug>/submaps/<domain-id>/map.geojson` | Planar FeatureCollection (Â§6.3): one feature per district plus an optional `outline` per layer |
| `tests/fixtures/worlds/sample/submaps/<domain-id>/` | The fixture world's synthetic sub-map (same two files; the sample `domains.json` sets the flag) |

Battleworld ships one sub-map: `public/data/battleworld/submaps/manhattan/`.

### 6.2 `submap.json` contract 
```ts
// src/data/schema.ts â€” SubmapFileSchema (zod/mini) is authoritative; these are the inferred types.
export interface Domain { /* â€¦Â§3â€¦ */ submap?: boolean }  // true <=> submaps/<id>/ exists

export interface SubmapLayer {
  id: string;                    // kebab-case slug, unique within the sub-map, e.g. "surface", "below"
  name: string;                  // toggle label, e.g. "SURFACE"
}

export interface District {
  id: string;                    // kebab-case slug, unique within the sub-map; equals its feature id
  name: string;                  // display name, e.g. "New Attilan"
  layer: string;                 // a SubmapLayer.id of this sub-map
  universe?: string;             // source universe, e.g. "Earth-616"
  summary: string;               // original prose, 40â€“120 words (same lore rules as Domain.summary)
  tags?: string[];
  color: string;                 // /^#[0-9a-f]{6}$/, from the world theme's domain palette, never the accent band
  loreStatus: LoreStatus;        // "unverified" until the user reviews it
  tiny?: boolean;                // true -> 44Ã—44 label marker; only for districts < 2 % of their layer's area
}

export interface SubmapFile {
  domainId: string;              // equals the folder name and a Domain.id with submap: true
  name: string;                  // display name for the breadcrumb, e.g. "Manhattan"
  layers: SubmapLayer[];         // â‰¥ 1; the FIRST layer is the default (shown first, omitted from the URL)
  districts: District[];         // â‰¥ 1
}

export interface SubmapData extends SubmapFile {   // returned by loadSubmap (Â§6.4)
  byId: ReadonlyMap<string, District>;
  features: GeoJSON.FeatureCollection;             // planar, as authored (no rewinding)
}
```
Manhattan: layers `surface` (default) and `below`; districts `new-attilan` (surface, tiny), `manhattan-616` (surface), `manhattan-1610` (surface) and `monster-metropolis` (below, under the `manhattan-616` footprint).

### 6.3 Planar geometry: `map.geojson` 
- GeoJSON FeatureCollection **shape**, but **not** RFC 7946 coordinates: positions are unitless planar `[x, y]` in a **0â€“1000 box**, x pointing right and **y pointing down** (image/SVG orientation). The trace tool scales the crop uniformly so its longer side spans 0â€“1000 (Â§6.7).
- Features:
  - `kind: "district"`: `Polygon | MultiPolygon`, `id` = `District.id`, `properties: { kind: "district", layer }`;
  - `kind: "outline"` (optional, at most one per layer): `Polygon | MultiPolygon`, `id` = `outline-<layer-id>`, `properties: { kind: "outline", layer }`; the footprint of that layer, used for the ghosted outline (Â§6.6).
- No spherical maths: geometry is never rewound and never passed to `geoArea`/`geoContains`. Area, overlap and adjacency are planar.
- Rendering: d3 `geoIdentity().reflectY(false)` (y stays down) fitted to the panel with `fitExtent`, through `geoPath`. The projection is built per sub-map in the overlay, never in `src/geo/`.

### 6.4 Loader: `loadSubmap(world, domainId)` 
- `loadSubmap(world: WorldData, domainId: string): Promise<SubmapData>` in `src/data/loadSubmap.ts`. It fetches `submap.json` and `map.geojson` from `public/data/<world.manifest.slug>/submaps/<domainId>/` the **first time** that sub-map opens (never at app start), validates both with `zod/mini` schemas and indexes districts by id. The result is cached per world and domain.
- Rejects with the typed `PlanetLoadError` (Â§5.3) when:
  - `domainId` is not a domain of `world`, or the domain has no `submap: true`;
  - either file is missing or fails to fetch, or fails its schema;
  - `submap.json` `domainId` differs from the requested id;
  - district ids and district feature ids are not the same set, or contain duplicates;
  - a district or an outline names a layer that is not in `layers`, or layer ids repeat.
- The overlay shows a load failure as the inline error panel with a retry button (AESTHETICS Â§6 "Feedback").

### 6.5 Integrity 
`src/data/integrity.test.ts` runs these checks (in `src/data/worldIntegrity.ts`) for **every registered world and every domain with `submap: true`**, the fixture world included:
- district ids are unique and equal the district feature ids;
- every district's and outline's layer exists in `layers`;
- no two districts of the **same** layer overlap by more than 0.01 % of the smaller one's area (planar sampling); districts on different layers may overlap (BELOW sits under SURFACE);
- neighbouring districts within a layer (borders within a small planar tolerance) have different colours;
- colours are members of the world theme's `--color-domain-N` palette and outside its `accent` band (Battleworld: the red band 337Â°â€“27Â°); a theme without domain tokens gets only the generic checks (Â§5.5);
- the domain has `submap: true` **if and only if** `public/data/<slug>/submaps/<domain-id>/` exists;
- a `tiny` district covers under 2 % of the summed area of its layer's districts.

### 6.6 Overlay UI 
- **Entry point:** `src/ui/Inspector.tsx` renders an "OPEN DISTRICT MAP" button under the title bar when the shown domain has `submap: true` (â‰¥ 44Ã—44, keyboard reachable, also after selection through a tiny-domain marker). It only writes the store (opens the sub-map); `ui/` still never imports `views/*`.
- **Mounting:** `src/App.tsx` lazy-mounts `SubmapOverlay` with `React.lazy` while a sub-map is open, above the active view and the inspector. The view behind keeps its camera, zoom and selection.
- **Module:** `src/views/submap/` (lazy chunk "submap"):
  - `SubmapOverlay.tsx`: the dialog (`role="dialog"`, `aria-modal="true"`, labelled by the breadcrumb), focus trap, Esc/close, breadcrumb `<manifest.name> â€º <SubmapFile.name>` (uppercase), the layer toggle (only when `layers.length > 1`), the district info pane and the district list; calls `loadSubmap`;
  - `SubmapPaths.tsx`: the SVG districts of the active layer, each a `<path data-district-id>` with hover (name tooltip) and click (select); tiny districts get the 44Ã—44 label marker like `Markers2D`; on a non-default layer the default layer's `outline` (or, without one, its districts' outer border) is drawn ghosted underneath;
  - zoom buttons reuse `src/views/map/ZoomControls.tsx` (bottom right).
- **Focus:** on open, focus moves into the dialog; on close (Esc or the close button) it returns to the element that opened it, or to the inspector's button after a deep link.
- **Imports:** `d3-geo` (`geoIdentity`, `geoPath`), `data/`, `state/`, `ui/` primitives and `ZoomControls`. Never `three`, never the globe or map view modules beyond `ZoomControls`.
- **Budget:** the "submap" chunk is â‰¤ 15 KB gzip and the app shell grows by â‰¤ 2 KB (enforced by `scripts/check-bundle-size.ts` once the chunk exists; TECH_STACK budgets).

### 6.7 State and URL State and URL
- The store gains the open sub-map state: open or closed, the selected district id (or `null`) and the active layer id. Selecting another domain, switching world or closing clears it.
- URL params, combined with `world`, `view` and `domain`:
  - `submap=1` opens the overlay for the selected `domain`; it is dropped when that domain has no `submap: true`;
  - `district=<District.id>` selects a district and **implies** `submap=1`; its layer becomes the active layer;
  - `layer=<SubmapLayer.id>` picks the layer; the default (first) layer is omitted.
  - Example: `?domain=manhattan&submap=1&layer=below&district=monster-metropolis`.
- Closing removes `submap`, `district` and `layer`. Every update uses `history.replaceState`; an unknown district or layer is dropped silently. `urlSync` stays the only code touching `window.location`/`history`; unknown-id checks wait until the sub-map has loaded.

### 6.8 Authoring: `trace --submap` 
- `npm run trace -- extract --world <slug> --submap <domain-id> --out <file>` reads the config `tools/trace/worlds/<slug>/submaps/<domain-id>.json`:
  ```jsonc
  {
    "domainId": "manhattan",
    "crop": { "x": 0, "y": 0, "width": 0, "height": 0 },     // rectangle in reference-image pixels (values illustrative)
    "layers": [
      { "id": "surface", "seeds": { "<district-id>": { "x": 0, "y": 0, "tolerance": 0 } } },
      { "id": "below",   "seeds": { "<district-id>": { "x": 0, "y": 0, "tolerance": 0 } } }
    ]
  }
  ```
- It crops the reference, flood-fills from each seed while ignoring outline, label and arrow pixels (the F-23 masking), and scales the crop's pixels uniformly to the planar 0â€“1000 box (y down). No calibration mesh is used. It writes one feature per district plus one `outline` per layer (the union of that layer's districts) as a draft outside `public/` for hand correction.
- A missing config or reference exits `2` naming the expected file, like Â§5.7. For Manhattan the crop is the reference's bottom-left inset: SURFACE c = Earth-1610 (yellow top), b = Earth-616 (red), a = New Attilan (small pale islet inside b); BELOW d = Monster Metropolis (the hanging cavern under b). The reference JPEG is never committed.

### 6.9 What a new sub-map adds, and what it must never change
| A new sub-map adds or changes | A new sub-map must never change |
| --- | --- |
| `public/data/<slug>/submaps/<domain-id>/submap.json` and `map.geojson` (add) | `src/views/**`, including `src/views/submap/**` |
| `submap: true` on that domain in `public/data/<slug>/domains.json` (change) | `src/ui/**`, `src/state/**`, `src/geo/**`, `src/App.tsx` |
| `tools/trace/worlds/<slug>/submaps/<domain-id>.json` (add) | `src/data/schema.ts`, `src/data/loadSubmap.ts`, `src/data/worldIntegrity.ts` |
| A local-only reference crop or image (never committed) | Tests: `src/**/*.test.ts(x)`, `tests/e2e/**`, `tests/fixtures/**` (they iterate every flagged domain) |
| | `tools/trace/trace.ts`, the theme files, other sub-maps and domains |

If a sub-map seems to need a change in the right-hand column, raise it through Triage Mode. The steps will be in the guide's "Adding a sub-map" section (see the guide's "Adding a sub-map" section).
