# tools/trace — map authoring, per world

Dev-only Node scripts that turn a world's reference map into **draft** GeoJSON. A person then corrects the draft by hand. Nothing in `src/` imports this folder, and nothing here ships in the app.

Run everything through npm. Node strips the TypeScript types itself, so there is no build step:

```sh
npm run trace -- [--world <slug>] <command> [options]
```

## Worlds

Every command works on one world, chosen with `--world <slug>` (before or after the command; `--world=<slug>` also works). It defaults to `battleworld`, so `npm run trace -- calibrate` and `npm run trace -- --world battleworld calibrate` are the same run. The slug is the world's id from `src/worlds/registry.ts` and `public/data/<slug>/`: lowercase letters, digits and hyphens.

| Path | Role |
| --- | --- |
| `documentation/references/<slug>.jpeg` (or `.jpg`, `.png`; the first that exists) | The reference map. Local-only, never committed |
| `tools/trace/worlds/<slug>/calibration.json` | Output of `calibrate`, input of a whole-world `extract` |
| `tools/trace/worlds/<slug>/seeds.json` | Hand-written input of a whole-world `extract` |
| `tools/trace/worlds/<slug>/submaps/<domain-id>.json` | Crop rectangle, layers, seeds and label masks of one sub-map extraction |

A missing reference, seeds file, calibration or sub-map config stops the command with exit code `2` and names the file it expected. PNG references must be 8-bit and non-interlaced (any colour type).

## The reference image is local-only

The tool reads `documentation/references/<slug>.<ext>` (for Battleworld, `battleworld.jpeg`). That file is third-party artwork, kept only on the authoring machine; git ignores `documentation/references/`. Worktrees get a copy from `.factory/worktree-bootstrap.txt`.

- Never commit it, never copy it into `src/` or `public/`, and never embed its pixels in any committed or shipped output.
- Apart from the temporary review overlays below, the tool writes only numbers: fit parameters, pixel coordinates of grid intersections, and polygon coordinates.
- Before every commit, check that no `.jpeg`/`.png` file is staged: `git diff --cached --name-only`.

## Authoring workflow

1. **Calibrate:** `npm run trace -- [--world <slug>] calibrate [--max-residual <px>]`
   - **Detect the grid:** finds the oval outline and the light lat/lon grid in the reference, ignoring titles and legend panels.
   - **Find crossings:** follows every parallel and meridian and intersects them.
     - It re-measures each crossing locally. It then "snaps" crossings the line tracker missed: the expected position is predicted from the mesh and confirmed by a meridian segment both above and below the parallel.
     - White domain-number labels are masked out, so they cannot pull a crossing sideways.
   - **Build the correction mesh:** the mesh nodes are the crossings plus the oval edge on each parallel. Nodes with no detected crossing are interpolated, and the pole rows are the oval's visible top and bottom rows (see the convention below).
   - **Check the mesh:**
     - leave-one-out: each crossing is predicted from the mesh rebuilt without it, and the RMS must be ≤ 4 px;
     - round trip: pixel → lon/lat → pixel on 1000 random in-oval points must stay within 0.5 px, with none left unmapped.
   - **Diagnostics only:** fits `geoRobinson`, `geoMollweide` and `geoNaturalEarth1` (least-squares scale and translate), and prints their residuals.
   - **Output:** writes `tools/trace/worlds/<slug>/calibration.json` and exits `0` if both mesh checks pass. Otherwise it exits `1` and sets `"withinTolerance": false`.
