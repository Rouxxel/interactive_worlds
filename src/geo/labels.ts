// Region-name label placement (ARCHITECTURE.md §2 "Labels", PRD "Labels" bullet,
// AESTHETICS.md §2). Pure lon/lat in, placements out — no DOM, three or React.
//
// Contract for callers (F-32 map view, F-33 globe view):
// - `prepareDomain` runs once per data load per region feature and precomputes the
//   ring sampling, the ±180 seam split and per-side bounds/centroids.
// - `placeDomainLabels` re-evaluates on zoom/resize: it needs the label's approximate
//   pixel size at the current scale plus a `project` lon/lat → screen-px transform
//   (the map projection+zoom, or the globe's per-frame camera projection) and an
//   `isFree(lon, lat)` predicate backed by `pickDomain` (true only on water and
//   unclaimed land — never inside a region or on a wall).
// - Placements come back in lon/lat (`center` is what the caller projects; `leaderTo`
//   is the region-edge anchor for the leader line, `null` for inside placements).
//   Domains crossing the ±180 seam yield one placement per side — the return value
//   is a list, never a single point.
//
// Placement order per side: (1) inside the region, preferring positions near the
// centre that keep the whole label rect inside the polygon; (2) otherwise outside on
// a ring around the region, candidates ordered by distance then water preference,
// accepted only when every sampled point of the label rect is free; (3) the zoom
// gate hides the label entirely when the region's on-screen size is below
// `minRegionPx`. Label-vs-label de-collision is the caller's job.
import { geoContains } from "d3-geo";
import type { Feature, Geometry, Position } from "geojson";

/** A longitude/latitude pair in degrees. */
export interface LabelPoint {
  lon: number;
  lat: number;
}

/** Approximate on-screen label size in CSS px at the current scale. */
export interface LabelSize {
  widthPx: number;
  heightPx: number;
}

export interface ScreenPoint {
  x: number;
  y: number;
}

/** Everything `placeDomainLabels` needs to evaluate one viewport state. */
export interface LabelViewport {
  /** lon/lat (degrees) → screen px for the current view transform and zoom. */
  project(lon: number, lat: number): ScreenPoint;
  /** True only where no region or wall contains the point (water + unclaimed). */
  isFree(lon: number, lat: number): boolean;
  /** Optional: true over open water (vs unclaimed land) for the water preference. */
  isWater?(lon: number, lat: number): boolean;
  /** Optional px-per-degree override; derived from `project` around each side's
   *  centroid when absent (two extra `project` calls per side per evaluation). */
  pxPerDeg?: { lon: number; lat: number };
}

export interface LabelOptions {
  /** Zoom gate: a side whose projected bounds are smaller than this on either axis
   *  produces no placement. Default 24 px. */
  minRegionPx?: number;
  /** Clearance kept around the label rect, in px. Default 2. */
  paddingPx?: number;
}

/** One accepted label position. `center` is the label's anchor to project;
 *  `leaderTo` is the region-edge point the leader line ends on (outside placements
 *  only, `null` when `inside`). */
export interface LabelPlacement {
  center: LabelPoint;
  leaderTo: LabelPoint | null;
  inside: boolean;
  widthPx: number;
  heightPx: number;
}

interface DomainSide {
  /** +1 = positive-longitude side of the seam, -1 = negative, 0 = unsplit domain. */
  sign: -1 | 0 | 1;
  /** Preferred interior hint (the domain's `center` when usable, else a vertex
   *  centroid of this side). */
  center: LabelPoint;
  bounds: { minLon: number; maxLon: number; minLat: number; maxLat: number };
  vertices: LabelPoint[];
}

/** Per-domain precomputation, built once per data load by `prepareDomain`. */
export interface PreparedDomain {
  feature: Feature;
  /** True when the geometry appears on both sides of the ±180 seam. */
  crossesSeam: boolean;
  sides: DomainSide[];
}

const DEFAULT_MIN_REGION_PX = 24;
const DEFAULT_PADDING_PX = 2;
/** |Δlon| above this between ring neighbours means the ring jumps the seam. */
const SEAM_JUMP_DEG = 180;
/** A non-jumping geometry still spans the seam when it reaches this close to ±180
   on both sides (e.g. an antimeridian MultiPolygon like The Deadlands). */
