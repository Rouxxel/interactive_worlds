// Region-name label layer for the 2D map (F-32; F-43 redesign — PRD "Labels",
// AESTHETICS.md §2).
//
// F-43 fixed layouts: `computeRegionLabels` runs ONCE per data load / resize at the
// 1× reference scale and returns items whose layout — line breaks, rotation and font
// size — is final. `RegionLabels` renders them as SVG `<text>` and `placeRegionLabels`
// only re-projects them (plus the per-frame leader routing) on every zoom frame;
// nothing re-runs the placement or de-collision search on zoom. Each item's font is a
// fixed screen-px size (like the map's other screen-space labels and markers), so the
// once-computed de-collision stays valid at every zoom: positions scale by `k` while
// label rects keep their size, which can only increase the gaps.
//
// Callout whitelist (F-43): only `CALLOUT_WHITELIST` domains may place their name
// outside on an arrow callout. Every other domain must fit inside its borders —
// horizontal, wrapped, tilted, or at a shrunk font down to `LABEL_FONT_MIN_PX`.
// Zoom still gates visibility per frame: an item hides while its region's projected
// size is under `DEFAULT_MIN_REGION_PX` (the value `placeDomainLabels` reports per
// placement as `regionPx`).
//
// F-48 (user report #173): a non-whitelisted domain that fits nowhere inside at the
// 1× reference used to produce NO item at all — and since layouts are fixed, its
// name stayed invisible at EVERY zoom even though zooming in gives the region room.
// Such domains now retry the font ladder at higher reference zooms
// (`LABEL_INSIDE_REF_ZOOMS`); a placement found at reference zoom `z` is tagged
// `minZoom: z` and only appears once `t.k >= z` — exactly the scale its inside-fit
// was validated at, so the name always renders inside its borders.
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
import { DEFAULT_MIN_REGION_PX } from "../../geo/labels.ts";
import type { LabelPlacement, LabelPoint, PreparedDomain } from "../../geo/labels.ts";
import { placeDomainLabels } from "../../geo/labels.ts";

/**
 * AESTHETICS §3: map labels are mono 12/400/1.4; the preferred label size is 11 px.
 * F-43: each label's font is chosen ONCE at the 1× reference — the largest size in
 * `LABEL_FONT_LADDER` whose layout fits — and stays constant at every zoom.
 */
export const LABEL_FONT_BASE_PX = 11;
/** F-43 legibility floor: a non-whitelisted label may shrink this far to fit inside
 *  its region (documented minimum, ~7–8 px per the issue; 8 px keeps mono caps
 *  readable against the `bg` halo). */
export const LABEL_FONT_MIN_PX = 7;
/** Candidate font sizes, largest first — the shrink-to-fit ladder (F-43). */
export const LABEL_FONT_LADDER: readonly number[] = Array.from(
  { length: LABEL_FONT_BASE_PX - LABEL_FONT_MIN_PX + 1 },
  (_, i) => LABEL_FONT_BASE_PX - i,
);
/**
 * F-48: reference zooms retried for a non-whitelisted domain that fits nowhere
 * inside at the 1× whole-map reference. A placement validated at reference zoom `z`
 * is scale-exact: at display zoom `t.k = z` the region projects exactly as it did
 * during the fit check, so gating the item on `t.k >= z` guarantees the name stays
 * inside its borders whenever it is visible. Smallest first — the earliest zoom
 * that has room wins.
 */
const LABEL_INSIDE_REF_ZOOMS: readonly number[] = [1, 2, 4, 8];
/**
 * F-43 callout whitelist (PRD "Labels"): the only domains whose name may sit OUTSIDE
 * its borders on an arrow callout — regions that truly lack interior room. Every other
 * domain renders inside, shrinking its font to `LABEL_FONT_MIN_PX` if needed.
 */
export const CALLOUT_WHITELIST: ReadonlySet<string> = new Set([
  "manhattan",
  "the-eye-of-agamotto",
  "spider-island",
  "marville",
  "new-quack-city",
  "westchester",
  "the-far-east",
  "hala-field",
]);
/** JetBrains Mono advance (~0.6 em) plus the 0.08 em label tracking, as a fraction of font size. */
const LABEL_CHAR_EM = 0.68;
/** Label line-height, matching the mono 1.4 role (also the wrapped-line pitch, F-37). */
export const LABEL_LINE_EM = 1.4;
/** Extra air kept between two label rects when de-colliding, in px. */
const LABEL_COLLISION_GAP_PX = 4;
/** Clearance re-checked around a relocated label rect (F-31's `paddingPx` default). */
const LABEL_RELOCATE_PAD_PX = 2;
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

