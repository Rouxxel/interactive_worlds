# Aesthetics — Visual Language

> Status: **APPROVED (2026-12-20).** Values marked *(suggested)* were accepted as proposed and may be revised through Triage Mode.
> Scope: this is the **Battleworld theme**. Future planets may get their own universe-specific theme (see PRD §3, "Per-universe UI themes"). Every value below is defined once as a CSS custom property in `src/index.css`, so a future theme is a token swap.

## 1. Intent & Vibe
- **War-room tactical display.** The globe is a strategic situation board: cold, precise, monochrome, with red reserved for whatever demands attention (the selected domain, the Shield, alerts). It should feel like a command console, not a game HUD or a sci-fi movie prop. Effects and animation exist but stay restrained: each one has a job, none loops for decoration.
- **Chrome versus map.** The war-room look applies to the chrome (header, panels, inspector, list, controls), which stays black, grey, white and red. The map itself is colourful like a strategic atlas: domains carry vivid, colour-coded fills close to the reference map, so the eye reads territories at a glance, while red stays reserved for selection, the Shield and alerts.
- **References:**
  - **Fandom wikis (`*.fandom.com`):** take the *reading* experience of the inspector:
    - a right-hand **infobox** with a title bar and label/value rows (Ruler, Source universe, Tags);
    - article-style prose below it, and section headings with a thin rule underneath;
    - dense but scannable key facts first, lore second.

    Do NOT take its ads, rails, cluttered navigation or busy backgrounds.
  - **Military/tactical map UIs** (strategy-game situation maps, defense dashboards): take the monochrome base, thin graticule lines, mono-font coordinate readouts and corner-bracket framing *(suggested)*.

## 2. Color Palette
The UI chrome is black, grey, white and red only. Domain fills are the one exception: a vivid multi-hue palette (`domain-1` … `domain-12`), with no fill in the **red band** (hue within ±25° of `accent`, i.e. 337°–27°), so red stays exclusive to selection, the selection pulse, the Shield and alerts.

| Token | Value | Role |
| --- | --- | --- |
| `bg` | `#0a0a0a` | Page / space background |
| `surface` | `#141414` | Panels (header, inspector, list) |
| `elevated` | `#1f1f1f` | Hover rows, inputs, popovers |
| `text` | `#f2f2f2` | Primary text |
| `text-on-accent` | `#ffffff` | Text on `accent` backgrounds (4.97:1) |
| `text-muted` | `#9a9a9a` | Labels, secondary text, infobox keys |
| `accent` | `#e10600` | Selection, primary action, the Shield, focus emphasis |
| `accent-hover` | `#ff2a1f` | Hover/active of accent elements |
| `accent-dim` | `#e1060033` | Selection fill overlay (red at 20 % alpha) |
| `danger` | `#e10600` | Errors (same red; errors also carry an icon and text) |
| `warning` | `#f2f2f2` | Warning text/icon: inverted chip, no extra hue |
| `warning-bg` | `#3a3a3a` | Warning chip background (pairs with `warning`) |
| `success` | `#bdbdbd` | Success: neutral grey + check icon, no green |
| `border` | `#2e2e2e` | Dividers, panel edges |
| `ring` | `#e10600` | Focus ring |
| `water` | `#050505` | Globe/map water: near-black |
| `graticule` | `#ffffff14` | Lat/lon grid lines (white at 8 % alpha) |
| `domain-1` … `domain-12` | see the domain palette below | Vivid domain fills; neighbouring domains never share a colour (assigned by the data, `Domain.color`) |
| `domain-border` | `#d9d9d9` | Domain borders (1 px on screen) |
| `unclaimed` | `#1a1a1a` | Unclaimed land fill |
| `unclaimed-hatch` | `#2e2e2e` | Unclaimed land 45° hatch lines (over `unclaimed`) |

**Domain palette** (region fills only; The Shield stays `accent`, unclaimed land stays the neutral `unclaimed` hatch):

