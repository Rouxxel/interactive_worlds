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
- **Compass rose:** An 8-point floating compass (N, NE, E, SE, S, SW, W, NW) sits in the bottom-right controls area of **both** views, styled like the zoom controls. On the 2D map it is static — the projection is north-up and the map never rotates. On the globe the rose stays fixed while its markers counter-rotate with the camera azimuth, so they keep indicating where world north lies on screen (standard map-app behaviour; no click-to-recenter). It is decorative chrome: it never intercepts pointer input.
- **View toggle:** A header control switches between `globe` and `map` in one click or tap, and is keyboard-operable. The selected domain persists across the switch: the map centers on it, or the globe rotates to it. The active view is reflected in the URL (`?view=map`; `globe` is the default and is omitted).
- **Political rendering:** Flat, vivid, colour-coded domain fills like a strategic atlas (neighbours never share a colour; no red-leaning fills, so red stays exclusive to selection and The Shield) with crisp borders, styled per `documentation/specs/AESTHETICS.md`. No photo textures, no terrain relief. Water/void uses one flat color. Unclaimed land (areas on the reference with no legend number) renders in a neutral "unclaimed" color and is not selectable.
- **Hover (pointer devices):** Hovering a domain highlights its fill and border, and shows its name in a tooltip near the cursor.
- **Labels:** Every region domain shows its name permanently, drawn inside its own borders. Wall-kind domains — The Shield — carry no permanent name and no callout: they are identified visually (the red band) and selected by click, with the inspector and the selected-region accent plate still showing the name on selection. A domain crossing the ±180° seam shows its name on both sides. The hover tooltip and the selected-region accent plate are unchanged.
  - **2D map (fixed layouts, F-43):** each region's label layout — line breaks, rotation and font size — is computed once per data load/resize at the 1× reference and stays constant at every zoom, like a printed map; placements and label-vs-label de-collision never recompute on zoom. A name that does not fit inside its region is retried wrapped, tilted, then at a smaller font, down to a legibility floor (~7 px); only eight whitelisted domains that truly lack interior room — Manhattan, The Eye of Agamotto, Spider-Island, Marville, New Quack City, Westchester, The Far East, Hala Field — may instead place the name just outside it on a callout leader line — thick, in the region's own colour with a light outline — pointing back to the region and meeting a short underline under the name; outside placements always sit on open water (or unclaimed land) and never cover another region. Names are zoom-gated: they appear only once the region is large enough on screen to hold them legibly.
  - **Globe:** keeps its own placement rules — inside-first, then an outside callout for any domain whose name does not fit — at the fixed globe label size.
