// Region-name label layer for the 2D map (F-32; PRD "Labels", AESTHETICS.md §2).
//
// `computeRegionLabels` turns F-31 `placeDomainLabels` placements (lon/lat) into screen-space
// items once per zoom settle; `RegionLabels` renders them as SVG `<text>` with leader lines,
// and `placeRegionLabels` re-positions them on every zoom frame so pan and zoom stay smooth
// without re-running the placement search.
//
// Performance note: `placeDomainLabels` asks `isFree(lon, lat)` for every candidate sample.
// Backing that with `pickDomain` costs ~0.7 ms per call (spherical `geoContains` over every
// feature) and ~8 s per full evaluation at 1×. The map already renders each region as a
// projected path, so containment is evaluated against those same projected rings in plain
// 2D — pixel-identical to the fill the user sees (and the parity test validates the same
// even-odd rule against real hit-testing). Spherical `pickDomain` can disagree with the
// render near edges; for on-screen labels the planar test is the correct one.
import { geoContains } from "d3-geo";
import type { GeoProjection } from "d3-geo";
import type { ZoomTransform } from "d3-zoom";
import type { LabelPlacement, LabelPoint, PreparedDomain } from "../../geo/labels.ts";
import { placeDomainLabels } from "../../geo/labels.ts";

/** AESTHETICS §3: map labels are mono 12/400/1.4, rendered at 11 px at minimum zoom (1×)… */
export const LABEL_FONT_BASE_PX = 11;
/** …and scale with the zoom transform, clamped to a legible band. */
export const LABEL_FONT_MIN_PX = 11;
export const LABEL_FONT_MAX_PX = 18;
/** JetBrains Mono advance (~0.6 em) plus the 0.08 em label tracking, as a fraction of font size. */
const LABEL_CHAR_EM = 0.68;
/** Label line-height, matching the mono 1.4 role (also the wrapped-line pitch, F-37). */
export const LABEL_LINE_EM = 1.4;
/** Extra air kept between two label rects when de-colliding, in px. */
const LABEL_COLLISION_GAP_PX = 4;
/** Clearance re-checked around a relocated label rect (F-31's `paddingPx` default). */
const LABEL_RELOCATE_PAD_PX = 2;
/** Fraction grid for re-validating a relocated outside rect (labels.ts `OUTSIDE_SAMPLE_FRACS`). */
const RELOCATE_OUTSIDE_FRACS = [-1, 0, 1] as const;
/** Fraction grid for re-validating a relocated inside rect (labels.ts `INSIDE_SAMPLE_FRACS`). */
const RELOCATE_INSIDE_FRACS = [-1, -0.5, 0, 0.5, 1] as const;
/** Macrotask yield cadence inside `computeRegionLabels` so the UI never blocks on one task. */
const YIELD_EVERY = 4;

// F-35 callout restyle (AESTHETICS.md §2): outside placements get a heavier leader —
// a light casing around a domain-colour core — that meets a short domain-colour
// underline under the name, plus a domain-colour edge dot with a light ring.
/** Leader core width in px at the 11 px base font; scales with `fontPx` like the text. */
export const CALLOUT_CORE_PX = 2.5;
/** Light casing painted on each side of the leader core, in px at the base font. */
export const CALLOUT_OUTLINE_PX = 1.5;
/** Underline centre offset below the label centre and its width, in em / advance fractions. */
export const CALLOUT_UNDERLINE_Y_EM = 0.72;
export const CALLOUT_UNDERLINE_WIDTH = 0.6;

/** One domain ready for placement: its F-31 precomputation plus display fields. */
export interface PreparedLabelDomain {
  id: string;
  name: string;
  prepared: PreparedDomain;
  /** Region fill colour (`Domain.color`): the outside callout's leader/underline take it. */
  color: string;
  /** Approximate region size for label-vs-label priority (larger regions keep their names). */
  area: number;
}