| Token | Value | Hue | Role / typical domains |
| --- | --- | --- | --- |
| `domain-1` | `#2b9440` | green 131° | Reference greens: Greenland, Doomgard, The Warzone, Mutopia |
| `domain-2` | `#0e9470` | emerald 164° | Light greens: Marville, King James' England, Limbo |
| `domain-3` | `#0e8f8f` | teal 180° | Dark teal: Dystopia |
| `domain-4` | `#1890b4` | cyan 194° | Weirdworld, 2099 |
| `domain-5` | `#2b7bd4` | azure 212° | Technopolis, The City, Arcadia |
| `domain-6` | `#3f57d6` | blue 230° | Valley of Flame, The Monarchy of M |
| `domain-7` | `#6447c9` | indigo 253° | K'un Lun, Westchester |
| `domain-8` | `#8b3fc4` | violet 274° | Lavender/violet: Higher Avalon, Bar Sinister |
| `domain-9` | `#b13bb3` | purple 299° | Domain of Apocalypse, The Regency, Killville |
| `domain-10` | `#d2428f` | magenta 328° | Reference pinks: Utopolis, Doomstadt, New Quack City, Hala Field, New Xandar, Spider-Island |
| `domain-11` | `#bd7a12` | amber 36° | Reference oranges/browns: Valley of Doom, Arachnia, Manhattan, The Wastelands, Perfection |
| `domain-12` | `#7f9119` | olive 69° | Reference yellows: Egyptia, New Mars, The Eye of Agamotto, Sentinel Territories |

- Every value keeps ≥ 2.4:1 against the white `domain-border` and ≥ 3:1 against `bg`, so borders stay readable and the `bg` label halo still separates labels from the fill.
- Where the reference colour is red-leaning (Technopolis, Limbo, The Regency, Hala Field, Weirdworld), the domain takes the nearest non-red hue its neighbours allow.
- The integrity test (`src/data/integrity.test.ts`) enforces palette membership, the red band, neighbour distinctness (borders within 0.2°, wrapping at ±180°) and an `accent` wall; it carries the palette as a literal, so change it together with `src/index.css`.

- **Dark mode only** in v1; no light theme, no theme switcher.
- **Map states:**
  - hover: the fill lightens one step (a 6 % `text` wash) and the border turns `text`;
  - selected: `accent-dim` fill over the domain colour, a 2 px `accent` border, and the label on an `accent` plate in `text-on-accent`;
  - map labels are `text` with a 3 px `bg` halo (SVG `paint-order: stroke`; canvas stroke-then-fill), so they stay legible over every tone;
  - The Shield is always drawn in `accent` as a 2 px line.

## 3. Typography
- **Display / labels:** `Rajdhani` 600/700 *(suggested; self-hosted via `@fontsource/rajdhani`, no third-party font CDN)*, falling back to `"Arial Narrow", system-ui, sans-serif`. Used UPPERCASE with `letter-spacing: 0.08em` for the header title, infobox title bar, section headings, map labels and buttons.
- **Data / readouts:** `JetBrains Mono` 400/500 *(suggested; self-hosted via `@fontsource/jetbrains-mono`)*, falling back to `ui-monospace, Consolas, monospace`. Used for coordinates, legend numbers (`#19`), the tag chips and the status line. Tabular numerals.
- **Body / lore prose:** `system-ui, -apple-system, "Segoe UI", Roboto, sans-serif` 400. Wiki-style reading text.
- **Scale (px / weight / line-height):**
  - display-lg 28/700/1.1: header title, inspector domain name;
    - below 768 px the header title (BATTLEWORLD only) steps down fluidly, `clamp(16px, 14.5vw - 30px, 28px)`: about 16 px at 320 px, 22 px at 360 px, 24 px at 375 px, back to 28 px from about 400 px, so it fits next to the search button and the view toggle instead of truncating;
  - display-sm 14/600/1.2: section headings, buttons;
  - body 15/400/1.6: lore;
  - label 12/500/1.3: infobox keys, list rows;
  - mono 12/400/1.4: readouts and map labels (11 px at minimum zoom).

## 4. Spacing, Density & Shape
- 4 px base unit; scale `space-1..8` = 4, 8, 12, 16, 24, 32, 48, 64 px. Default density is **compact**, like a console rather than a marketing page.
- **Corner radius:** `0` for panels, infobox and inputs (hard tactical edges); `2px` for chips and buttons. Nothing is fully rounded except the focus ring on circular markers.
- **Borders:** 1 px `border` on all panels. Panels carry **corner brackets**: 8 px L-shaped strokes in `text-muted` at each corner *(suggested)*.
- **Elevation:** no drop shadows. Depth comes from the surface steps (`bg` → `surface` → `elevated`) and borders only.

## 5. Component Style
- **Buttons:** outlined, 32 px high, 1 px `border`, uppercase display-sm. Primary: `accent` border and text, filling `accent` with `text-on-accent` on hover. Disabled: 40 % opacity, no hover.
- **Inputs (search):** 36 px, `elevated` background, 1 px `border`, mono placeholder `> SEARCH DOMAIN_`. On focus the border turns `accent`.
- **Infobox (inspector top, Fandom-style):**
  - a full-width title bar (`accent` background, `text-on-accent`, display-lg, uppercase domain name);
  - then label/value rows in a 2-column table (keys `text-muted` label, values `text` body), 1 px `border` between rows;
  - then a mono readout line: `#19 · 12.4°N 41.0°E`.

  Lore prose follows below as a wiki article, with section headings ("Overview", "Notable locations") in display-sm and a 1 px `border` rule underneath.