/** The underline follows the bottom row of a wrapped callout. */
function underlineOffset(fontPx: number, lines: number): number {
  return fontPx * (CALLOUT_UNDERLINE_Y_EM + (lines - 1) * LABEL_LINE_EM / 2);
}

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
  /** Vertices of this same region side, nearest to the preferred edge anchor first. */
  boundary?: readonly [number, number][];
  inside: boolean;
  /** F-43 fixed layout: the label's font size in screen px, constant at all zooms. */
  fontPx: number;
  /** F-43 zoom gate: the layout's projected gate dimension in px at 1× — the
   *  label shows once `zoom × regionPx` reaches `DEFAULT_MIN_REGION_PX`. */
  regionPx: number;
  /** F-48: the reference zoom this item's inside-fit was validated at (1 for every
   *  normal placement; absent = 1). The label additionally stays hidden until
   *  `t.k >= minZoom`, so a deferred small-region name only appears once there is
   *  room inside. */
  minZoom?: number;
  /** Wrapped layout (F-37): the name split into centred lines; render instead of `name`. */
  lines?: string[];
  /** Tilted layout (F-37): screen-space rotation around the label centre, degrees. */
  rotationDeg?: number;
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
  /** Reference zoom the layout is computed at — always 1 in the app (F-43 fixed
   *  layouts are designed for the whole-map view; fonts are absolute screen px). */
  k: number;
  entries: readonly PreparedLabelDomain[];
  /** Projected rings (map px at 1×) of every region and polygon wall — the occupied set. */
  occRings: readonly ScreenRing[][];
  /** Projected rings of unclaimed land: free for labels, but not "water" for the preference. */
  unclRings: readonly ScreenRing[][];
  /** F-43: domains allowed an outside arrow callout; defaults to `CALLOUT_WHITELIST`
   *  (tests pass a custom set to exercise both paths on synthetic packs). */
  calloutIds?: ReadonlySet<string>;
  /** F-43: polled between domains — return true to abort the pass early (the view
   *  unmounted or a newer compute superseded this one). */
  cancelled?: () => boolean;
  /** A stable prefix of the final layout, published between placement batches. */
  onProgress?: (items: RegionLabelItem[]) => void | Promise<void>;
}

interface Candidate {
  entry: PreparedLabelDomain;
  placement: LabelPlacement;
  /** F-43: the fixed font size this placement was computed at (screen px). */
  fontPx: number;
  /** F-48: the reference zoom the inside-fit was validated at (1 = the 1× map). */
  refZoom: number;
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
  /** F-48: the zoom this label first becomes visible at (its `minZoom`; 1 = the
   *  normal always-on labels). Two labels only share the screen once BOTH show —
   *  at `t.k >= max(z)`, where their 1×-px centre distance is magnified `z`× while
   *  their fixed screen-px sizes are not, so the required 1× separation shrinks
   *  by the same factor. */
  z: number;
}

function rectsOverlap(a: LabelRect, b: LabelRect): boolean {
  const z = Math.max(a.z, b.z);
  return (
    Math.abs(a.cx - b.cx) * z < a.ex + b.ex + LABEL_COLLISION_GAP_PX &&
    Math.abs(a.cy - b.cy) * z < a.ey + b.ey + LABEL_COLLISION_GAP_PX
  );
}

// F-42 (user report #157): label-vs-label de-collision (F-36) never checked the
// callout's leader/arrow geometry, so a leader could paint across another region's
// name (New Quack City's arrow over The Far East's title). A placed callout's
// leader stroke — the segment plus the edge dot — is now an obstacle in the same
// pass: a candidate is rejected when its own leader crosses a placed label's text
// rect, or when a placed leader crosses the candidate's text rect.

/** A callout leader in screen px: the segment the F-35 line paints plus the edge dot. */
export interface LeaderStroke {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** Px clearance the line needs around a foreign text rect (stroke reach + text halo). */
  linePad: number;
  /** Px clearance the edge dot needs around a foreign text rect (radius + stroke + halo). */
  dotPad: number;
}

/**
 * F-42 clearance for a callout leader/dot against another label's text rect: the
 * painted stroke reach (halo half-width for the leader, radius + stroke for the dot)
 * plus ~1.5 px for the foreign text's own 3 px `bg` halo.
 */
export function leaderStrokePads(fontPx: number): { linePad: number; dotPad: number } {
  const scale = fontPx / LABEL_FONT_BASE_PX;
  return {
    linePad: ((CALLOUT_CORE_PX + 2 * CALLOUT_OUTLINE_PX) * scale) / 2 + 1.5,
    // dotR = fontPx * 0.22, dot stroke = fontPx * 0.13 → reach = fontPx * 0.285.
    dotPad: fontPx * 0.285 + 1.5,
  };
}

/**
 * True when segment (x1,y1)→(x2,y2) passes within `pad` px of the rect centred at
 * (cx,cy) with half extents (ex,ey) — a Liang–Barsky clip against the padded box.
 */
export function segmentNearRect(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  cx: number,
  cy: number,
  ex: number,
  ey: number,
  pad: number,
): boolean {
  const minX = cx - ex - pad;
  const maxX = cx + ex + pad;
  const minY = cy - ey - pad;
  const maxY = cy + ey + pad;
  const dx = x2 - x1;
  const dy = y2 - y1;
  let t0 = 0;
  let t1 = 1;
  for (const [p, q] of [
    [-dx, x1 - minX],
    [dx, maxX - x1],
    [-dy, y1 - minY],
    [dy, maxY - y1],
  ] as const) {
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }
    const t = q / p;
    if (p < 0) {
      // Entering boundary: raises the earliest surviving t.
      if (t > t1) return false;
      if (t > t0) t0 = t;
    } else {
      // Leaving boundary: lowers the latest surviving t.
      if (t < t0) return false;
      if (t < t1) t1 = t;
    }
  }
  return true;
}

/** True when a `LeaderStroke` touches a label text rect (line within `linePad`, dot within `dotPad`). */
export function leaderHitsRect(
  leader: LeaderStroke,
  cx: number,
  cy: number,
  ex: number,
  ey: number,
): boolean {
  if (segmentNearRect(leader.x1, leader.y1, leader.x2, leader.y2, cx, cy, ex, ey, leader.linePad)) {
    return true;
  }
  return Math.abs(leader.x2 - cx) <= ex + leader.dotPad && Math.abs(leader.y2 - cy) <= ey + leader.dotPad;
}