const SEAM_REACH_DEG = 170;
const INSIDE_ANGLES = 8;
const INSIDE_MAX_RINGS = 12;
const OUTSIDE_ANGLES = 24;
const OUTSIDE_MAX_STEPS = 48;
const INSIDE_SAMPLE_FRACS = [-1, -0.5, 0, 0.5, 1];
const OUTSIDE_SAMPLE_FRACS = [-1, 0, 1];

function wrapDeg(lon: number): number {
  return ((((lon + 180) % 360) + 360) % 360) - 180;
}

function inWorld(lon: number, lat: number): boolean {
  return lon >= -180 && lon <= 180 && lat >= -90 && lat <= 90;
}

function sideSign(lon: number): -1 | 1 {
  return lon > 0 ? 1 : -1;
}

/** Linear rings of a Polygon/MultiPolygon geometry (empty for anything else). */
function linearRings(geometry: Geometry | null): Position[][] {
  if (geometry === null) return [];
  if (geometry.type === "Polygon") return geometry.coordinates;
  if (geometry.type === "MultiPolygon") return geometry.coordinates.flat();
  return [];
}

/** True when the geometry shows up on both sides of the ±180 seam: either a ring
 *  jumps the antimeridian between neighbours, or vertices reach within
 *  `SEAM_REACH_DEG` of both +180 and -180 (separate MultiPolygon parts). */
function crossesSeam(rings: Position[][]): boolean {
  let jump = false;
  let minLon = Infinity;
  let maxLon = -Infinity;
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      if (Math.abs(b[0] - a[0]) > SEAM_JUMP_DEG) jump = true;
      if (a[0] < minLon) minLon = a[0];
      if (a[0] > maxLon) maxLon = a[0];
    }
  }
  return jump || (maxLon > SEAM_REACH_DEG && minLon < -SEAM_REACH_DEG);
}

function centroidOf(vertices: LabelPoint[]): LabelPoint {
  let lon = 0;
  let lat = 0;
  for (const v of vertices) {
    lon += v.lon;
    lat += v.lat;
  }
  return { lon: lon / vertices.length, lat: lat / vertices.length };
}

function boundsOf(vertices: LabelPoint[]): DomainSide["bounds"] {
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const v of vertices) {
    if (v.lon < minLon) minLon = v.lon;
    if (v.lon > maxLon) maxLon = v.lon;
    if (v.lat < minLat) minLat = v.lat;
    if (v.lat > maxLat) maxLat = v.lat;
  }
  return { minLon, maxLon, minLat, maxLat };
}

function makeSide(
  feature: Feature,
  sign: -1 | 0 | 1,
  vertices: LabelPoint[],
  preferredCenter: LabelPoint | undefined,
): DomainSide {
  const centroid = centroidOf(vertices);
  const bounds = boundsOf(vertices);
  let center = centroid;
  if (
    preferredCenter !== undefined &&
    inWorld(preferredCenter.lon, preferredCenter.lat) &&
    (sign === 0 || sideSign(preferredCenter.lon) === sign) &&
    geoContains(feature, [preferredCenter.lon, preferredCenter.lat])
  ) {
    center = preferredCenter;
  }
  return { sign, center, bounds, vertices };
}

/**
 * Precomputes everything `placeDomainLabels` needs once per data load: the region's
 * linear rings, whether it crosses the ±180 seam, and one side per screen blob
 * (positive- and negative-longitude clusters for seam-crossing domains).
 * `feature` must use d3 spherical winding (as in `PlanetData.features`); pass the
 * domain's `center` as `preferredCenter` when known (ARCHITECTURE.md §5 `Domain.center`).
 */
export function prepareDomain(feature: Feature, preferredCenter?: LabelPoint): PreparedDomain {
  const rings = linearRings(feature.geometry);
  const vertices: LabelPoint[] = rings.map((ring) => ring.map((p) => ({ lon: p[0], lat: p[1] }))).flat();
  const crosses = crossesSeam(rings);
  const sides: DomainSide[] = [];
  if (!crosses) {
    if (vertices.length > 0) sides.push(makeSide(feature, 0, vertices, preferredCenter));
  } else {
    const positive = vertices.filter((v) => v.lon > 0);
    const negative = vertices.filter((v) => v.lon <= 0);
    if (positive.length > 0) sides.push(makeSide(feature, 1, positive, preferredCenter));
    if (negative.length > 0) sides.push(makeSide(feature, -1, negative, preferredCenter));
  }
  return { feature, crossesSeam: crosses, sides };
}

