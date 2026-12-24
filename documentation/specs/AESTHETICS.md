# Aesthetics — Visual Language (shared by every world)

> Status: **APPROVED (2026-12-20).** Values marked *(suggested)* were accepted as proposed and may be revised through Triage Mode. Split by F-13 (multi-world readiness): the rules every world shares stay here; each world's look moved to its own file, with nothing dropped.
> Scope: the **shared** rules: layout, spacing scale, type scale, components, motion, the accessibility floor and the chrome rules. They bind every world and every UI issue.
> **Per-world themes:** each world has a theme spec at `documentation/specs/worlds/<slug>/AESTHETICS.md` and a matching token file `src/themes/<theme>.css`, which sets the design-token values under `[data-world="<slug>"]` (on `<html>`) (PRD "Delta: Multi-world readiness", ARCHITECTURE §5 "Worlds"). A theme supplies the intent, the palette values, the font families, its measured contrast and any extra Hard Don'ts; it never changes the structure below. Section numbers in the world files mirror this file.
> **Worlds today:** [Battleworld, the "war-room" theme](worlds/battleworld/AESTHETICS.md). Its values live in `src/themes/battleworld.css`.

## 1. Intent & Vibe
- Each world's UI takes on the character of its own universe (PRD §3, "Per-universe UI themes"); the intent is written in the world's theme spec §1.
- **Shared across worlds:**
  - **Chrome versus map.** The chrome (header, panels, inspector, list, controls) is restrained and uses the theme's chrome tokens; the map carries the colour, with colour-coded domain fills so the eye reads territories at a glance. The theme's `accent` stays reserved for selection, the selection pulse, wall domains and alerts, so domain fills must stay visibly apart from it (each theme states its exclusion rule, e.g. Battleworld's red band).
  - **Restraint.** Effects and animation exist but each one has a job; none loops for decoration.
  - **Reading model — Fandom wikis (`*.fandom.com`):** take the *reading* experience of the inspector:
    - a right-hand **infobox** with a title bar and label/value rows (Ruler, Origin universe, Notable characters, Tags), each only when the data exists;
    - article-style prose below it, and section headings with a thin rule underneath;
    - dense but scannable key facts first, lore second.

    Do NOT take its ads, rails, cluttered navigation or busy backgrounds.

## 2. Color Tokens (contract) & Map States
Every theme defines **all** of these tokens (values in its theme spec §2 and its `src/themes/<theme>.css`). Components and views reference token names only, never literal colours, so a new world is a token swap.

| Token | Role |
| --- | --- |
| `bg` | Page / space background |
| `surface` | Panels (header, inspector, list) |
| `elevated` | Hover rows, inputs, popovers |
| `text` | Primary text |
| `text-on-accent` | Text on `accent` backgrounds (≥ 4.5:1) |
| `text-muted` | Labels, secondary text, infobox keys |
| `accent` | Selection, primary action, wall domains, focus emphasis |
| `accent-hover` | Hover/active of accent elements |
| `accent-dim` | Selection fill overlay (`accent` at low alpha) |
| `danger` | Errors (errors also carry an icon and text) |
| `warning` | Warning text/icon |
| `warning-bg` | Warning chip background (pairs with `warning`) |
| `success` | Success (with a check icon) |
| `border` | Dividers, panel edges |
| `ring` | Focus ring |
| `water` | Globe/map water |
| `graticule` | Lat/lon grid lines |
| `domain-1` … `domain-12` | Domain fills; neighbouring domains never share a colour (assigned by the data, `Domain.color`) |
| `domain-border` | Domain borders (1 px on screen) |
| `unclaimed` | Unclaimed land fill |
| `unclaimed-hatch` | Unclaimed land 45° hatch lines (over `unclaimed`) |

- Domain fills keep enough contrast against `domain-border` and `bg` that borders stay readable and the `bg` label halo still separates labels from the fill (Battleworld: ≥ 2.4:1 and ≥ 3:1).
- Wall domains (`kind: "wall"`, e.g. Battleworld's Shield) use `accent`; unclaimed land uses the neutral `unclaimed` hatch.
- No user-facing light/dark or theme switcher: each world ships exactly one theme.
- **Map states (all worlds):**
  - hover: the fill lightens (an 18 % `text` wash, strong enough to read on vivid fills) and the border turns `text`;
  - selected: `accent-dim` fill over the domain colour, a 2 px `accent` border, and the label on an `accent` plate in `text-on-accent`;
  - region labels are `text` in mono uppercase with a 3 px `bg` halo (SVG `paint-order: stroke`; canvas stroke-then-fill), so they stay legible over every tone. They are `pointer-events: none` and `aria-hidden` — the inspector carries the name for assistive tech;
  - label placement (all worlds): a name draws inside its own region as plain haloed text, centred as close to the region's visual middle as fits. When no inside position holds the whole label, the fallback depends on the view. **2D map (F-43 fixed layouts):** each region's layout — line breaks, rotation and font size — is chosen once per data load/resize and stays constant at every zoom; the font shrinks as needed (wrapped → tilted → smaller) down to a legibility floor of ~7 px, and only eight whitelisted domains that truly lack interior room (Manhattan, The Eye of Agamotto, Spider-Island, Marville, New Quack City, Westchester, The Far East, Hala Field) may place the name outside on a **callout leader** — every other region's name stays inside its borders. **Globe:** any domain whose name does not fit inside moves just outside it on the same **callout leader**: a core ~2.5 px wide (at the 11 px base label size, scaling with the font) in the region's own `Domain.color`, wrapped in a ~1.5 px `text` casing on each side so it reads over any fill, ending in a `Domain.color` dot ringed in `text` on the region's edge. The leader always meets a short `Domain.color` underline centred under the name, so the name↔region association survives overlapping callouts; where the leader approaches from above or sideways, the segment behind the name is hidden by its halo and only the stubs either side show. The label itself always sits on water or unclaimed land, never on another region's interior, and labels never overlap each other (the lower-priority one yields). Below the legibility gate the label hides entirely;
  - a domain crossing the map's ±180° seam draws its name once per side;
  - wall domains (Battleworld: The Shield) are always drawn in `accent` — a filled band for polygon walls, a 2 px line for line walls.

## 3. Typography
Three type roles; each theme names the families in its spec §3 (self-hosted only, no third-party font CDN):
- **Display / labels:** UPPERCASE with `letter-spacing: 0.08em` for the header title, infobox title bar, section headings, map labels and buttons.
- **Data / readouts:** monospace with tabular numerals, for coordinates, legend numbers (`#19`), the tag chips and the status line.
- **Body / lore prose:** a system sans stack, 400. Wiki-style reading text.
- **Scale (px / weight / line-height):**
  - display-lg 28/700/1.1: header title, inspector domain name;
    - below 768 px the header title steps down fluidly, `clamp(16px, 14.5vw - 30px, 28px)`, so it fits next to the search button and the view toggle instead of truncating (tuned for the Battleworld title, see its theme spec §3; a world with a longer `title` must verify the fit at 320 px);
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
- **World switcher** (planned: F-19): renders nothing while only one world is registered. With 2+ worlds it is a compact menu button in the header showing the current world `name`, styled like the other chrome buttons, keyboard-operable (menu-button pattern) with ≥ 44 px targets.
- **Overlay panel** (planned: S-05; the sub-map district map, PRD "Delta: Sub-maps", ARCHITECTURE §6.6): a modal panel over the current view, which stays mounted and unchanged behind it.
  - **Dialog:** `role="dialog"`, `aria-modal="true"`, labelled by the breadcrumb. Focus moves into the panel on open and is trapped there while it is open; Esc and the close button close it and return focus to the button that opened it (the inspector's "OPEN DISTRICT MAP" after a deep link).
  - **Backdrop:** a full-viewport dim over the view and the chrome, `bg` at the theme's backdrop opacity (theme spec §5; default 70 %). Flat colour only: no blur, no gradient.
  - **Frame (≥ 768 px):** a `surface` panel of about 80 vw × 80 vh, centred, 1 px `border`, radius `0`, with the §4 corner brackets. No shadow.
  - **Phone sheet (< 768 px):** the panel becomes a full-screen sheet (100 vw × 100 dvh), still with its header and close button; no brackets needed at the screen edge.
  - **Header bar:** one row, 48 px, `surface` with a 1 px `border` rule below:
    - left: the **breadcrumb** `<WORLD> › <DOMAIN>` (e.g. `BATTLEWORLD › MANHATTAN`) in display-sm uppercase, the world part `text-muted`, the domain part `text`; the `›` separator is `aria-hidden`;
    - centre or right: the **layer toggle**, a segmented control like the view toggle (`[ SURFACE | BELOW ]`), only when the sub-map has more than one layer; the active segment is filled `accent` with `text-on-accent`; it uses the same ARIA pattern as the view toggle, with ≥ 44 px targets;
    - far right: the **close button**, an icon button (Lucide `x`) with `aria-label="Close district map"`, ≥ 44×44.
  - **Map area:** the planar map on a `water` background, with no graticule (a sub-map has no lat/lon). Districts use the §2 map states (fill from `District.color`, 1 px `domain-border`, hover wash with a name tooltip, selected `accent-dim` + 2 px `accent` border); red stays for selection only. Tiny districts get the 44×44 label marker. Zoom `+` / `−` (the shared zoom controls) sit at the bottom right of the map area.
  - **Ghosted lower-layer outline:** on a non-default layer (e.g. BELOW), the default layer's footprint is drawn underneath as a 1 px dashed `text-muted` line at 40 % opacity, with no fill and no pointer events, so it reads as context, never as a selectable district.
  - **District pane:** a right-hand pane, 320 px, inside the frame (≥ 768 px); a bottom pane, up to 45 % of the sheet height and scrollable, on phones. It reuses the infobox style: a title bar (`accent` background, `text-on-accent`, uppercase district name), a label/value row for Source universe, tags as chips when present, the summary as body prose (65 ch max) and the `UNVERIFIED INTEL` badge while `loreStatus` is `"unverified"`. With nothing selected it shows the mono line `SELECT A DISTRICT`.
  - **District list:** a compact list (label rows, like the domain list) of the active layer's districts inside the pane, keyboard-operable, which selects exactly like a click; every district is reachable without the SVG.
- **Compass rose (F-47):** an 8-point floating rose (N, NE, E, SE, S, SW, W, NW) in the bottom-right controls corner of both views — above the zoom pair on the map, at the corner itself on the globe (the globe has no zoom buttons), with the same drawer/sheet offsets as the zoom controls.
  - **Plate:** an 88 px square, `bg-surface` with a 1 px `border` and `rounded-control` (2 px), matching `ZoomControls`; the rose SVG sits inside with `text`/`text-muted` strokes and `font-mono` uppercase letters — cardinals `text` at 12 px/600, intercardinals `text-muted` at 9 px. No `accent`: the rose is orientation chrome, not a state.
  - **Behaviour:** `pointer-events-none` and `aria-hidden` (decorative; it carries no actionable content). Static on the north-up 2D map; on the globe the marker ring counter-rotates with camera azimuth via a transform-only per-frame update (no re-render, no layout work) and freezes with the scene while the view is hidden.
- **Icons:** Lucide-style line icons, 1.5 px stroke, 16 px *(suggested; inline SVG, no icon font)*.
- **Imagery:** none. No franchise art, no photos; the map recreation is the only visual.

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
| Overlay panel open/close (planned: S-05) | 200 ms `ease-out`: the backdrop fades in, the panel fades in and scales from 0.98 to 1 (the phone sheet slides up instead); reversed on close |
| Sub-map layer switch (planned: S-05) | 150 ms opacity crossfade between layers |
| First visit to a mode | Empty ocean or sphere with the static 15° grid on the first paint. A brief geographic sweep fades each available region into its color. Outlines and labels follow the shape. Selected regions lead. |
| Loading status | Small mono status at the lower right while the destination surface initializes. Type the manifest boot line and domain count within 1.2 s. Use `ACQUIRING WORLD…` before the manifest arrives. |
| Scanline overlay | static 2 px horizontal lines at 3 % opacity over the canvas only; does not animate |
| Graticule | static 15° lat/lon grid on globe and map in `graticule` |
| Graticule labels | small gray coordinate text along grid lines on the 2D map (9 px `text-muted` mono, gated below 1.5× zoom, `pointer-events-none`, `aria-hidden`) |

- **Feedback:**
  - errors are an inline panel with an `accent` left bar plus a retry button; the wording names no world (planned: F-15);
  - empty search results show the mono line `NO MATCHING DOMAINS`;
  - no toasts in v1.
- **`prefers-reduced-motion: reduce`:**
  - no auto-rotate, no pulse, no boot typing, no crossfade, no region stagger or fade;
  - the overlay panel opens and closes with no animation, and layer switches are instant;
  - camera and pan moves become instant;
  - hover changes stay.

## 7. Layout Principles
- The view (globe or map) is always full-viewport behind the chrome; the chrome floats over it on `surface` panels.
- **Header:** top bar, 48 px, full width. Title on the left; search and the view toggle on the right (plus the world switcher once 2+ worlds exist, planned: F-19). The header still fits at 320 px.
- **Inspector:**
  - ≥ 768 px: right drawer, 400 px wide, full height under the header;
  - < 768 px: bottom sheet, 60 % viewport height, draggable to 90 %.
- **Domain list:** a left collapsible panel, 280 px, closed by default on < 1024 px.
- **Overlay panel** (planned: S-05): sits above the view, the header, the inspector and the domain list. About 80 vw × 80 vh centred at ≥ 768 px; a full-screen sheet below 768 px. Its district pane is on the right at ≥ 768 px and at the bottom below. It must work at 1440×900, 1024×441 (short landscape: the pane scrolls, the map keeps at least half the panel height) and 375×812.
- **Breakpoints that matter:** 768 px (drawer vs sheet) and 1024 px (list open by default). Test widths are 375, 768 and 1440.
- Lore column max width is 65 ch inside the inspector. Text is left-aligned.

## 8. Accessibility Floor
Every theme must meet these; its measured ratios go in its theme spec §8.
- **Contrast:**
  - WCAG AA, with body text ≥ 4.5:1 (`text` and `text-muted` on `surface`);
  - `accent` as a text colour is allowed for small text only if it reaches 4.5:1 on the theme's surfaces; otherwise only for WCAG large text (≥ 18.66 px bold or ≥ 24 px) (Battleworld's red is 3.71:1, so large text only);
  - text on `accent` uses `text-on-accent` (≥ 4.5:1);
  - map labels rely on their `bg` halo wherever unhaloed `text` over the lightest domain fill would fall below 4.5:1.
- **Focus:** always visible: a 2 px `ring` outline with 2 px offset. Browser-default focus styles are replaced, never removed.
- **Touch targets:** ≥ 44×44 CSS px, including tiny-domain markers.
- **Reduced motion:** honored as in §6.
- **Colour independence:** selection is never conveyed by colour alone; it also gets a thicker border, the label and the inspector.

## 9. Hard Don'ts (all worlds)
Each theme adds its own (Battleworld: [war-room Hard Don'ts](worlds/battleworld/AESTHETICS.md#9-hard-donts-war-room)).
- No colour literals in components or views: colours come from the §2 tokens.
- No domain fill that can be confused with `accent` (each theme defines its exclusion band).
- No looping decorative animation (no radar sweep, no blinking cursors after boot, no animated scanlines).
- No drop shadows, no rounded panels, no glassmorphism or blur (§4).
- No photo textures, terrain or any reproduction of a reference artwork; no franchise art.
- No centered body text; no all-caps body prose (caps are for display and labels only).
- No emoji in the UI.