/** A label text rect used as a leader-clipping obstacle, in screen px. */
export interface ClipRect {
  cx: number;
  cy: number;
  ex: number;
  ey: number;
  /** Rotation of the label. Transforming a leader into these axes tests the actual text rectangle. */
  cos?: number;
  sin?: number;
}

/** True when point (px,py) lies inside the rect padded by `pad` on every side. */
export function pointNearRect(px: number, py: number, cx: number, cy: number, ex: number, ey: number, pad: number): boolean {
  return Math.abs(px - cx) <= ex + pad && Math.abs(py - cy) <= ey + pad;
}

/**
 * F-42: where a callout leader must stop so its stroke stays `pad` px clear of every
 * rect in `rects` (the OTHER labels' text). Returns the point at fraction `t` of the
 * segment S→E (`t` = 1 when nothing blocks it, smaller when clipped, 0 when the start
 * itself is inside a padded rect). Liang–Barsky entry parameter per rect, earliest wins.
 */
export function clipLeaderEnd(
  sx: number,
  sy: number,
  ex: number,
  ey: number,
  rects: readonly ClipRect[],
  pad: number,
): { x: number; y: number; t: number } {
  const dx = ex - sx;
  const dy = ey - sy;
  let t = 1;
  for (const r of rects) {
    const c = r.cos ?? 1;
    const s = r.sin ?? 0;
    // Rotate the segment into the text rectangle’s local coordinates.
    const x = (sx - r.cx) * c + (sy - r.cy) * s;
    const y = -(sx - r.cx) * s + (sy - r.cy) * c;
    const localDx = dx * c + dy * s;
    const localDy = -dx * s + dy * c;
    let t0 = 0;
    let t1 = 1;
    let hit = true;
    for (const [p, q] of [
      [-localDx, x + r.ex + pad],
      [localDx, r.ex + pad - x],
      [-localDy, y + r.ey + pad],
      [localDy, r.ey + pad - y],
    ] as const) {
      if (p === 0) {
        if (q < 0) {
          hit = false;
          break;
        }
        continue;
      }
      const u = q / p;
      if (p < 0) {
        if (u > t1) {
          hit = false;
          break;
        }
        if (u > t0) t0 = u;
      } else {
        if (u < t0) {
          hit = false;
          break;
        }
        if (u < t1) t1 = u;
      }
    }
    if (hit && t0 < t) t = Math.max(0, t0);
  }
  return { x: sx + dx * t, y: sy + dy * t, t };
}

export interface LeaderPoint {
  x: number;
  y: number;
}

/** Shortest visible path around padded text boxes. The usual straight segment
 * takes one intersection pass. Only boxes obstructing a proposed route contribute
 * corners to the graph, so an unrelated label never expands the search. */
export function routeLeader(
  start: LeaderPoint,
  end: LeaderPoint,
  obstacles: readonly ClipRect[],
  pad: number,
): LeaderPoint[] | null {
  let path = [start, end];
  const active = new Set<ClipRect>();
  while (true) {
    const previousSize = active.size;
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1];
      const b = path[i];
      for (const r of obstacles) {
        if (active.has(r)) continue;
        if (hits(a, b, r)) active.add(r);
      }
    }
    if (active.size === previousSize) return path;
    const boxes = [...active];
    if (boxes.some((r) => hits(start, start, r) || hits(end, end, r))) return null;
    const nodes = [start, end];
    for (const r of boxes) {
      const c = r.cos ?? 1;
      const s = r.sin ?? 0;
      // Half a pixel outside the forbidden rectangle keeps tangent segments clear.
      const w = r.ex + pad + 0.5;
      const h = r.ey + pad + 0.5;
      for (const x of [-w, w]) {
        for (const y of [-h, h]) {
          nodes.push({ x: r.cx + c * x - s * y, y: r.cy + s * x + c * y });
        }
      }
    }
    // Dijkstra on the visibility graph; edges need no persistent allocation.
    const distance = nodes.map(() => Infinity);
    const parent = nodes.map(() => -1);
    const visited = new Set<number>();
    distance[0] = 0;
    while (true) {
      let next = -1;
      let best = Infinity;
      for (let i = 0; i < nodes.length; i++) {
        if (!visited.has(i) && distance[i] < best) {
          next = i;
          best = distance[i];
        }
      }
      if (next < 0) return null;
      if (next === 1) break;
      visited.add(next);
      const a = nodes[next];
      for (let i = 1; i < nodes.length; i++) {
        if (visited.has(i)) continue;
        const b = nodes[i];
        const d = best + Math.hypot(b.x - a.x, b.y - a.y);
        if (d < distance[i] && !boxes.some((r) => hits(a, b, r))) {
          distance[i] = d;
          parent[i] = next;
        }
      }
    }
    path = [];
    for (let i = 1; i !== -1; i = parent[i]) path.push(nodes[i]);
    path.reverse();
  }

  function hits(a: LeaderPoint, b: LeaderPoint, r: ClipRect): boolean {
    const c = r.cos ?? 1;
    const s = r.sin ?? 0;
    const ax = a.x - r.cx, ay = a.y - r.cy;
    const bx = b.x - r.cx, by = b.y - r.cy;
    return segmentNearRect(c * ax + s * ay, c * ay - s * ax, c * bx + s * by, c * by - s * bx, 0, 0, r.ex, r.ey, pad);
  }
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
 * F-43: the seam-side key a placement belongs to, from its centre longitude —
 * +1/-1 for the two halves of a ±180-crossing domain, 0 for an unsplit one (or a
 * centre sitting exactly on the seam). Lets the font ladder keep the largest font
 * PER SIDE: a seam domain's roomy side can stay at 11 px while its cramped side
 * shrinks.
 */