- **Selection & inspector:** Clicking or tapping a domain selects it. The 3D camera eases to center it (≤ 800 ms) and the 2D map pans to it. An inspector opens as a right-side drawer (≥ 768 px wide) or a bottom sheet (< 768 px). It shows name, ruler, source universe, tags, summary and notable locations. Escape, the close button or clicking empty water closes it.
- **Tiny domains:** Domains too small to hit reliably (Spider-Island, Marville, The Eye of Agamotto, Manhattan, Hala Field) keep a clickable dot marker with a hit target of at least 44×44 CSS px in both views — the dot is the only reliable way to select them. They no longer carry an always-on floating name: their names follow the same interior/leader-line label rules as every other region.
- **The Shield:** Rendered as a filled red band (a `wall`-kind polygon) spanning the full width of the southern quarantine zone, flush against its neighbours. It is selectable by containment in both views.
- **Search & jump:** A search box filters domains by name, case- and diacritic-insensitive, matching anywhere in the name ("doom" → Valley of Doom, Doomgard, Doomstadt). Choosing a result selects that domain and moves the view to it. Arrow keys and Enter work, and Escape closes the box.
- **Accessible domain list:** A collapsible list of all domains, alphabetical, which doubles as the search results. Every domain can be selected from it with keyboard alone, without using the canvas or SVG.
- **Shareable links:** Selecting a domain sets `?domain=<id>` with `history.replaceState`. Loading a URL with a valid `domain` opens it directly. An unknown `domain` value is ignored silently and the parameter is removed. Combinable with `view`, e.g. `?view=map&domain=doomstadt`.
- **Loading state:** On cold entry and the first switch to each mode, the empty ocean and grid or unfilled globe and grid appear on the first available paint. Regions fade in by geographic order, with selected regions first. Each outline, label and hit target follows its region. Search and the deep-linked inspector work as soon as the pack is ready. Partial views resume, and completed views retain their camera and selection on return. Reduced motion shows available regions immediately. A failed data load shows an inline error with a retry button.
- **v1 domain set — all 41 legend domains** *(suggested; ids are kebab-case slugs)*:
  1 `greenland`, 2 `dystopia`, 3 `domain-of-apocalypse`, 4 `egyptia`, 5 `technopolis`, 6 `valley-of-doom`, 7 `spider-island`, 8 `the-regency`, 9 `king-james-england`, 10 `weirdworld`, 11 `kun-lun`, 12 `utopolis`, 13 `new-mars`, 14 `doomgard`, 15 `higher-avalon`, 16 `arachnia`, 17 `marville`, 18 `the-eye-of-agamotto`, 19 `doomstadt`, 20 `manhattan`, 21 `the-city`, 22 `the-warzone`, 23 `new-quack-city`, 24 `the-far-east`, 25 `valley-of-flame`, 26 `the-hydra-empire`, 27 `2099`, 28 `hala-field`, 29 `the-monarchy-of-m`, 30 `sentinel-territories`, 31 `the-wastelands`, 32 `mutopia`, 33 `westchester`, 34 `killville`, 35 `arcadia`, 36 `bar-sinister`, 37 `limbo`, 38 `the-deadlands`, 39 `perfection`, 40 `new-xandar`, 41 `the-shield`.
  Manhattan's inset sub-locations (Attilan, Manhattan Earth-616, Manhattan Earth-1610, Monster Metropolis) are `notableLocations` of `manhattan`, not separate domains. Since the "Delta: Sub-maps" (below) they are also the four districts of Manhattan's sub-map (planned: S-04), which still keeps them out of the domain set.
- **Lore content:** Summaries are original prose, 40–120 words each. No text is copied from Marvel publications or wikis. Every entry carries `loreStatus: "unverified"` until the user reviews it and flips it to `"verified"`.

