# World geometry and labels — the Battleworld baseline

This is the distilled playbook for building a world map in this repo: how geometry gets from a reference image into `public/data/<slug>/`, and how the label system (F-30…F-43) actually behaves once it ships. It is written for whoever adds world #2 — human or agent — so the next world starts from the baseline instead of scratch.

It complements, and does not replace, [`adding-a-world.md`](adding-a-world.md), which is the step-by-step checklist (slug → reference → trace → pack → registry → theme → tests → PR). Read that first for *what to do*; read this for *why it works and where it breaks*. The authoritative contracts remain `documentation/specs/ARCHITECTURE.md` (§2, §3, §5) and `documentation/specs/worlds/battleworld/AESTHETICS.md` for palette specifics.

---

## 1. Map data pipeline

### 1.1 Trace inputs are per-world

`tools/trace/` is dev-only and never ships. Every command takes `--world <slug>` (defaults to `battleworld` — always pass it). Per world it reads:

| Path | Role |
| --- | --- |
| `documentation/references/<slug>.jpeg\|jpg\|png` | The reference artwork. Local-only, git-ignored, never committed or shipped. Copy the reference into the ignored folder if tracing in a fresh worktree. |
| `tools/trace/worlds/<slug>/calibration.json` | Written by `calibrate`; the pixel↔lon/lat correction mesh used by `extract` and `overlay`. |
| `tools/trace/worlds/<slug>/seeds.json` | Hand-written: `scale` plus one `features` entry per domain id, per `unclaimed-<n>` area and per wall. |
| `tools/trace/worlds/<slug>/submaps/<domain-id>.json` | Optional sub-map crop config (see adding-a-world.md §"Adding a sub-map"). |

The full command reference is `tools/trace/README.md`. The short version:

```sh
npm run trace -- calibrate --world <slug>                       # writes calibration.json; exit 0 = within tolerance
npm run -s trace -- extract --all --world <slug> --out <tmp>/<slug>.geojson   # draft; outside the repo only
npm run trace -- overlay --world <slug> --changed-only --out <tmp>/<dir>      # geometry review (below)
```

### 1.2 Calibration: the map's own grid *is* lon/lat

The reference drawing fits no standard projection (~20 px RMS for every candidate), so `calibrate` builds a **correction mesh**: detected parallels/meridian crossings plus the oval outline become mesh nodes; `pixelToLonLat`/`lonLatToPixel` (exported from `tools/trace/trace.ts`) map through it exactly. Consequences for a new world:

