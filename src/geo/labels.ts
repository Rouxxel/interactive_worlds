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
// centre that keep the whole label rect inside the polygon — first horizontal
// (coarse spiral, then a fine spiral retry when the coarse one finds nothing,
// F-52), then (when `LabelOptions.text`/`allowRotated` opt in) wrapped multi-line
// and tilted orientations; (2) otherwise outside on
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
  /** For planar views, check the entire box against projected polygon boundaries. */
  isFreeBox?(lon: number, lat: number, halfWidthPx: number, halfHeightPx: number): boolean;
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
  /** The label's display text (e.g. the region name). When set, a failed horizontal
   *  inside-fit also tries wrapped multi-line layouts and the placement may carry
   *  `lines`; the renderer must draw those lines instead of the raw text. Without
   *  `text` placement stays single-line horizontal only. */
  text?: string;
  /** Opt-in to tilted inside placements: after horizontal and wrapped inside-fit
   *  fail, the label rect may be rotated to suit the region's shape and the
   *  placement carries `rotationDeg`. Only enable when the renderer can rotate the
   *  label around `center`; without it placement stays upright. */
  allowRotated?: boolean;
  /** Map callouts are laid out at their first visible scale. Prefer a reachable
   *  water pocket, wrapping if a narrower text block fits nearer the region. */
  calloutGatePx?: number;
  /** F-43: skip the outside callout search entirely — a side with no fitting
   *  inside layout (horizontal, wrapped or tilted) yields no placement. The map
   *  uses this for every domain outside its callout whitelist. Default false
   *  (the globe's behaviour is unchanged). */
  insideOnly?: boolean;
}

/** One accepted label position. `center` is the label's anchor to project;
 *  `leaderTo` is the region-edge point the leader line ends on (outside placements
 *  only, `null` when `inside`). `widthPx`/`heightPx` describe the label's own box —
 *  for wrapped placements the multi-line box, for rotated placements the unrotated
 *  box (apply `rotationDeg` around `center` to get the screen footprint). */