## 3. Explicit Non-Goals (Out of Scope)
- User accounts, authentication, saved state, bookmarks or annotations.
- Any backend, database, API server or analytics/telemetry.
- Terrain relief, satellite or photo textures, or any use of the reference JPEG (or other Marvel artwork) in the shipped app or repo.
- A *visible* multi-world switcher while only one world exists. v1 ships Battleworld only. Since the multi-world delta (below) the app is world-generic and a switcher exists, but it renders nothing until a second world is registered.
- Per-domain server-rendered pages or social-preview images (static query-param links only).
- Localization (English only).
- Offline/PWA support.
- **Future direction (not v1, recorded so v1 doesn't block it):**
  - Additional fictional worlds (e.g. Strangereal, Azeroth, Toril) as new world packs under `public/data/<slug>/`. The groundwork is the "Delta: Multi-world readiness" below: adding a world is data + one registry line + an optional theme, and the world switcher (hidden while only one world is registered) appears automatically with the second world.
  - **Per-universe UI themes:** each world's UI takes on the character of its universe. Battleworld's war-room tactical display is the first such theme. Every visual value is a CSS custom property; per the delta below each world gets `src/themes/<theme>.css` scoped by `[data-world="<slug>"]` and a theme spec `documentation/specs/worlds/<slug>/AESTHETICS.md`, so a new theme is a token swap.
  - **More sub-maps:** the "Delta: Sub-maps" (below) builds the generic district-map capability and ships only Manhattan, the one domain the reference subdivides. The user's lore notes list further sub-regions that are candidate sub-maps: Utopolis (12A Supremia Province, 12B Shadow Province, 12C Europix), Doomstadt (19A The Killiseum, 19B Norseheim, below ground), The City (21A Forest Hills, 21B Holy Wood, 21C Mondo City, 21D Yinsen City) and The Warzone (22A The Iron, 22B The Blue, 22C The Divide). Each needs a reference image of its own before it can be traced, and is then added through data only.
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

## Delta: Multi-world readiness

> Status: **APPROVED** (triage of the multi-world request; source plan `.factory/PRD-multiworld.md`). Specified by F-13; built by F-14…F-20. Items not built yet are marked "(planned: F-xx)". Contracts: ARCHITECTURE §5 "Worlds"; visuals: AESTHETICS (shared) plus one theme spec per world.

### Goal
Battleworld is the first of several fictional worlds. Adding a world must be **data + one registry line + an optional theme**. No changes to views, UI components or tests are needed, and the steps are written down (`documentation/guides/adding-a-world.md`, planned: F-20) so a person or an AI can follow them without prior context.

### What a world is
A **world pack** in `public/data/<slug>/` with three files:
- `world.json`, the manifest (planned: F-14): `slug`, `name`, `title` (header text), `bootLine` (loading text), `universe` (e.g. "Marvel — Secret Wars (2015)"), `legendSize`, `defaultView` (`globe` | `map`), `theme` (a theme id), `credits` (reference and IP notice) and optional `projection` hints for the 2D map;
- `domains.json`, whose `planet` field equals the slug (the folder name);
- `map.geojson`, the geometry, under the same rules as Battleworld's.

The legend maximum comes from the manifest: `legendNumber` values are exactly 1..`legendSize`, and `legendSize` equals the number of domains.

### What adding a world requires
1. A pack in `public/data/<slug>/` (the three files above), traced with the per-world trace tool (`npm run trace -- --world <slug> …`, planned: F-18) from a local-only reference at `documentation/references/<slug>.<ext>`.
2. **One line** in `src/worlds/registry.ts` (planned: F-14), the typed list of available slugs plus `DEFAULT_WORLD`.
3. Optionally a theme: `src/themes/<theme>.css` and `documentation/specs/worlds/<slug>/AESTHETICS.md`. A world may reuse an existing theme id.
4. Trace inputs in `tools/trace/worlds/<slug>/` (`calibration.json`, `seeds.json`; planned: F-18).

It must **never** change views, UI components, the store, the loader, the schema or the tests: every component reads world text from the manifest, and the tests iterate every registered world (planned: F-17).

### The `?world=` rule (planned: F-15)
- `?world=<slug>` selects a registered world; the default world (`DEFAULT_WORLD`, today `battleworld`) is omitted from the URL, like `view=globe`.
- An unknown slug falls back to `DEFAULT_WORLD` silently and the parameter is removed (`history.replaceState`), like an unknown `domain`.
- Combinable with `view` and `domain`, e.g. `?world=<slug>&view=map&domain=<id>`. Switching world clears `domain`.
- No component contains a world name: the header title, the boot line and the error wording come from the manifest; before the manifest loads the boot line is the generic `ACQUIRING WORLD…`.

### The world switcher (planned: F-19)
- A compact menu button in the header showing the current world's `name`; picking a world sets `?world=<slug>`, clears `domain` and loads that world's data. Keyboard-operable (menu-button pattern), ≥ 44 px targets, AESTHETICS chrome styling.
- It **renders nothing while only one world is registered**, so v1 (Battleworld only) looks unchanged. It appears automatically when a second world is added.

### Per-world themes
- The token *names* stay in `src/index.css` with neutral defaults; each theme file `src/themes/<theme>.css` overrides the values under `[data-world="<slug>"]`, set from the loaded manifest.
- Battleworld's current tokens (including the F-11 vivid domain palette) become `src/themes/battleworld.css`, the "war-room" theme, with no visible change.
- The shared visual rules stay in `documentation/specs/AESTHETICS.md`; each world's intent, palette and specific don'ts live in `documentation/specs/worlds/<slug>/AESTHETICS.md` (Battleworld's already moved there in F-13).

### Tests and fixtures (planned: F-17)
- Integrity tests run over **every registered world**, with the legend size and the tiny ids read from that world's data, not hard-coded; e2e domain coverage iterates every registered world.
- A synthetic **fixture world** in `tests/fixtures/worlds/sample/` (3–4 original domains) is injected through a test-only registry override, never registered in production, and proves a second world loads, renders in both views and passes integrity with no code changes.

### Non-goals that remain
- No visible switcher, and no second production world, in this delta: Battleworld stays the only registered world.
- No backend, accounts or user-authored worlds; packs are static files committed to the repo.
- No user-facing theme or light/dark switcher: each world ships exactly one theme.
- No runtime world discovery: a world exists only if it is listed in `src/worlds/registry.ts`.
- Reference images stay local-only in `documentation/references/` and are never committed or shipped, for every world; lore stays original prose with `loreStatus: "unverified"` until reviewed.
- The Global Success Criteria (§4) apply per world; Battleworld's 41 domains and the app-wide bundle budgets are unchanged.

## Delta: Sub-maps

> Status: **APPROVED by the user (2026-12-21)** (source plan `.factory/PRD-submaps.md`). Specified by S-01; built by S-02…S-07 (GitHub #108–#114). Items not built yet are marked "(planned: S-0x)". Contracts: ARCHITECTURE §6 "Sub-maps"; visuals: the "Overlay panel" component in AESTHETICS §5.

### Goal
Some domains are subdivided. Manhattan (#20) is made of four districts in the reference's inset. A domain with a sub-map gets an **"OPEN DISTRICT MAP"** action. It opens a flat 2D map of only that domain, with its districts selectable and described. The capability is **generic and data-driven**: any world, any domain, added through data only, with no change to views, UI components, the store, the loader, the schema or the tests.

### User decisions (2026-12-21)
- **Presentation:** an **overlay panel** over the current view, which is dimmed behind it. Closing returns to the same view, camera and selection. On phones it is a full-screen sheet.
- **Below-ground districts:** **layers** with a SURFACE / BELOW toggle. For Manhattan:
  - SURFACE = New Attilan, Manhattan Earth-616, Manhattan Earth-1610;
  - BELOW = Monster Metropolis, drawn under the Earth-616 footprint with the surface outline ghosted.
- **District entries:** each district gets its **own entry**: name, source universe, an original 40–120-word summary and `loreStatus: "unverified"`. No text is copied from Marvel publications or wikis.
- **Scope:** build the generic capability now. The reference subdivides only Manhattan, so Manhattan is the only sub-map shipped (planned: S-04). Others are added later through data, following the guide (planned: S-07).

### Data (planned: S-02)
- `domains.json`: an optional `submap: true` on a domain. It is set exactly when the domain's sub-map folder exists.
- `public/data/<world>/submaps/<domain-id>/submap.json`: the domain id, the sub-map name, its **layers** (`id`, `name`; the first layer is the default) and its **districts** (`id`, `name`, `layer`, optional `universe`, `summary`, optional `tags`, `color`, `loreStatus`, optional `tiny`).
- `public/data/<world>/submaps/<domain-id>/map.geojson`: **planar** geometry, not lat/lon: unitless x/y in a 0–1000 box with y pointing down. One feature per district (id = district id), plus an optional `outline` feature per layer. Rendered with d3 `geoIdentity().reflectY(false)` fitted to the panel.
- Loaded lazily the first time a sub-map opens (`loadSubmap(world, domainId)`), validated with `zod/mini` schemas.
- Integrity, for every world and every sub-map: district ids are unique and match the features; every district's layer exists; districts don't overlap within a layer; neighbouring districts within a layer have different colours; colours follow the world's theme palette with red (the `accent` band) reserved; the domain has `submap: true` exactly when the folder exists; a `tiny` district is under 2 % of its layer's area.

### Authoring (planned: S-03)
- `npm run trace -- extract --world <slug> --submap <domain-id>` uses a crop rectangle, layers and seeds from `tools/trace/worlds/<slug>/submaps/<domain-id>.json`. It works in planar pixel coordinates scaled to 0–1000, so no calibration is needed, and writes a draft `map.geojson` for hand correction.
- For Manhattan the crop is the reference's bottom-left inset; the BELOW layer comes from the hanging cavern (d). The reference JPEG is still never committed or shipped.

### Flows (planned: S-05)
- **Open:** select a domain that has a sub-map (Manhattan) by click, search, list or deep link. The inspector shows an **"OPEN DISTRICT MAP"** button under its title bar: at least 44×44 CSS px, keyboard reachable, and also reachable when the domain was selected through its tiny-domain marker. Activating it opens the overlay.
- **Overlay (`SubmapOverlay`, a lazy chunk reusing d3-geo):**
  - desktop: a framed panel of about 80 vw × 80 vh with corner brackets over a dimmed backdrop; phones: a full-screen sheet;
  - header: a breadcrumb `<WORLD> › <DOMAIN>` (Manhattan: `BATTLEWORLD › MANHATTAN`), a SURFACE / BELOW segmented toggle (only when the sub-map has more than one layer) and a close button;
  - districts are filled with their colours; hovering shows the name; clicking selects (red outline; red is only for selection);
  - tiny districts (New Attilan) get the same 44×44 label-marker treatment as tiny domains;
  - a side info pane (at the bottom on phones): district name bar, universe, summary and the "unverified" notice;
  - a district list for keyboard and screen-reader users;
  - zoom `+` / `−` buttons at the bottom right reuse `ZoomControls`.
- **Close:** Esc or the close button closes the overlay and returns focus to the button that opened it. The view, camera and domain selection behind it are unchanged. While open, focus is trapped in the overlay (`role="dialog"`, `aria-modal="true"`).
- **Reduced motion:** no open/close animation.

### URL (planned: S-06)
- `?domain=manhattan&submap=1` opens the overlay.
- `&district=<id>` selects a district (and implies `submap=1`); `&layer=<id>` picks a layer (e.g. `&layer=below`); the default layer is omitted.
- Closing removes `submap`, `district` and `layer`. Updates use `history.replaceState` only, as elsewhere; an unknown district or layer is dropped silently, and so is `submap` on a domain without a sub-map.

### Acceptance
- Selecting Manhattan → OPEN DISTRICT MAP → the overlay shows the 3 surface districts. BELOW shows Monster Metropolis under a ghosted Earth-616 outline.
- Every district is reachable by click, by the list and by keyboard, and its entry shows.
- Deep links restore the overlay, the layer and the district. Esc closes the overlay and restores focus.
- Works at 1440×900, 1024×441 and 375×812.
- Lighthouse Accessibility stays ≥ 0.95 with the overlay open. Budgets: the overlay chunk is ≤ 15 KB gzip, and the app shell grows by ≤ 2 KB.
- The adding-a-world guide gains an "Adding a sub-map" section, dry-run tested with a fixture sub-map (planned: S-07).

### Non-goals
- 3D sub-maps. A sub-map is always 2D, because it is a portion of the planet, not a globe.
- Sub-maps nested inside sub-maps.
- District borders on the main globe or map: the main views keep showing Manhattan as one tiny domain.
- Districts as domains: they never appear in `domains.json`, the domain list, search or `?domain=`, and Battleworld's legend stays 41 domains.
- Sub-maps other than Manhattan in this delta (see "Future direction" in §3).