/** px per degree of lon/lat at `p`, from `viewport.pxPerDeg` or estimated locally
 *  with two `project` calls (guarded against degenerate projections near poles). */
function pxPerDegAt(viewport: LabelViewport, p: LabelPoint): { lon: number; lat: number } {
  if (viewport.pxPerDeg !== undefined) return viewport.pxPerDeg;
  const d = 0.5;
  const p0 = viewport.project(p.lon, p.lat);
  const px = viewport.project(p.lon + d, Math.max(-90, Math.min(90, p.lat)));
  const py = viewport.project(p.lon, Math.min(90, p.lat + d));
  const sx = Math.abs(px.x - p0.x) / d;
  const sy = Math.abs(py.y - p0.y) / d;
  const lon = sx > 1e-9 ? sx : sy > 1e-9 ? sy : 1;
  const lat = sy > 1e-9 ? sy : lon;
  return { lon, lat };
}

/** Screen-space bounding box of a side's vertices under `project`. */
function screenBounds(
  viewport: LabelViewport,
  vertices: LabelPoint[],
): { minX: number; maxX: number; minY: number; maxY: number } {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const v of vertices) {
    const s = viewport.project(v.lon, v.lat);
    if (s.x < minX) minX = s.x;
    if (s.x > maxX) maxX = s.x;
    if (s.y < minY) minY = s.y;
    if (s.y > maxY) maxY = s.y;
  }
  return { minX, maxX, minY, maxY };
}

/** Sample points of the label rect (half sizes `hwDeg`/`hhDeg` around `clon`/`clat`,
 *  in degrees) at the given fractions of each axis. */
function* rectSamples(
  clon: number,
  clat: number,
  hwDeg: number,
  hhDeg: number,
  fracs: readonly number[],
): Generator<LabelPoint> {
  for (const fx of fracs) {
    for (const fy of fracs) {
      yield { lon: clon + fx * hwDeg, lat: clat + fy * hhDeg };
    }
  }
}

/** True when every sampled point of the label rect lies inside the region. When
 *  `sign` is non-zero (a seam side), samples must also stay on that side's
 *  longitude half — a rect straddling the ±180 cut would clip at the screen edge
 *  even though the spherical polygon contains it. */
function rectInside(
  feature: Feature,
  clon: number,
  clat: number,
  hwDeg: number,
  hhDeg: number,
  sign: -1 | 0 | 1,
): boolean {
  for (const s of rectSamples(clon, clat, hwDeg, hhDeg, INSIDE_SAMPLE_FRACS)) {
    if (sign !== 0 && sideSign(wrapDeg(s.lon)) !== sign) return false;
    if (!geoContains(feature, [s.lon, s.lat])) return false;
  }
  return true;
}

/** True when every sampled point of the label rect is free (water/unclaimed). */
function rectFree(
  isFree: (lon: number, lat: number) => boolean,
  clon: number,
  clat: number,
  hwDeg: number,
  hhDeg: number,
): boolean {
  for (const s of rectSamples(clon, clat, hwDeg, hhDeg, OUTSIDE_SAMPLE_FRACS)) {
    if (!isFree(s.lon, s.lat)) return false;
  }
  return true;
}

/** Inside-first search: candidate centres spiral out from the side's hint in
 *  screen-px steps (isotropic via the local px/deg scale), nearest first; the first
 *  whose whole label rect stays inside the polygon wins. */