function sideKeyOf(placement: LabelPlacement): number {
  const lon = wrapDeg(placement.center.lon);
  return lon > 0 ? 1 : lon < 0 ? -1 : 0;
}

/**
 * Evaluates every domain once at the reference scale `k` (1× in the app — F-43 fixed
 * layouts) and returns the de-collided label items with their final fonts, lines,
 * rotations and zoom-gate sizes. Async and chunked: each domain costs one
 * `placeDomainLabels` call per font-ladder step (~2–15 ms with the planar `isFree`),
 * yielding to the event loop every `YIELD_EVERY` domains so the UI never blocks.
 */
export async function computeRegionLabels(input: RegionLabelComputation): Promise<RegionLabelItem[]> {
  const { projection, k, entries, occRings, unclRings } = input;
  const calloutIds = input.calloutIds ?? CALLOUT_WHITELIST;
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
  const coastRings = occRings.flat().map((ring) => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const [x, y] of ring) {
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
    return { ring, minX, minY, maxX, maxY };
  });
  // Point samples miss small islands between samples. An otherwise-free box is
  // legal only if no projected coast enters it (including a ring wholly inside).
  const isFreeBox = (lon: number, lat: number, halfW: number, halfH: number) => {
    const p = project1x(lon, lat);
    if (!p || pointInAny(occRings, p)) return false;
    const [cx, cy] = p;
    const ex = halfW / k, ey = halfH / k;
    for (const { ring, minX, minY, maxX, maxY } of coastRings) {
      if (maxX < cx - ex || minX > cx + ex || maxY < cy - ey || minY > cy + ey) continue;
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        if (segmentNearRect(...ring[j], ...ring[i], cx, cy, ex, ey, 0)) return false;
      }
    }
    return true;
  };
  const viewport = { project, isFree: fastFree, isWater: fastWater, isFreeBox };
  /** F-48: the same viewport evaluated as if the map were at reference zoom `z` —
   *  projected px scaled by `z`, so a region occupies `z`× the screen space it has
   *  at 1× while label sizes stay fixed screen px (exactly the geometry the user
   *  sees at `t.k = z`). `isFree`/`isWater` are scale-free lon/lat predicates. */
  const viewportAt = (z: number) =>
    z === 1
      ? viewport
      : {
          project: (lon: number, lat: number) => {
            const p = project1x(lon, lat);
            return p === null ? { x: 0, y: 0 } : { x: p[0] * z, y: p[1] * z };
          },
          isFree: fastFree,
          isWater: fastWater,
        };

  function candidatesFor(entry: PreparedLabelDomain): Candidate[] {
    const candidates: Candidate[] = [];
    // F-40: wall-kind domains (The Shield — the only wall in the pack) are barriers,
    // not named regions: no interior label and no outside callout. They stay fully
    // selectable/pickable; the inspector and the selected accent plate carry the name.
    if (entry.prepared.feature.properties?.kind === "wall") return candidates;
    // F-43 fixed layout: `minRegionPx: 0` disables the engine's zoom gate — every
    // side produces a placement candidate and the per-frame gate in
    // `placeRegionLabels` re-applies `regionPx` against the live zoom instead.
    // F-37 opt-in layouts (wrapped/tilted) stay on for every attempt.
    const options = { text: entry.name, allowRotated: true, minRegionPx: 0 } as const;
    if (calloutIds.has(entry.id)) {
      // Whitelisted domain: the F-32 behaviour at the base font — inside layouts
      // first, then the outside arrow callout. Its layout is fixed like everyone
      // else's; only the callout fallback is whitelist-gated.
      const size = labelSizePx(entry.name, LABEL_FONT_BASE_PX);
      const placements = placeDomainLabels(entry.prepared, size, viewport, {
        ...options,
        calloutGatePx: DEFAULT_MIN_REGION_PX,
      });
      for (const placement of placements) {
        const c = project(placement.center.lon, placement.center.lat);
        const refZoom = placement.inside ? 1 : Math.max(1, DEFAULT_MIN_REGION_PX / (placement.regionPx || 1));
        candidates.push({ entry, placement, fontPx: LABEL_FONT_BASE_PX, refZoom, cx: c.x, cy: c.y });
      }
    } else {
      // Every other domain MUST render inside (F-43): walk the font ladder
      // largest-first and keep the first size that yields a placement per seam
      // side, so a side that only fits shrunk still gets its name while roomier
      // sides keep the bigger font. `insideOnly` forbids the outside fallback.
      // F-48: a side that fits at NO font at the 1× reference retries the ladder
      // at higher reference zooms — the region is `z`× bigger there relative to
      // the fixed-size label, exactly as it will be when the user zooms to `z`.
      // The item carries `minZoom = z` so it only appears once that room exists;
      // a side already placed at a smaller zoom keeps it (earliest visibility).
      const bySide = new Map<number, { placement: LabelPlacement; fontPx: number; refZoom: number }>();
      for (const refZoom of LABEL_INSIDE_REF_ZOOMS) {
        if (bySide.size >= entry.prepared.sides.length) break;
        const zViewport = viewportAt(refZoom);
        for (const fontPx of LABEL_FONT_LADDER) {
          if (bySide.size >= entry.prepared.sides.length) break;
          const size = labelSizePx(entry.name, fontPx);
          const placements = placeDomainLabels(entry.prepared, size, zViewport, {
            ...options,
            insideOnly: true,
          });
          for (const placement of placements) {
            const sideKey = sideKeyOf(placement);
            if (!bySide.has(sideKey)) bySide.set(sideKey, { placement, fontPx, refZoom });
          }
        }
      }
      for (const { placement, fontPx, refZoom } of bySide.values()) {
        const c = project(placement.center.lon, placement.center.lat);
        candidates.push({ entry, placement, fontPx, refZoom, cx: c.x, cy: c.y });
      }
    }
    return candidates;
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
    const { entry, placement, refZoom } = candidate;
    const scale = scaleAt(center.lon, center.lat);
    if (scale === null) return false;
    // F-48: the label's degree footprint is measured at the item's minimum visible
    // zoom (`refZoom`), not the 1× map — a deferred small-region label is smaller
    // in degrees there, exactly as `placeDomainLabels` validated it at that
    // reference. `refZoom = 1` reduces to the original 1× check.
    const degScale = { lon: refZoom * scale.lon, lat: refZoom * scale.lat };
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
          const lon = center.lon + rx / degScale.lon;
          const lat = center.lat - ry / degScale.lat;
          if (side !== undefined && side.sign !== 0) {
            const s = wrapDeg(lon) > 0 ? 1 : wrapDeg(lon) < 0 ? -1 : 0;
            if (s !== side.sign) return false;
          }
          if (!geoContains(feature, [lon, lat])) return false;
        }
      }
      return true;
    }
    return isFreeBox(center.lon, center.lat,
      (placement.widthPx / 2 + LABEL_RELOCATE_PAD_PX) / refZoom,
      (placement.heightPx / 2 + LABEL_RELOCATE_PAD_PX) / refZoom);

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
    const lon = wrapDeg(placement.center.lon + ox / (k * candidate.refZoom * scale.lon));
    const lat = placement.center.lat - oy / (k * candidate.refZoom * scale.lat);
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
  const occupied: LabelRect[] = [];
  /** Accepted callouts' leader strokes in compute-`k` screen px — obstacles for later labels (F-42). */
  type MapLeader = LeaderStroke & { z: number; underline: number };
  const placedLeaders: MapLeader[] = [];
  // Text and stroke widths stay constant as zoom magnifies the map positions.
  const crossesText = (leader: MapLeader, rect: LabelRect) => {
    const z = Math.max(leader.z, rect.z);
    const stroke = {
      x1: (leader.x1 - rect.cx) * z, y1: (leader.y1 - rect.cy) * z + leader.underline,
      x2: (leader.x2 - rect.cx) * z, y2: (leader.y2 - rect.cy) * z,
      linePad: leader.linePad + 3, dotPad: leader.dotPad,
    };
    return leaderHitsRect(stroke, 0, 0, rect.ex, rect.ey);
  };
  const accepted: {
    entry: PreparedLabelDomain;
    placement: LabelPlacement;
    fontPx: number;
    refZoom: number;
    center: LabelPoint;
  }[] = [];
  // F-43: callout metrics scale with each label's own fixed font (a cache — the
  // ladder only offers a handful of sizes).
  const strokePadCache = new Map<number, { linePad: number; dotPad: number }>();
  const strokePadsFor = (fontPx: number) => {
    let pads = strokePadCache.get(fontPx);
    if (pads === undefined) {
      pads = leaderStrokePads(fontPx);
      strokePadCache.set(fontPx, pads);
    }
    return pads;
  };
  function acceptCandidate(candidate: Candidate) {
    const { placement, fontPx, refZoom } = candidate;
    // F-37: de-collide on the rotated bounding box, not the unrotated label rect.
    const half = placementHalfExtents(placement);
    const rect: LabelRect = { cx: candidate.cx, cy: candidate.cy, ex: half.ex, ey: half.ey, z: refZoom };
    // The underline offset `placeRegionLabels` gives the leader's label-side end.
    const underlineYPx = underlineOffset(fontPx, placement.lines?.length ?? 1);
    const strokePads = strokePadsFor(fontPx);
    // The leader stroke this placement would paint from a candidate centre: from the
    // underline point under the name to the fixed region-edge anchor (it re-aims when
    // the label is relocated). `null` for inside placements and degenerate leaders —
    // the same cases `placeRegionLabels` hides the callout for.
    const strokeAt = (cx: number, cy: number): MapLeader | null => {
      if (placement.leaderTo === null) return null;
      const p = project1x(placement.leaderTo.lon, placement.leaderTo.lat);
      if (p === null) return null;
      const a = { x: p[0] * k, y: p[1] * k };
      if (Math.hypot(a.x - cx, a.y - cy) < 1) return null;
      return { x1: cx, y1: cy, x2: a.x, y2: a.y, z: refZoom, underline: underlineYPx, ...strokePads };
    };
    // F-42: a position is blocked when its rect overlaps a placed label, its own
    // leader crosses a placed label's text, or a placed leader crosses its text.
    const blocked = (r: LabelRect, stroke: MapLeader | null): boolean => {
      for (const other of occupied) {
        if (rectsOverlap(other, r)) return true;
        if (stroke !== null && crossesText(stroke, other)) {
          return true;
        }
      }
      for (const lead of placedLeaders) {
        if (crossesText(lead, r)) return true;
      }
      return false;
    };
    const stroke = strokeAt(candidate.cx, candidate.cy);
    // A clear text box can still have a leader cut short by a neighbor’s name.
    const textClear = !occupied.some((other) => rectsOverlap(other, rect));
    const acceptOriginal = () => {
      occupied.push(rect);
      if (stroke !== null) placedLeaders.push(stroke);
      accepted.push({ entry: candidate.entry, placement, fontPx, refZoom, center: placement.center });
    };
    if (textClear && (stroke === null || !blocked(rect, stroke))) {
      acceptOriginal();
      return;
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
    const offsets = labelCollisionOffsets(ldx, ldy, placement.widthPx, placement.heightPx);
    const tryOffset = (arrowAware: boolean): boolean => {
      for (const [ox, oy] of offsets) {
        const moved = moveCenter(candidate, ox, oy);
        if (moved === null) continue;
        const movedRect: LabelRect = { cx: moved.cx, cy: moved.cy, ex: half.ex, ey: half.ey, z: refZoom };
        const movedStroke = strokeAt(moved.cx, moved.cy);
        if (arrowAware ? blocked(movedRect, movedStroke) : occupied.some((o) => rectsOverlap(o, movedRect))) {
          continue;
        }
        if (!relocatedValid(candidate, moved.center)) continue;
        occupied.push(movedRect);
        if (movedStroke !== null) placedLeaders.push(movedStroke);
        accepted.push({ entry: candidate.entry, placement, fontPx, refZoom, center: moved.center });
        return true;
      }
      return false;
    };
    // F-42: prefer a spot whose leader also clears every placed text rect; when the
    // cluster is too tight for that (a leader anchor can sit inside foreign text, so
    // no offset can ever clear it), take the nearest rect-legal spot anyway — the
    // renderer then routes the leader around foreign text (`placeRegionLabels`)
    // instead of dropping the name, preserving F-36/F-41's never-drop rule.
    if (tryOffset(true)) return;
    if (textClear) acceptOriginal();
    else if (!tryOffset(false) && stroke !== null) {
      // Sparse fan offsets may skip a narrow legal gap between two names. Only
      // a callout that would otherwise disappear needs this finer ring search.
      const step = fontPx / 2;
      const reach = 3 * Math.max(placement.widthPx, placement.heightPx);
      for (let radius = step; radius <= reach; radius += step) {
        offsets.length = 0;
        for (let tangent = -radius; tangent < radius; tangent += step) {
          offsets.push([radius, tangent], [-tangent, radius], [-radius, -tangent], [tangent, -radius]);
        }
        if (tryOffset(true) || tryOffset(false)) break;
      }
    }
  }

  const items: RegionLabelItem[] = [];
  function appendItem(acceptedItem: (typeof accepted)[number], index: number) {
    const { entry, placement, fontPx, refZoom, center } = acceptedItem;
    const c = project1x(center.lon, center.lat);
    if (c === null) return;
    let lx: number | null = null;
    let ly: number | null = null;
    if (placement.leaderTo !== null) {
      const l = project1x(placement.leaderTo.lon, placement.leaderTo.lat);
      if (l !== null) {
        lx = l[0];
        ly = l[1];
      }
    }
    let boundary: [number, number][] | undefined;
    if (placement.leaderTo && lx !== null && ly !== null) {
      const edge = { x: lx, y: ly };
      const sign = Math.sign(placement.leaderTo.lon);
      const side = entry.prepared.sides.find(s => s.sign === 0 || s.sign === sign);
      // A nearby name can cover the preferred anchor after zoom. Use a real
      // vertex of the same region when we need another point on its boundary.
      boundary = side?.vertices.map(v => project1x(v.lon, v.lat))
        .filter((point): point is [number, number] => point !== null)
        .sort((a, b) => Math.hypot(a[0] - edge.x, a[1] - edge.y) - Math.hypot(b[0] - edge.x, b[1] - edge.y));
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
      ...(boundary && { boundary }),
      inside: placement.inside,
      fontPx,
      // Only deferred inside fits use a magnified projection. Outside layouts
      // measure the actual region at 1× and fit the text at its first visible scale.
      regionPx: (placement.regionPx ?? 0) / (placement.inside ? refZoom : 1),
      // F-48: the label only appears once the map is at least as zoomed-in as the
      // reference the inside-fit was validated at — the name can never render
      // outside its borders, and never stays permanently hidden when room exists.
      minZoom: refZoom,
      ...(placement.lines !== undefined ? { lines: placement.lines } : {}),
      ...(placement.rotationDeg !== undefined && placement.rotationDeg !== 0
        ? { rotationDeg: placement.rotationDeg }
        : {}),
    });
  }
  // A smaller region cannot displace an accepted label. Processing whole domains
  // in the existing stable area order lets each batch paint at its final position.
  const ordered = [...entries].sort((a, b) => b.area - a.area);
  let batchStart = performance.now();
  for (const [index, entry] of ordered.entries()) {
    if (input.cancelled?.()) return [];
    const start = accepted.length;
    for (const candidate of candidatesFor(entry)) acceptCandidate(candidate);
    for (let i = start; i < accepted.length; i++) appendItem(accepted[i], i);
    const timeToYield = (index + 1) % YIELD_EVERY === 0 || (input.onProgress && performance.now() - batchStart >= 8);
    if (timeToYield && index + 1 < ordered.length) {
      await input.onProgress?.(items.slice());
      await new Promise(resolve => setTimeout(resolve, 0));
      batchStart = performance.now();
    }
  }
  return items;
}