- The detector expects the same kind of drawing as Battleworld: an **oval map with a light lat/lon grid**. A different art style (rectangular map, no grid, heavy legend panels) will not calibrate — raise it through triage rather than patching `trace.ts` inside the world's PR.
- Exit `1` = mesh outside tolerance: read the printed grid counts and worst crossings before writing seeds. Exit `2` = a file is missing (the message names the path).
- `calibration.json` stores the convention (parallels 9° apart, half-offset; each row's oval edge is ±180; meridians half-offset from the central meridian). Do not re-fit a projection — always go through the mesh functions.

### 1.3 Seeds: one per visible patch, per edge

`seeds.json` drives extraction. Rules learned the hard way:

- **Edge-split domains get one seed per map edge** (`domain-of-apocalypse`, `limbo`, `the-deadlands` in Battleworld). Miss a seed and the `CHECK` summary flags the region.
- **Differently coloured or beam-washed patches get one seed each** (Weirdworld's red stripe, western Limbo's salmon land needed extra seeds).
- `tolerance` is CIE76 delta E from the region's mean colour — raise it for areas washed out by light effects (`higher-avalon`, `manhattan`).
- `kind`: `region`, `unclaimed`, or `wall`. A wall seed sits on the stroke (`the-shield`).
- `masks`: polygons in **reference pixels** covering label art that lies over water (pointer arrows, labels, the compass rose). Masked pixels classify as water before growing so a white arrow cannot become a land spur. Give every mask a `note`.
- Extraction is **deterministic**: same reference + calibration + seeds + masks ⇒ same GeoJSON. `TRACE_ISLETS=1` prints the islet-assignment diagnostics; `ExtractResult.islets`/`labels`/`classes` are the structured versions.

### 1.4 GeoJSON conventions (`public/data/<slug>/map.geojson`)

RFC 7946 `FeatureCollection`, coordinates `[lon, lat]` degrees, lon ∈ [−180, 180], lat ∈ [−90, 90]. Three feature kinds only (`properties` holds only `kind`):

| `kind` | Geometry | Paired with |
| --- | --- | --- |
| `region` | `Polygon`/`MultiPolygon` | one `domains.json` entry, `kind: "region"` |
| `wall` | `LineString`/`MultiLineString` or `Polygon`/`MultiPolygon` | one entry, `kind: "wall"`. The Hollow Wall is a line and The Shield is a filled band |
| `unclaimed` | `Polygon`/`MultiPolygon` | none; id must be `unclaimed-<n>`; draws as hatched land |

The non-obvious rules:

- **Winding:** geojson.io writes RFC 7946 winding, but d3-geo reads the *opposite* spherical winding — an RFC ring can become its complement (`geoArea` > 2π). `loadWorld` runs `rewindForD3` (`src/geo/winding.ts`) on load, so either direction in the file is accepted **as long as no single polygon legitimately covers more than a hemisphere**. A genuinely huge region must be split into parts.
- **±180 seam:** a domain crossing the antimeridian or map edge becomes a `MultiPolygon` with one part per side, each cut **exactly** at `180`/`−180`. A ring that jumps 179 → −179 wraps the whole globe. The trace tool already emits this shape; preserve it through hand-correction. The sample fixture's `ember-reach` is the canonical example.
- **Shared borders:** neighbouring regions should meet along identical vertices — the extractor simplifies shared arcs canonically at 0.1° so both sides keep the same points. In geojson.io, fix borders so polygons only touch; integrity fails on overlap > 0.01 % of the smaller polygon.
- **`Feature.id` must equal the domain id** for regions and walls. An edge-split domain is ONE `MultiPolygon` feature, never two features sharing an id.

### 1.5 Contracts at load time

`loadWorld(slug)` (`src/data/loadPlanet.ts`) is the only fetch path: `world.json` → `domains.json` → `map.geojson`, all zod-validated, then `rewindForD3`, then domain indexing. It rejects with `PlanetLoadError` when the slug/planet/legend numbers disagree (full error table in adding-a-world.md §Troubleshooting).

`worldIntegrity` (`src/data/worldIntegrity.ts`, driven by `src/data/integrity.test.ts`) then enforces, for every registered world: schema validity; slug/planet = folder; `legendSize` = domain count with numbers exactly `1..legendSize`; feature↔domain id pairing; `center` inside geometry (within 1° for line walls); polygon area < 2π; overlap budget; 40–120-word summaries; neighbour-colour rules read **from the theme's `src/themes/<theme>.css`** (`--color-domain-1…12`, `--color-accent`, red band ±25°); `tiny` only on sub-0.25 %-of-sphere regions; walls in the accent colour.

### 1.6 Reviewing geometry changes: the overlay tool

Whole-map overviews hide small regressions. Before merging any PR that touches `map.geojson`, render one close crop per changed feature:

```sh
npm run trace -- overlay --world <slug> --changed-only --out $TMP/overlays
```

`--base` defaults to `origin/main`; a feature counts as changed when its geometry structure differs (key order ignored, coordinate order and every number significant). Each PNG shows the reference crop with the old outline in red and the new one in cyan. **The PNGs embed reference-artwork pixels: they are review artefacts only — `--out` must be outside the repo and the files are never committed.**

---

## 2. The label system contract

### 2.1 Three layers, one engine

| Layer | File | Role |
| --- | --- | --- |
| Engine (view-agnostic) | `src/geo/labels.ts` | Pure lon/lat in, placements out. No DOM, three or React. |
| Map view | `src/views/map/RegionLabels.tsx` + `MapView.tsx` | Fixed per-region layouts, callout whitelist, font ladder, SVG `<text>` layer. |
| Globe view | `src/views/globe/Markers3D.tsx` + `GlobeView.tsx` | Per-frame camera projection of the same engine's lon/lat anchors onto a DOM overlay. |

The engine API:

- `prepareDomain(feature, preferredCenter?)` — **once per data load per region feature**. Precomputes ring sampling, the ±180 seam split (`crossesSeam`, one `DomainSide` per longitude half) and per-side bounds/centroids. Pass the domain's `center` from `domains.json`.
- `placeDomainLabels(prepared, size, viewport, options?)` — evaluates **one viewport state**. `viewport` supplies `project(lon,lat) → px`, `isFree(lon,lat)` (true only on water + unclaimed land — never inside a region or on a wall) and optionally `isWater`. Returns `LabelPlacement[]` in lon/lat: `center` (project this), `leaderTo` (region-edge anchor for outside callouts, `null` when inside), `inside`, `widthPx`/`heightPx`, optional `lines` (wrapped) and `rotationDeg` (tilted), and `regionPx` (the extent used by the zoom gate).
- Options: `text` (enables wrapped layouts), `allowRotated` (enables tilted layouts), `insideOnly` (F-43: skip the outside callout search entirely), `minRegionPx` (zoom gate, default `DEFAULT_MIN_REGION_PX` = 24), `paddingPx` (default 2).

**Placement order per seam side** (all inside the engine):

1. **Inside, horizontal** — candidate centres spiral out from the side's hint in screen-px steps; the first whose whole label rect (sampled at `INSIDE_SAMPLE_FRACS`) stays inside the polygon wins. Containment is spherical `geoContains`, refined by *local* px/deg at the candidate (`insideAt`) because projection scale varies across large regions.
2. **Inside, wrapped** — when `text` is set and horizontal fails, `wrapCandidates` partitions the name into 2–4 lines (small DP minimising the widest line) and retries on a denser spiral. Placement carries `lines`; the renderer must draw them.
3. **Inside, tilted** — when `allowRotated` is set and wrapped fails, up to `MAX_ROTATION_CANDIDATES` orientations are tried, preferred = the region's projected principal axis. Placement carries `rotationDeg` (SVG `rotate` convention, degrees around `center`).
4. **Outside callout** — skipped entirely when `insideOnly` is set. Otherwise `findOutside` marches 48 directions outward from the region's bounds until the whole rect samples free; the map also checks projected coast segments and prefers a reachable pocket at the first visible scale (see below). `leaderTo` is the closest ring point. Outside labels may sit on **water or unclaimed land only**.
5. **Zoom gate** — a side whose projected bounds are smaller than `minRegionPx` on either axis yields no placement.

Label-vs-label de-collision is **never** the engine's job — each view runs its own pass (below).

### 2.2 The 2D map: fixed layouts (F-43)

`computeRegionLabels` (`RegionLabels.tsx`) runs **once per data load / resize from the 1× projection** and returns `RegionLabelItem`s whose layout — line breaks, rotation and **font size** — is final. Per zoom frame, `placeRegionLabels` only re-projects positions, re-applies the zoom gate (`t.k × regionPx ≥ 24` and `t.k ≥ minZoom`), and routes callout leaders. Fonts are absolute screen px, so once-computed de-collision stays valid at every zoom: positions scale by `k` while rects keep their size, which can only increase gaps.

Map-specific rules:

- **Callout whitelist:** only `CALLOUT_WHITELIST` (`RegionLabels.tsx`) domains may place their name outside on an arrow callout — Battleworld ids that truly lack interior room (Manhattan, Eye of Agamotto, Spider-Island, …). **Every other domain must fit inside**, walking `LABEL_FONT_LADDER` = 11 px down to `LABEL_FONT_MIN_PX` = 7 px, keeping the largest font *per seam side*. Whitelisted domains use the base 11 px and keep the outside fallback. `insideOnly: true` enforces this in the engine.
- **Walls are never labelled** (F-40): `kind === "wall"` domains are skipped — they are barriers, pickable and shown via the inspector/selected plate.
- **`isFree` is planar, not spherical:** the map backs `isFree`/`isWater` with even-odd point-in-ring tests over the *already-projected* region/unclaimed rings — pixel-identical to the rendered fill and ~50× faster than `pickDomain`. Spherical `geoContains` can disagree with the render near edges; for on-screen labels the planar test is correct (a parity test validates the rule against real hit-testing).
- **De-collision:** candidates sort by descending region `area`; a colliding label is *repositioned* via `labelCollisionOffsets` (fan out perpendicular to its leader, then along it, then a fallback spiral), each offset re-validated for legality (inside stays inside its own region and seam side; outside stays free). If no legal placement survives, the name can be absent.
- **Leaders:** a domain-colour line with a light casing joins the title underline to a dot on its region edge. The map keeps a straight line when the route is clear. If another title blocks it, the line bends around the oriented text bounds. If the preferred edge point is covered, the map tries nearby vertices on the same region. Panning and zooming keep the connectors aligned with the map.

### 2.3 The globe: per-frame projection (F-33…F-39)

`computeGlobeLabels` (`Markers3D.tsx`) runs **once per data load / viewport-height change** against a *reference* camera (distance 2.8, fov 45°) with a sphere-metric viewport — longitude degrees shrink by `cos(lat)`, latitude is uniform arc. `isFree`/`isWater` come from a precomputed **1° free-space grid** rasterized once from the pack's polygons (unclaimed first, then region/wall overwrite; seam rings unwrapped). Per frame, `projectGlobeLabels` (inside `<Canvas>` via `LabelProjector`) projects each anchor through the camera and:

- culls selected-domain, back-facing (`isFacingCamera`) and off-screen labels;
- applies the zoom gate: apparent extent (`wRad/hRad × pxPerRad × foreshortening g`) must reach 24 px; inside labels additionally need the region to clear the label rect by `INSIDE_FIT` = 1.15× (their degree footprint grows as the camera pulls back);
- re-validates outside placements against the grid (`outsideStillFree` — all 9 rect samples free at the *live* degree footprint);
- Places larger labels first and moves an obstructed callout to nearby free space. A visible outside name has a continuous leader from its underline to a dot on the front-facing region boundary. Each frame the shared screen-space router checks other titles and the label's own lettering. A clear route stays straight. A blocked one bends around the text or connects to another visible point on the same coast.

Globe-specific rules:

- **Seam collapse (F-38):** `placeDomainLabels` returns one placement *per ±180 side* — correct for the flat map where the sides are separate blobs. On the globe both sides are simultaneously visible, so `computeGlobeLabels` keeps **exactly one**: prefer the side the domain's declared `center` sits on, then an inside placement over a callout.
- **No callout whitelist and no font ladder on the globe:** every non-wall domain may place outside at the fixed 11 px base font (`LABEL_FONT_BASE_PX`); wrapped/tilted layouts are on (`text`, `allowRotated`). The map's `CALLOUT_WHITELIST` is map-only.
- **Reference-scale pitfall (F-39):** the reference `pxPerDeg` divides by `LABEL_REF_DISTANCE − 1` (the surface point under the camera axis is distance−1 from the camera, globe radius = 1), not the centre distance — dividing by 2.8 shrank every region ~1.8/2.8 and pushed fitting interiors into callouts.
- Labels render as a DOM overlay (`MarkerLayer`) positioned by `transform` each frame — `aria-hidden`, `pointer-events-none`; the inspector carries the name for assistive tech.

### Author preflight

Start with the region's `id`, `name`, `kind`, `center`, `color` and `tiny` in `domains.json`. Find the matching feature in `map.geojson` and inspect each seam piece, holes, nearby islands and walls. The renderer derives label positions from these rings. The pack has no per-label offset, wrap, minimum zoom or callout switch.

On the flat map, only eight literal IDs can use an outside callout: `manhattan`, `the-eye-of-agamotto`, `spider-island`, `marville`, `new-quack-city`, `westchester`, `the-far-east` and `hala-field`. The lookup uses the domain ID alone. New IDs get the inside search. If a correctly traced new world needs configurable outside labels, that requires a renderer change. The globe allows an outside placement for any non-wall domain. [Map policy and rendering](../../src/views/map/RegionLabels.tsx) · [Globe policy and rendering](../../src/views/globe/Markers3D.tsx)

### Missing interior title

Deselect the region first. On the map, selecting a non-tiny region replaces its ordinary name with an accent plate. Selecting a tiny region highlights its dot and keeps its ordinary label subject to the usual gates. On the globe the plate replaces the ordinary label for either size. Walls have no ordinary title. For a region, compare its actual name width and polygon shape at the same viewport and scale. The map tries upright, wrapped and tilted layouts, including a finer upright search for an inside-only fit. It tries 11 down to 7 CSS px per seam side, then retries at reference zooms 2×, 4× and 8×. The first successful layout stays fixed between resizes. In DevTools check the rendered `g[data-rl="<id>"]`, its `visibility`, text and tspans. A group can exist below either the 24 px extent gate or its validated `data-rl-minzoom`.

At 960×540, Killville fits upright at the floor at 1× after the finer search (F-52). Technopolis still needs zoom at that size (F-48). At 1366×768 both have inside placements at 1×. A whole layer shifted west after resize calls for a different check: resize during initial loading, then compare multiple inside anchors with their own paths. The asynchronous pass computed against the fallback size must yield to the pass for the measured size (F-46). [Placement search](../../src/geo/labels.ts) · [Map resize handling](../../src/views/map/MapView.tsx) · [Real-pack fit and viewport-race tests](../../src/views/map/MapView.test.tsx)

### Tiny marker with no nearby name

A qualifying small region marked `tiny: true` gets a dot-only button at its declared center with a 44×44 CSS px hit area. Its accessible name and ordinary decorative title are separate. Click the dot and confirm the inspector names that ID, close the inspector, then zoom through the label gate. On the globe, face the camera toward the region and move closer: the 24 px apparent extent includes foreshortening, and an inside title also needs room for its text. A dot alone says nothing about whether a callout is legal. [Map markers](../../src/views/map/Markers2D.tsx) · [Globe marker selection and visibility tests](../../src/views/globe/Markers3D.test.tsx)

For a map callout far from its region, compare the rendered name with a nearby landmark. Hala Field and New Quack City exposed two different distances: the search marches from the bounds centre but ranks candidates by distance to the region centre (F-49/F-51). A close centre alone is insufficient. At the first visible scale the map compares single-line and wrapped footprints and prefers nearby free space with a clear connection to the coast. It can use an elongated region's long dimension when the earlier layout is legal. At 960×540 and 1.55×, or 375×812 and 4×, Hala Field belongs in the pocket directly north of its enclave. Its full title should be visible with the edge dot less than 150 screen px away (F-53). [Outside search and wrap choices](../../src/geo/labels.ts) · [Hala Field and New Quack City regressions](../../src/views/map/MapView.test.tsx)

### Title touching an islet

Inspect the full padded text box, including every wrapped line, against the projected rings. Water at the centre and corners can still enclose a small island. On the map `isFreeBox` also checks coastline segments, including rings wholly inside the box. At 960×540 and 1.53×, or 375×812 and 3.93×, look near Doomgard for Manhattan and The Eye of Agamotto. Both names must be visible and clear of land. Pan and increase zoom another 25%, then check both complete names, their leaders and their separate marker buttons. The regression compares the box to **every** occupied ring. [Map footprint checks](../../src/views/map/RegionLabels.tsx) · [Doomgard-area tests (F-54)](../../src/views/map/MapView.test.tsx)

### Truncated or misdirected leader

Trace the **painted polyline** from the title underline to the dot. Match the dot to the projected coast of that same feature ID. Check the full stroke and dot against other lettering, including tilted names. Clipping a line at an obstacle can leave an apparently tidy arrow that ends in open water. The router can bend the line or choose another endpoint on the same coast. [Screen-space routing](../../src/views/map/RegionLabels.tsx)

- **Map (F-42/F-55).** At 960×540 and 2.18×, pan the Marville, New Quack City and The Far East cluster. In each visible group, compare the last `[data-rl-line]` point to `[data-rl-dot]` in group coordinates, then compare it to the same ID's transformed SVG path in screen coordinates. The regression translates by (60, −30) px and tests 1×, the scene zoom and 25% closer. It allows one screen pixel at the coast and checks each segment against neighboring text. [Map endpoint and obstacle tests](../../src/views/map/MapView.test.tsx)
- **Globe (F-42/F-56).** The camera changes the legal route each frame. At 720×450, camera distance 1.6 globe radii, face longitude −47°, latitude −42°, rotate to −42° longitude and back. All three cluster names should remain readable. Each route clears its own letters and its neighbors, reaches its own front-facing coast within one pixel, and ends more than 6 px from the other dots. Face (133°, 42°) and all three titles should disappear. The regression projects source ring segments independently of the router. [Globe rotation and far-side tests](../../src/views/globe/Markers3D.test.tsx)

### Orientation and warm switches

Open each view once, pan or rotate, switch away and return. Visited views stay mounted, the hidden layer becomes inert, and the hidden globe pauses rendering. Map zoom reuses label elements. Check the selected ID and input in the visible view after a warm return. On a production build, hashed assets are cache-first and world data is served from cache while revalidating. If revised names or borders look stale, compare a fresh browser context with the warm return. [View-switch test (F-45)](../../src/App.test.tsx) · [Service worker](../../public/sw.js) · [Performance measurements](performance.md)

The eight-point compass stays north-up on the map. On the globe its markers counter-rotate with camera azimuth. Check clearance with the inspector open and confirm dragging through the compass still reaches the view. At 1.5× on the map, muted coordinate labels appear along the 15° grid; use them as landmarks when reporting displaced titles. Both overlays are decorative and require no pack fields. [Compass behavior (F-47)](../../src/ui/CompassRose.tsx) · [Map graticule (F-50)](../../src/views/map/GraticuleLabels.tsx)

---

## 3. View-layer architecture: what is generic vs view-specific

```
prepareDomain / placeDomainLabels        src/geo/labels.ts      — view-agnostic engine
        │                                        │
        ├─ map:  computeRegionLabels            │  globe: computeGlobeLabels
        │   (RegionLabels.tsx, once @1×)        │   (Markers3D.tsx, once @ref camera)
        │        │                               │        │
        │   placeRegionLabels (per zoom frame)  │   projectGlobeLabels (per r3f frame)
        │   SVG <g data-rl> layer               │   DOM overlay via LabelRegistry
        │                                       │
        └──────── shared helpers ────────────────┘
        labelCollisionOffsets, labelSizePx, rotatedLabelFootprint,
        leaderStrokePads, leaderHitsRect, segmentNearRect,
        routeLeader  (all exported from RegionLabels.tsx;
        the globe imports them from ../map/RegionLabels.tsx — an accepted
        layering quirk, since Markers3D must not import map *view* modules
        but this file is the shared label-metrics home)
```

Rules of thumb:

- **Engine (`labels.ts`)** owns placement *search* only: containment, free-space, seam sides, zoom gate, placement ordering. It returns lon/lat — it never knows pixels beyond the `project`/`pxPerDeg` viewport it is handed.
- **Each view** owns: the `isFree`/`isWater` backing (planar rings vs 1° grid), the compute cadence (once vs per-frame), the de-collision pass, the callout/font policy, and the renderer.
- **Shared helpers** in `RegionLabels.tsx` are the single source for callout metrics and collision offsets so the two views cannot drift visually.
- `pickDomain` (`src/geo/pick.ts`) is for *hit-testing* (clicks, tests, wall tolerance) — never wire it as a label `isFree` (see §4).

---

## 4. Common pitfalls

- **Projection scale varies across regions.** A label's px size is constant while degrees-per-px changes with latitude and projection. The engine already refines with *local* px/deg (`insideAt`, `pxPerDegAt`) — don't pass a single `pxPerDeg` override unless you truly have a uniform scale (the globe deliberately does **not** override it; its tangent-plane `project` gives the right local scale per candidate).
- **Spherical vs planar containment disagree.** `geoContains` (spherical) vs the map's projected even-odd rings can differ near edges and at the seam. Each view picked the one matching what the user sees; don't "fix" one to match the other.
- **Seam duplication is map-only.** `prepareDomain` splits seam-crossing domains into ±180 sides and the map renders one label per side. The globe must collapse to one (F-38) — if you add a third consumer, decide which behaviour it needs.
- **`pickDomain`-backed `isFree` is ~0.7 ms/call → ~8 s per full evaluation at 1×** on the real pack. Always use render-truth proxies: projected planar rings (map) or the precomputed 1° grid (globe).
- **Never run placement or de-collision per frame.** Placements are lon/lat and transform-invariant; per-frame work is project + cull + gate + cheap rect overlap only. Chunk one-shot computes with `setTimeout(0)` yields (map every 4 domains, globe every 8) and honour the `cancelled` callback.
- **Winding:** RFC 7946 ≠ d3 spherical winding. `rewindForD3` fixes it on load, but a polygon covering > a hemisphere breaks regardless — split huge regions at authoring time.
- **jsdom/`act()` gotchas:** `vi.waitFor` inside `act()` deadlocks (React buffers updates until `act` exits) — use a plain sleep inside `act`. jsdom's viewport defaults to 1024 px wide, so `(min-width: 1024px)` media queries match unless stubbed. d3-zoom drags in jsdom need `MouseEvent` without `view` then `defineProperty(view)`.
- **Walls can be lines or filled bands.** They get no ordinary labels (F-40), remain selectable, and use the theme `accent` colour exactly.
- **Bundle budgets:** `npm run build` ends with `scripts/check-bundle-size.ts`. The globe is lazy-loaded as separate `GlobeView-*` chunks counted as `globe`; new code in `src/views/**` affects the wrong chunk if imported eagerly. No new heavy dependencies without triage.
- **Reference images are radioactive:** never commit `documentation/references/*`, never let trace `--out`/overlay output land inside the repo, and check `git diff --cached --name-only` before every commit.
- **Theme tokens drive integrity:** the colour checks read `--color-domain-1…12` and `--color-accent` from `src/themes/<theme>.css`. A theme without domain tokens only gets generic checks — the palette rules then rest on you.
- **Trace determinism cuts both ways:** re-running `extract` reproduces the committed draft byte-for-byte, so unexpected diffs mean the inputs changed — check seeds/masks/calibration first, not the tool.
- **Pre-existing known trace artefacts** (Battleworld): lightened water beside a grid line can read as land (north coast of Doomstadt); the south-west Limbo needed extra seeds for beam-washed land. Expect similar judgement calls on a new map — that's what the `CHECK` flags and `islets` diagnostics are for.

---

## 5. New-world checklist (labels & geometry focus)

Use the [file-by-file authoring checklist](adding-a-world.md#checklist) and its [fixture walkthrough](adding-a-world.md#fixture-walkthrough). In execution order, the geometry/label-relevant spine is:

1. **Slug + reference image** — kebab-case slug everywhere; `documentation/references/<slug>.<ext>` local-only, git-ignored, copied into worktrees.
2. **Trace inputs** — `calibrate --world <slug>` exits 0; hand-write `seeds.json` (one seed per edge-split side and per discoloured patch; `masks` for label art over water); `extract --all` to a temp path until stderr `CHECK` flags are expected-only.
3. **Hand-correct** in geojson.io → save as `public/data/<slug>/map.geojson`. Preserve `Feature.id` = domain id, three kinds only, ±180 `MultiPolygon` cuts exactly at the seam, wall geometry matching the barrier, `unclaimed-<n>` ids.
4. **Data pack** — `world.json` (manifest contract), `domains.json` (`planet` = slug, `version: 1`, legend numbers `1..legendSize`, `center` inside geometry, palette colours, `tiny` only where earned), `map.geojson`.
5. **Registry** — one line each in `WORLDS` and `WORLD_NAMES` (`src/worlds/registry.ts`).
6. **Theme** — reuse or new `src/themes/<theme>.css` + spec at `documentation/specs/worlds/<slug>/AESTHETICS.md`; new theme needs its `@import` in `src/index.css`.
7. **Integrity** — `npx vitest run src/data src/worlds src/themes` must pass for the new pack automatically.
8. **Labels sanity in the browser** — `/?world=<slug>` and `&view=map`: check interior titles at their validated zoom and outside titles against the adjacent coast, walls unlabelled, tiny domains get dot markers, seam domains labelled once per side on the map and once total on the globe.
9. **Verify** — `npm run lint`, `npm run typecheck`, `npm test`, `npm run build` (bundle check included), targeted then full e2e; CI is the gate.
10. **PR** — only the files on the never-change list stay untouched; no images staged; `Closes #<issue>`.
