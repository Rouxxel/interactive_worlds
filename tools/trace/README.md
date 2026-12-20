# tools/trace — Battleworld map authoring

Dev-only Node scripts that turn the reference map into **draft** GeoJSON. A person then corrects the draft by hand. Nothing in `src/` imports this folder, and nothing here ships in the app.

Run everything through npm. Node strips the TypeScript types itself, so there is no build step:

```sh
npm run trace -- <command> [options]
```

## The reference image is local-only

The tool reads `documentation/references/battleworld.jpeg`. That file is third-party artwork, kept only on the authoring machine; git ignores `documentation/references/`. Worktrees get a copy from `.factory/worktree-bootstrap.txt`.

- Never commit it, never copy it into `src/` or `public/`, and never embed its pixels in any output.
- The tool writes only numbers: fit parameters, pixel coordinates of grid intersections, and polygon coordinates.
- Before every commit, check that no `.jpeg`/`.png` file is staged: `git diff --cached --name-only`.

## Authoring workflow

1. **Calibrate:** `npm run trace -- calibrate [--max-residual <px>]`
   - Finds the oval outline and the light lat/lon graticule in the reference. Titles and legend panels are ignored.
   - Tracks every parallel and meridian, and intersects them. Each intersection gets a (lon, lat) from its grid index: the lines are counted from the oval's centre and edges.
   - For `geoRobinson`, `geoMollweide` and `geoNaturalEarth1`, runs a least-squares fit of scale (x and y separately) and translate. It scans the degrees-per-parallel step, because the projection's y is non-linear in latitude.
   - Prints a table with one row per projection: residual RMS and max in px, the RMS with a single isotropic scale, and the RMS with the lat step counted from the visible oval.
   - Writes the best fit to `calibration.json`, together with every intersection it used (pixel + lon/lat), so the fit can be reproduced.
   - Exits `1` and records `"withinTolerance": false` when the best RMS is above the tolerance (default 4 px).
2. **Seeds:** in `seeds.json`, record one seed pixel `(x, y)` and a colour tolerance for each domain id from `public/data/battleworld/domains.json`.
3. **Extract:** flood-fill each seed into a colour mask, trace the mask's contours, and convert the pixels with `pixelToLonLat` from `trace.ts` (using `calibration.json`). The result is a draft FeatureCollection.
4. **Hand-check in [geojson.io](https://geojson.io):**
   - Load the draft and fix the borders by eye against the reference.
   - Split antimeridian and edge-cut domains into MultiPolygons.
   - Keep `Feature.id` equal to the domain id.
   - geojson.io writes RFC 7946 winding. The app rewinds it on load, because d3-geo's spherical winding is the opposite one.
5. **Commit the GeoJSON only:** save the corrected file as `public/data/battleworld/map.geojson` and commit it, along with `seeds.json` and `calibration.json` if they changed. Draft outputs and the reference image stay uncommitted.

## Files

| File | Purpose |
| --- | --- |
| `trace.ts` | CLI entry. Also exports `lonLatToPixel` / `pixelToLonLat` / `readCalibration` |
| `calibration.json` | Output of `calibrate`: projection, scale, translate, residuals, intersections |
| `d3-geo-projection.d.ts` | Minimal local typings for the functions used from `d3-geo-projection`, which ships no types |
| `README.md` | This workflow |

## Calibration findings (reference as of M2-01)

- **Grid:** 20 straight parallels, evenly spaced every 85 px, and 26 meridians, 119.6 px apart at the equator. Both sets are offset half a cell from the centre: no line runs along the equator or the central meridian.
- **Hidden oval ends:** the oval's top and bottom are hidden behind the titles.
- **Hand-drawn distortion:**
  - Parallels bow and tilt by up to about 20 px across the oval.
  - Meridians converge more strongly towards the top than towards the bottom.
- **Fit result:** none of the three candidate projections fits better than about 17 px RMS (about 70 px max). This holds even with a free lat step and a full affine transform. A cubic polynomial correction on top still leaves about 12 px RMS.