/** A rendered label: anchors in map px at 1× (the `placeAnchors` space). */
export interface RegionLabelItem {
  /** Unique React key; seam sides of one domain share `id` but differ in `key`. */
  key: string;
  id: string;
  name: string;
  /** The region's fill colour (`Domain.color`), used by the outside callout. */
  color: string;
  /** Label centre, projected at 1×. */
  x: number;
  y: number;
  /** Region-edge anchor for the leader line, projected at 1× (`null` = inside label). */
  lx: number | null;
  ly: number | null;
  inside: boolean;
  /** Wrapped layout (F-37): the name split into centred lines; render instead of `name`. */
  lines?: string[];
  /** Tilted layout (F-37): screen-space rotation around the label centre, degrees. */
  rotationDeg?: number;
}

/** Screen-px label size for zoom scale `k`: 11 px at 1×, growing with zoom, clamped. */
export function labelFontPx(k: number): number {
  return Math.min(LABEL_FONT_MAX_PX, Math.max(LABEL_FONT_MIN_PX, LABEL_FONT_BASE_PX * k));
}

/** Estimated label box in px at font size `fontPx` (must match `placeRegionLabels`). */
export function labelSizePx(name: string, fontPx: number): { widthPx: number; heightPx: number } {
  return {
    widthPx: Math.ceil(name.length * fontPx * LABEL_CHAR_EM),
    heightPx: Math.ceil(fontPx * LABEL_LINE_EM),
  };
}

/**
 * Screen-px bounding box of a `widthPx`×`heightPx` label rect rotated `rotationDeg`
 * around its centre (SVG `rotate` convention, y-down). F-37: label-vs-label
 * de-collision and the globe's fit gate use this footprint, not the unrotated box.
 */
export function rotatedLabelFootprint(
  widthPx: number,
  heightPx: number,
  rotationDeg: number,
): { widthPx: number; heightPx: number } {
  if (rotationDeg === 0) return { widthPx, heightPx };
  const rad = (rotationDeg * Math.PI) / 180;
  const c = Math.abs(Math.cos(rad));
  const s = Math.abs(Math.sin(rad));
  return { widthPx: widthPx * c + heightPx * s, heightPx: widthPx * s + heightPx * c };
}

type ScreenRing = Array<[number, number]>;

/** Parses the absolute `M`/`L`/`Z` path data `geoPath` emits into rings (same as the parity test). */
export function ringsOfPath(d: string): ScreenRing[] {
  const rings: ScreenRing[] = [];
  for (const [, command, args] of d.matchAll(/([MLZ])([^MLZ]*)/g)) {
    const numbers = args.split(/[ ,]+/).filter((s) => s !== "").map(Number);
    if (command === "M") rings.push([]);
    for (let i = 0; i + 1 < numbers.length; i += 2) rings[rings.length - 1].push([numbers[i], numbers[i + 1]]);
  }
  return rings;
}