2. **Seeds:** `tools/trace/worlds/<slug>/seeds.json` has one entry per domain id (the PRD legend slugs) and per unlabelled land area (`unclaimed-<n>`):
   - `seeds`: reference pixels `[x, y]` inside the area. Edge-split domains (`domain-of-apocalypse`, `limbo`, `the-deadlands`) get one seed per map edge; a domain with differently coloured or beam-washed patches (Weirdworld's red stripe, western Limbo) gets one seed per patch.
   - `tolerance`: CIE76 delta E from the region's mean colour (raise it for areas washed out by the white beam, e.g. `higher-avalon`, `manhattan`).
   - `kind`: `region`, `unclaimed`, or `wall`. A wall seed sits on the stroke (`the-shield`); its tolerance is the delta E from the stroke colour.
   - `scale`: the downsampling factor for the masks (2 = half resolution).
   - optional `masks`: polygons in reference pixels for label art that lies over water (a pointer arrow, its label, or the compass rose). Pixels inside a mask are classified as water before growing, so a white arrow cannot become a land spur. Give every mask a `note` saying which label it covers.
3. **Extract:** `npm run trace -- [--world <slug>] extract <id|--all> [--out <path>]` writes a draft RFC 7946 FeatureCollection (`Feature.id` = seed id, `properties.kind`) to stdout or `--out`, and a per-feature summary to stderr. Write drafts outside the repo (e.g. your temp folder); the tool refuses `public/` and `src/`. Every seed runs even for a single id, because the regions compete for pixels. When piping stdout, use `npm run -s trace -- extract ...` so npm's banner stays out of the JSON.
   - **Wall:** followed column by column along the stroke colour from its seed to the map edges; a `LineString`.
   - **Classify:** the image is box-downsampled, then each pixel is water (saturated cyan-blue), grid (light grey lines, labels, thin bright ridges), barrier (dark borders, the wall band) or land. The calibrated graticule is rasterised as reference-pixel polylines and used to interpret thin water-coloured pixels: a cyan grid line with land on both sides becomes grid, a narrow channel that connects to open water stays water even where a graticule line crosses it, and grid lines over open water join the water. Label-art `masks` are applied here and count as water.
   - **Grow:** colours are blurred over land pixels only, in CIE Lab, so grid pixels take the colour of the land around them. All seeds grow at once, cheapest pixel first. Pixels within `tolerance` refine a seed's mean colour; growth continues up to 2.5 x `tolerance` so texture and shading go to the most similar neighbour. Water and barriers stop it.
   - **Fill and clean:** leftover shaded land goes to the nearest region (crossing at most 6 grid or barrier pixels in a row); each region is opened (5 x 5) to drop thin leaks, only components holding a seed survive, and holes a single region encloses are filled.
   - **Absorb borders:** remaining unlabelled non-water pixels — the dark border lines, the wall band and coast outlines — go to the nearest region up to 16 full-resolution px away. Neighbouring regions therefore meet along one shared border instead of leaving black border artefacts as false water. Grid or label pixels over open water are not absorbed, and absorbed coastal grid pixels are peeled back from the water side so they cannot make spurs.
   - **Fill enclosed wash:** small unlabelled pockets completely enclosed by land (at most 4000 full-resolution px) are split between the surrounding regions by nearest region. On Battleworld these are the beam's light-blue wash or cyan grid strokes over land; larger or open water stays water.
   - **Assign islets:** offshore components of unlabelled non-water are considered islets. One joins the nearest region within 120 full-resolution px when its colour matches within CIE76 delta E 30; near-black, dark or grey islets with no usable colour join the nearest region. Islets under 16 full-resolution px, edge components (the oval outline) and uncoloured label-art remnants are dropped. Every considered islet is reported in `ExtractResult.islets`; set `TRACE_ISLETS=1` to print the same list during a CLI extract.
   - **Final clean:** enclosed holes are filled once more after the islet pass, and label specks of at most 3 downsampled px merge into the neighbour around them.
   - **Outline:** `d3-contour` traces each mask; pixels map through `pixelToLonLat` (points within 8 px of the oval outline snap to lon ±180). Rings are split into arcs by the neighbouring region across the contour, and each shared arc is simplified in a canonical direction at 0.1°, so both sides of a border keep the same vertices and no sliver or overlap opens along it (at most a sub-pixel pinhole can remain where three regions meet). Rings are wound counter-clockwise (holes clockwise). Several parts give a `MultiPolygon`, so edge-split domains come out as one part per edge and offshore islets become extra parts of their domain.
   - **Summary flags:** `CHECK` marks regions with more parts than seeds plus assigned islets, or regions under 4000 full-resolution pixels.
4. **Hand-check in [geojson.io](https://geojson.io):**
   - Load the draft and fix the borders by eye against the reference.
   - Split antimeridian and edge-cut domains into MultiPolygons.
   - Keep `Feature.id` equal to the domain id.
   - geojson.io writes RFC 7946 winding. The app rewinds it on load, because d3-geo's spherical winding is the opposite one.
5. **Commit the GeoJSON only:** save the corrected file as `public/data/<slug>/map.geojson` and commit it, along with the world's `seeds.json` and `calibration.json` if they changed. Draft outputs and the reference image stay uncommitted.

## Geometry review overlays

Whole-map overviews hide small geometry regressions. Before reviewing any PR that changes `public/data/<slug>/map.geojson`, render one close crop per changed feature:

```sh
npm run trace -- [--world <slug>] overlay [--base <git-ref>] --changed-only --out $TMP/<dir> [--margin <px>]
```

The command compares the working-tree `public/data/<slug>/map.geojson` with the same file at `--base` (default `origin/main`, read through `git show <base>:public/data/<slug>/map.geojson`). For v1 a feature is **changed** when its geometry is not exactly the same structure: object key order is ignored, but coordinate order and every number are significant. Added and removed features count as changed. Without `--changed-only` it renders every feature, which is occasionally useful for a full local review.

Each output is `<feature-id>.png`:

- the reference artwork cropped to the union of the feature's before and after lon/lat bounding boxes, plus `--margin` pixels (default 32), clamped to the image;
- the base outline in thick red;
- the working-tree outline in thin cyan over it;
- the other working-tree feature outlines in thin white for context where they cross the crop.

The crop uses the same calibration mesh as extraction (`lonLatToPixel`). It samples the bbox perimeter as well as the vertices because that mesh is not affine. Edge-split features can legitimately produce a very wide crop in v1.

Overlay PNGs embed reference-artwork pixels. They are review artefacts only: `--out` is required, must be outside the repository (use a temp/scratch directory), and the files must never be committed or copied into `src/` or `public/`. The command refuses in-repository output directories.

## Sub-map extraction

A domain inset is flat artwork, not part of the calibrated oval. Extract it without seeds.json or calibration:

```sh
npm run trace -- [--world <slug>] extract --submap <domain-id> [--out <path>]
```

The command reads `tools/trace/worlds/<slug>/submaps/<domain-id>.json`:

```jsonc
{
  "domainId": "manhattan",
  "crop": { "x": 14, "y": 1574, "width": 647, "height": 497 }, // reference pixels
  "layers": [
    {
      "id": "surface",
      "seeds": {
        "manhattan-616": { "x": 458, "y": 1705, "tolerance": 20 } // reference pixels
      }
    }
  ],
  "masks": [] // optional label/arrow polygons, also in reference pixels
}
```

- Crop, seed and mask coordinates are all reference-image pixels. The extractor subtracts the crop offset itself; write seeds by reading the full reference, not by pre-cropping it.
- Every district has one seed. All districts compete in one run, then `Feature.id` is the district id and `properties` is `{ "kind": "district", "layer": <layer id> }`.
- The F-23 colour classification is reused, but the fill rules are stricter than on the whole-world map: unseeded scenic land (rock, stalactites and other artwork that is not a district) is never claimed. Dark outlines and label pixels may still join the district they border. Sub-map `masks` are inpainted from the nearest unmasked land or water before extraction: arrow art inside a district takes the district colour while its exterior part stays water. Keep masks tight around the lettering/arrow strokes rather than masking broad rectangles.
- Coordinates are planar. The crop's longer side is scaled uniformly to span 0–1000, the shorter side keeps the same scale, and y points down. No graticule or calibration mesh is used.
- After the district features, the extractor writes one `outline-<layer>` feature per layer from the raster union of that layer's districts. Multi-district unions are lightly closed and small enclosed holes are filled so internal district borders do not become cracks; district geometries themselves are unchanged. A Manhattan run therefore writes 4 districts plus 2 outlines.
- The output is a draft for hand correction: write it outside `public/` and `src/` (or to stdout). The reference image and any local overlay crop stay uncommitted.

For Battleworld's Manhattan inset the surface seeds are `manhattan-1610` (c, the yellow top), `manhattan-616` (b, the red body) and `new-attilan` (a, the pale islet inside b); the below seed is `monster-metropolis` (d, the hanging cavern under b).

## Extraction diagnostics

The extraction is deterministic: the same reference, calibration, seeds and masks produce the same GeoJSON. The CLI's normal stderr summary is the feature size, part count and `CHECK` warnings. Two extra diagnostics are kept intentionally because border and islet work otherwise requires regenerating intermediate rasters:

- **`TRACE_ISLETS=1`:** during `extract`, print one stderr line per considered islet: centre `[x, y]`, size and bounding box in full-resolution reference pixels, assigned region (or `dropped`), and the reason (`colour`, `nearest`, `too small`, `no region in reach`, `no colour match`, or `no colour of its own`). The same structured records are always available to callers as `ExtractResult.islets` (`pixel`, `sizePx`, `box`, `id`, `reason`).
- **`ExtractResult.labels` and `ExtractResult.classes`:** downsampled diagnostic rasters returned by `extractFeatures`, with `width` and `height` giving their shape. `labels` is `-1` for no feature or the zero-based index of the non-wall seed entry that owns the pixel (walls are not region labels). `classes` is the segmentation class: `0` outside, `1` water, `2` barrier, `3` grid/label, `4` land. They are authoring diagnostics only; neither is written to GeoJSON or used by the app.

## Tracing a new world

The steps below need no change to `trace.ts`. If a new map seems to need one, raise it through triage rather than patching the tool inside the world's PR.

1. **Pick the slug** (for example `new-world`). Use the same slug as the world's data pack `public/data/<slug>/` and its registry entry.
2. **Add the reference:** save the map as `documentation/references/<slug>.jpeg` (or `.jpg`, `.png`). It stays local: never `git add` it.
3. **Calibrate:** `npm run trace -- --world <slug> calibrate`. This creates `tools/trace/worlds/<slug>/calibration.json`. The detector expects the same kind of drawing as Battleworld: an oval map with a light lat/lon grid. Read the printed report: exit code `1` means the mesh is outside tolerance, so check the grid counts and the worst crossings before going on.
4. **Write the seeds:** create `tools/trace/worlds/<slug>/seeds.json` in the format above (`scale`, plus one `features` entry per domain id, unclaimed area and wall). Read seed pixels off the reference in any image viewer.
5. **Extract and iterate:** `npm run -s trace -- --world <slug> extract --all --out <temp>/<slug>.geojson`. Fix seeds and tolerances until the stderr summary has no surprising `CHECK` flags.
6. **Hand-check and commit** as in steps 4 and 5 of the workflow: the corrected `public/data/<slug>/map.geojson`, plus `tools/trace/worlds/<slug>/calibration.json` and `seeds.json`. Before committing, check that no image is staged: `git diff --cached --name-only`.

The rest of adding a world (data pack, registry line, optional theme) is in the adding-a-world guide (`documentation/guides/adding-a-world.md`).

## Coordinate convention

Battleworld's geography is fictional, so **the map's own grid defines lat/lon**. No standard projection matches the drawing: every candidate is off by about 20 px RMS. The calibration therefore uses the following convention:

- **Parallels:**
  - evenly spaced in latitude, 9° apart (20 parallels), and half-offset from the equator: they sit at ±4.5°, ±13.5°, …, ±85.5°;
  - the oval's top and bottom visible rows are lat +90 and −90.
- **Meridians:**
  - on every row, the oval's left edge is lon −180 and its right edge lon +180;
  - the 26 meridians are labelled from their spacing along the equator, half-offset from the central meridian: lon = index × `lonStepDeg` (about 13.68°) for index ±0.5, ±1.5, …, ±12.5, with the edges at ±180.
  - At high latitudes near the oval's edge (most visibly bottom-left), some drawn meridians reach the outline before the outer parallels do. There the mesh narrows those columns towards the ±180 edge.
- **Mapping:**
  - the mapping works in (t, y), where t = (x − cx) / halfWidth(y) is the position across the oval's row. The outline is exactly t = ±1, so the outermost partial cells follow the curved edge;
  - inside each quad cell, the mapping is bilinear in (t, y);
  - `pixelToLonLat` inverts it exactly (Newton's method per cell) and returns `null` outside the oval;
  - `lonLatToPixel` returns `null` outside [−180, 180] × [−90, 90].
- **Missing crossings:** the mesh fills them from a smooth polynomial surface (degree 3 in lon, 4 in lat) fitted through the known nodes, plus the residual interpolated along the parallel and the meridian.

The convention text is also stored in `calibration.json` (`convention`).

## calibration.json

| Field | Content |
| --- | --- |
| `convention`, `latStepDeg`, `lonStepDeg` | The labelling above |
| `withinTolerance`, `tolerance`, `leaveOneOut`, `roundTrip` | The mesh acceptance checks |
| `grid` | Detected spacing, the oval's centre and size, and crossing counts (tracked / re-measured / snapped / interpolated nodes) |
| `projectionFits` | Diagnostic standard-projection fits; not used for mapping |
| `crossings` | Every crossing used: pixel, lon/lat and source (`tracked` or `snapped`) |
| `nodeKinds` | One letter per mesh node, by row: `C` crossing, `S` snapped, `E` edge, `P` pole, `F` interpolated |
| `outline` | Oval centre column and the half-width of every visible row |
| `mesh` | `lats` (north to south), `lons` (west to east) and `nodes[row][col]` = pixel `[x, y]` |

Use it through `readCalibration()`, `pixelToLonLat(cal, [x, y])` and `lonLatToPixel(cal, [lon, lat])`, all exported from `trace.ts`.

## Files

| File | Purpose |
| --- | --- |
| `trace.ts` | CLI entry (`--world`, `calibrate`, `extract`, `overlay`). Also exports `lonLatToPixel` / `pixelToLonLat` / `readCalibration`, the world helpers (`parseWorldArgs`, `worldPaths`, `findReference`), the image decoding (`loadRgba`, `decodePng`), the extraction core (`extractFeatures`, `traceWall`) and the sub-map extractor (`parseSubmapConfig`, `cropImage`, `extractSubmapFeatures`) |
| `overlay.ts` | Before/after geometry overlay renderer: git-base comparison, crop maths, thin neighbour context and PNG output |
| `overlay.test.ts` | Unit tests for changed-feature detection, crop maths, raster colours and overlay argument parsing, on small synthetic images |
| `worlds/<slug>/calibration.json` | Output of `calibrate`: the correction mesh, its checks, the crossings, and diagnostic projection fits |
| `worlds/<slug>/seeds.json` | Seed pixels, colour tolerance and kind for every domain, unclaimed area and the wall, plus optional label-art masks (input of a whole-world `extract`) |
| `worlds/<slug>/submaps/<domain-id>.json` | Crop rectangle, layer ids, district seed pixels/tolerances and optional label-arrow masks (input of `extract --submap`) |
| `trace.test.ts` | Unit tests for the `--world` and extract argument parsing, path resolution, PNG decoding, the extraction core and the planar sub-map extraction, on small synthetic images (never the reference) |
| `image-data.d.ts` | Declares the DOM `ImageData` subset that `@types/d3-array` (pulled in by `@types/d3-contour`) names, since `tsconfig.node.json` has no DOM lib |
| `d3-geo-projection.d.ts` | Minimal local typings for the functions used from `d3-geo-projection`, which ships no types |
| `README.md` | This workflow |

## Battleworld calibration findings (reference as of M2-01)

- **Grid:** 20 straight parallels every 85 px, and 26 meridians every 119.6 px at the equator. Both sets are half-offset from the centre: no line runs along the equator or the central meridian. The oval's top and bottom are hidden behind the titles.
- **Hand-drawn distortion:**
  - parallels bow and tilt by up to about 20 px across the oval;
  - meridians converge more strongly towards the top than towards the bottom.
- **Projection fits:** the best standard projection fit is about 20 px RMS (about 100 px max). That is why the mesh is the calibration.
- **Mesh:** 420 crossings (348 tracked, 72 snapped). Leave-one-out 2.31 px RMS (17.6 px max, at sparse high-latitude and edge-adjacent crossings). The round-trip error is at the 1e-12 px level.

## Battleworld extraction findings (seeds as of F-23)

`extract --all` emits 41 features: 40 regions and the wall. The unlabelled land west of the compass is part of `domain-of-apocalypse` (F-22), so there is no unclaimed area. Border absorption makes neighbouring regions meet along their drawn border lines; the real light-blue channel around `arcadia` remains water. Offshore islets are extra parts of their owning regions, so edge-split domains and domains with islets are MultiPolygons.

Battleworld-specific seeding notes:
- **Label masks:** `masks` covers the pointer arrows and labels of 7 Spider-Island, 17 Marville, 18 The Eye of Agamotto and 28 Hala Field, label 41, and the compass rose. Those pixels are artwork over water, not land.
- **Limbo:** `limbo` has four seeds: one in each antimeridian-split main part and two extra seeds in the beam-washed west/south-west. The extra seeds keep washed Limbo land assigned to Limbo and prevent a false Domain-of-Apocalypse wedge at the ±180 seam.
- **Beam-washed areas:** `higher-avalon`, `manhattan`, and the western edges of `domain-of-apocalypse` and `limbo` are lightened by the beam. Their outlines there are the weakest.
- **Tiny domains** (`spider-island`, `marville`, `the-eye-of-agamotto`, `manhattan`, `hala-field`) and the small `westchester`: the outlines are only a few vertices at 0.1°, and the label arrows are not part of them.
- **`the-shield`:** a LineString along the stroke centre, from the west edge to the east edge (lon ±180).
