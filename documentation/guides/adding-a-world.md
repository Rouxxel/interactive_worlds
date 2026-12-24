# Adding a world

This guide takes a new fictional world from a reference map to a merged pull request. It is written for the project owner and for AI agents. Follow the steps in order: each one names the exact files it touches. The checklist at the end sums them up.

The contract behind it is ARCHITECTURE.md §5 "Worlds" ([`documentation/specs/ARCHITECTURE.md`](../specs/ARCHITECTURE.md)) and the PRD section "Delta: Multi-world readiness" ([`documentation/specs/PRD.md`](../specs/PRD.md)). In short, a world is **data, one registry line and a theme**. Views, UI components, the store, the loader, the schema and the tests are generic, and they pick the new world up by themselves.

For the *why* behind the geometry rules and the full label-system contract (placement order, callout whitelist, per-view behaviour, pitfalls), read [`world-geometry-and-labels.md`](world-geometry-and-labels.md) — the playbook distilled from building Battleworld.

Two worked examples are used throughout:

- **Battleworld** (`public/data/battleworld/`): the real, registered world, with 41 domains and its own `battleworld` theme.
- **The sample fixture world** (`tests/fixtures/worlds/sample/`): four synthetic domains that cover the edge cases: a domain split at ±180°, a tiny domain, a wall and one unclaimed area. Tests inject it, and it is never registered in production. It is the smallest complete pack, so copy its shape when you start.

## What a new world touches

| Add or change | File |
| --- | --- |
| Add (local only, never committed) | `documentation/references/<slug>.jpeg` (or `.jpg`, `.png`) |
| Add | `tools/trace/worlds/<slug>/calibration.json`, `tools/trace/worlds/<slug>/seeds.json` |
| Add | `public/data/<slug>/world.json`, `public/data/<slug>/domains.json`, `public/data/<slug>/map.geojson` |
| Change: two entries | `src/worlds/registry.ts` (`WORLDS` and `WORLD_NAMES`) |
| Add a new theme, **or** change one selector line to reuse a theme | `src/themes/<theme>.css` |
| Change: one `@import` line (new theme only) | `src/index.css` |
| Add | `documentation/specs/worlds/<slug>/AESTHETICS.md` |
| Change: one line (recommended) | `README.md`: the Disclaimer, when the world comes from another rights holder |