export interface LabelPlacement {
  center: LabelPoint;
  leaderTo: LabelPoint | null;
  inside: boolean;
  widthPx: number;
  heightPx: number;
  /** Wrapped layout: the display text split into lines, top to bottom. Present only
   *  on multi-line placements (see `LabelOptions.text`). */
  lines?: string[];
  /** Screen-space rotation of the label in degrees (SVG `rotate` convention:
   *  positive = clockwise on screen, y-down), applied around `center`. Absent/0 =
   *  upright. Only set when `LabelOptions.allowRotated` was passed. */
  rotationDeg?: number;
  /** The projected dimension used to gate this layout in px at the viewport's
   *  scale (the same value the `minRegionPx` gate compares against). F-43: the map
   *  computes placements once at its 1× reference and re-applies the legibility
   *  gate per zoom frame, so it needs this number per placement. */
  regionPx?: number;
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

/** Default `minRegionPx`: the zoom gate's legibility threshold, in screen px. */
export const DEFAULT_MIN_REGION_PX = 24;
const DEFAULT_PADDING_PX = 2;
/** |Δlon| above this between ring neighbours means the ring jumps the seam. */
const SEAM_JUMP_DEG = 180;
/** A non-jumping geometry still spans the seam when it reaches this close to ±180
   on both sides (e.g. an antimeridian MultiPolygon like The Deadlands). */
const SEAM_REACH_DEG = 170;
const INSIDE_ANGLES = 8;
const INSIDE_MAX_RINGS = 12;
/** Denser spiral for wrapped/tilted attempts: their feasible centre region is often
 *  a small box the coarse upright spiral steps right over. */
const INSIDE_FINE_ANGLES = 12;
const INSIDE_FINE_MAX_RINGS = 20;
const INSIDE_FINE_STEP_DIV = 8;
const OUTSIDE_ANGLES = 48;
// With the finer /6 step, 64 steps still reach ~10.7 label-widths — beyond the
// `depthPx` cap for every realistic region, so `depthPx` stays the real limit.
const OUTSIDE_MAX_STEPS = 64;
const INSIDE_SAMPLE_FRACS = [-1, -0.5, 0, 0.5, 1];
const OUTSIDE_SAMPLE_FRACS = [-1, 0, 1];
/** Most lines a wrapped inside label may use (2..this, bounded by word count). */
const MAX_WRAP_LINES = 4;
/** Most tilted orientations tried per side, after the region's principal axis. */
const MAX_ROTATION_CANDIDATES = 5;
/** Slack (px) allowed when pre-filtering layouts against the region's screen bbox —
 *  the vertex bbox slightly underestimates the projected polygon's true extent. */
const SCREEN_BBOX_SLACK_PX = 12;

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
 *  even though the spherical polygon contains it. `layout` optionally rotates the
 *  rect in screen-px space before converting samples back to lon/lat; a centred
 *  rectangle is symmetric, so the sign of `rotationDeg` does not change the point
 *  set (it only matters for how the renderer draws the text). */
function rectInside(
  feature: Feature,
  clon: number,
  clat: number,
  hwDeg: number,
  hhDeg: number,
  sign: -1 | 0 | 1,
  layout?: { scale: { lon: number; lat: number }; rotationDeg: number },
): boolean {
  if (layout === undefined || layout.rotationDeg === 0) {
    for (const s of rectSamples(clon, clat, hwDeg, hhDeg, INSIDE_SAMPLE_FRACS)) {
      if (sign !== 0 && sideSign(wrapDeg(s.lon)) !== sign) return false;
      if (!geoContains(feature, [s.lon, s.lat])) return false;
    }
    return true;
  }
  const { scale } = layout;
  const hwPx = hwDeg * scale.lon;
  const hhPx = hhDeg * scale.lat;
  const rad = (layout.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  for (const fx of INSIDE_SAMPLE_FRACS) {
    for (const fy of INSIDE_SAMPLE_FRACS) {
      const px = fx * hwPx;
      const py = fy * hhPx;
      const rx = px * cos - py * sin;
      const ry = px * sin + py * cos;
      const lon = clon + rx / scale.lon;
      const lat = clat - ry / scale.lat;
      if (sign !== 0 && sideSign(wrapDeg(lon)) !== sign) return false;
      if (!geoContains(feature, [lon, lat])) return false;
    }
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

/** Inside test for one candidate centre. First tries the side-level scale (the
 *  historic degree-rect approximation), then refines with the local px/deg at the
 *  candidate itself: under conic projections the degree size of a screen-px label
 *  varies across a large region, and the local scale is what the renderer draws.
 *  Either pass accepts, so this only ever adds placements. */
function insideAt(
  viewport: LabelViewport,
  feature: Feature,
  clon: number,
  clat: number,
  hwPx: number,
  hhPx: number,
  scale: { lon: number; lat: number },
  sign: -1 | 0 | 1,
  rotationDeg: number,
): boolean {
  const layout = rotationDeg === 0 ? undefined : { scale, rotationDeg };
  if (rectInside(feature, clon, clat, hwPx / scale.lon, hhPx / scale.lat, sign, layout)) {
    return true;
  }
  const local = pxPerDegAt(viewport, { lon: clon, lat: clat });
  if (local.lon === scale.lon && local.lat === scale.lat) return false;
  const localLayout = rotationDeg === 0 ? undefined : { scale: local, rotationDeg };
  return rectInside(feature, clon, clat, hwPx / local.lon, hhPx / local.lat, sign, localLayout);
}

/** Inside-first search: candidate centres spiral out from the side's hint in
 *  screen-px steps (isotropic via the local px/deg scale), nearest first; the first
 *  whose whole label rect stays inside the polygon wins. */
function findInside(
  prepared: PreparedDomain,
  side: DomainSide,
  viewport: LabelViewport,
  scale: { lon: number; lat: number },
  hwDeg: number,
  hhDeg: number,
  size: LabelSize,
  rotationDeg = 0,
  fine = false,
): LabelPoint | null {
  const { bounds } = side;
  const hint = side.center;
  const angles = fine ? INSIDE_FINE_ANGLES : INSIDE_ANGLES;
  const stepPx = Math.max(size.widthPx, size.heightPx) / (fine ? INSIDE_FINE_STEP_DIV : 4);
  const boundsWpx = Math.max(1e-6, (bounds.maxLon - bounds.minLon) * scale.lon);
  const boundsHpx = Math.max(1e-6, (bounds.maxLat - bounds.minLat) * scale.lat);
  const reachPx = Math.max(boundsWpx, boundsHpx) / 2 + Math.max(size.widthPx, size.heightPx);
  const maxK = Math.min(fine ? INSIDE_FINE_MAX_RINGS : INSIDE_MAX_RINGS, Math.max(1, Math.ceil(reachPx / stepPx)));
  // Loose degree-space reject so distant candidates skip the geoContains sampling.
  // For a rotated rect the degree-space half-extents grow to the rotated bbox.
  const rad = (rotationDeg * Math.PI) / 180;
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  const hwPx = hwDeg * scale.lon;
  const hhPx = hhDeg * scale.lat;
  // Widened beyond the centre-scale extent: the local px/deg refinement inside
  // `insideAt` can need up to ~1.5x the degree span where the projection compresses.
  const marginLon = ((hwPx * cos + hhPx * sin) / scale.lon) * 1.6 + 2;
  const marginLat = ((hwPx * sin + hhPx * cos) / scale.lat) * 1.6 + 2;

  for (let k = 0; k <= maxK; k++) {
    const count = k === 0 ? 1 : angles;
    for (let a = 0; a < count; a++) {
      const angle = (a * 2 * Math.PI) / angles;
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
      if (insideAt(viewport, prepared.feature, clon, clat, hwPx, hhPx, scale, side.sign, rotationDeg)) {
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
  /** Distance from the region's actual center, in screen px. */
  distFromCenterPx: number;
  clearLeader: boolean;
}

/** Outside search: for each of `OUTSIDE_ANGLES` directions around the region's
 *  degree-bounds centre, march outward in screen-px steps from just past the bounds
 *  edge until the whole label rect samples free. Candidates are ordered by their
 *  actual distance from the region's center (not the search radius — the bounds
 *  centre can sit well off the region's real centre), then search radius, water
 *  preference, then angle for determinism. */
function findOutside(
  side: DomainSide,
  viewport: LabelViewport,
  scale: { lon: number; lat: number },
  hwDeg: number,
  hhDeg: number,
  size: LabelSize,
  padPx: number,
  coast?: Position[][],
  visibleScale = 1,
): OutsideCandidate | null {
  const { bounds, center } = side;
  const bcLon = (bounds.minLon + bounds.maxLon) / 2;
  const bcLat = (bounds.minLat + bounds.maxLat) / 2;
  const boundsWpx = Math.max(1e-6, (bounds.maxLon - bounds.minLon) * scale.lon);
  const boundsHpx = Math.max(1e-6, (bounds.maxLat - bounds.minLat) * scale.lat);
  const halfLabelPx = Math.hypot(size.widthPx, size.heightPx) / 2 + padPx;
  const stepPx = Math.max(size.widthPx, size.heightPx) / 6;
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
      if (viewport.isFreeBox && !viewport.isFreeBox(clon, clat,
        (size.widthPx / 2 + padPx) / visibleScale, (size.heightPx / 2 + padPx) / visibleScale)) continue;
      // Compute actual distance from the region's center
      const dLon = clon - center.lon;
      const dLat = clat - center.lat;
      const distFromCenterPx = Math.hypot(dLon * scale.lon, dLat * scale.lat);
      candidates.push({
        rPx: r,
        center: { lon: clon, lat: clat },
        angleIndex: i,
        waterRank: viewport.isWater !== undefined && viewport.isWater(clon, clat) ? 0 : 1,
        distFromCenterPx,
        clearLeader: false,
      });
      break;
    }
  }
  if (candidates.length === 0) return null;
  // Sort by actual distance from the region's center — the callout should hug the
  // region, and `rPx` (march distance from the *bounds* centre) is a poor proxy
  // whenever the bounds centre sits off the region's real centre (F-51). `rPx`
  // then water preference then angle keep the ordering deterministic.
  candidates.sort(
    (a, b) =>
      a.distFromCenterPx - b.distFromCenterPx ||
      a.rPx - b.rPx ||
      a.waterRank - b.waterRank ||
      a.angleIndex - b.angleIndex,
  );
  if (coast) {
    // A nearby basin across another domain is not the region's adjoining water.
    // Inspect shortest candidates first and prefer a free approach to the edge.
    for (const candidate of candidates) {
      const { center } = candidate;
      const edge = closestOnRings(coast, center, scale);
      const dx = wrapDeg(center.lon - edge.lon);
      const dy = center.lat - edge.lat;
      const samples = Math.max(1, Math.ceil(Math.hypot(dx * scale.lon, dy * scale.lat) / 3));
      let clear = true;
      for (let i = 0; i < samples; i++) {
        const t = (i + 0.5) / samples;
        if (!viewport.isFree(wrapDeg(edge.lon + t * dx), edge.lat + t * dy)) {
          clear = false;
          break;
        }
      }
      if (clear) {
        candidate.clearLeader = true;
        return candidate;
      }
    }
  }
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

interface WrappedLayout {
  lines: string[];
  widthPx: number;
  heightPx: number;
}

/** Partitions `words` into exactly `n` contiguous lines minimising the widest
 *  line's character count (small DP; names have few words). */
function partitionWords(words: string[], n: number): string[][] {
  const m = words.length;
  // cost[a][b] = characters of words a..b joined by single spaces.
  const cost: number[][] = Array.from({ length: m }, () => new Array<number>(m).fill(0));
  for (let a = 0; a < m; a++) {
    let c = 0;
    for (let b = a; b < m; b++) {
      c += words[b].length + (b > a ? 1 : 0);
      cost[a][b] = c;
    }
  }
  // dp[k][i] = min over partitions of words[0..i) into k groups of the widest group.
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(Infinity));
  const parent: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(-1));
  dp[0][0] = 0;
  for (let k = 1; k <= n; k++) {
    for (let i = k; i <= m; i++) {
      for (let j = k - 1; j < i; j++) {
        if (dp[k - 1][j] === Infinity) continue;
        const cand = Math.max(dp[k - 1][j], cost[j][i - 1]);
        if (cand < dp[k][i]) {
          dp[k][i] = cand;
          parent[k][i] = j;
        }
      }
    }
  }
  const groups: string[][] = [];
  let i = m;
  for (let k = n; k >= 1; k--) {
    const j = parent[k][i];
    groups.unshift(words.slice(j, i));
    i = j;
  }
  return groups;
}

/** Wrapped inside layouts for `text`, fewest lines first. The per-character width
 *  is derived from the caller's single-line `size` estimate; only layouts strictly
 *  narrower than the original are offered (wrapping trades width for height). */
function wrapCandidates(text: string, size: LabelSize): WrappedLayout[] {
  const trimmed = text.trim();
  const words = trimmed.split(/\s+/).filter((w) => w.length > 0);
  if (words.length < 2) return [];
  const charW = size.widthPx / Math.max(1, trimmed.length);
  const out: WrappedLayout[] = [];
  for (let n = 2; n <= Math.min(words.length, MAX_WRAP_LINES); n++) {
    const lines = partitionWords(words, n).map((g) => g.join(" "));
    const widthPx = Math.max(...lines.map((l) => Math.ceil(l.length * charW)));
    if (widthPx >= size.widthPx) continue;
    out.push({ lines, widthPx, heightPx: size.heightPx * n });
  }
  return out;
}

/** Screen-space axis of maximum variance of the side's projected vertices, in
 *  degrees within (-90, 90] — the direction a tilted label should follow. */
function principalAxisDeg(viewport: LabelViewport, vertices: LabelPoint[]): number | null {
  if (vertices.length < 3) return null;
  const pts = vertices.map((v) => viewport.project(v.lon, v.lat));
  let mx = 0;
  let my = 0;
  for (const p of pts) {
    mx += p.x;
    my += p.y;
  }
  mx /= pts.length;
  my /= pts.length;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (const p of pts) {
    const dx = p.x - mx;
    const dy = p.y - my;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }
  if (sxx + syy < 1e-9) return null;
  return (Math.atan2(2 * sxy, sxx - syy) / 2) * (180 / Math.PI);
}

/** True when the label's screen bbox — possibly rotated — can fit inside the
 *  region's projected vertex bbox. Necessary (not sufficient) for an inside
 *  placement, so it only prunes hopeless orientations cheaply. */
function screenBBoxFits(
  sb: { minX: number; maxX: number; minY: number; maxY: number },
  size: LabelSize,
  rotationDeg: number,
  padPx: number,
): boolean {
  const rad = (rotationDeg * Math.PI) / 180;
  const c = Math.abs(Math.cos(rad));
  const s = Math.abs(Math.sin(rad));
  const hw = size.widthPx / 2 + padPx;
  const hh = size.heightPx / 2 + padPx;
  const ex = hw * c + hh * s;
  const ey = hw * s + hh * c;
  return (
    2 * ex <= sb.maxX - sb.minX + SCREEN_BBOX_SLACK_PX &&
    2 * ey <= sb.maxY - sb.minY + SCREEN_BBOX_SLACK_PX
  );
}

/** Tilted-orientation candidates for a side, preferred (principal-axis-aligned)
 *  first, then progressively steeper fixed angles on the same side. A centred
 *  rect is mirror-symmetric so ±angles fit identically; the sign is kept for the
 *  renderer's text direction. Angles are degrees in (-90, 90]. */
function rotationCandidates(
  viewport: LabelViewport,
  side: DomainSide,
  sb: { minX: number; maxX: number; minY: number; maxY: number },
  size: LabelSize,
  padPx: number,
): number[] {
  const axis = principalAxisDeg(viewport, side.vertices);
  const preferred = axis ?? 90;
  const sign = preferred >= 0 ? 1 : -1;
  const raw = [preferred, sign * 90, sign * 75, sign * 60, sign * 45, sign * 30];
  const out: number[] = [];
  for (const a of raw) {
    // Fold into (-90, 90]; 180°-equivalent orientations are the same rect.
    let d = ((a + 90) % 180 + 180) % 180 - 90;
    if (d === -90) d = 90;
    if (Math.abs(d) < 8) continue; // near-horizontal: the upright search already failed
    if (out.some((o) => Math.abs(o - d) < 4)) continue;
    if (!screenBBoxFits(sb, size, d, padPx)) continue;
    out.push(d);
  }
  out.sort((x, y) => Math.abs(x - preferred) - Math.abs(y - preferred));
  return out.slice(0, MAX_ROTATION_CANDIDATES);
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

    const inside = findInside(prepared, side, viewport, scale, hwDeg, hhDeg, size);
    const regionPx = Math.min(screenW, screenH);
    if (inside !== null) {
      placements.push({
        center: inside,
        leaderTo: null,
        inside: true,
        widthPx: size.widthPx,
        heightPx: size.heightPx,
        regionPx,
      });
      continue;
    }

    // F-52 (user report #180): the coarse upright spiral (8 angles, ≤12 rings) can
    // step clean over a feasible pocket in a small or irregular region — Killville
    // fits a 7 px upright label inside at the 960×540 reference yet produced no
    // placement, so it only appeared once the F-48 deferral zoomed in. Retry the
    // SAME upright layout with the fine spiral (12 angles, ≤20 rings, /8 steps)
    // before falling back to wrapped/tilted layouts; `screenBBoxFits` prunes sides
    // too small for the label to begin with.
    if (screenBBoxFits(sb, size, 0, padPx)) {
      const fineInside = findInside(prepared, side, viewport, scale, hwDeg, hhDeg, size, 0, true);
      if (fineInside !== null) {
        placements.push({
          center: fineInside,
          leaderTo: null,
          inside: true,
          widthPx: size.widthPx,
          heightPx: size.heightPx,
          regionPx,
        });
        continue;
      }
    }

    // Non-horizontal inside layouts (opt-in): wrapped multi-line first, then
    // tilted orientations — names need not be horizontal to sit inside a region.
    let altCenter: LabelPoint | null = null;
    let altWidthPx = size.widthPx;
    let altHeightPx = size.heightPx;
    let altLines: string[] | undefined;
    let altRotationDeg: number | undefined;

    const text = options?.text;
    if (text !== undefined && text.trim().length > 0) {
      const wcs = wrapCandidates(text, size);
      for (const wc of wcs) {
        if (!screenBBoxFits(sb, { widthPx: wc.widthPx, heightPx: wc.heightPx }, 0, padPx)) continue;
        const wHwDeg = (wc.widthPx / 2 + padPx) / scale.lon;
        const wHhDeg = (wc.heightPx / 2 + padPx) / scale.lat;
        const c = findInside(
          prepared,
          side,
          viewport,
          scale,
          wHwDeg,
          wHhDeg,
          { widthPx: wc.widthPx, heightPx: wc.heightPx },
          0,
          true,
        );
        if (c !== null) {
          altCenter = c;
          altWidthPx = wc.widthPx;
          altHeightPx = wc.heightPx;
          altLines = wc.lines;
          break;
        }
      }
    }

    if (altCenter === null && options?.allowRotated === true) {
      for (const ang of rotationCandidates(viewport, side, sb, size, padPx)) {
        const rad = (ang * Math.PI) / 180;
        const c = Math.abs(Math.cos(rad));
        const s = Math.abs(Math.sin(rad));
        const hw = size.widthPx / 2 + padPx;
        const hh = size.heightPx / 2 + padPx;
        // Search radius/step use the rotated screen bbox of the label.
        const effSize = { widthPx: 2 * (hw * c + hh * s), heightPx: 2 * (hw * s + hh * c) };
        const c2 = findInside(prepared, side, viewport, scale, hwDeg, hhDeg, effSize, ang, true);
        if (c2 !== null) {
          altCenter = c2;
          altRotationDeg = ang;
          break;
        }
      }
    }

    if (altCenter !== null) {
      placements.push({
        center: altCenter,
        leaderTo: null,
        inside: true,
        widthPx: altWidthPx,
        heightPx: altHeightPx,
        regionPx,
        ...(altLines !== undefined ? { lines: altLines } : {}),
        ...(altRotationDeg !== undefined ? { rotationDeg: altRotationDeg } : {}),
      });
      continue;
    }

    // F-43 `insideOnly`: domains outside the map's callout whitelist never get an
    // outside placement — a side that fits nowhere inside simply yields no label.
    if (options?.insideOnly === true) continue;
    const rings = linearRings(prepared.feature.geometry);
    const gate = options?.calloutGatePx;
    const layoutAt = (extent: number) => {
      const visibleScale = gate && extent > 0 ? Math.max(1, gate / extent) : 1;
      const calloutScale = { lon: scale.lon * visibleScale, lat: scale.lat * visibleScale };
      const search = (box: LabelSize) => findOutside(
        side, viewport, calloutScale,
        (box.widthPx / 2 + padPx) / calloutScale.lon,
        (box.heightPx / 2 + padPx) / calloutScale.lat,
        box, padPx, gate ? rings : undefined, visibleScale,
      );
      let outside = search(size);
      let layout: WrappedLayout | undefined;
      let bestCost = (outside?.distFromCenterPx ?? Infinity) + Math.hypot(size.widthPx, size.heightPx) / 2;
      if (gate && text) {
        for (const wrap of wrapCandidates(text, size)) {
          const candidate = search(wrap);
          if (!candidate || (outside?.clearLeader && !candidate.clearLeader)) continue;
          // Keep the whole name near the region, including the far corners of a wide line.
          const cost = candidate.distFromCenterPx + Math.hypot(wrap.widthPx, wrap.heightPx) / 2;
          if (cost < bestCost || (candidate.clearLeader && !outside?.clearLeader)) {
            bestCost = cost;
            outside = candidate;
            layout = wrap;
          }
        }
      }
      return { outside, layout, extent };
    };
    let choice = layoutAt(regionPx);
    // Outside text only needs one discernible dimension to identify the region.
    // Prefer the earlier legal layout unless it loses direct access to the coast.
    const longSide = Math.max(screenW, screenH);
    if (gate && regionPx < gate && longSide > regionPx) {
      const earlier = layoutAt(longSide);
      if (earlier.outside && (earlier.outside.clearLeader || !choice.outside?.clearLeader)) choice = earlier;
    }
    const { outside, layout, extent } = choice;
    if (outside === null) continue;
    placements.push({
      center: outside.center,
      leaderTo: closestOnRings(rings, outside.center, scale),
      inside: false,
      widthPx: layout?.widthPx ?? size.widthPx,
      heightPx: layout?.heightPx ?? size.heightPx,
      ...(layout && { lines: layout.lines }),
      regionPx: extent,
    });
  }
  return placements;
}
