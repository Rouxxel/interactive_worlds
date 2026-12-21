# Product Requirements Document (PRD)

> Status: **APPROVED (2026-12-20).** This file is the canonical product spec. Items marked *(suggested)* are proposals the user has not yet confirmed.

## 1. Problem & Goal
**Interactive Worlds** is a fast, public, zero-sign-up web app for exploring fictional planets. v1 ships one planet: Marvel's **Battleworld** (Secret Wars, 2015). A visitor opens the URL and immediately sees Battleworld as a slowly rotating 3D globe, or as a flat 2D map with one toggle. They can click, tap, search or deep-link to any of its domains and read its lore in an inspector panel.

It is for comics fans and curious visitors who want to understand Battleworld's patchwork geography at a glance. The core value is instant, frictionless discovery: no account, no backend, no loading walls. Everything is static and served from Vercel's CDN. All map artwork is an **original recreation**: borders are hand-authored vector data (GeoJSON) that the app renders itself. The reference map (`documentation/references/battleworld.jpeg`) guides authoring and is never committed or shipped.

## 2. Core User Flows & Features
- **Landing:** Full-viewport dark/space canvas with the 3D Battleworld globe centered and auto-rotating (≈ 1 revolution / 60 s) until the first user interaction. A minimal floating header shows the title, the search trigger and the 2D/3D view toggle. If `prefers-reduced-motion: reduce` is set, auto-rotation is disabled.
- **3D globe navigation:** Drag to orbit, scroll or pinch to zoom. Zoom is clamped so the camera can neither enter the sphere nor lose it (min distance 1.3 R, max distance 4 R *(suggested)*).
- **2D flat map view:** A flat recreation of Battleworld rendered from the same `map.geojson` in an oval world projection (d3 `geoNaturalEarth1` *(suggested — closest core-d3 match to the reference's oval layout)*). Drag to pan, scroll or pinch to zoom (1×–8×). It has the same fills, borders, hover, selection and inspector behavior as the globe.
  - Zoom `+` / `−` buttons sit at the bottom-right of the map (left of the drawer, above the sheet); each press zooms ×1.5 around the centre of the visible area, within 1×–8×.
- **View toggle:** A header control switches between `globe` and `map` in one click or tap, and is keyboard-operable. The selected domain persists across the switch: the map centers on it, or the globe rotates to it. The active view is reflected in the URL (`?view=map`; `globe` is the default and is omitted).
- **Political rendering:** Flat, vivid, colour-coded domain fills like a strategic atlas (neighbours never share a colour; no red-leaning fills, so red stays exclusive to selection and The Shield) with crisp borders, styled per `documentation/specs/AESTHETICS.md`. No photo textures, no terrain relief. Water/void uses one flat color. Unclaimed land (areas on the reference with no legend number) renders in a neutral "unclaimed" color and is not selectable.
- **Hover (pointer devices):** Hovering a domain highlights its fill and border, and shows its name in a tooltip near the cursor.
- **Labels:** Region names are not drawn permanently on the globe or the map: a name shows only on hover (the tooltip) and on the selected region. Tiny domains keep their clickable markers.
- **Selection & inspector:** Clicking or tapping a domain selects it. The 3D camera eases to center it (≤ 800 ms) and the 2D map pans to it. An inspector opens as a right-side drawer (≥ 768 px wide) or a bottom sheet (< 768 px). It shows name, ruler, source universe, tags, summary and notable locations. Escape, the close button or clicking empty water closes it.
- **Tiny domains:** Domains too small to hit reliably (Spider-Island, Marville, The Eye of Agamotto, Manhattan, Hala Field) get a clickable label marker with a hit target of at least 44×44 CSS px in both views.
- **The Shield:** Rendered as a wall line (not a filled area) across the southern band. It is selectable within a tolerance of 12 CSS px of the line in both views.
- **Search & jump:** A search box filters domains by name, case- and diacritic-insensitive, matching anywhere in the name ("doom" → Valley of Doom, Doomgard, Doomstadt). Choosing a result selects that domain and moves the view to it. Arrow keys and Enter work, and Escape closes the box.
- **Accessible domain list:** A collapsible list of all domains, alphabetical, which doubles as the search results. Every domain can be selected from it with keyboard alone, without using the canvas or SVG.
- **Shareable links:** Selecting a domain sets `?domain=<id>` with `history.replaceState`. Loading a URL with a valid `domain` opens it directly. An unknown `domain` value is ignored silently and the parameter is removed. Combinable with `view`, e.g. `?view=map&domain=doomstadt`.
- **Loading state:** A skeleton or spinner shows until data and the first frame are ready. A failed data load shows an inline error with a retry button.
- **v1 domain set — all 41 legend domains** *(suggested; ids are kebab-case slugs)*:
  1 `greenland`, 2 `dystopia`, 3 `domain-of-apocalypse`, 4 `egyptia`, 5 `technopolis`, 6 `valley-of-doom`, 7 `spider-island`, 8 `the-regency`, 9 `king-james-england`, 10 `weirdworld`, 11 `kun-lun`, 12 `utopolis`, 13 `new-mars`, 14 `doomgard`, 15 `higher-avalon`, 16 `arachnia`, 17 `marville`, 18 `the-eye-of-agamotto`, 19 `doomstadt`, 20 `manhattan`, 21 `the-city`, 22 `the-warzone`, 23 `new-quack-city`, 24 `the-far-east`, 25 `valley-of-flame`, 26 `the-hydra-empire`, 27 `2099`, 28 `hala-field`, 29 `the-monarchy-of-m`, 30 `sentinel-territories`, 31 `the-wastelands`, 32 `mutopia`, 33 `westchester`, 34 `killville`, 35 `arcadia`, 36 `bar-sinister`, 37 `limbo`, 38 `the-deadlands`, 39 `perfection`, 40 `new-xandar`, 41 `the-shield`.
  Manhattan's inset sub-locations (Attilan, Manhattan Earth-616, Manhattan Earth-1610, Monster Metropolis) are `notableLocations` of `manhattan`, not separate domains.
- **Lore content:** Summaries are original prose, 40–120 words each. No text is copied from Marvel publications or wikis. Every entry carries `loreStatus: "unverified"` until the user reviews it and flips it to `"verified"`.

## 3. Explicit Non-Goals (Out of Scope)
- User accounts, authentication, saved state, bookmarks or annotations.
- Any backend, database, API server or analytics/telemetry.
- Terrain relief, satellite or photo textures, or any use of the reference JPEG (or other Marvel artwork) in the shipped app or repo.
- A multi-planet switcher UI. v1 is Battleworld only; data lives under a per-planet folder, but no planet-selection abstraction is built.
- Per-domain server-rendered pages or social-preview images (static query-param links only).
- Localization (English only).
- Offline/PWA support.
- **Future direction (not v1, recorded so v1 doesn't block it):**
  - Additional fictional planets (e.g. Strangereal, Azeroth, Toril) as new packs under `public/data/<planet>/`.
  - **Per-universe UI themes:** each planet's UI would take on the character of its universe. Battleworld's war-room tactical display is the first such theme. v1 keeps every visual value in CSS custom properties, so a future theme is a token swap; no theming system is built in v1.
  - An optional relief/texture layer toggle.
  - Read-only community lore links, and in the far future moderated community annotations.

## 4. Global Success Criteria
- All 41 domains are reachable by click/tap in **both** views, by search, by the domain list and by deep link. Verified by an automated test that iterates every id in `domains.json`.
- Data integrity checks pass in CI:
  - every `map.geojson` feature id has exactly one `domains.json` entry, and vice versa;
  - every polygon has the correct spherical winding (each domain's area is < 2π sr);
  - every domain's `center` lies inside its own geometry (The Shield: within 1° of its line).
- Production JS budgets, gzip, enforced by the build: app shell ≤ 110 KB, globe view chunk ≤ 280 KB, map view chunk ≤ 40 KB. Only the active view's chunk loads initially. The dependency spike measured three.js + React Three Fiber alone at 246 KB, which is why the earlier 350 KB total was not achievable.
- Lighthouse (mobile preset) on the production URL: Performance ≥ 85, Accessibility ≥ 95.
- First interactive frame in < 2.5 s on Lighthouse's simulated mobile 4G throttling.
- The 3D view holds ≥ 55 fps on a desktop with integrated graphics during orbit, measured over 10 s with the browser performance monitor.
- Every interactive control is keyboard-reachable with a visible focus indicator. The domain list and inspector work with a screen reader (proper roles and labels).
- Toggling 2D ↔ 3D keeps the selected domain and updates the URL. Verified by an automated test.
- Every merge to `main` auto-deploys to Vercel production, and every PR gets a Vercel preview deployment (Vercel GitHub integration, connected by the user).