/**
 * F-45 per-frame caches. Zoom frames re-run `placeRegionLabels` ~60×/s while nothing in the
 * label DOM changes, so the last written `visibility` and each callout's four sub-elements
 * are remembered per group instead of being re-queried/re-written every frame. React never
 * touches these attributes/elements except when the item set changes — and a detached or
 * missing callout part forces a re-query, so the caches can never go stale.
 */
const lastVisibility = new WeakMap<Element, string>();
const boundaries = new WeakMap<SVGGElement, readonly [number, number][]>();

interface CalloutParts {
  halo: SVGPolylineElement | null;
  line: SVGPolylineElement | null;
  underline: SVGLineElement | null;
  dot: SVGCircleElement | null;
}

const calloutPartsCache = new WeakMap<Element, CalloutParts>();

function calloutParts(group: SVGGElement): CalloutParts {
  let parts = calloutPartsCache.get(group);
  if (parts === undefined || !parts.line?.isConnected) {
    parts = {
      halo: group.querySelector<SVGPolylineElement>("[data-rl-halo]"),
      line: group.querySelector<SVGPolylineElement>("[data-rl-line]"),
      underline: group.querySelector<SVGLineElement>("[data-rl-underline]"),
      dot: group.querySelector<SVGCircleElement>("[data-rl-dot]"),
    };
    calloutPartsCache.set(group, parts);
  }
  return parts;
}