- **Tag chips:** mono 12 px, 1 px `border`, 2 px radius, `text-muted`. The `Capital` tag uses an `accent` border.
- **Unverified lore badge:** a mono chip `UNVERIFIED INTEL` in `text-muted` with a dashed border.
- **View toggle:** a 2-segment control `[ GLOBE | MAP ]`; the active segment is filled `accent` with `text-on-accent`.
- **Icons:** Lucide-style line icons, 1.5 px stroke, 16 px *(suggested; inline SVG, no icon font)*.
- **Imagery:** none. No Marvel art, no photos; the map recreation is the only visual.

## 6. Motion & Interaction
Allowed effects, each with a purpose. Everything else is static.

| Effect | Spec |
| --- | --- |
| Globe auto-rotate | ≈ 6°/s; stops on first interaction; resumes after 30 s idle *(suggested)* |
| Camera focus to domain | 800 ms `cubic-bezier(0.22, 1, 0.36, 1)` |
| 2D pan/zoom to domain | 600 ms same easing |
| Selection pulse | one expanding `accent` ring from the domain center, 600 ms, fades out; plays once per selection |
| Hover highlight | 120 ms `ease-out` tone/border change |
| Panel open/close (drawer/sheet) | 200 ms `ease-out` slide plus fade |
| View toggle crossfade | 250 ms opacity crossfade between globe and map |
| Boot sequence (loading state) | mono status lines typed in (`ACQUIRING BATTLEWORLD…`, `DOMAINS: 41`), ≤ 1.2 s, skipped as soon as data is ready |
| Scanline overlay | static 2 px horizontal lines at 3 % opacity over the canvas only; does not animate |
| Graticule | static 15° lat/lon grid on globe and map in `graticule` |

- **Feedback:**
  - errors are an inline panel with an `accent` left bar plus a retry button;
  - empty search results show the mono line `NO MATCHING DOMAINS`;
  - no toasts in v1.
- **`prefers-reduced-motion: reduce`:**
  - no auto-rotate, no pulse, no boot typing, no crossfade;
  - camera and pan moves become instant;
  - hover changes stay.

## 7. Layout Principles
- The view (globe or map) is always full-viewport behind the chrome; the chrome floats over it on `surface` panels.
- **Header:** top bar, 48 px, full width. Title on the left; search and the view toggle on the right.
- **Inspector:**
  - ≥ 768 px: right drawer, 400 px wide, full height under the header;
  - < 768 px: bottom sheet, 60 % viewport height, draggable to 90 %.
- **Domain list:** a left collapsible panel, 280 px, closed by default on < 1024 px.
- **Breakpoints that matter:** 768 px (drawer vs sheet) and 1024 px (list open by default). Test widths are 375, 768 and 1440.
- Lore column max width is 65 ch inside the inspector. Text is left-aligned, never centered, except the boot sequence.

## 8. Accessibility Floor
- **Contrast:**
  - WCAG AA, with body text ≥ 4.5:1 (`text-muted` on `surface` is 6.55:1; `text` on `surface` is 16.5:1);
  - `accent` as text colour on dark surfaces is 3.71:1, so only for WCAG large text (≥ 18.66 px bold or ≥ 24 px); smaller red text is not allowed;
  - text on `accent` uses `text-on-accent` (`#ffffff`, 4.97:1);
  - map labels rely on their `bg` halo (unhaloed `text` over the lightest domain fill, `domain-12`, would be only 3.14:1).
- **Focus:** always visible: a 2 px `ring` outline with 2 px offset. Browser-default focus styles are replaced, never removed.
- **Touch targets:** ≥ 44×44 CSS px, including tiny-domain markers.
- **Reduced motion:** honored as in §6.
- **Colour independence:** selection is never conveyed by colour alone; it also gets a thicker border, the label and the inspector.

## 9. Hard Don'ts
- No hues outside black, grey, white and red in the UI chrome: no blue water, no green success, no yellow warnings. Domain fills are exempt (they use the §2 domain palette), but never the red band (337°–27°).
- No gradients, except one radial vignette behind the globe (`bg` → `#000` at the edges).
- No glow, bloom or neon effects; no glitch, flicker or chromatic-aberration effects.
- No looping decorative animation (no radar sweep, no blinking cursors after boot, no animated scanlines).
- No drop shadows, no rounded panels, no glassmorphism or blur.
- No photo textures, terrain or any reproduction of the reference artwork.
- No centered body text; no all-caps body prose (caps are for display and labels only).
- No emoji in the UI.