function findInside(
  prepared: PreparedDomain,
  side: DomainSide,
  scale: { lon: number; lat: number },
  hwDeg: number,
  hhDeg: number,
  size: LabelSize,
): LabelPoint | null {
  const { bounds } = side;
  const hint = side.center;
  const stepPx = Math.max(size.widthPx, size.heightPx) / 4;
  const boundsWpx = Math.max(1e-6, (bounds.maxLon - bounds.minLon) * scale.lon);
  const boundsHpx = Math.max(1e-6, (bounds.maxLat - bounds.minLat) * scale.lat);
  const reachPx = Math.max(boundsWpx, boundsHpx) / 2 + Math.max(size.widthPx, size.heightPx);
  const maxK = Math.min(INSIDE_MAX_RINGS, Math.max(1, Math.ceil(reachPx / stepPx)));
  // Loose degree-space reject so distant candidates skip the geoContains sampling.
  const marginLon = hwDeg + 1;
  const marginLat = hhDeg + 1;

  for (let k = 0; k <= maxK; k++) {
    const count = k === 0 ? 1 : INSIDE_ANGLES;
    for (let a = 0; a < count; a++) {
      const angle = (a * 2 * Math.PI) / INSIDE_ANGLES;
      const r = k * stepPx;
      const clon = hint.lon + (r * Math.cos(angle)) / scale.lon;
      const clat = hint.lat - (r * Math.sin(angle)) / scale.lat;
      if (!inWorld(clon, clat)) continue;
      if (side.sign !== 0 && sideSign(clon) !== side.sign) continue;
      if (
        clon < bounds.minLon - marginLon ||
        clon > bounds.maxLon + marginLon ||
        clat < bounds.minLat - marginLat ||
        clat > bounds.maxLat + marginLat
      ) {
        continue;
      }
      if (rectInside(prepared.feature, clon, clat, hwDeg, hhDeg, side.sign)) {
        return { lon: clon, lat: clat };
      }
    }
  }
  return null;
}

/** Distance along the ray (from the bounds centre, direction `dx`,`dy` in screen px)
 *  to the edge of the axis-aligned bounds rect of half extents `hx`,`hy`. */
function rayExit(dx: number, dy: number, hx: number, hy: number): number {
  let t = Infinity;
  if (dx !== 0) t = Math.min(t, hx / Math.abs(dx));
  if (dy !== 0) t = Math.min(t, hy / Math.abs(dy));
  return t;
}

interface OutsideCandidate {
  rPx: number;
  center: LabelPoint;
  angleIndex: number;
  /** 0 when `isWater` reports open water, 1 otherwise (unclaimed land or unknown). */
  waterRank: number;
}

/** Outside search: for each of `OUTSIDE_ANGLES` directions around the region's
 *  degree-bounds centre, march outward in screen-px steps from just past the bounds
 *  edge until the whole label rect samples free. Candidates are ordered by distance,
 *  then water preference, then angle for determinism. */
function findOutside(
  side: DomainSide,
  viewport: LabelViewport,
  scale: { lon: number; lat: number },
  hwDeg: number,
  hhDeg: number,
  size: LabelSize,
  padPx: number,
): OutsideCandidate | null {
  const { bounds } = side;
  const bcLon = (bounds.minLon + bounds.maxLon) / 2;
  const bcLat = (bounds.minLat + bounds.maxLat) / 2;
  const boundsWpx = Math.max(1e-6, (bounds.maxLon - bounds.minLon) * scale.lon);
  const boundsHpx = Math.max(1e-6, (bounds.maxLat - bounds.minLat) * scale.lat);
  const halfLabelPx = Math.hypot(size.widthPx, size.heightPx) / 2 + padPx;
  const stepPx = Math.max(size.widthPx, size.heightPx) / 4;
  const depthPx = Math.max(
    3 * Math.max(size.widthPx, size.heightPx),
    0.6 * Math.hypot(boundsWpx, boundsHpx),
  );

  const candidates: OutsideCandidate[] = [];
  for (let i = 0; i < OUTSIDE_ANGLES; i++) {
    const angle = (i * 2 * Math.PI) / OUTSIDE_ANGLES;
    const dx = Math.cos(angle);
    const dy = Math.sin(angle);
    const r0 = rayExit(dx, dy, boundsWpx / 2, boundsHpx / 2) + halfLabelPx + padPx;
    for (let r = r0, steps = 0; r <= r0 + depthPx && steps < OUTSIDE_MAX_STEPS; r += stepPx, steps++) {
      const clon = bcLon + (r * dx) / scale.lon;
      const clat = bcLat - (r * dy) / scale.lat;
      if (!inWorld(clon, clat)) break;
      if (side.sign !== 0 && sideSign(clon) !== side.sign) continue;
      if (!rectFree(viewport.isFree, clon, clat, hwDeg, hhDeg)) continue;
      candidates.push({
        rPx: r,
        center: { lon: clon, lat: clat },
        angleIndex: i,
        waterRank: viewport.isWater !== undefined && viewport.isWater(clon, clat) ? 0 : 1,
      });
      break;
    }
  }
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => a.rPx - b.rPx || a.waterRank - b.waterRank || a.angleIndex - b.angleIndex);
  return candidates[0];
}

