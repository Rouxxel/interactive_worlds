# Battleworld — World Theme ("war-room")

> Status: **APPROVED (2026-12-20).** Values marked *(suggested)* were accepted as proposed and may be revised through Triage Mode. Moved here from the shared `documentation/specs/AESTHETICS.md` by F-13 (multi-world readiness); nothing was dropped, only relocated.
> Scope: the theme of the **Battleworld** world (slug `battleworld`, theme id `battleworld`, universe "Marvel — Secret Wars (2015)"). It fills in the values the shared spec leaves to each world: intent, palette, font families, measured contrast and the war-room Hard Don'ts. Everything structural (layout, spacing scale, type scale, components, motion, accessibility floor, chrome rules) lives in the shared [`documentation/specs/AESTHETICS.md`](../../AESTHETICS.md) and applies here too. Section numbers mirror the shared spec, so "§2" means the same topic in both files.
> Token home: every value below is a CSS custom property in `src/themes/battleworld.css`, scoped by `[data-world="battleworld"]` (moved from `src/index.css` by F-16 with no visual change).

## 1. Intent & Vibe
- **War-room tactical display.** The globe is a strategic situation board: cold, precise, monochrome, with red reserved for whatever demands attention (the selected domain, the Shield, alerts). It should feel like a command console, not a game HUD or a sci-fi movie prop. Effects and animation exist but stay restrained: each one has a job, none loops for decoration.
- **Chrome versus map.** The war-room look applies to the chrome (header, panels, inspector, list, controls), which stays black, grey, white and red. The map itself is colourful like a strategic atlas: domains carry vivid, colour-coded fills close to the reference map, so the eye reads territories at a glance, while red stays reserved for selection, the Shield and alerts.
- **References:**
  - **Fandom wikis (`*.fandom.com`):** the inspector's reading model (infobox, article prose, ruled section headings). This reference is shared by every world and is spelled out in the shared spec §1 and §5.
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

**Domain palette** (F-11; region fills only; The Shield stays `accent`, unclaimed land stays the neutral `unclaimed` hatch):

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
- The integrity test (`src/data/integrity.test.ts`) enforces palette membership, the red band, neighbour distinctness (borders within 0.2°, wrapping at ±180°) and an `accent` wall; it carries the palette as a literal, so change it together with `src/themes/battleworld.css`.

- **Dark mode only** in v1; no light theme, no theme switcher.
- **Map states** (the shared rules of the shared spec §2, with Battleworld's tokens): hover lightens the fill with a 6 % `text` wash and turns the border `text`; selected is `accent-dim` over the domain colour with a 2 px `accent` (red) border and the label on a red `accent` plate in `text-on-accent`; labels are `text` with a 3 px `bg` halo; The Shield is always drawn in red `accent` as a 2 px line.

## 3. Typography
Font families of this theme (the type scale itself is shared, see the shared spec §3):
- **Display / labels:** `Rajdhani` 600/700 *(suggested; self-hosted via `@fontsource/rajdhani`, no third-party font CDN)*, falling back to `"Arial Narrow", system-ui, sans-serif`. Used UPPERCASE with `letter-spacing: 0.08em` for the header title, infobox title bar, section headings, map labels and buttons.
- **Data / readouts:** `JetBrains Mono` 400/500 *(suggested; self-hosted via `@fontsource/jetbrains-mono`)*, falling back to `ui-monospace, Consolas, monospace`. Used for coordinates, legend numbers (`#19`), the tag chips and the status line. Tabular numerals.
- **Body / lore prose:** `system-ui, -apple-system, "Segoe UI", Roboto, sans-serif` 400. Wiki-style reading text.
- **Header title fit:** below 768 px the header title (BATTLEWORLD only) steps down fluidly, `clamp(16px, 14.5vw - 30px, 28px)`: about 16 px at 320 px, 22 px at 360 px, 24 px at 375 px, back to 28 px from about 400 px, so it fits next to the search button and the view toggle instead of truncating.

## 4. Spacing, Density & Shape
No Battleworld-specific values: the shared spec §4 applies as written (its hard edges, corner brackets and no-shadow elevation are the war-room character; the corner-bracket framing comes from the military-map reference in §1).

## 5. Component Style
No Battleworld-specific values beyond the tokens above: the shared spec §5 applies (title bars and the active view-toggle segment are filled red `accent`; the `Capital` tag uses a red `accent` border). **Imagery:** no Marvel art, no photos; the map recreation is the only visual.

**Overlay panel** (planned: S-05; Battleworld values for the shared spec §5 component, first used by the Manhattan district map):
- backdrop: `bg` `#0a0a0a` at 70 % opacity (`#0a0a0ab3`), flat, no blur and no vignette;
- breadcrumb: `BATTLEWORLD › MANHATTAN` in Rajdhani display-sm uppercase, `BATTLEWORLD` in `text-muted`, `MANHATTAN` in `text`;
- district title bar: filled red `accent` with white `text-on-accent`, exactly like the domain infobox; the active SURFACE / BELOW segment is filled red like the active view-toggle segment;
- corner brackets: 8 px `text-muted` L-strokes, as on the other panels;
- district fills come from the §2 domain palette neighbouring districts within a layer differ, and none is in the red band (checked by the sub-map integrity suite, planned: S-02); the ghosted surface outline on the BELOW layer is dashed `text-muted` (`#9a9a9a`) at 40 % opacity.

## 6. Motion & Interaction
The shared spec §6 applies. Battleworld's boot sequence types `ACQUIRING BATTLEWORLD…` and `DOMAINS: 41` (today hard-coded in `src/ui/LoadingState.tsx`; (planned: F-15) the first line comes from `world.json` `bootLine`, the count from the data).

## 7. Layout Principles
No Battleworld-specific values: the shared spec §7 applies as written.

## 8. Accessibility Floor — measured values
The rules are shared (shared spec §8); these are Battleworld's measured ratios:
- `text-muted` on `surface` is 6.55:1; `text` on `surface` is 16.5:1;
- `accent` as text colour on dark surfaces is 3.71:1, so only for WCAG large text (≥ 18.66 px bold or ≥ 24 px); smaller red text is not allowed;
- text on `accent` uses `text-on-accent` (`#ffffff`, 4.97:1);
- map labels rely on their `bg` halo (unhaloed `text` over the lightest domain fill, `domain-12`, would be only 3.14:1).

## 9. Hard Don'ts (war-room)
These add to the shared Hard Don'ts (shared spec §9):
- No hues outside black, grey, white and red in the UI chrome: no blue water, no green success, no yellow warnings. Domain fills are exempt (they use the §2 domain palette), but never the red band (337°–27°).
- No gradients, except one radial vignette behind the globe (`bg` → `#000` at the edges).
- No glow, bloom or neon effects; no glitch, flicker or chromatic-aberration effects.
- No looping decorative animation (no radar sweep, no blinking cursors after boot, no animated scanlines).
- No drop shadows, no rounded panels, no glassmorphism or blur.
- No photo textures, terrain or any reproduction of the reference artwork (no Marvel art).