/**
 * Re-positions every rendered label for transform `t`: the `<g data-rl>` translate,
 * the per-frame legibility gate (F-43: a label hides while its region's projected
 * size is under `DEFAULT_MIN_REGION_PX`) and the callout geometry (leader, underline,
 * dot) in screen px. Font sizes are FIXED per label (`data-rl-font`, set by React) —
 * nothing about the layout responds to zoom. Called on every zoom frame from MapView.
 */
export function placeRegionLabels(root: Element | null, t: ZoomTransform): void {
  if (root === null) return;
  // F-42 pass 1: place every label and collect its screen-space text rect (the
  // oriented text box `RegionLabels` baked into the group at the label's own
  // fixed font) plus its leader's far endpoint. Pass 2 routes each leader around the
  // OTHER labels' text, so an arrow never paints across a name even when
  // de-collision could not find an arrow-clean spot.
  interface PlacedLabel extends ClipRect {
    group: SVGGElement;
    leaderEnd: { x: number; y: number } | null;
    /** The label's fixed font size (F-43), for the callout metrics. */
    fontPx: number;
  }
  const placed: PlacedLabel[] = [];
  for (const group of root.querySelectorAll<SVGGElement>("g[data-rl]")) {
    const cx = t.x + t.k * Number(group.dataset.rlX);
    const cy = t.y + t.k * Number(group.dataset.rlY);
    group.setAttribute("transform", `translate(${cx} ${cy})`);
    // F-43 zoom gate: `data-rl-gate` is the layout's projected gate dimension in
    // px at 1×; the region's on-screen size is `t.k` times that. Below the legibility
    // threshold the whole label group (text AND callout) hides. F-48: `data-rl-minzoom`
    // is the reference zoom the inside-fit was validated at — a deferred small-region
    // label stays hidden until the map is that zoomed in, so it can never spill
    // outside its borders (absent attribute = 1, the normal case).
    const regionPx = Number(group.dataset.rlGate) * t.k;
    const minZoom = Number(group.dataset.rlMinzoom ?? 1);
    const visible = regionPx >= DEFAULT_MIN_REGION_PX && t.k + 1e-9 >= minZoom;
    const visibility = visible ? "visible" : "hidden";
    // F-45: skip the attribute write when the gate state did not change this frame.
    if (lastVisibility.get(group) !== visibility) {
      group.setAttribute("visibility", visibility);
      lastVisibility.set(group, visibility);
    }
    // A gated-out label paints nothing, so it must neither clip others' leaders nor
    // be clipped itself — exclude it from both passes entirely.
    if (!visible) continue;
    // F-43: the font is part of the fixed layout — React wrote it, no per-frame write.
    // Callout metrics below still scale with each label's own font size.
    const fontPx = Number(group.dataset.rlFont);
    const footW = Number(group.dataset.rlTextw ?? group.dataset.rlFootw);
    const footH = Number(group.dataset.rlTexth ?? group.dataset.rlFooth);
    const lxRaw = group.dataset.rlLx;
    const leaderEnd =
      lxRaw === undefined
        ? null
        : { x: t.x + t.k * Number(lxRaw), y: t.y + t.k * Number(group.dataset.rlLy) };
    placed.push({
      group, cx, cy, ex: footW / 2, ey: footH / 2, leaderEnd, fontPx,
      cos: Number(group.dataset.rlCos ?? 1),
      sin: Number(group.dataset.rlSin ?? 0),
    });
  }
  const others: ClipRect[] = [];
  for (const p of placed) {
    const { group, fontPx } = p;
    // F-35: the callout scales with the font, so its px sizes track `fontPx`.
    const scale = fontPx / LABEL_FONT_BASE_PX;
    const coreW = CALLOUT_CORE_PX * scale;
    const haloW = coreW + 2 * CALLOUT_OUTLINE_PX * scale;
    const underlineY = underlineOffset(fontPx, Number(group.dataset.rlLines ?? 1));
    const dotR = fontPx * 0.22;
    const dotW = fontPx * 0.13;
    const strokePads = leaderStrokePads(fontPx);
    if (p.leaderEnd === null) continue;
    const { halo, line, underline, dot } = calloutParts(group);
    if (line === null || dot === null) {
      halo?.setAttribute("visibility", "hidden");
      line?.setAttribute("visibility", "hidden");
      underline?.setAttribute("visibility", "hidden");
      dot?.setAttribute("visibility", "hidden");
      continue;
    }
    others.length = 0;
    for (const q of placed) {
      if (q.group !== group) others.push(q);
    }
    const start = { x: p.cx, y: p.cy + underlineY };
    let end = p.leaderEnd;
    // Tight margins may leave an endpoint inside the clearance padding. In
    // that case retry with just the painted stroke before trying the other
    // ends of the underline. All alternatives still touch the same title.
    const chars = Number(group.dataset.rlChars);
    const halfUnderline = chars * fontPx * LABEL_CHAR_EM * CALLOUT_UNDERLINE_WIDTH / 2;
    const tryAnchor = (target: LeaderPoint) => {
      if (Math.hypot(target.x - start.x, target.y - start.y) < 1) return null;
      if (clipLeaderEnd(target.x, target.y, target.x, target.y, others, strokePads.dotPad).t < 1) return null;
      const direct = routeLeader(start, target, others, strokePads.linePad + 3);
      if (direct) return direct;
      for (const offset of [0, -halfUnderline, halfUnderline]) {
        const route = routeLeader({ x: start.x + offset, y: start.y }, target, others, haloW / 2);
        if (route) return route;
      }
      return null;
    };
    let route = tryAnchor(end);
    if (!route) {
      for (const [x, y] of boundaries.get(group) ?? []) {
        end = { x: t.x + t.k * x, y: t.y + t.k * y };
        route = tryAnchor(end);
        if (route) break;
      }
    }
    if (!route) {
      // A boundary underneath text has no legal connector. Never leave a
      // visible name with a misleading truncated leader.
      group.setAttribute("visibility", "hidden");
      lastVisibility.delete(group);
      continue;
    }
    const points = route.map(({ x, y }) => `${x - p.cx},${y - p.cy}`).join(" ");
    for (const el of [halo, line]) {
      el?.removeAttribute("visibility");
      el?.setAttribute("points", points);
    }
    halo?.setAttribute("stroke-width", String(haloW));
    line?.setAttribute("stroke-width", String(coreW));
    underline?.removeAttribute("visibility");
    underline?.setAttribute("x1", String(-halfUnderline));
    underline?.setAttribute("y1", String(underlineY));
    underline?.setAttribute("x2", String(halfUnderline));
    underline?.setAttribute("y2", String(underlineY));
    underline?.setAttribute("stroke-width", String(coreW));
    dot.removeAttribute("visibility");
    dot.setAttribute("cx", String(end.x - p.cx));
    dot.setAttribute("cy", String(end.y - p.cy));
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
      {items.map((item) => {
        // F-42/F-43: the rotated text footprint at the label's OWN fixed font,
        // baked into data attrs so `placeRegionLabels` can route leaders around
        // every label's text rect each frame (the font never changes with zoom).
        const size = labelSizePx(item.name, item.fontPx);
        let footW = size.widthPx;
        let footH = size.heightPx;
        if (item.lines !== undefined && item.lines.length > 0) {
          const charW = size.widthPx / Math.max(1, item.name.trim().length);
          footW = Math.ceil(Math.max(...item.lines.map((line) => line.length)) * charW);
          footH = size.heightPx * item.lines.length;
        }
        const foot = rotatedLabelFootprint(footW, footH, item.rotationDeg ?? 0);
        return (
        <g
          key={item.key}
          ref={group => { if (group && item.boundary) boundaries.set(group, item.boundary); }}
          data-rl={item.id}
          data-rl-x={item.x}
          data-rl-y={item.y}
          data-rl-lx={item.lx ?? undefined}
          data-rl-ly={item.ly ?? undefined}
          data-rl-chars={item.lines?.at(-1)?.length ?? item.name.length}
          data-rl-lines={item.lines?.length}
          data-rl-font={item.fontPx}
          data-rl-gate={item.regionPx}
          data-rl-minzoom={item.minZoom ?? 1}
          data-rl-textw={footW}
          data-rl-texth={footH}
          data-rl-cos={item.rotationDeg ? Math.cos(item.rotationDeg * Math.PI / 180) : undefined}
          data-rl-sin={item.rotationDeg ? Math.sin(item.rotationDeg * Math.PI / 180) : undefined}
          data-rl-footw={foot.widthPx}
          data-rl-footh={foot.heightPx}
        >
          {item.lx !== null && item.ly !== null && (
            <>
              {/* F-35 callout: a light-cased, domain-colour leader ending in a matching
                  edge dot, plus a short domain-colour underline under the name that the
                  leader meets. Widths/radii are set per frame by `placeRegionLabels`. */}
              <polyline data-rl-halo fill="none" strokeLinejoin="round" className="stroke-text" strokeWidth={1} />
              <polyline data-rl-line fill="none" strokeLinejoin="round" stroke={item.color} strokeWidth={1} />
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
            fontSize={item.fontPx}
            // F-37: a tilted placement rotates around the label centre (the <g>
            // origin `placeRegionLabels` translates to). em-relative tspan offsets
            // track the fixed font size.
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
        );
      })}
    </g>
  );
}