/** Even-odd point-in-path over a feature's rings: what the browser's fill hit-test does here. */
function pointInRings(rings: ScreenRing[], point: readonly [number, number]): boolean {
  const [x, y] = point;
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

function pointInAny(ringSets: readonly ScreenRing[][], point: readonly [number, number]): boolean {
  return ringSets.some((rings) => pointInRings(rings, point));
}

export interface RegionLabelComputation {
  /** The 1× map projection (`createMapProjection`); `k` scales it into screen px. */
  projection: GeoProjection;
  /** Current zoom scale. */
  k: number;
  entries: readonly PreparedLabelDomain[];
  /** Projected rings (map px at 1×) of every region and polygon wall — the occupied set. */
  occRings: readonly ScreenRing[][];
  /** Projected rings of unclaimed land: free for labels, but not "water" for the preference. */
  unclRings: readonly ScreenRing[][];
}

interface Candidate {
  entry: PreparedLabelDomain;
  placement: LabelPlacement;
  /** Screen-space rect centre at the compute `k` (translate-invariant, so overlap is exact). */
  cx: number;
  cy: number;
}

/** A label rect in screen px at the compute `k`, as rotated-bounds half extents
 *  (`ex`/`ey` already include `rotationDeg`, so overlap stays axis-aligned). */
interface LabelRect {
  cx: number;
  cy: number;
  ex: number;
  ey: number;
}

function rectsOverlap(a: LabelRect, b: LabelRect): boolean {
  return (
    Math.abs(a.cx - b.cx) < a.ex + b.ex + LABEL_COLLISION_GAP_PX &&
    Math.abs(a.cy - b.cy) < a.ey + b.ey + LABEL_COLLISION_GAP_PX
  );
}

/** Half extents of a placement's on-screen footprint (rotated bounding box, F-37). */
function placementHalfExtents(placement: LabelPlacement): { ex: number; ey: number } {
  const foot = rotatedLabelFootprint(placement.widthPx, placement.heightPx, placement.rotationDeg ?? 0);
  return { ex: foot.widthPx / 2, ey: foot.heightPx / 2 };
}

/**
 * Ordered screen-px offsets to try when a label's chosen position collides with an
 * already-placed one (F-36: reposition, never silently drop). Callouts fan out
 * perpendicular to their leader first — the name slides sideways while the leader
 * re-aims at the same region-edge anchor — then along the leader, then a widening
 * fallback spiral (the only option for inside labels, which have no leader, and for
 * crowded spots). The caller re-validates each candidate for overlap AND placement
 * legality (free space outside, inside its own region for inside placements) before
 * accepting it. Shared with the globe's per-frame de-collision in `Markers3D.tsx`.
 */
export function labelCollisionOffsets(
  leaderDx: number,
  leaderDy: number,
  widthPx: number,
  heightPx: number,
): Array<readonly [number, number]> {
  const offsets: Array<readonly [number, number]> = [];
  const seen = new Set<string>();
  const push = (x: number, y: number) => {
    const key = `${x.toFixed(3)},${y.toFixed(3)}`;
    if (!seen.has(key)) {
      seen.add(key);
      offsets.push([x, y]);
    }
  };
  // One label row plus air: the smallest step that can clear a same-height neighbour.
  const step = Math.max(heightPx + LABEL_COLLISION_GAP_PX, (widthPx + heightPx) / 4, 8);
  const len = Math.hypot(leaderDx, leaderDy);
  if (len > 1e-6) {
    const ax = leaderDx / len;
    const ay = leaderDy / len;
    const px = -ay;
    const py = ax;
    for (let ring = 1; ring <= 4; ring++) {
      const d = ring * step;
      // Beside the callout: perpendicular to the leader, alternating sides.
      push(px * d, py * d);
      push(-px * d, -py * d);
      // Along the leader: further out, then back toward the region.
      push(ax * d, ay * d);
      push(-ax * d * 0.6, -ay * d * 0.6);
      // Diagonals between the two.
      push((px + ax) * d * 0.7, (py + ay) * d * 0.7);
      push((-px - ax) * d * 0.7, (-py - ay) * d * 0.7);
      push((px - ax) * d * 0.7, (py - ay) * d * 0.7);
      push((-px + ax) * d * 0.7, (-py + ay) * d * 0.7);
    }
  }
  // Fallback spiral (the only option for inside labels): 8 directions at widening
  // radii, so a crowded spot still finds the nearest clear position.
  for (const radius of [1, 1.75, 2.75, 4]) {
    for (const [cx, cy] of [
      [1, 0],
      [0, 1],
      [-1, 0],
      [0, -1],
      [0.7071, 0.7071],
      [-0.7071, 0.7071],
      [0.7071, -0.7071],
      [-0.7071, -0.7071],
    ] as const) {
      push(cx * step * radius, cy * step * radius);
    }
  }
  return offsets;
}

function wrapDeg(lon: number): number {
  return ((((lon + 180) % 360) + 360) % 360) - 180;
}

/**
 * Evaluates every domain at zoom `k` and returns the de-collided label items. Async and
 * chunked: each domain is one `placeDomainLabels` call (~2–15 ms with the planar `isFree`),
 * yielding to the event loop every `YIELD_EVERY` domains so zoom/pan never blocks.
 */
export async function computeRegionLabels(input: RegionLabelComputation): Promise<RegionLabelItem[]> {
  const { projection, k, entries, occRings, unclRings } = input;
  const fontPx = labelFontPx(k);
  // Screen px = k × the 1× projection, without the pan translate: placements are
  // translate-invariant, so panning never invalidates them.
  const project = (lon: number, lat: number) => {
    const p = projection([lon, lat]);
    return p === null ? { x: 0, y: 0 } : { x: p[0] * k, y: p[1] * k };
  };
  const project1x = (lon: number, lat: number) => projection([lon, lat]);
  const fastFree = (lon: number, lat: number) => {
    const p = project1x(lon, lat);
    if (p === null) return false;
    return !pointInAny(occRings, p);
  };
  const fastWater = (lon: number, lat: number) => {
    if (!fastFree(lon, lat)) return false;
    const p = project1x(lon, lat);
    return p === null ? false : !pointInAny(unclRings, p);
  };
  const viewport = { project, isFree: fastFree, isWater: fastWater };

  const candidates: Candidate[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    // F-40: wall-kind domains (The Shield — the only wall in the pack) are barriers,
    // not named regions: no interior label and no outside callout. They stay fully
    // selectable/pickable; the inspector and the selected accent plate carry the name.
    if (entry.prepared.feature.properties?.kind === "wall") continue;
    const size = labelSizePx(entry.name, fontPx);
    // F-37 opt-in: the engine tries horizontal → wrapped → tilted inside layouts;
    // `lines`/`rotationDeg` come back on the placement and are rendered below.
    const placements = placeDomainLabels(entry.prepared, size, viewport, {
      text: entry.name,
      allowRotated: true,
    });
    for (const placement of placements) {
      const c = project(placement.center.lon, placement.center.lat);
      candidates.push({ entry, placement, cx: c.x, cy: c.y });
    }
    if ((i + 1) % YIELD_EVERY === 0) await new Promise((resolve) => setTimeout(resolve, 0));
  }

  // px per degree (at the 1× projection) around a point, by finite difference — the
  // same local-scale trick labels.ts `pxPerDegAt` uses, for turning screen-px
  // de-collision offsets back into lon/lat.
  const scaleAt = (lon: number, lat: number): { lon: number; lat: number } | null => {
    const p0 = project1x(lon, lat);
    if (p0 === null) return null;
    const d = 0.25;
    const px = project1x(lon + d, Math.max(-90, Math.min(90, lat)));
    const py = project1x(lon, Math.min(90, lat + d));
    if (px === null || py === null) return null;
    const sx = Math.abs(px[0] - p0[0]) / d;
    const sy = Math.abs(py[1] - p0[1]) / d;
    return {
      lon: sx > 1e-9 ? sx : sy > 1e-9 ? sy : 1,
      lat: sy > 1e-9 ? sy : sx > 1e-9 ? sx : 1,
    };
  };

  /**
   * Re-validates a relocated centre the way `placeDomainLabels` validated the original:
   * outside callouts keep their whole rect on free space (water/unclaimed), inside
   * labels keep theirs inside their own region and on their seam side.
   */
  const relocatedValid = (candidate: Candidate, center: LabelPoint): boolean => {
    const { entry, placement } = candidate;
    const scale = scaleAt(center.lon, center.lat);
    if (scale === null) return false;
    if (placement.inside) {
      const feature = entry.prepared.feature;
      const sign = placement.center.lon > 0 ? 1 : placement.center.lon < 0 ? -1 : 0;
      const side =
        entry.prepared.sides.find((s) => s.sign === sign) ??
        entry.prepared.sides.find((s) => s.sign === 0) ??
        entry.prepared.sides[0];
      // F-37: sample the rect the way labels.ts `rectInside` does — screen-px
      // offsets rotated by `rotationDeg` (0 for upright), then back to degrees.
      const rot = placement.rotationDeg ?? 0;
      const rad = (rot * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const hwPx = placement.widthPx / 2 + LABEL_RELOCATE_PAD_PX;
      const hhPx = placement.heightPx / 2 + LABEL_RELOCATE_PAD_PX;
      for (const fx of RELOCATE_INSIDE_FRACS) {
        for (const fy of RELOCATE_INSIDE_FRACS) {
          const px = fx * hwPx;
          const py = fy * hhPx;
          const rx = px * cos - py * sin;
          const ry = px * sin + py * cos;
          const lon = center.lon + rx / (k * scale.lon);
          const lat = center.lat - ry / (k * scale.lat);
          if (side !== undefined && side.sign !== 0) {
            const s = wrapDeg(lon) > 0 ? 1 : wrapDeg(lon) < 0 ? -1 : 0;
            if (s !== side.sign) return false;
          }
          if (!geoContains(feature, [lon, lat])) return false;
        }
      }
      return true;
    }
    const hwDeg = (placement.widthPx / 2 + LABEL_RELOCATE_PAD_PX) / (k * scale.lon);
    const hhDeg = (placement.heightPx / 2 + LABEL_RELOCATE_PAD_PX) / (k * scale.lat);
    for (const fx of RELOCATE_OUTSIDE_FRACS) {
      for (const fy of RELOCATE_OUTSIDE_FRACS) {
        if (!fastFree(center.lon + fx * hwDeg, center.lat + fy * hhDeg)) return false;
      }
    }
    return true;
  };

  /** Screen-px offset (at compute `k`) → a new label centre in lon/lat, or null when the
   *  offset would cross the ±180 seam or leave the world. */
  const moveCenter = (
    candidate: Candidate,
    ox: number,
    oy: number,
  ): { cx: number; cy: number; center: LabelPoint } | null => {
    const { placement } = candidate;
    const scale = scaleAt(placement.center.lon, placement.center.lat);
    if (scale === null) return null;
    const lon = wrapDeg(placement.center.lon + ox / (k * scale.lon));
    const lat = placement.center.lat - oy / (k * scale.lat);
    if (lat < -90 || lat > 90) return null;
    // A wrapped longitude means the offset crossed the seam: the label would jump to
    // the map's opposite edge, so reject it (seam-side labels stay on their side).
    if (Math.abs(lon - placement.center.lon) > 180) return null;
    const p = project1x(lon, lat);
    if (p === null) return null;
    return { cx: p[0] * k, cy: p[1] * k, center: { lon, lat } };
  };

  // Label-vs-label de-collision (AESTHETICS §2, F-36): larger regions pick first; a
  // colliding label is REPOSITIONED beside the placed ones — callouts fan out
  // perpendicular to their leader, inside labels take the fallback spiral — and is
  // dropped only when no offset both clears every placed rect and stays legal. Two
  // labels therefore never render on top of each other, and neither silently wins.
  candidates.sort((a, b) => b.entry.area - a.entry.area);
  const occupied: LabelRect[] = [];
  const accepted: { entry: PreparedLabelDomain; placement: LabelPlacement; center: LabelPoint }[] = [];
  for (const candidate of candidates) {
    const { placement } = candidate;
    // F-37: de-collide on the rotated bounding box, not the unrotated label rect.
    const half = placementHalfExtents(placement);
    const rect: LabelRect = { cx: candidate.cx, cy: candidate.cy, ex: half.ex, ey: half.ey };
    if (!occupied.some((other) => rectsOverlap(other, rect))) {
      occupied.push(rect);
      accepted.push({ entry: candidate.entry, placement, center: placement.center });
      continue;
    }
    // Collides: fan out beside the placed labels. The leader direction in screen px
    // at `k` orders the offsets — perpendicular to the callout's leader first.
    let ldx = 0;
    let ldy = 0;
    if (placement.leaderTo !== null) {
      const a = project(placement.center.lon, placement.center.lat);
      const b = project(placement.leaderTo.lon, placement.leaderTo.lat);
      ldx = b.x - a.x;
      ldy = b.y - a.y;
    }
    for (const [ox, oy] of labelCollisionOffsets(ldx, ldy, placement.widthPx, placement.heightPx)) {
      const moved = moveCenter(candidate, ox, oy);
      if (moved === null) continue;
      const movedRect: LabelRect = { cx: moved.cx, cy: moved.cy, ex: half.ex, ey: half.ey };
      if (occupied.some((other) => rectsOverlap(other, movedRect))) continue;
      if (!relocatedValid(candidate, moved.center)) continue;
      occupied.push(movedRect);
      accepted.push({ entry: candidate.entry, placement, center: moved.center });
      break;
    }
    // No legal non-overlapping spot at this zoom: the label is gated out — the same
    // consistent rule for every label, never an arbitrary winner-takes-all.
  }

  const items: RegionLabelItem[] = [];
  for (const [index, acceptedItem] of accepted.entries()) {
    const { entry, placement, center } = acceptedItem;
    const c = project1x(center.lon, center.lat);
    if (c === null) continue;
    let lx: number | null = null;
    let ly: number | null = null;
    if (placement.leaderTo !== null) {
      const l = project1x(placement.leaderTo.lon, placement.leaderTo.lat);
      if (l !== null) {
        lx = l[0];
        ly = l[1];
      }
    }
    items.push({
      key: `${entry.id}:${index}`,
      id: entry.id,
      name: entry.name,
      color: entry.color,
      x: c[0],
      y: c[1],
      lx,
      ly,
      inside: placement.inside,
      ...(placement.lines !== undefined ? { lines: placement.lines } : {}),
      ...(placement.rotationDeg !== undefined && placement.rotationDeg !== 0
        ? { rotationDeg: placement.rotationDeg }
        : {}),
    });
  }
  return items;
}

/**
 * Re-positions every rendered label for transform `t`: the `<g data-rl>` translate, the
 * live font size (smooth zoom scaling, independent of placement recomputes) and the
 * callout geometry (leader, underline, dot) in screen px. Called on every zoom frame
 * from MapView.
 */
export function placeRegionLabels(root: Element | null, t: ZoomTransform): void {
  if (root === null) return;
  const fontPx = labelFontPx(t.k);
  // F-35: the callout scales with the font, so its px sizes track `fontPx` (11 px at 1×).
  const scale = fontPx / LABEL_FONT_BASE_PX;
  const coreW = CALLOUT_CORE_PX * scale;
  const haloW = coreW + 2 * CALLOUT_OUTLINE_PX * scale;
  const underlineY = fontPx * CALLOUT_UNDERLINE_Y_EM;
  const dotR = fontPx * 0.22;
  const dotW = fontPx * 0.13;
  for (const group of root.querySelectorAll<SVGGElement>("g[data-rl]")) {
    const cx = t.x + t.k * Number(group.dataset.rlX);
    const cy = t.y + t.k * Number(group.dataset.rlY);
    group.setAttribute("transform", `translate(${cx} ${cy})`);
    const text = group.querySelector<SVGTextElement>("[data-rl-text]");
    text?.setAttribute("font-size", String(fontPx));

    const lxRaw = group.dataset.rlLx;
    if (lxRaw === undefined) continue;
    const lx = t.x + t.k * Number(lxRaw);
    const ly = t.y + t.k * Number(group.dataset.rlLy);
    const dx = lx - cx;
    const dy = ly - cy;
    const length = Math.hypot(dx, dy);
    const halo = group.querySelector<SVGLineElement>("[data-rl-halo]");
    const line = group.querySelector<SVGLineElement>("[data-rl-line]");
    const underline = group.querySelector<SVGLineElement>("[data-rl-underline]");
    const dot = group.querySelector<SVGCircleElement>("[data-rl-dot]");
    if (line === null || dot === null || length < 1) {
      halo?.setAttribute("visibility", "hidden");
      line?.setAttribute("visibility", "hidden");
      underline?.setAttribute("visibility", "hidden");
      dot?.setAttribute("visibility", "hidden");
      continue;
    }
    // F-35: the leader always meets the name's underline — its label-side end sits at the
    // underline's centre (0, underlineY). For leaders leaving upward or sideways the middle
    // of the segment passes behind the haloed text (the `<text>` paints after the lines), so
    // only the stubs on either side of the name show.
    for (const el of [halo, line]) {
      el?.removeAttribute("visibility");
      el?.setAttribute("x1", "0");
      el?.setAttribute("y1", String(underlineY));
      el?.setAttribute("x2", String(dx));
      el?.setAttribute("y2", String(dy));
    }
    halo?.setAttribute("stroke-width", String(haloW));
    line?.setAttribute("stroke-width", String(coreW));
    const chars = Number(group.dataset.rlChars);
    const halfUnderline = (chars * fontPx * LABEL_CHAR_EM * CALLOUT_UNDERLINE_WIDTH) / 2;
    underline?.removeAttribute("visibility");
    underline?.setAttribute("x1", String(-halfUnderline));
    underline?.setAttribute("y1", String(underlineY));
    underline?.setAttribute("x2", String(halfUnderline));
    underline?.setAttribute("y2", String(underlineY));
    underline?.setAttribute("stroke-width", String(coreW));
    dot.removeAttribute("visibility");
    dot.setAttribute("cx", String(dx));
    dot.setAttribute("cy", String(dy));
    dot.setAttribute("r", String(dotR));
    dot.setAttribute("stroke-width", String(dotW));
  }
}

interface RegionLabelsProps {
  items: readonly RegionLabelItem[];
}

/**
 * The label layer itself: one `<g data-rl>` per accepted placement inside the map `<svg>`.
 * Positions are written imperatively by `placeRegionLabels` (screen px); React only
 * re-renders when the placement set changes (zoom settle, data load, resize).
 * `pointer-events-none` + `aria-hidden`: labels never intercept clicks and the inspector
 * carries the name for assistive tech (AESTHETICS §2).
 */
export function RegionLabels({ items }: RegionLabelsProps) {
  return (
    <g className="pointer-events-none font-mono text-mono uppercase" aria-hidden="true">
      {items.map((item) => (
        <g
          key={item.key}
          data-rl={item.id}
          data-rl-x={item.x}
          data-rl-y={item.y}
          data-rl-lx={item.lx ?? undefined}
          data-rl-ly={item.ly ?? undefined}
          data-rl-chars={item.name.length}
        >
          {item.lx !== null && item.ly !== null && (
            <>
              {/* F-35 callout: a light-cased, domain-colour leader ending in a matching
                  edge dot, plus a short domain-colour underline under the name that the
                  leader meets. Widths/radii are set per frame by `placeRegionLabels`. */}
              <line data-rl-halo x1={0} y1={0} x2={0} y2={0} className="stroke-text" strokeWidth={1} />
              <line data-rl-line x1={0} y1={0} x2={0} y2={0} stroke={item.color} strokeWidth={1} />
              <line data-rl-underline x1={0} y1={0} x2={0} y2={0} stroke={item.color} strokeWidth={1} />
              <circle data-rl-dot cx={0} cy={0} r={1.5} fill={item.color} className="stroke-text" strokeWidth={1} />
            </>
          )}
          <text
            data-rl-text
            textAnchor="middle"
            dominantBaseline="central"
            letterSpacing="0.08em"
            strokeWidth={3}
            paintOrder="stroke"
            fontSize={labelFontPx(1)}
            // F-37: a tilted placement rotates around the label centre (the <g>
            // origin `placeRegionLabels` translates to). em-relative tspan offsets
            // track the live font size `placeRegionLabels` writes each frame.
            transform={
              item.rotationDeg !== undefined && item.rotationDeg !== 0
                ? `rotate(${item.rotationDeg})`
                : undefined
            }
            className="fill-text stroke-bg"
          >
            {item.lines === undefined
              ? item.name
              : item.lines.map((line, i) => (
                  <tspan
                    key={i}
                    x={0}
                    dy={i === 0 ? `${-((item.lines!.length - 1) * LABEL_LINE_EM) / 2}em` : `${LABEL_LINE_EM}em`}
                  >
                    {line}
                  </tspan>
                ))}
          </text>
        </g>
      ))}
    </g>
  );
}