/** Closest point on the region's rings to `target` (degrees), in screen-px metric.
 *  Ring segments that jump the seam are unwrapped relative to their start vertex and
 *  shifted next to the target longitude before measuring. */
function closestOnRings(
  rings: Position[][],
  target: LabelPoint,
  scale: { lon: number; lat: number },
): LabelPoint {
  let bestDist = Infinity;
  let best: LabelPoint = { ...target };
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      const aLon = a[0];
      const aLat = a[1];
      const bLon = aLon + wrapDeg(b[0] - aLon);
      const bLat = b[1];
      const shift = 360 * Math.round((target.lon - (aLon + bLon) / 2) / 360);
      const ax = aLon + shift;
      const bx = bLon + shift;
      const dx = (bx - ax) * scale.lon;
      const dy = (bLat - aLat) * scale.lat;
      const px = (target.lon - ax) * scale.lon;
      const py = (target.lat - aLat) * scale.lat;
      const len2 = dx * dx + dy * dy;
      const t = len2 === 0 ? 0 : Math.min(1, Math.max(0, (px * dx + py * dy) / len2));
      const cx = ax + t * (bx - ax);
      const cy = aLat + t * (bLat - aLat);
      const ddx = (cx - target.lon) * scale.lon;
      const ddy = (cy - target.lat) * scale.lat;
      const d2 = ddx * ddx + ddy * ddy;
      if (d2 < bestDist) {
        bestDist = d2;
        best = { lon: wrapDeg(cx), lat: cy };
      }
    }
  }
  return best;
}

/**
 * Evaluates one viewport state for a prepared domain and returns its label
 * placements — one per seam side that qualifies, empty when the zoom gate hides the
 * region or nothing free can be found. Callers project `center` (and draw
 * `leaderTo` for outside placements) in their own view space; de-colliding labels
 * against each other is the caller's job.
 */
export function placeDomainLabels(
  prepared: PreparedDomain,
  size: LabelSize,
  viewport: LabelViewport,
  options?: LabelOptions,
): LabelPlacement[] {
  const minRegionPx = options?.minRegionPx ?? DEFAULT_MIN_REGION_PX;
  const padPx = options?.paddingPx ?? DEFAULT_PADDING_PX;
  const placements: LabelPlacement[] = [];

  for (const side of prepared.sides) {
    const scale = pxPerDegAt(viewport, side.center);
    const sb = screenBounds(viewport, side.vertices);
    const screenW = sb.maxX - sb.minX;
    const screenH = sb.maxY - sb.minY;
    if (Math.min(screenW, screenH) < minRegionPx) continue;

    const hwDeg = (size.widthPx / 2 + padPx) / scale.lon;
    const hhDeg = (size.heightPx / 2 + padPx) / scale.lat;

    const inside = findInside(prepared, side, scale, hwDeg, hhDeg, size);
    if (inside !== null) {
      placements.push({
        center: inside,
        leaderTo: null,
        inside: true,
        widthPx: size.widthPx,
        heightPx: size.heightPx,
      });
      continue;
    }

    const outside = findOutside(side, viewport, scale, hwDeg, hhDeg, size, padPx);
    if (outside === null) continue;
    const rings = linearRings(prepared.feature.geometry);
    placements.push({
      center: outside.center,
      leaderTo: closestOnRings(rings, outside.center, scale),
      inside: false,
      widthPx: size.widthPx,
      heightPx: size.heightPx,
    });
  }
  return placements;
}