Everything that must **never** change is listed in [What must never change](#what-must-never-change).

## Step 1: Choose the slug

The slug is the world's id. It must match `SLUG_PATTERN` in `src/data/schema.ts`: lowercase letters and digits, with single hyphens between words (`/^[a-z0-9]+(-[a-z0-9]+)*$/`). Examples: `strangereal`, `toril`, `new-world`.

The same slug, spelled the same way, appears in all of these places:

| Place | Example for `new-world` |
| --- | --- |
| Reference image | `documentation/references/new-world.png` |
| Trace inputs | `tools/trace/worlds/new-world/` |
| Data pack folder | `public/data/new-world/` |
| `world.json` | `"slug": "new-world"` |
| `domains.json` | `"planet": "new-world"` |
| Registry | `export const WORLDS = ["battleworld", "new-world"] as const;` |
| Theme selector | `[data-world="new-world"]` |
| Theme spec | `documentation/specs/worlds/new-world/AESTHETICS.md` |
| URL | `/?world=new-world` |

Do not use `sample`. The fixture world uses it, and `src/worlds/registry.test.ts` fails if `sample` is ever registered.

## Step 2: Place the reference image (local only)

1. Save the reference map as `documentation/references/<slug>.jpeg`, `.jpg` or `.png`. The trace tool uses the first of these that exists. PNGs must be 8-bit and non-interlaced.
2. Confirm that git ignores it (`.gitignore` already lists `documentation/references/`):

   ```sh
   git check-ignore -v documentation/references/<slug>.png
   ```

   The command must print the `.gitignore` rule. If it prints nothing, stop and fix `.gitignore` first.
3. Rules for every world:
   - The image is third-party artwork. Never commit it, never copy it into `src/` or `public/`, and never ship its pixels in any output. The repo holds only numbers traced from it.
   - Before every commit, check that no image is staged: `git diff --cached --name-only`.
   - All lore is original prose (see Step 5). The world's IP notice goes in `world.json` `credits`.
4. A fresh worktree omits ignored files. If tracing there, copy the reference into its ignored reference folder.

## Step 3: Trace the map

The full workflow is in [`tools/trace/README.md`](../../tools/trace/README.md), especially the section "Tracing a new world". `--world <slug>` may come before or after the command, and it defaults to `battleworld`, so never leave it out for a new world.

1. **Calibrate.** This writes `tools/trace/worlds/<slug>/calibration.json`:

   ```sh
   npm run trace -- calibrate --world <slug>
   ```

   Exit code `0` means the correction mesh is within tolerance. Exit code `1` means it is not (`"withinTolerance": false`): read the printed grid counts and worst crossings before going on. Exit code `2` means a file is missing, and the message names the path it expected. The detector expects the same kind of drawing as Battleworld: an oval map with a light lat/lon grid. If the new map is drawn differently, raise it through triage. Do not patch `tools/trace/trace.ts` inside the world's PR.
2. **Write the seeds.** Create `tools/trace/worlds/<slug>/seeds.json` by hand, with `scale` and one `features` entry per domain id, per unclaimed area (`unclaimed-<n>`) and per wall. Use `tools/trace/worlds/battleworld/seeds.json` as the example. Domains split by the map edge get one seed per edge, and patches of a different colour get one seed each.
3. **Extract** a draft to a folder outside the repo. The tool refuses to write into `public/` and `src/`:

   ```sh
   npm run -s trace -- extract --all --world <slug> --out <temp>/<slug>.geojson
   ```

   Tune seeds and tolerances until the stderr summary has no unexpected `CHECK` flags.
4. **Hand-correct in [geojson.io](https://geojson.io).** Fix the borders by eye against the reference, keep every `Feature.id` equal to its domain id, and split domains that cross the antimeridian or the map edge into MultiPolygons (see Step 6).
5. Save the corrected file as `public/data/<slug>/map.geojson`. Commit it together with `calibration.json` and `seeds.json`. The draft and the image stay uncommitted.

## Step 4: Write `public/data/<slug>/world.json`

`world.json` is the manifest, validated by `WorldManifestSchema` in `src/data/schema.ts`. Every field except `projection` and `rumouredRegions` is required, and every string must be non-empty.

| Field | Type | Rule | Battleworld value |
| --- | --- | --- | --- |
| `slug` | string | The slug from Step 1. It must equal the folder name | `"battleworld"` |
| `name` | string | Display name. Used on the world switcher button and in error text | `"Battleworld"` |
| `title` | string | Header title. Use `INTERACTIVE WORLDS // <NAME>`: the header splits it at the last `// `, and narrow screens show only the part after it | `"INTERACTIVE WORLDS // BATTLEWORLD"` |
| `bootLine` | string | Loading text, shown once the manifest has loaded. Use `ACQUIRING <NAME>…`, with the single ellipsis character `…` (U+2026) | `"ACQUIRING BATTLEWORLD…"` |
| `universe` | string | The source universe | `"Marvel — Secret Wars (2015)"` |
| `legendSize` | integer ≥ 1 | Exactly the number of entries in `domains.json`, walls included. Legend numbers must be exactly `1..legendSize` | `41` |
| `defaultView` | `"globe"` or `"map"` | The view a visitor lands on. The URL leaves out `view=` when it equals this value | `"globe"` |
| `theme` | slug | The theme id: the file `src/themes/<theme>.css`. It may name an existing theme (Step 8) | `"battleworld"` |
| `credits` | string | Reference and IP notice: unofficial, not affiliated, who owns the names, and that no artwork is included | see `public/data/battleworld/world.json` |
| `projection` | object, optional | Reserved for 2D map projection hints. No view reads it yet, so leave it out | (absent) |
| `rumouredRegions` | array, optional | Places named in the lore that have no geometry: `{ "name", "summary" }` objects. The domain list shows them as a text-only "Rumoured regions" group | see `public/data/battleworld/world.json` |

The Battleworld manifest, as shipped:

```json
{
  "slug": "battleworld",
  "name": "Battleworld",
  "title": "INTERACTIVE WORLDS // BATTLEWORLD",
  "bootLine": "ACQUIRING BATTLEWORLD…",
  "universe": "Marvel — Secret Wars (2015)",
  "legendSize": 41,
  "defaultView": "globe",
  "theme": "battleworld",
  "credits": "Unofficial fan recreation. Not affiliated with or endorsed by Marvel. Battleworld and the names of its domains belong to their respective owners. The map is an original vector recreation, and no Marvel artwork is included."
}
```

The sample fixture (`tests/fixtures/worlds/sample/world.json`) shows a world that reuses another theme and opens on the 2D map:

```json
{
  "slug": "sample",
  "name": "Sample World",
  "title": "INTERACTIVE WORLDS // SAMPLE WORLD",
  "bootLine": "ACQUIRING SAMPLE WORLD…",
  "universe": "Test fixture (original, synthetic)",
  "legendSize": 4,
  "defaultView": "map",
  "theme": "battleworld",
  "credits": "Synthetic test fixture. Every name and shape in this pack is original and exists only to exercise the world data layer in tests."
}
```

Save every data file as UTF-8 without a BOM, so that `—` and `…` survive intact.

## Step 5: Write `public/data/<slug>/domains.json`

The file is validated by `DomainsFileSchema` in `src/data/schema.ts`. Its top level is:

```json
{ "planet": "<slug>", "version": 1, "domains": [ … ] }
```

`planet` equals the slug, and `version` is always `1`. There is one entry in `domains` per legend entry. Walls count, and unclaimed areas do not.

| Field | Required | Rule |
| --- | --- | --- |
| `id` | yes | A slug, unique in the file, equal to its `Feature.id` in `map.geojson`. Ids stay stable, because deep links use them (`?domain=<id>`) |
| `legendNumber` | yes | An integer. Together the legend numbers are exactly `1..legendSize`: no gaps, no duplicates |
| `name` | yes | Display name |
| `kind` | yes | `"region"` (an area) or `"wall"` (a line or filled barrier) |
| `ruler` | no | Ruler, if known |
| `sourceUniverse` | no | The universe or story the domain comes from |
| `summary` | yes | Original lore, **40–120 words** (see the lore rules below) |
| `tags` | yes | An array of non-empty strings. It may be empty |
| `color` | yes | Lowercase `#rrggbb`. Regions use one of the theme's `domain-1…12` values, and walls use the theme's `accent` (see the colour rules below) |
| `center` | yes | `{ "lat": …, "lon": … }` in degrees. Labels and focus use it. It must lie inside the region (for a MultiPolygon, inside one of its parts). For a line wall use a center within 1° of the line. A filled wall contains its center |
| `notableCharacters` | no | An array of non-empty strings. The inspector shows them as a "Notable characters" row |
| `notableLocations` | no | An array of non-empty strings |
| `tiny` | no | `true` only for a region too small to click reliably: under 0.25 % of the sphere. Tiny domains get a 44 × 44 px dot-only button with the domain’s accessible name in both views |
| `loreStatus` | yes | `"unverified"` until a human has reviewed the summary, then `"verified"` |

An example entry from the sample fixture. It is a tiny island next to a larger region, so it needs a different colour:

```json
{
  "id": "the-lantern-isle",
  "legendNumber": 3,
  "name": "The Lantern Isle",
  "kind": "region",
  "summary": "A rocky islet off the eastern shore of Glasswater, crowned by a lighthouse that has burned without pause for longer than anyone has kept records. …",
  "tags": ["Fixture", "Island"],
  "color": "#8b3fc4",
  "center": { "lat": 0.75, "lon": 30.75 },
  "tiny": true,
  "loreStatus": "unverified"
}
```

**Lore rules**

- Write every summary yourself, in 40–120 words. Never copy or closely paraphrase wikis, comics or other sources. Names of places and rulers are fine. Prose is not.
- New entries always start as `"loreStatus": "unverified"`. Only the project owner sets `"verified"`, after a review.

**Colour rules**

- Regions whose borders come within 0.2° of each other never share a colour. Battleworld spreads 40 regions over 12 tokens, so reuse tokens between domains that are far apart.
- The `accent` colour (Battleworld: `#e10600`) is reserved for selection, the selection pulse, walls and alerts. No region uses it, or any hue within ±25° of it (the "red band").
- Walls use the `accent` value exactly.
- For a theme whose `src/themes/<theme>.css` declares `--color-domain-*` tokens (Step 8), the integrity tests enforce all of this: they read the palette and `--color-accent` from that file. For a theme without domain tokens, only the neighbour rule is checked, and the rest is up to you.

## Step 6: Check `public/data/<slug>/map.geojson`

The map is an RFC 7946 `FeatureCollection`, validated by `PlanetFeatureCollectionSchema` in `src/data/schema.ts`. Every feature is one of the three kinds below, and `properties` holds only `kind`.

| Kind | `id` | Geometry | `domains.json` entry |
| --- | --- | --- | --- |
| `region` | the domain id | `Polygon` or `MultiPolygon` | exactly one, with `kind: "region"` |
| `wall` | the domain id | `LineString`, `MultiLineString`, `Polygon` or `MultiPolygon` | exactly one, with `kind: "wall"` |
| `unclaimed` | `unclaimed-<n>` (`unclaimed-1`, `unclaimed-2`, …) | `Polygon` or `MultiPolygon` | none. It has no legend number and draws as hatched land |

Geometry rules:

- Coordinates are `[lon, lat]` in degrees, with lon in −180…180 and lat in −90…90.
- Rings are closed (the first position repeats at the end) and have at least 4 positions. Lines have at least 2 positions.
- **Winding:** either direction is accepted. `rewindForD3` (`src/geo/winding.ts`) rewinds every polygon on load so that d3 draws the smaller area. As a result, no single polygon may cover more than a hemisphere: split a huge region into parts.
- **The antimeridian and the map edge:** a domain that crosses ±180° becomes a `MultiPolygon` with one part on each side, both cut exactly at `180` and `-180`. A single ring that jumps from 179 to −179 would wrap around the whole globe. The sample fixture's `ember-reach` is the model:

  ```json
  "geometry": {
    "type": "MultiPolygon",
    "coordinates": [
      [[[170, 0], [180, 0], [180, 20], [170, 20], [170, 0]]],
      [[[-180, 0], [-170, 0], [-170, 20], [-180, 20], [-180, 0]]]
    ]
  }
  ```

- Land polygons (regions and unclaimed areas) must not overlap by more than 0.01 % of the smaller one.
- Battleworld's Shield is a filled polygon wall. The sample's `the-hollow-wall` is a `LineString` from `[-100, -20]` to `[-100, 20]`.

## Step 7: Register the world

Add the slug to `WORLDS` and its name to `WORLD_NAMES` in `src/worlds/registry.ts`. This is the only TypeScript change a world needs:

```ts
export const WORLDS = ["battleworld", "new-world"] as const;

export const WORLD_NAMES: Readonly<Record<WorldSlug, string>> = {
  battleworld: "Battleworld",
  "new-world": "New World",
};
```

- The name must equal `world.json` `name` exactly: `src/worlds/registry.test.ts` fails otherwise, and TypeScript fails if a slug has no name.

- Leave `DEFAULT_WORLD` as `"battleworld"` unless the owner asks for a new default. If it does change, also change `data-world="battleworld"` on the `<html>` tag of `index.html` (`src/themes/themes.test.tsx` checks the two against each other), and the `theme-color` meta tag if the new theme's `bg` differs.
- There is no runtime discovery: a pack in `public/data/` that is not in `WORLDS` is never loaded.

## Step 8: Theme the world

"The UI changes based on the universe the world comes from": every world ships exactly one theme. You can reuse a theme or create a new one.

### Option A: reuse an existing theme

Set `"theme": "<existing-theme-id>"` in `world.json`, then add the world's selector to that theme's rule in `src/themes/<existing-theme-id>.css`:

```css
[data-world="battleworld"],
[data-world="new-world"] {
  /* …unchanged… */
}
```

Without this line the world loads with the neutral grey defaults, and `src/themes/themes.test.tsx` fails. Still write the world's spec, `documentation/specs/worlds/<slug>/AESTHETICS.md`, even if it is short and only points at the theme it reuses.

### Option B: create a new theme

1. **Write the spec first:** `documentation/specs/worlds/<slug>/AESTHETICS.md`. Copy the structure of `documentation/specs/worlds/battleworld/AESTHETICS.md`: the same section numbers as the shared [`documentation/specs/AESTHETICS.md`](../specs/AESTHETICS.md), §1 intent and references from the universe, §2 a token table in the format `` | `bg` | `#0a0a0a` | Role | ``, §3 font families, §8 measured contrast ratios and §9 the world's own Hard Don'ts. The shared spec still applies in full: layout, spacing, type scale, components, motion and the accessibility floor are the same for every world.
2. **Create `src/themes/<theme>.css`.** Use `src/themes/battleworld.css` as the template. It is unlayered, and it holds one rule scoped to `[data-world="<slug>"]` that sets **every** token below, and nothing else:

   - Chrome colours: `--color-bg`, `--color-surface`, `--color-elevated`, `--color-text`, `--color-text-on-accent`, `--color-text-muted`, `--color-accent`, `--color-accent-hover`, `--color-accent-dim`, `--color-danger`, `--color-warning`, `--color-warning-bg`, `--color-success`, `--color-border`, `--color-ring`.
   - Map colours: `--color-water`, `--color-graticule`, `--color-domain-border`, `--color-unclaimed`, `--color-unclaimed-hatch`.
   - Domain fills: `--color-domain-1` through `--color-domain-12`, which must be 12 distinct colours.
   - Font families: `--font-display`, `--font-mono`, `--font-body`.

   These names come from the `@theme static` block in `src/index.css`. The test fails on any of them left out ("tokens left at the neutral default") and on any name that is not in that block ("is not an index.css token"). Do not add new token names, and do not touch the shared type scale, spacing or radii. Write colours as lowercase hex.
3. **Import it in `src/index.css`**, next to the existing import:

   ```css
   @import "./themes/battleworld.css";
   @import "./themes/<theme>.css";
   ```

   The integrity suite reads the palette from this file (`src/data/worldIntegrity.ts` parses `--color-domain-1…12` and `--color-accent`), so there is no second copy to update: it checks that the palette has 12 distinct tokens outside the red band, that every region uses a palette token and that every wall uses the accent.

4. **Fonts:** prefer system font stacks or the fonts already installed (`@fontsource/rajdhani`, `@fontsource/jetbrains-mono`). A new font package is a new dependency, so raise it through triage first, update `documentation/specs/TECH_STACK.md` and keep within the bundle budget.

Palette rules for every theme:

- Neighbouring domains differ in colour (Step 5). The theme needs enough distinct fills for this, which is why there are 12.
- `accent` is reserved for selection, walls, focus and alerts. Domain fills keep clear of it: no hue within ±25°.
- The fills keep readable contrast against `domain-border` and `bg`, and `text-on-accent` is at least 4.5:1 on `accent` (shared spec §2 and §8). Record the measured ratios in the world's spec, §8.

## Step 9: The world switcher

`WorldSwitcher` (`src/ui/WorldSwitcher.tsx`, rendered by `src/ui/Header.tsx`) shows nothing while fewer than two worlds are registered. It appears automatically in the header once `WORLDS` has two or more entries, with no code change:

- The button shows the current world's `world.json` `name` once the world has loaded.
- The menu lists every registered world as a `{ slug, name }` pair (`REGISTERED_WORLDS`), with the real names from `WORLD_NAMES` (Step 7), so no other world's `world.json` is fetched up front.
- Picking a world navigates to `?world=<slug>` (the default world without the parameter), drops `?domain=` and keeps a valid `view`.

## Step 10: Tests that pick the world up automatically

Do not edit any test. Once the slug is in `WORLDS`, these suites run for the new world as well:

| Suite | What it checks for every registered world |
| --- | --- |
| `src/data/integrity.test.ts` (with `src/data/worldIntegrity.ts`) | All three files exist; the contract (slug and planet equal the folder, `legendSize`, legend numbers `1..legendSize`, unique ids, every feature paired with one domain); geometry (area below 2π, centers inside, no overlaps); summaries of 40–120 words with a `loreStatus`; neighbour colours; tiny domains; theme palette rules (read from the theme file; only for themes that declare `--color-domain-*` tokens) |
| `src/themes/themes.test.tsx` | The theme file is imported in `src/index.css`, it contains `[data-world="<slug>"]` and it overrides every themed token with declared names only |
| `tests/e2e/domains.spec.ts` | Every domain end to end: the globe deep link, a keyboard pick from the domain list and the map deep link (`?world=<slug>` for every world except the default) |

`src/worlds/registry.test.ts` keeps proving, with the sample fixture, that a second world loads through `loadWorld` and passes the same integrity suite.

## Step 11: Verify

Run these from the repo root. Each must pass before you open the PR:

```sh
npm run lint
npm run typecheck
npx vitest run src/data src/worlds src/themes   # fast check of the world's data, registry and theme
npm test                                        # the full unit and integrity suite
npm run build                                   # typecheck, production build, bundle-size check
npm run test:e2e                                # Playwright; needs `npx playwright install chromium` once
```

On a slow machine, run the targeted e2e file only (`npx playwright test tests/e2e/domains.spec.ts`) and leave the full run to CI.

For a registered pack, start the dev server (`npm run dev -- --port 5197 --strictPort`) and open `/?world=<slug>`. The manifest sets the default view. Use the view toggle to visit both. Check the header title, theme colours, wall and switcher before the label checks below.

### Fixture walkthrough

From a clean checkout with the locked dependencies installed (`npm ci`), run:

```sh
npx --no-install vitest run src/worlds/registry.test.ts src/data/integrity.test.ts src/geo/labels.test.ts src/views/map/MapView.test.tsx src/views/globe/Markers3D.test.tsx
```

1. Inspect the [sample pack](../../tests/fixtures/worlds/sample). Its default view is the map. Ember Reach spans both map edges, Glasswater borders The Lantern Isle, The Hollow Wall is a line, and `unclaimed-1` has no domain entry. The registry test injects this pack, loads four domains and checks that The Lantern Isle is the only tiny region. Integrity checks exercise the seam, IDs, geometry and palette. The fixture stays out of the production registry. [Registry checks](../../src/worlds/registry.test.ts) · [Integrity checks](../../src/data/integrity.test.ts)
   In a browser walkthrough with the same fixture injected, the 1440×900 map at 1× showed Glasswater once and Ember Reach on both sides. The Hollow Wall had no ordinary name. The Lantern Isle’s ordinary title was hidden, but clicking its 44 px dot selected the island. At 375×812 the map panned and exposed graticule coordinates after zooming in. The globe supported rotation, and map → globe → map → globe kept both visited layers mounted.
2. Use the renderer tests in the same command for dense geometry the sample lacks. Compare Killville with Technopolis at 960×540 and 1366×768, then use Hala Field and the Doomgard pair at desktop and portrait sizes. Compare rendered text and selection, then follow the line to the coast after panning, zooming and rotating. The exact transforms and camera settings are in [the label troubleshooting guide](world-geometry-and-labels.md#missing-interior-title).
3. For your registered world, repeat at 375×812 and 1440×900 and resize while the initial map is loading. Record the viewport in CSS pixels, zoom or camera direction, region ID and observed name or endpoint. Switch map → globe → map → globe and verify that the active view still accepts clicks, zoom or rotation. [Orientation and warm switches](world-geometry-and-labels.md#orientation-and-warm-switches)

## Step 12: Open the pull request

1. Create a branch, for example `feat/world-<slug>`.
2. Confirm that no image is staged: `git diff --cached --name-only` must not list any `.jpeg`, `.jpg` or `.png` from `documentation/references/`.
3. Commit only the files from [What a new world touches](#what-a-new-world-touches).
4. Open the PR with the checklist below in its description and `Closes #<issue>` if there is one. Wait for green CI, which runs lint, typecheck, unit, e2e and build.

## What must never change

These parts are generic. If adding a world seems to need a change here, that is a bug in the generic layer: raise it through Triage Mode instead of patching it inside the world's PR (ARCHITECTURE.md §5.8).

- `src/views/**`: the globe and map renderers.
- `src/ui/**`: header, switcher, inspector, list, loading and error states.
- `src/state/**`: the store and the URL sync. Also `src/geo/**` and `src/App.tsx`.
- `src/data/schema.ts` and `src/data/loadPlanet.ts` (the loader).
- Tests: `src/**/*.test.ts(x)`, `tests/e2e/**`, `tests/fixtures/**`.
- `tools/trace/trace.ts`, other worlds' packs, themes and trace inputs, and the shared `documentation/specs/AESTHETICS.md`.

## Troubleshooting

### Errors from `loadWorld`

`loadWorld` (`src/data/loadPlanet.ts`) rejects with a `PlanetLoadError`. The app then shows its error state, and the message is in the browser console and in the Vitest output.

| Message | Cause and fix |
| --- | --- |
| `"<slug>" is not a registered world` | The slug is not in `WORLDS`, or does not match the slug pattern. Fix the registry entry (Step 7) |
| `Request for /data/<slug>/world.json failed with HTTP 404` (kind `network`) | The folder or file name is wrong. It must be exactly `public/data/<slug>/world.json`, `domains.json` and `map.geojson` |
| `/data/<slug>/… is not valid JSON` (kind `parse`) | A JSON syntax error: a trailing comma, a comment or an unescaped quote. Run the file through a JSON validator |
| `… does not match the data contract:` followed by a field path | A schema error. Common ones: an uppercase or 3-digit `color` (must be lowercase `#rrggbb`); a missing `loreStatus`, `tags` or `summary`; an id that is not a slug; a lon outside ±180 (often a ring that crosses the antimeridian); a ring with fewer than 4 positions; a `properties.kind` other than `region`, `wall` or `unclaimed`; an unclaimed id that is not `unclaimed-<n>`; `version` not `1`; `defaultView` not `globe` or `map` |
| `…world.json declares slug "x", expected "<slug>"` | `world.json` `slug` differs from the folder name |
| `…domains.json declares planet "x", expected "<slug>"` | `domains.json` `planet` differs from the folder name |
| `…declares legendSize N, but …domains.json lists M domains` | Make `legendSize` equal to the number of entries in `domains.json`, walls included and unclaimed areas excluded |
| `…"<id>" has legendNumber N, above legendSize M` | Renumber the domains as exactly `1..legendSize` |
| `…uses legendNumber N more than once` | Two entries share a legend number |
| `…contains the domain id "<id>" more than once` | Two entries share an id |

### Failures in the integrity suite (`src/data/integrity.test.ts`)

| Message | Cause and fix |
| --- | --- |
| `<slug>/world.json does not match WorldManifestSchema` (and the same for `domains.json` and `map.geojson`) | A schema error, as above. Compare the file with Steps 4 to 6 |
| `world.json slug "x" is not the folder "<slug>"`, `domains.json planet "x" is not the folder "<slug>"` | Use the same slug everywhere (Step 1) |
| `legendSize N, but M domains`, `legend numbers [...] are not 1..N` | Fix `legendSize` or renumber the domains |
| `duplicate domain id …`, `duplicate feature id …`, `duplicate legend number …` | Make each one unique. An edge-split domain is **one** `MultiPolygon` feature, not two features with the same id |
| `feature <id> (region) has no domain`, `domain <id> has no feature` | Ids in `map.geojson` and `domains.json` must match one to one (unclaimed areas excepted). Check for typos |
| `feature <id> is a wall, its domain a region` | `properties.kind` and the domain's `kind` differ |
| `<id> has a polygon of area …` | The polygon covers more than a hemisphere after rewinding. Usually a ring crosses ±180° (split it at the antimeridian, Step 6), is self-intersecting, or is a genuinely huge region that must be split into parts |
| `<id> center lies outside its geometry` | Move `center` inside the region. For a crescent or edge-split shape, pick a point inside one part |
| `<id> center is N° off its wall` | Move the wall's `center` onto its line (within 1°) |
| `<a> / <b>` (overlap test) | The two land polygons overlap. Fix the shared border in geojson.io so the polygons only touch |
| `<a> / <b> (#rrggbb)` (neighbour colour test) | Two regions that touch share a colour. Give one of them another palette token (a tiny island next to its mainland is the classic case) |
| `<id> is tiny but covers N % of the sphere`, `<id> is tiny but not a region` | Remove `tiny` from large regions and from walls |
| `<id> summary has N words` | Rewrite the summary to 40–120 words |
| `<id> colour #… is not a palette token` | Use one of the `--color-domain-1…12` values of `src/themes/<theme>.css` (the suite reads them from that file) |
| `<id> colour #… is in the red band` | The fill is too close to `accent`. Choose another token |
| `wall <id> is #…, not the accent #…` | Set the wall's `color` to the theme's `accent` |
| A timeout in the overlap test | The grid check scales with the pack (about 10 s for Battleworld's 41 domains, limit 60 s). Simplify over-detailed rings: trace output is already simplified to 0.1° |

### Failures in the theme suite (`src/themes/themes.test.tsx`)

| Failure | Fix |
| --- | --- |
| `imports a theme file for <slug> that is scoped to its slug` | Add `@import "./themes/<theme>.css";` to `src/index.css`, and `[data-world="<slug>"]` to that theme's rule (Step 8) |
| `Missing or empty ./<theme>.css` | `world.json` `theme` names a file that does not exist in `src/themes/` |
| `tokens left at the neutral default` | The theme file is missing one of the tokens listed in Step 8, Option B |
| `--x is not an index.css token` | The theme file declares a name that is not in `src/index.css`. Remove it or fix the typo |
| `themes the page with the default world before any script runs` | `DEFAULT_WORLD` changed but `index.html` did not (Step 7) |

### Other symptoms

- **`src/worlds/registry.test.ts`: `never lists the fixture world`**: `sample` was added to `WORLDS`. That slug belongs to the test fixture. Choose another one.
- **The world loads in grey:** the theme's selector does not include `[data-world="<slug>"]` (Step 8).
- **A domain draws as a band around the whole globe, or the whole globe fills in:** a ring crosses the antimeridian without being split (Step 6).
- **An edge-split domain shows the `CHECK` flag in the trace summary, or only one half appears:** give it one seed per map edge in `seeds.json` and keep both parts in one `MultiPolygon` feature.
- **A domain cannot be clicked reliably:** if it covers less than 0.25 % of the sphere, mark it `"tiny": true` to give it a selectable dot.
- **The switcher does not appear:** fewer than two slugs are in `WORLDS`.
- **Mojibake (`â€"` instead of `—`):** the file was saved in a legacy code page. Re-save it as UTF-8 without a BOM.

## Checklist

- [ ] Slug chosen (Step 1), lowercase kebab-case, not `sample`, identical in every place.
- [ ] Reference at `documentation/references/<slug>.<ext>`, confirmed git-ignored, never staged (Step 2).
- [ ] `tools/trace/worlds/<slug>/calibration.json` (calibrate exits `0`) and `seeds.json` written. Draft extracted outside the repo and hand-corrected (Step 3).
- [ ] `public/data/<slug>/world.json` with every required field, `legendSize` equal to the domain count and `credits` filled in (Step 4).
- [ ] `public/data/<slug>/domains.json`: `planet` is the slug, `version: 1`, legend numbers `1..legendSize`, original 40–120-word summaries, `loreStatus: "unverified"`, palette colours, walls in the accent, `tiny` only on small regions (Step 5).
- [ ] `public/data/<slug>/map.geojson`: ids match the domains, three kinds only, antimeridian splits, wall geometry matching the barrier, `unclaimed-<n>` ids, no overlaps (Step 6).
- [ ] `src/worlds/registry.ts`: the slug added to `WORLDS` and its `world.json` `name` to `WORLD_NAMES` (Step 7).
- [ ] Theme: the selector added to a reused theme, **or** a new `src/themes/<theme>.css` with every token and its `@import` in `src/index.css` (Step 8).
- [ ] `documentation/specs/worlds/<slug>/AESTHETICS.md` written (Step 8).
- [ ] `README.md` Disclaimer covers the new rights holder, if there is one.
- [ ] No file on the never-change list touched.
- [ ] `npm run lint`, `npm run typecheck`, `npm test`, `npm run build` and the e2e tests pass. Both views checked in the browser (Step 11).
- [ ] Complete the [author preflight](world-geometry-and-labels.md#author-preflight) and [fixture walkthrough](#fixture-walkthrough). Check [missing interior titles](world-geometry-and-labels.md#missing-interior-title) and [tiny-marker selection and nearby names](world-geometry-and-labels.md#tiny-marker-with-no-nearby-name) at small and large viewports and after resize.
- [ ] Check [islet clearance](world-geometry-and-labels.md#title-touching-an-islet) and [leader endpoints](world-geometry-and-labels.md#truncated-or-misdirected-leader) after pan, zoom and rotation. Check [orientation and warm switches](world-geometry-and-labels.md#orientation-and-warm-switches) in both views.
- [ ] PR opened with this checklist, no images staged, CI green (Step 12).

---

## Adding a sub-map

A sub-map is a flat 2D district map for one domain, opened from the inspector. It lives entirely in `public/data/<world-slug>/submaps/<domain-id>/` and is wired through data only — no code changes needed once the data files are in place.

### Prerequisites
- The domain is already in `domains.json` with a kebab-case `id`.
- A reference image of the domain's internal geography exists at `documentation/references/<slug>-<domain-id>.<ext>` (local only, never committed).

### Step 1 — Flag the domain

In `public/data/<slug>/domains.json`, add `"submap": true` to the domain entry:

```json
{ "id": "manhattan", "submap": true, … }
```

### Step 2 — Write the sub-map config (`submap.json`)

Create `public/data/<slug>/submaps/<domain-id>/submap.json`:

```json
{
  "domainId": "manhattan",
  "name": "Manhattan",
  "layers": [
    { "id": "surface", "name": "SURFACE" },
    { "id": "below",   "name": "BELOW"   }
  ],
  "districts": [
    {
      "id":          "manhattan-616",
      "name":        "Manhattan (Earth-616)",
      "layer":       "surface",
      "universe":    "Earth-616",
      "summary":     "Original summary, 40–120 words, not copied from wikis.",
      "color":       "#2b7cb8",
      "loreStatus":  "unverified"
    }
  ]
}
```

Rules:
- `domainId` matches the domain's `id` slug exactly.
- `layers[0]` is the default layer; it is omitted from the URL.
- Each district `id` is a unique kebab-case slug within the sub-map.
- Neighbouring districts (sharing a border in the GeoJSON) must differ in `color`.
- Nothing in the sub-map uses the `accent` red (`#e10600`).
- `tiny: true` on districts whose bounding box is below the 44 px hit-target threshold (same rule as domains).
- `loreStatus: "unverified"` on every new entry; flip to `"verified"` after the user reviews the content.

### Step 3 — Trace the planar geometry

Add a crop config at `tools/trace/worlds/<slug>/submaps/<domain-id>.json`:

```json
{
  "crop": { "x": 1420, "y": 740, "width": 460, "height": 340 },
  "layers": ["surface", "below"],
  "seeds": [
    { "id": "manhattan-616", "layer": "surface", "pixel": [220, 170], "tolerance": 20 },
    { "id": "below",         "layer": "below",   "pixel": [220, 300], "tolerance": 20 }
  ]
}
```

Then run:

```
npm run trace -- extract --world <slug> --submap <domain-id> --out /tmp/<domain-id>.geojson
```

Inspect the draft in [geojson.io](https://geojson.io) next to the reference crop. Hand-correct until the polygons look right, then save to `public/data/<slug>/submaps/<domain-id>/map.geojson`.

### Step 4 — Write the planar GeoJSON (`map.geojson`)

The file is a GeoJSON `FeatureCollection` with planar coordinates in a 0–1000 box (y pointing down). Each feature is either a district or a layer outline:

```json
{
  "type": "FeatureCollection",
  "features": [
    {
      "type": "Feature",
      "id": "manhattan-616",
      "properties": { "kind": "district", "layer": "surface" },
      "geometry": { "type": "Polygon", "coordinates": [[ [100,100],[900,100],[900,900],[100,900],[100,100] ]] }
    },
    {
      "type": "Feature",
      "id": "outline-surface",
      "properties": { "kind": "outline", "layer": "surface" },
      "geometry": { "type": "MultiPolygon", "coordinates": [ [ [ [100,100],[900,100],[900,900],[100,900],[100,100] ] ] ] }
    }
  ]
}
```

Invariants (enforced by the integrity suite):
- Every district `id` in `submap.json` has a matching feature with `kind: "district"`.
- Outline feature ids follow the pattern `outline-<layer-id>`.
- All coordinates are in `[0, 1000]`.
- District polygons for the same layer do not overlap.

### Step 5 — Run the integrity suite

```
npx vitest run src/data src/worlds
```

The existing `worldIntegrity` checks now cover your sub-map. Fix any failures before continuing.

### Step 6 — Dry run with the fixture sub-map

The `tests/fixtures/worlds/sample/submaps/glasswater/` fixture is a minimal working example (two layers, four districts). If you are unsure whether your sub-map is wired correctly, model it on that fixture first.

### Step 7 — Verify end to end

```
npm run build && npm run test:e2e
```

The `submaps.spec.ts` suite loops over every world and every `submap: true` domain automatically, so your new sub-map is covered without editing any test file.

### Candidate sub-maps (Battleworld)

The following domains have detailed insets in the reference that could become sub-maps once their own reference images are available:

| Domain id | Inset label | Districts |
|---|---|---|
| `utopolis` | 12A–C | Three sub-districts |
| `doomstadt` | 19A–B | Upper and Lower Doomstadt |
| `the-city` | 21A–D | Four neighbourhoods |
| `the-warzone` | 22A–C | Three fronts |

Each needs its own reference image before tracing can begin.

### Sub-map checklist

- [ ] `"submap": true` added to `domains.json` for the target domain (Step 1).
- [ ] `public/data/<slug>/submaps/<domain-id>/submap.json` written with layers and districts (Step 2).
- [ ] `tools/trace/worlds/<slug>/submaps/<domain-id>.json` written and `npm run trace -- extract … --out /tmp/…` exits 0 (Step 3).
- [ ] `public/data/<slug>/submaps/<domain-id>/map.geojson` hand-corrected and committed (Step 4).
- [ ] `npx vitest run src/data src/worlds` exits 0 (Step 5).
- [ ] `npm run build && npm run test:e2e` exits 0 — the submaps suite covers your new sub-map automatically (Step 7).
- [ ] PR opened, no reference images staged, CI green.
