// Dev-only authoring tool for the Battleworld map data (never imported by src/).
// Run with `npm run trace -- <command>`; Node strips the types, so keep this file erasable TS.
//
// Commands:
//   calibrate [--max-residual <px>]  Detect the reference graticule crossings, build the
//                                    pixel <-> lon/lat correction mesh, check it (leave-one-out
//                                    and round trip), write tools/trace/calibration.json.
//                                    Standard projections are fitted as diagnostics only.
//
// The reference JPEG (documentation/references/battleworld.jpeg) is local-only material: the
// tool reads it but never copies, embeds or writes any of its pixels.

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { geoNaturalEarth1, type GeoProjection } from "d3-geo";
import { geoMollweide, geoRobinson } from "d3-geo-projection";
import { decode } from "jpeg-js";

const TOOL_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(TOOL_DIR, "../..");
export const REFERENCE_PATH = resolve(REPO_ROOT, "documentation/references/battleworld.jpeg");
export const CALIBRATION_PATH = resolve(TOOL_DIR, "calibration.json");
const DEFAULT_MAX_RESIDUAL_PX = 4;

// ---------------------------------------------------------------------------
// Pixel <-> lon/lat (mesh-backed)
// ---------------------------------------------------------------------------
//
// The Battleworld geography is fictional, so the map's own graticule defines lat/lon (see
// CONVENTION). The calibration is a quad mesh whose nodes are the graticule crossings detected in
// the reference. Mesh maths runs in (t, y) space, where t = (x - cx) / halfWidth(y) is the
// position across the oval's row: the oval edge is exactly t = +-1 (lon +-180), so the outermost
// partial cells follow the curved outline instead of a chord.

export type Point = [number, number];

export const CONVENTION =
  "The reference graticule defines the coordinates. Parallels are evenly spaced in latitude and half-offset from the " +
  "equator (none lies on it); the oval's top and bottom visible rows are lat +-90. On every row the oval's left and " +
  "right edges are lon -180 and +180. Meridians are labelled from their spacing along the equator, half-offset from " +
  "the central meridian, so lon = index * lonStepDeg with the edges at +-180. Between crossings the mapping is " +
  "bilinear in (t, y), where t = (x - cx) / halfWidth(y).";

export interface Calibration {
  convention: string;
  latStepDeg: number;
  lonStepDeg: number;
  /** Oval outline: centre column and the half-width of every row from `top` to `bottom`. */
  outline: { cx: number; top: number; bottom: number; halfWidth: number[] };
  mesh: {
    /** Row latitudes, north to south: [90, 85.5, ..., -85.5, -90]. */
    lats: number[];
    /** Column longitudes, west to east: [-180, ..., 180]. */
    lons: number[];
    /** nodes[row][col] = reference pixel [x, y] of (lons[col], lats[row]). */
    nodes: Point[][];
  };
}

/** Linear interpolation over half-widths sampled once per row starting at `top` (clamped). */
function sampledHalfWidth(top: number, halfWidths: number[]): (y: number) => number {
  return (y: number) => {
    const r = Math.max(0, Math.min(halfWidths.length - 1, y - top));
    const i = Math.min(halfWidths.length - 2, Math.floor(r));
    return halfWidths[i] + (halfWidths[i + 1] - halfWidths[i]) * (r - i);
  };
}

/** A mesh in (t, y) space; the form used for all lookups. */
interface MeshModel {
  cx: number;
  halfWidth: (y: number) => number;
  lats: number[];
  lons: number[];
  /** ty[row][col] = [t, y]. */
  ty: Point[][];
}

const models = new WeakMap<Calibration, MeshModel>();

function modelOf(cal: Calibration): MeshModel {
  let model = models.get(cal);
  if (!model) {
    const halfWidth = sampledHalfWidth(cal.outline.top, cal.outline.halfWidth);
    const cx = cal.outline.cx;
    // Edge columns are exactly t = -1 / +1 (stored pixels are rounded).
    const last = cal.mesh.lons.length - 1;
    const ty = cal.mesh.nodes.map((row) =>
      row.map(([x, y], c): Point => [c === 0 ? -1 : c === last ? 1 : (x - cx) / halfWidth(y), y]),
    );
    model = { cx, halfWidth, lats: cal.mesh.lats, lons: cal.mesh.lons, ty };
    models.set(cal, model);
  }
  return model;
}

function bilinear(q: Point[], u: number, v: number): Point {
  const [a, b, c, d] = q; // (0,0) (1,0) (0,1) (1,1)
  return [
    (1 - u) * (1 - v) * a[0] + u * (1 - v) * b[0] + (1 - u) * v * c[0] + u * v * d[0],
    (1 - u) * (1 - v) * a[1] + u * (1 - v) * b[1] + (1 - u) * v * c[1] + u * v * d[1],
  ];
}

const cellOf = (m: MeshModel, r: number, c: number): Point[] => [
  m.ty[r][c],
  m.ty[r][c + 1],
  m.ty[r + 1][c],
  m.ty[r + 1][c + 1],
];

/** Index i with values[i] <= value <= values[i + 1] for an ascending (sign = 1) or descending list. */
function bracket(values: number[], value: number, sign: number): number {
  for (let i = 0; i < values.length - 1; i++) {
    if (sign * values[i] <= sign * value && sign * value <= sign * values[i + 1]) return i;
  }
  return -1;
}

function modelLonLatToPixel(m: MeshModel, [lon, lat]: Point): Point | null {
  const c = bracket(m.lons, lon, 1);
  const r = bracket(m.lats, lat, -1);
  if (c < 0 || r < 0) return null;
  const u = (lon - m.lons[c]) / (m.lons[c + 1] - m.lons[c]);
  const v = (m.lats[r] - lat) / (m.lats[r] - m.lats[r + 1]);
  const [t, y] = bilinear(cellOf(m, r, c), u, v);
  return [m.cx + t * m.halfWidth(y), y];
}

/** Invert the bilinear map of one cell with Newton's method; null if the point is outside it. */
function invertCell(q: Point[], p: Point): Point | null {
  const [a, b, c, d] = q;
  let u = 0.5;
  let v = 0.5;
  for (let i = 0; i < 30; i++) {
    const [ft, fy] = bilinear(q, u, v);
    const et = ft - p[0];
    const ey = fy - p[1];
    const dtu = (1 - v) * (b[0] - a[0]) + v * (d[0] - c[0]);
    const dyu = (1 - v) * (b[1] - a[1]) + v * (d[1] - c[1]);
    const dtv = (1 - u) * (c[0] - a[0]) + u * (d[0] - b[0]);
    const dyv = (1 - u) * (c[1] - a[1]) + u * (d[1] - b[1]);
    const det = dtu * dyv - dtv * dyu;
    if (det === 0) return null;
    const du = (et * dyv - ey * dtv) / det;
    const dv = (ey * dtu - et * dyu) / det;
    u -= du;
    v -= dv;
    if (Math.abs(du) < 1e-12 && Math.abs(dv) < 1e-12) break;
  }
  const eps = 1e-9;
  return u >= -eps && u <= 1 + eps && v >= -eps && v <= 1 + eps ? [u, v] : null;
}

function modelPixelToLonLat(m: MeshModel, [x, y]: Point): Point | null {
  const t = (x - m.cx) / m.halfWidth(y);
  if (!(Math.abs(t) <= 1)) return null;
  const p: Point = [t, y];
  for (let r = 0; r < m.lats.length - 1; r++) {
    for (let c = 0; c < m.lons.length - 1; c++) {
      const q = cellOf(m, r, c);
      const ts = q.map((n) => n[0]);
      const ys = q.map((n) => n[1]);
      if (p[0] < Math.min(...ts) - 1e-9 || p[0] > Math.max(...ts) + 1e-9) continue;
      if (p[1] < Math.min(...ys) - 1e-9 || p[1] > Math.max(...ys) + 1e-9) continue;
      const uv = invertCell(q, p);
      if (!uv) continue;
      return [
        m.lons[c] + uv[0] * (m.lons[c + 1] - m.lons[c]),
        m.lats[r] + uv[1] * (m.lats[r + 1] - m.lats[r]),
      ];
    }
  }
  return null;
}

/** Reference-image pixel of a [lon, lat] (degrees), or null outside [-180, 180] x [-90, 90]. */
export function lonLatToPixel(cal: Calibration, lonLat: Point): Point | null {
  return modelLonLatToPixel(modelOf(cal), lonLat);
}

/** [lon, lat] (degrees) of a reference-image pixel, or null outside the calibrated oval. */
export function pixelToLonLat(cal: Calibration, pixel: Point): Point | null {
  return modelPixelToLonLat(modelOf(cal), pixel);
}

export function readCalibration(path = CALIBRATION_PATH): CalibrationFile {
  return JSON.parse(readFileSync(path, "utf8")) as CalibrationFile;
}

// Standard projections are fitted only as diagnostics (the drawn grid matches none of them).
type ProjectionName = "robinson" | "mollweide" | "naturalEarth1";

const PROJECTIONS: Record<ProjectionName, () => GeoProjection> = {
  robinson: geoRobinson,
  mollweide: geoMollweide,
  naturalEarth1: geoNaturalEarth1,
};

function unitProjection(name: ProjectionName): GeoProjection {
  return PROJECTIONS[name]().scale(1).translate([0, 0]);
}

// ---------------------------------------------------------------------------
// Graticule detection
// ---------------------------------------------------------------------------

interface Gray {
  width: number;
  height: number;
  /** min(R, G, B) per pixel: the light grid lines are bright in every channel. */
  v: Float32Array;
  /** Low-saturation light-grey page background (outside the oval). */
  background: Uint8Array;
  /** Pixels on or within LABEL_MARGIN px of the white domain-number labels. */
  label: Uint8Array;
}

function loadGray(path: string): Gray {
  const img = decode(readFileSync(path), { useTArray: true, maxMemoryUsageInMB: 2048 });
  const n = img.width * img.height;
  const v = new Float32Array(n);
  const background = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const r = img.data[4 * i];
    const g = img.data[4 * i + 1];
    const b = img.data[4 * i + 2];
    const lo = Math.min(r, g, b);
    v[i] = lo;
    background[i] = Math.max(r, g, b) - lo < 14 && r > 215 ? 1 : 0;
  }
  return { width: img.width, height: img.height, v, background, label: labelMask(v, img.width, img.height) };
}

/** Line-response offsets: a 5-6 px wide grid line is brighter than pixels LINE_HALF px away. */
const LINE_HALF = 7;
const at = (img: Gray, x: number, y: number) => img.v[y * img.width + x];
/**
 * The semi-transparent grid lines never reach pure white (99th percentile of min(R,G,B) on a line
 * is ~236); the white domain-number labels do. Label pixels and their dark outline give no line
 * response, so a label next to a line cannot pull a crossing sideways.
 */
const LABEL_WHITE = 240;
const LABEL_MARGIN = 4;

function labelMask(v: Float32Array, width: number, height: number): Uint8Array {
  const rows = new Uint8Array(v.length);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let last = -Infinity;
    for (let x = 0; x < width; x++) {
      if (v[row + x] >= LABEL_WHITE) last = x;
      if (x - last <= LABEL_MARGIN) rows[row + x] = 1;
    }
    last = Infinity;
    for (let x = width - 1; x >= 0; x--) {
      if (v[row + x] >= LABEL_WHITE) last = x;
      if (last - x <= LABEL_MARGIN) rows[row + x] = 1;
    }
  }
  const mask = new Uint8Array(v.length);
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) {
      if (!rows[y * width + x]) continue;
      for (let k = Math.max(0, y - LABEL_MARGIN); k <= Math.min(height - 1, y + LABEL_MARGIN); k++) mask[k * width + x] = 1;
    }
  }
  return mask;
}

const masked = (img: Gray, x: number, y: number) => img.label[y * img.width + x] === 1;
const horizontalLine = (img: Gray, x: number, y: number) =>
  masked(img, x, y) ? 0 : at(img, x, y) - (at(img, x, y - LINE_HALF) + at(img, x, y + LINE_HALF)) / 2;
const verticalLine = (img: Gray, x: number, y: number) =>
  masked(img, x, y) ? 0 : at(img, x, y) - (at(img, x - LINE_HALF, y) + at(img, x + LINE_HALF, y)) / 2;

/** The legend panels sit left of this column; the oval starts right of it. */
const LEFT_SCAN_START = 680;

interface Outline {
  cx: number;
  cy: number;
  top: number;
  bottom: number;
  maxHalfWidth: number;
  /** Half-width per row from `top` to `bottom` (5-row moving average of the right edge). */
  halfWidths: number[];
  halfWidth: (y: number) => number;
}

/** Oval outline from the page background: centre, visible rows and half-width per row. */
function findOutline(img: Gray): Outline {
  const { width, height } = img;
  const bg = (x: number, y: number) => img.background[y * width + x] === 1;
  const solid = (x: number, y: number) => !bg(x, y) && !bg(x - 1, y) && !bg(x + 1, y);
  const right = new Float64Array(height).fill(NaN);
  const mids: number[] = [];
  for (let y = 0; y < height; y++) {
    for (let x = width - 3; x > width / 2; x--) {
      if (solid(x, y)) {
        right[y] = x;
        break;
      }
    }
    for (let x = LEFT_SCAN_START; x < width / 2; x++) {
      if (solid(x, y)) {
        if (bg(x - 3, y) && Number.isFinite(right[y])) mids.push((x + right[y]) / 2);
        break;
      }
    }
  }
  const maxRight = Math.max(...Array.from(right).filter(Number.isFinite));
  const plateau = [];
  for (let y = 0; y < height; y++) if (right[y] >= maxRight - 1) plateau.push(y);
  const cy = median(plateau);
  const cx = median(mids.filter((m) => Math.abs(m - width / 2) < width / 4));
  // Walk away from the centre row until the edge jumps (a title or panel covers the oval).
  const walk = (dir: number) => {
    let y = Math.round(cy);
    while (y + dir > 0 && y + dir < height && Math.abs(right[y + dir] - right[y]) < 20) y += dir;
    return y;
  };
  const top = walk(-1);
  const bottom = walk(1);
  const halfWidths: number[] = [];
  for (let y = top; y <= bottom; y++) {
    const window = [];
    for (let k = Math.max(top, y - 2); k <= Math.min(bottom, y + 2); k++) window.push(right[k] - cx);
    halfWidths.push(window.reduce((a, b) => a + b, 0) / window.length);
  }
  const halfWidth = sampledHalfWidth(top, halfWidths);
  return { cx, cy, top, bottom, maxHalfWidth: maxRight - cx, halfWidths, halfWidth };
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * Regularly spaced line positions in a 1-D profile: estimate the spacing from strong peaks, then
 * walk outward from the strongest peak one spacing at a time, snapping to the local maximum.
 */
function regularLines(profile: Float64Array, lo: number, hi: number): { lines: number[]; spacing: number } {
  const peaks: { at: number; strength: number }[] = [];
  for (let i = Math.max(lo, 30); i < Math.min(hi, profile.length - 30); i++) {
    let isMax = profile[i] > 0;
    for (let k = -30; k <= 30 && isMax; k++) if (profile[i + k] > profile[i]) isMax = false;
    if (isMax) peaks.push({ at: i, strength: profile[i] });
  }
  const strongest = Math.max(...peaks.map((p) => p.strength));
  const spacing = dominantPeriod(profile, lo, hi);
  const anchor = peaks.find((p) => p.strength === strongest)!.at;
  const lines = [anchor];
  for (const dir of [-1, 1]) {
    let pos = anchor;
    for (;;) {
      const guess = Math.round(pos + dir * spacing);
      if (guess - 12 < lo || guess + 12 > hi) break;
      let best = guess;
      for (let k = -12; k <= 12; k++) if (profile[guess + k] > profile[best]) best = guess + k;
      if (profile[best] < strongest * 0.1) break;
      lines.push(best);
      pos = best;
    }
  }
  return { lines: lines.sort((a, b) => a - b), spacing };
}

/** Line spacing = the shortest lag whose autocorrelation is close to the strongest one. */
function dominantPeriod(profile: Float64Array, lo: number, hi: number): number {
  const values = Array.from(profile.subarray(lo, hi));
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const d = values.map((v) => v - mean);
  const ac: number[] = [];
  for (let lag = 0; lag <= 300; lag++) {
    let s = 0;
    for (let i = 0; i + lag < d.length; i++) s += d[i] * d[i + lag];
    ac.push(s / (d.length - lag));
  }
  let peak = -1;
  for (let lag = 30; lag < 300; lag++) {
    const isPeak = ac[lag] > ac[lag - 1] && ac[lag] >= ac[lag + 1];
    if (isPeak && (peak < 0 || ac[lag] > ac[peak])) peak = lag;
  }
  if (peak < 0) throw new Error("no periodic grid lines found in the profile");
  for (let lag = 30; lag < peak; lag++) {
    if (ac[lag] > ac[lag - 1] && ac[lag] >= ac[lag + 1] && ac[lag] > 0.8 * ac[peak]) return refine(ac, lag);
  }
  return refine(ac, peak);
}

/** Sub-sample peak position from a parabola through the three samples around it. */
function refine(ac: number[], lag: number): number {
  const [a, b, c] = [ac[lag - 1], ac[lag], ac[lag + 1]];
  const den = a - 2 * b + c;
  return den === 0 ? lag : lag + (0.5 * (a - c)) / den;
}

const MIN_RESPONSE = 12;
const STEP = 6;
const MAX_MISSES = 12;

/** Follow one (near-horizontal) parallel left and right from the centre column. */
function trackParallel(img: Gray, o: Outline, y0: number): Point[] {
  const pts: Point[] = [];
  for (const dir of [-1, 1]) {
    let misses = 0;
    let curve: ((x: number) => number) | null = null;
    for (let x = Math.round(o.cx); ; x += dir * STEP) {
      // Predict from a quadratic through the points so far: a gradual pull onto another bright
      // feature leaves the +-3 px window instead of dragging the track along.
      const sideCount = pts.filter(([px]) => Math.sign(px - o.cx) === dir).length;
      if (pts.length >= 10 && sideCount % 8 === 0) curve = quadFit(pts, o.cx);
      const last = pts.length ? pts[pts.length - 1][1] : y0;
      const yPred = Math.round(curve && pts.length >= 10 ? curve(x) : last);
      if (Math.abs(x - o.cx) >= o.halfWidth(yPred) - 12) break;
      let best = -Infinity;
      let bestY = yPred;
      for (let yy = yPred - 3; yy <= yPred + 3; yy++) {
        let s = 0;
        for (let k = -10; k <= 10; k++) s += horizontalLine(img, x + k, yy);
        if (s > best) [best, bestY] = [s, yy];
      }
      if (best / 21 > MIN_RESPONSE) {
        pts.push([x, bestY]);
        misses = 0;
      } else if (++misses > MAX_MISSES * 2) break;
    }
    pts.sort((p, q) => p[0] - q[0]);
  }
  return quadraticInliers(pts, o.cx);
}

/** Least-squares quadratic y(x), x centred on cx and in units of 1000 px. */
function quadFit(pts: Point[], cx: number): (x: number) => number {
  const m: number[][] = [
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ];
  for (const [x, y] of pts) {
    const u = (x - cx) / 1000;
    const f = [1, u, u * u];
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) m[i][j] += f[i] * f[j];
      m[i][3] += f[i] * y;
    }
  }
  // Small ridge on slope and curvature: a short track (all points near one x) predicts a flat
  // line instead of a wild extrapolation; it is negligible once the track spans the oval.
  m[1][1] += 2;
  m[2][2] += 2;
  for (let i = 0; i < 3; i++) {
    for (let r = 0; r < 3; r++) {
      if (r === i) continue;
      const k = m[r][i] / m[i][i];
      for (let c = i; c < 4; c++) m[r][c] -= k * m[i][c];
    }
  }
  const [a, b, c] = m.map((row, i) => row[3] / row[i]);
  if (![a, b, c].every(Number.isFinite)) {
    const mean = pts.reduce((acc, [, y]) => acc + y, 0) / pts.length;
    return () => mean;
  }
  return (x: number) => {
    const u = (x - cx) / 1000;
    return a + b * u + c * u * u;
  };
}

/**
 * Drop track points that left the line (e.g. onto The Shield or a coastline highlight): keep
 * points within 3 px of a robust quadratic y(x); drawn parallels bow by only ~20 px end to end.
 */
function quadraticInliers(pts: Point[], cx: number): Point[] {
  let keep = pts;
  for (let pass = 0; pass < 6; pass++) {
    const curve = quadFit(keep, cx);
    const resid = ([x, y]: Point) => Math.abs(y - curve(x));
    const rms = Math.sqrt(keep.reduce((acc, p) => acc + resid(p) ** 2, 0) / keep.length);
    const next = pts.filter((p) => resid(p) <= Math.max(3, 2.5 * rms));
    const stable = next.length === keep.length;
    keep = next;
    if (stable) break;
  }
  return keep;
}

/**
 * Follow one meridian up and down from the equatorial band. The prediction follows the outline
 * (x - cx proportional to the half-width), and a running offset absorbs the drawn line's drift.
 */
function trackMeridian(img: Gray, o: Outline, x0: number, ySeed: number): Point[] {
  const share = (x0 - o.cx) / o.halfWidth(ySeed);
  const pts: Point[] = [];
  for (const dir of [-1, 1]) {
    let offset = 0;
    let misses = 0;
    for (let y = ySeed; y > o.top + 8 && y < o.bottom - 8; y += dir * STEP) {
      const model = o.cx + share * o.halfWidth(y);
      const x = model + offset;
      if (Math.abs(x - o.cx) > o.halfWidth(y) - 12) break;
      const slope = (share * (o.halfWidth(y + 1) - o.halfWidth(y - 1))) / 2;
      let best = -Infinity;
      let bestDx = 0;
      for (let dx = -3; dx <= 3; dx++) {
        let s = 0;
        for (let k = -8; k <= 8; k++) s += verticalLine(img, Math.round(x + dx + slope * k), y + k);
        if (s > best) [best, bestDx] = [s, dx];
      }
      if (best / 17 > MIN_RESPONSE) {
        offset += bestDx;
        pts.push([model + offset, y]);
        misses = 0;
      } else if (++misses > MAX_MISSES) break;
    }
  }
  return pts;
}

/** Least-squares line v = a + b u; returns [a, b, rms]. */
function lineFit(points: Point[]): [number, number, number] {
  const n = points.length;
  let su = 0;
  let sv = 0;
  let suu = 0;
  let suv = 0;
  for (const [u, v] of points) {
    su += u;
    sv += v;
    suu += u * u;
    suv += u * v;
  }
  const b = (n * suv - su * sv) / (n * suu - su * su);
  const a = (sv - b * su) / n;
  const rms = Math.sqrt(points.reduce((acc, [u, v]) => acc + (v - a - b * u) ** 2, 0) / n);
  return [a, b, rms];
}

/** Grid-line index relative to the centre, snapped to whole or half steps (cell-centred grids). */
function gridIndices(positions: number[], centre: number, spacing: number): number[] {
  const raw = positions.map((p) => (p - centre) / spacing);
  const phase = median(raw.map((r) => Math.abs(r - Math.floor(r) - 0.5))) < 0.25 ? 0.5 : 0;
  return raw.map((r) => Math.round(r - phase) + phase);
}

interface PixelIntersection {
  x: number;
  y: number;
  /** Parallel index, positive northwards; lat = row * latStepDeg. */
  row: number;
  /** Meridian index, positive eastwards; lon = col * lonStepDeg. */
  col: number;
}

interface Graticule {
  outline: Outline;
  parallelSpacingPx: number;
  meridianSpacingPx: number;
  parallels: number;
  meridians: number;
  /** Grid index of each parallel (positive northwards, half-integers on a cell-centred grid). */
  rows: number[];
  /** Grid index of each meridian (positive eastwards). */
  cols: number[];
  parallelTracks: Point[][];
  intersections: PixelIntersection[];
}

function detectGraticule(img: Gray): Graticule {
  const o = findOutline(img);
  const rowProfile = new Float64Array(img.height);
  for (let y = o.top + LINE_HALF; y < o.bottom - LINE_HALF; y++) {
    let s = 0;
    for (let x = Math.round(o.cx - 350); x < o.cx + 350; x++) s += horizontalLine(img, x, y);
    rowProfile[y] = s / 700;
  }
  const par = regularLines(rowProfile, o.top + 10, o.bottom - 10);
  // Meridian seeds come from the band between the two parallels closest to the centre row.
  const below = par.lines.find((y) => y > o.cy + par.spacing / 4)!;
  const bandTop = below - par.spacing + 15;
  const bandBottom = below - 15;
  const colProfile = new Float64Array(img.width);
  for (let x = LEFT_SCAN_START + LINE_HALF; x < img.width - LINE_HALF; x++) {
    let s = 0;
    for (let y = Math.round(bandTop); y < bandBottom; y++) s += verticalLine(img, x, y);
    colProfile[x] = s / (bandBottom - bandTop);
  }
  const ySeed = Math.round((bandTop + bandBottom) / 2);
  const hw = o.halfWidth(ySeed);
  const mer = regularLines(colProfile, Math.round(o.cx - hw + 15), Math.round(o.cx + hw - 15));

  const parallelTracks = par.lines.map((y) => trackParallel(img, o, y));
  const meridianTracks = mer.lines.map((x) => trackMeridian(img, o, x, ySeed));
  const rows = gridIndices(par.lines, o.cy, par.spacing).map((r) => -r);
  const cols = gridIndices(mer.lines, o.cx, mer.spacing);

  const intersections: PixelIntersection[] = [];
  parallelTracks.forEach((pTrack, i) => {
    meridianTracks.forEach((mTrack, j) => {
      const yi = par.lines[i];
      const near = mTrack.filter(([, y]) => Math.abs(y - yi) < 45 && Math.abs(y - yi) > 8);
      const above = near.filter(([, y]) => y < yi).length;
      if (above < 3 || near.length - above < 3) return;
      const [a, b, rmsM] = lineFit(near.map(([x, y]) => [y, x]));
      const xi = a + b * yi;
      const side = pTrack.filter(([x]) => Math.abs(x - xi) < 50 && Math.abs(x - xi) > 8);
      const left = side.filter(([x]) => x < xi).length;
      if (left < 3 || side.length - left < 3) return;
      const [c, d, rmsP] = lineFit(side);
      if (rmsM > 2 || rmsP > 2) return;
      // Solve x = a + b y, y = c + d x.
      const y = (c + d * a) / (1 - d * b);
      const x = a + b * y;
      intersections.push({ x, y, row: rows[i], col: cols[j] });
    });
  });
  return {
    outline: o,
    parallelSpacingPx: par.spacing,
    meridianSpacingPx: mer.spacing,
    parallels: par.lines.length,
    meridians: mer.lines.length,
    rows,
    cols,
    parallelTracks,
    intersections,
  };
}

// ---------------------------------------------------------------------------
// Correction mesh
// ---------------------------------------------------------------------------

type NodeKind = "crossing" | "snapped" | "edge" | "pole" | "filled";
const KIND_LETTER: Record<NodeKind, string> = { crossing: "C", snapped: "S", edge: "E", pole: "P", filled: "F" };

interface GridNode {
  t: number;
  y: number;
  kind: NodeKind;
}

/** Mesh rows / columns in grid-index units, plus the outline the (t, y) space is built on. */
interface MeshFrame {
  cx: number;
  top: number;
  bottom: number;
  halfWidth: (y: number) => number;
  /** North to south: [pole, ...parallel indices, -pole]. */
  rowIdx: number[];
  /** West to east: [-edge, ...meridian indices, edge]. */
  colIdx: number[];
}

type Grid = (GridNode | null)[][];

const toPixel = (f: MeshFrame, n: GridNode): Point => [f.cx + n.t * f.halfWidth(n.y), n.y];

function lerpNode(a: GridNode, b: GridNode, s: number): { t: number; y: number } {
  return { t: a.t + (b.t - a.t) * s, y: a.y + (b.y - a.y) * s };
}

/** Solve the square system m x = v (Gauss-Jordan with partial pivoting). */
function solveLinear(m: number[][], v: number[]): number[] {
  const n = v.length;
  const a = m.map((row, i) => [...row, v[i]]);
  for (let i = 0; i < n; i++) {
    let p = i;
    for (let r = i + 1; r < n; r++) if (Math.abs(a[r][i]) > Math.abs(a[p][i])) p = r;
    [a[i], a[p]] = [a[p], a[i]];
    for (let r = 0; r < n; r++) {
      if (r === i) continue;
      const k = a[r][i] / a[i][i];
      for (let c = i; c <= n; c++) a[r][c] -= k * a[i][c];
    }
  }
  return a.map((row, i) => row[n] / row[i]);
}

/** Polynomial terms lon^i lat^j (normalised to [-1, 1]) of the smooth base surface. */
const BASE_LON_DEGREE = 3;
const BASE_LAT_DEGREE = 4;

function baseTerms(u: number, v: number): number[] {
  const terms: number[] = [];
  for (let i = 0; i <= BASE_LON_DEGREE; i++) for (let j = 0; j <= BASE_LAT_DEGREE; j++) terms.push(u ** i * v ** j);
  return terms;
}

/**
 * Smooth base surface (grid index) -> (t, y): a least-squares polynomial through the fixed nodes.
 * It carries the large-scale shape of the drawn grid (convergence of the meridians, bowing of
 * the parallels) into regions where crossings are sparse; the mesh interpolates the residuals.
 */
function fitBase(f: MeshFrame, fixed: Grid): (r: number, c: number) => Point {
  const pole = f.rowIdx[0];
  const edge = f.colIdx[f.colIdx.length - 1];
  const n = (BASE_LON_DEGREE + 1) * (BASE_LAT_DEGREE + 1);
  const m = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  const vt = new Array<number>(n).fill(0);
  const vy = new Array<number>(n).fill(0);
  fixed.forEach((row, r) =>
    row.forEach((node, c) => {
      if (!node) return;
      const b = baseTerms(f.colIdx[c] / edge, f.rowIdx[r] / pole);
      for (let i = 0; i < n; i++) {
        vt[i] += b[i] * node.t;
        vy[i] += b[i] * node.y;
        for (let j = 0; j < n; j++) m[i][j] += b[i] * b[j];
      }
    }),
  );
  for (let i = 0; i < n; i++) m[i][i] += 1e-6;
  const ct = solveLinear(m, vt);
  const cy = solveLinear(m, vy);
  return (r: number, c: number) => {
    const b = baseTerms(f.colIdx[c] / edge, f.rowIdx[r] / pole);
    return [b.reduce((a, x, i) => a + x * ct[i], 0), b.reduce((a, x, i) => a + x * cy[i], 0)];
  };
}

/**
 * Complete the mesh from its fixed nodes (crossings and edges). Each missing node is the smooth
 * base surface plus an interpolated residual: along its parallel between the nearest fixed nodes
 * (always possible: the edges are fixed) and, when its meridian has fixed nodes above and below,
 * along the meridian too, blended by inverse squared gap. Pole rows sit on the oval's top/bottom
 * row, with the t residual extrapolated from the two nearest parallels.
 */
function fillGrid(f: MeshFrame, fixed: Grid): GridNode[][] {
  const R = f.rowIdx.length;
  const C = f.colIdx.length;
  const base = fitBase(f, fixed);
  const res: (GridNode | null)[][] = fixed.map((row, r) =>
    row.map((n, c) => {
      if (!n) return null;
      const [bt, by] = base(r, c);
      return { t: n.t - bt, y: n.y - by, kind: n.kind };
    }),
  );
  const out: GridNode[][] = fixed.map((row) => row.map((n) => n ?? { t: 0, y: 0, kind: "filled" }));
  const resOut: { t: number; y: number }[][] = res.map((row) => row.map((n) => n ?? { t: 0, y: 0 }));
  for (let r = 1; r < R - 1; r++) {
    for (let c = 1; c < C - 1; c++) {
      if (fixed[r][c]) continue;
      let cl = c - 1;
      while (!res[r][cl]) cl--;
      let cr = c + 1;
      while (!res[r][cr]) cr++;
      const s = (f.colIdx[c] - f.colIdx[cl]) / (f.colIdx[cr] - f.colIdx[cl]);
      let est = lerpNode(res[r][cl]!, res[r][cr]!, s);
      let ra = r - 1;
      while (ra >= 1 && !res[ra][c]) ra--;
      let rb = r + 1;
      while (rb <= R - 2 && !res[rb][c]) rb++;
      if (ra >= 1 && rb <= R - 2) {
        const colEst = lerpNode(res[ra][c]!, res[rb][c]!, (r - ra) / (rb - ra));
        const wRow = 1 / (cr - cl) ** 2;
        const wCol = 1 / (rb - ra) ** 2;
        est = {
          t: (est.t * wRow + colEst.t * wCol) / (wRow + wCol),
          y: (est.y * wRow + colEst.y * wCol) / (wRow + wCol),
        };
      }
      resOut[r][c] = est;
      const [bt, by] = base(r, c);
      out[r][c] = { t: bt + est.t, y: by + est.y, kind: "filled" };
    }
  }
  for (const [p, a, b] of [
    [0, 1, 2],
    [R - 1, R - 2, R - 3],
  ]) {
    const s = (f.rowIdx[p] - f.rowIdx[a]) / (f.rowIdx[a] - f.rowIdx[b]);
    for (let c = 0; c < C; c++) {
      const dt = resOut[a][c].t + (resOut[a][c].t - resOut[b][c].t) * s;
      const t = c === 0 ? -1 : c === C - 1 ? 1 : base(p, c)[0] + dt;
      out[p][c] = { t: Math.max(-1, Math.min(1, t)), y: p === 0 ? f.top : f.bottom, kind: "pole" };
    }
  }
  return out;
}

/** Throws unless every row increases in t and every column increases in y (no folded cells). */
function assertMonotonic(grid: GridNode[][]): void {
  for (let r = 0; r < grid.length; r++) {
    for (let c = 0; c < grid[r].length; c++) {
      if (c > 0 && !(grid[r][c].t > grid[r][c - 1].t)) throw new Error(`mesh folds along row ${r} at column ${c}`);
      if (r > 0 && !(grid[r][c].y > grid[r - 1][c].y)) throw new Error(`mesh folds along column ${c} at row ${r}`);
    }
  }
}

/** y of a traced parallel at column x, from a line through its nearby track points. */
function parallelYAt(track: Point[], x: number): number | null {
  const near = track.filter(([px]) => Math.abs(px - x) < 50);
  const left = near.filter(([px]) => px < x).length;
  if (left < 3 || near.length - left < 3) return null;
  const [a, b, rms] = lineFit(near);
  return rms > 2 ? null : a + b * x;
}

/**
 * Crossings the line tracker missed (faint lines over light sea, labels): predict each from the
 * current mesh and search +-SNAP_RANGE px for a meridian segment just above AND just below the
 * parallel, sheared along the mesh's local meridian direction. Accept only a clear single peak.
 */
const SNAP_RANGE = 20;

/**
 * Offset (px) of the meridian crossing nearest to (xp, yp): the clear single peak of the
 * vertical-line response on segments 10-40 px above AND below the parallel, sheared by `slope`
 * (dx/dy of the meridian). Null when there is no clear peak or the segments leave the oval.
 */
function measureMeridian(
  img: Gray,
  f: MeshFrame,
  xp: number,
  yp: number,
  slope: number,
  range = SNAP_RANGE,
): number | null {
  const scores: number[] = [];
  for (let dx = -range; dx <= range; dx++) {
    let above = 0;
    let below = 0;
    for (let k = 10; k <= 40; k++) {
      const xu = Math.round(xp + dx - slope * k);
      const xd = Math.round(xp + dx + slope * k);
      const yu = Math.round(yp) - k;
      const yd = Math.round(yp) + k;
      if (yu < f.top + LINE_HALF || yd > f.bottom - LINE_HALF) return null;
      if (Math.abs(xu - f.cx) > f.halfWidth(yu) - 15 || Math.abs(xd - f.cx) > f.halfWidth(yd) - 15) return null;
      above += verticalLine(img, xu, yu);
      below += verticalLine(img, xd, yd);
    }
    scores.push(Math.min(above, below) / 31);
  }
  const best = scores.indexOf(Math.max(...scores));
  const dx = best - range;
  if (scores[best] < MIN_RESPONSE || Math.abs(dx) >= range) return null;
  const rival = Math.max(...scores.filter((_, i) => Math.abs(i - best) >= 10));
  return rival > 0.6 * scores[best] ? null : dx;
}

/** Local meridian direction (dx/dy) at mesh node (r, c), from its neighbours above and below. */
function meshSlope(f: MeshFrame, filled: GridNode[][], r: number, c: number): number {
  const [xa, ya] = toPixel(f, filled[r - 1][c]);
  const [xb, yb] = toPixel(f, filled[r + 1][c]);
  return (xb - xa) / (yb - ya);
}

/** Node on parallel r (1-based mesh row) at the meridian measured dx px from (xp, yp). */
function measuredNode(f: MeshFrame, track: Point[], xp: number, yp: number, dx: number, slope: number): GridNode {
  const x0 = xp + dx;
  const y = parallelYAt(track, x0) ?? yp;
  const x = x0 + slope * (y - yp);
  return { t: (x - f.cx) / f.halfWidth(y), y, kind: "snapped" };
}

/**
 * Crossings the line tracker missed (faint lines over light sea, labels): predict each from the
 * current mesh and accept a clear local measurement (measureMeridian) near the prediction.
 */
function snapCrossings(img: Gray, f: MeshFrame, fixed: Grid, tracks: Point[][]): number {
  let total = 0;
  for (let pass = 0; pass < 8; pass++) {
    const filled = fillGrid(f, fixed);
    let added = 0;
    for (let r = 1; r < f.rowIdx.length - 1; r++) {
      for (let c = 1; c < f.colIdx.length - 1; c++) {
        if (fixed[r][c]) continue;
        // Predictions: the filled mesh, and straight continuations of the meridian through two
        // measured crossings above or below (meridians are nearly straight over two cells).
        const predictions: Point[] = [toPixel(f, filled[r][c])];
        for (const d of [-1, 1]) {
          const n1 = fixed[r + d]?.[c];
          const n2 = fixed[r + 2 * d]?.[c];
          if (r + 2 * d < 1 || r + 2 * d > f.rowIdx.length - 2 || !n1 || !n2) continue;
          const [x1, y1] = toPixel(f, n1);
          const [x2, y2] = toPixel(f, n2);
          const yp = toPixel(f, filled[r][c])[1];
          predictions.push([x1 + ((x1 - x2) / (y1 - y2)) * (yp - y1), yp]);
        }
        const spacing = Math.min(
          Math.abs(toPixel(f, filled[r][c + 1])[0] - predictions[0][0]),
          Math.abs(predictions[0][0] - toPixel(f, filled[r][c - 1])[0]),
        );
        // Search up to 45 % of the local meridian spacing: far enough to absorb a poor prediction
        // in sparse regions, never far enough to reach the neighbouring meridian.
        const range = Math.max(SNAP_RANGE, Math.min(2 * SNAP_RANGE, Math.floor(0.45 * spacing)));
        const slope = meshSlope(f, filled, r, c);
        for (const [xp, yp] of predictions) {
          const dx = measureMeridian(img, f, xp, yp, slope, range);
          if (dx === null) continue;
          fixed[r][c] = measuredNode(f, tracks[r - 1], xp, yp, dx, slope);
          added++;
          break;
        }
      }
    }
    total += added;
    if (added === 0) break;
  }
  return total;
}

/**
 * Re-measure every tracked crossing locally: a meridian track can drift onto a neighbouring
 * bright feature, so a crossing whose clear local measurement is more than 3 px away is moved
 * to the measured position. Returns the number of corrected crossings.
 */
function verifyCrossings(img: Gray, f: MeshFrame, fixed: Grid, tracks: Point[][]): number {
  const filled = fillGrid(f, fixed);
  let corrected = 0;
  for (let r = 1; r < f.rowIdx.length - 1; r++) {
    for (let c = 1; c < f.colIdx.length - 1; c++) {
      const node = fixed[r][c];
      if (!node || node.kind !== "crossing") continue;
      const [xp, yp] = toPixel(f, node);
      const slope = meshSlope(f, filled, r, c);
      const dx = measureMeridian(img, f, xp, yp, slope);
      if (dx === null || Math.abs(dx) <= 3) continue;
      fixed[r][c] = measuredNode(f, tracks[r - 1], xp, yp, dx, slope);
      corrected++;
    }
  }
  return corrected;
}

/** A parallel's track must come this close to the outline for its own edge node to be trusted. */
const EDGE_REACH_PX = 250;

/**
 * Edge node (t = +-1) of a parallel: extend its robust quadratic to the outline. Null when the
 * track stops too far from the outline for the extrapolation to be trusted.
 */
function edgeNode(f: MeshFrame, track: Point[], dir: number): GridNode | null {
  const side = track.filter(([x]) => Math.sign(x - f.cx) === dir);
  if (!side.length) return null;
  const outer = side.reduce((p, q) => (Math.abs(q[0] - f.cx) > Math.abs(p[0] - f.cx) ? q : p));
  if (f.halfWidth(outer[1]) - Math.abs(outer[0] - f.cx) > EDGE_REACH_PX) return null;
  const curve = quadFit(track, f.cx);
  let y = curve(f.cx);
  for (let i = 0; i < 8; i++) y = curve(f.cx + dir * f.halfWidth(y));
  return { t: dir, y, kind: "edge" };
}

/** Untrusted edge nodes: interpolate y along the edge column between trusted ones (or copy the
 * offset of the nearest trusted edge from its parallel's centre when only one side exists). */
function completeEdges(edges: (GridNode | null)[], centreY: number[], dir: number): GridNode[] {
  const known = edges.map((e, i) => (e ? i : -1)).filter((i) => i >= 0);
  if (!known.length) throw new Error("no parallel track reaches the oval edge");
  return edges.map((e, i) => {
    if (e) return e;
    const below = known.filter((k) => k < i).pop();
    const above = known.find((k) => k > i);
    let offset: number;
    if (below !== undefined && above !== undefined) {
      const s = (i - below) / (above - below);
      const ob = edges[below]!.y - centreY[below];
      const oa = edges[above]!.y - centreY[above];
      offset = ob + (oa - ob) * s;
    } else {
      const k = (below ?? above)!;
      offset = edges[k]!.y - centreY[k];
    }
    return { t: dir, y: centreY[i] + offset, kind: "edge" };
  });
}

interface LeaveOneOut {
  crossings: number;
  rmsPx: number;
  maxPx: number;
}

/** Predict every image-derived node from the mesh rebuilt without it. */
function leaveOneOut(f: MeshFrame, fixed: Grid): LeaveOneOut {
  const errors: number[] = [];
  fixed.forEach((row, r) =>
    row.forEach((node, c) => {
      if (!node || (node.kind !== "crossing" && node.kind !== "snapped")) return;
      const without = fixed.map((rw) => rw.slice());
      without[r][c] = null;
      const predicted = toPixel(f, fillGrid(f, without)[r][c]);
      const actual = toPixel(f, node);
      errors.push(Math.hypot(predicted[0] - actual[0], predicted[1] - actual[1]));
    }),
  );
  return {
    crossings: errors.length,
    rmsPx: Math.sqrt(errors.reduce((a, e) => a + e * e, 0) / errors.length),
    maxPx: Math.max(...errors),
  };
}

interface RoundTrip {
  samples: number;
  rmsPx: number;
  maxPx: number;
  /** In-oval samples that pixelToLonLat could not map (must be 0). */
  unmapped: number;
}

/** Deterministic PRNG (mulberry32) so the round-trip check is reproducible. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** pixel -> lon/lat -> pixel on random points inside the oval (|t| < 1, visible rows). */
export function roundTrip(cal: Calibration, samples = 1000, seed = 1): RoundTrip {
  const halfWidth = sampledHalfWidth(cal.outline.top, cal.outline.halfWidth);
  const maxHalf = Math.max(...cal.outline.halfWidth);
  const next = random(seed);
  const errors: number[] = [];
  let unmapped = 0;
  while (errors.length + unmapped < samples) {
    const y = cal.outline.top + next() * (cal.outline.bottom - cal.outline.top);
    const x = cal.outline.cx + (2 * next() - 1) * maxHalf;
    if (Math.abs(x - cal.outline.cx) >= halfWidth(y)) continue;
    const lonLat = pixelToLonLat(cal, [x, y]);
    const back = lonLat && lonLatToPixel(cal, lonLat);
    if (!back) {
      unmapped++;
      continue;
    }
    errors.push(Math.hypot(back[0] - x, back[1] - y));
  }
  return {
    samples,
    rmsPx: errors.length ? Math.sqrt(errors.reduce((a, e) => a + e * e, 0) / errors.length) : 0,
    maxPx: errors.length ? Math.max(...errors) : 0,
    unmapped,
  };
}

// ---------------------------------------------------------------------------
// Diagnostic projection fits
// ---------------------------------------------------------------------------

interface Fit {
  projection: ProjectionName;
  scale: Point;
  translate: Point;
  latStepDeg: number;
  rmsPx: number;
  maxPx: number;
  isotropicRmsPx: number;
}

function linearFit(us: number[], ps: number[]): [number, number] {
  const n = us.length;
  const mu = us.reduce((a, b) => a + b, 0) / n;
  const mp = ps.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (us[i] - mu) * (ps[i] - mp);
    den += (us[i] - mu) ** 2;
  }
  const s = num / den;
  return [s, mp - s * mu];
}

interface LabelledPoint {
  x: number;
  y: number;
  lon: number;
  lat: number;
}

/** Least-squares scale + translate (independent x/y scale) of one projection to the crossings. */
function fitProjection(name: ProjectionName, points: LabelledPoint[], latScale: number): Fit {
  const proj = unitProjection(name);
  const uv = points.map((p) => proj([p.lon, p.lat * latScale])!);
  const [sx, tx] = linearFit(
    uv.map((q) => q[0]),
    points.map((p) => p.x),
  );
  const [sy, ty] = linearFit(
    uv.map((q) => q[1]),
    points.map((p) => p.y),
  );
  const residuals = points.map((p, i) => Math.hypot(sx * uv[i][0] + tx - p.x, sy * uv[i][1] + ty - p.y));
  const n = points.length;
  const mu = [uv.reduce((a, q) => a + q[0], 0) / n, uv.reduce((a, q) => a + q[1], 0) / n];
  const mp = [points.reduce((a, p) => a + p.x, 0) / n, points.reduce((a, p) => a + p.y, 0) / n];
  let num = 0;
  let den = 0;
  points.forEach((p, i) => {
    num += (uv[i][0] - mu[0]) * (p.x - mp[0]) + (uv[i][1] - mu[1]) * (p.y - mp[1]);
    den += (uv[i][0] - mu[0]) ** 2 + (uv[i][1] - mu[1]) ** 2;
  });
  const s = num / den;
  let iso = 0;
  points.forEach((p, i) => {
    iso += (s * (uv[i][0] - mu[0]) + mp[0] - p.x) ** 2 + (s * (uv[i][1] - mu[1]) + mp[1] - p.y) ** 2;
  });
  return {
    projection: name,
    scale: [sx, sy],
    translate: [tx, ty],
    latStepDeg: 0,
    rmsPx: Math.sqrt(residuals.reduce((a, r) => a + r * r, 0) / n),
    maxPx: Math.max(...residuals),
    isotropicRmsPx: Math.sqrt(iso / n),
  };
}

// ---------------------------------------------------------------------------
// Calibrate
// ---------------------------------------------------------------------------

export interface Intersection {
  x: number;
  y: number;
  lon: number;
  lat: number;
  source: "tracked" | "snapped";
}

export interface CalibrationFile extends Calibration {
  withinTolerance: boolean;
  tolerance: { leaveOneOutRmsPx: number; roundTripMaxPx: number };
  /** Each crossing predicted from the mesh built without it. */
  leaveOneOut: LeaveOneOut;
  roundTrip: RoundTrip;
  reference: { file: string; width: number; height: number };
  grid: {
    parallels: number;
    meridians: number;
    parallelSpacingPx: number;
    meridianSpacingPx: number;
    ovalCentrePx: Point;
    ovalHalfWidthPx: number;
    visibleRowsPx: Point;
    crossingsTracked: number;
    /** Tracked crossings moved to a clear local measurement more than 3 px away. */
    crossingsCorrected: number;
    crossingsSnapped: number;
    nodesFilled: number;
  };
  /** Standard projections fitted to the crossings, for reference only (not used for mapping). */
  projectionFits: {
    projection: ProjectionName;
    scale: Point;
    translate: Point;
    latStepDeg: number;
    rmsPx: number;
    maxPx: number;
    isotropicRmsPx: number;
    conventionStepRmsPx: number;
  }[];
  crossings: Intersection[];
  /** One letter per mesh node and row: C crossing, S snapped, E edge, P pole, F filled. */
  nodeKinds: string[];
}

const round = (v: number, digits = 2) => Number(v.toFixed(digits));
const ROUND_TRIP_MAX_PX = 0.5;

export function calibrate(maxResidualPx = DEFAULT_MAX_RESIDUAL_PX): CalibrationFile {
  const img = loadGray(REFERENCE_PATH);
  const grid = detectGraticule(img);
  const o = grid.outline;

  // Labelling convention (see CONVENTION): half-offset parallels, oval top/bottom = +-90, and the
  // oval edge = +-180 on every row, with meridians labelled from their equatorial spacing.
  const consecutive = (v: number[], step: number) => v.every((x, i) => i === 0 || Math.abs(x - v[i - 1] - step) < 1e-9);
  if (!consecutive(grid.rows, -1) || !consecutive(grid.cols, 1)) {
    throw new Error("graticule detection skipped a line: the parallel/meridian indices are not consecutive");
  }
  const poleIdx = Math.max(...grid.rows.map(Math.abs)) + 0.5;
  const edgeIdx = o.maxHalfWidth / grid.meridianSpacingPx;
  const latStepDeg = 90 / poleIdx;
  const lonStepDeg = 180 / edgeIdx;

  const halfWidths = o.halfWidths.map((h) => round(h, 1));
  const frame: MeshFrame = {
    cx: o.cx,
    top: o.top,
    bottom: o.bottom,
    halfWidth: sampledHalfWidth(o.top, halfWidths),
    rowIdx: [poleIdx, ...grid.rows, -poleIdx],
    colIdx: [-edgeIdx, ...grid.cols, edgeIdx],
  };
  const C = frame.colIdx.length;
  const fixed: Grid = frame.rowIdx.map(() => frame.colIdx.map(() => null));
  const centreY = grid.parallelTracks.map((track) => quadFit(track, frame.cx)(frame.cx));
  for (const [col, dir] of [
    [0, -1],
    [C - 1, 1],
  ]) {
    const edges = completeEdges(
      grid.parallelTracks.map((track) => edgeNode(frame, track, dir)),
      centreY,
      dir,
    );
    edges.forEach((e, i) => (fixed[i + 1][col] = e));
  }
  for (const p of grid.intersections) {
    const r = frame.rowIdx.indexOf(p.row);
    const c = frame.colIdx.indexOf(p.col);
    fixed[r][c] = { t: (p.x - frame.cx) / frame.halfWidth(p.y), y: p.y, kind: "crossing" };
  }
  const corrected = verifyCrossings(img, frame, fixed, grid.parallelTracks);
  const snapped = snapCrossings(img, frame, fixed, grid.parallelTracks);
  const nodes = fillGrid(frame, fixed);
  assertMonotonic(nodes);
  const loo = leaveOneOut(frame, fixed);

  const lats = frame.rowIdx.map((r) => round(r * latStepDeg, 6));
  const lons = frame.colIdx.map((c, i) => (i === 0 ? -180 : i === C - 1 ? 180 : round(c * lonStepDeg, 6)));
  const calibration: Calibration = {
    convention: CONVENTION,
    latStepDeg: round(latStepDeg, 6),
    lonStepDeg: round(lonStepDeg, 6),
    outline: { cx: o.cx, top: o.top, bottom: o.bottom, halfWidth: halfWidths },
    mesh: {
      lats,
      lons,
      nodes: nodes.map((row) =>
        row.map((n) => {
          const [x, y] = toPixel(frame, n);
          return [round(x), round(y)];
        }),
      ),
    },
  };
  const trip = roundTrip(calibration);

  const crossings: Intersection[] = [];
  fixed.forEach((row, r) =>
    row.forEach((n, c) => {
      if (!n || (n.kind !== "crossing" && n.kind !== "snapped")) return;
      const [x, y] = toPixel(frame, n);
      const source = n.kind === "crossing" ? "tracked" : "snapped";
      crossings.push({ x: round(x, 1), y: round(y, 1), lon: lons[c], lat: lats[r], source });
    }),
  );

  // Diagnostics: how far the best standard projection is from the drawn grid.
  const projectionFits = (Object.keys(PROJECTIONS) as ProjectionName[]).map((name) => {
    let best: Fit | null = null;
    for (let step = 4; step <= 12.0001; step += 0.05) {
      const fit = { ...fitProjection(name, crossings, step / latStepDeg), latStepDeg: step };
      if (!best || fit.rmsPx < best.rmsPx) best = fit;
    }
    const b = best!;
    return {
      projection: name,
      scale: [round(b.scale[0], 4), round(b.scale[1], 4)] as Point,
      translate: [round(b.translate[0]), round(b.translate[1])] as Point,
      latStepDeg: round(b.latStepDeg),
      rmsPx: round(b.rmsPx),
      maxPx: round(b.maxPx),
      isotropicRmsPx: round(b.isotropicRmsPx),
      conventionStepRmsPx: round(fitProjection(name, crossings, 1).rmsPx),
    };
  });

  const filledCount = nodes.flat().filter((n) => n.kind === "filled").length;
  return {
    convention: calibration.convention,
    latStepDeg: calibration.latStepDeg,
    lonStepDeg: calibration.lonStepDeg,
    withinTolerance: loo.rmsPx <= maxResidualPx && trip.maxPx <= ROUND_TRIP_MAX_PX && trip.unmapped === 0,
    tolerance: { leaveOneOutRmsPx: maxResidualPx, roundTripMaxPx: ROUND_TRIP_MAX_PX },
    leaveOneOut: { crossings: loo.crossings, rmsPx: round(loo.rmsPx), maxPx: round(loo.maxPx) },
    roundTrip: {
      samples: trip.samples,
      rmsPx: Number(trip.rmsPx.toPrecision(3)),
      maxPx: Number(trip.maxPx.toPrecision(3)),
      unmapped: trip.unmapped,
    },
    reference: {
      file: relative(REPO_ROOT, REFERENCE_PATH).replaceAll("\\", "/"),
      width: img.width,
      height: img.height,
    },
    grid: {
      parallels: grid.parallels,
      meridians: grid.meridians,
      parallelSpacingPx: round(grid.parallelSpacingPx),
      meridianSpacingPx: round(grid.meridianSpacingPx),
      ovalCentrePx: [round(o.cx, 1), round(o.cy, 1)],
      ovalHalfWidthPx: round(o.maxHalfWidth, 1),
      visibleRowsPx: [o.top, o.bottom],
      crossingsTracked: grid.intersections.length,
      crossingsCorrected: corrected,
      crossingsSnapped: snapped,
      nodesFilled: filledCount,
    },
    projectionFits,
    crossings,
    nodeKinds: nodes.map((row) => row.map((n) => KIND_LETTER[n.kind]).join("")),
    outline: calibration.outline,
    mesh: calibration.mesh,
  };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

/** JSON with arrays of numbers and flat objects kept on one line. */
function formatJson(value: unknown): string {
  const text = JSON.stringify(value, null, 2)
    .replace(/\[\s+([-\d.,\s]*?)\s+\]/g, (_, body: string) => `[${body.split(/,\s*/).join(", ")}]`)
    .replace(/\{\s+([^{}[\]]*?)\s+\}/g, (_, body: string) => `{ ${body.split(/,\s*\n\s*/).join(", ")} }`);
  return `${text}\n`;
}

function printReport(cal: CalibrationFile): void {
  const g = cal.grid;
  const loo = cal.leaveOneOut;
  const trip = cal.roundTrip;
  console.log(`reference ${cal.reference.file} (${cal.reference.width}x${cal.reference.height})`);
  console.log(
    `oval centre (${g.ovalCentrePx.join(", ")}) px, half-width ${g.ovalHalfWidthPx} px, visible rows ${g.visibleRowsPx.join("-")}`,
  );
  console.log(
    `graticule: ${g.parallels} parallels every ${g.parallelSpacingPx} px (${cal.latStepDeg}° apart), ` +
      `${g.meridians} meridians every ${g.meridianSpacingPx} px at the equator (${cal.lonStepDeg.toFixed(3)}° apart)`,
  );
  console.log(
    `crossings: ${cal.crossings.length} (${g.crossingsTracked} tracked, ${g.crossingsCorrected} of them re-measured, ` +
      `+ ${g.crossingsSnapped} snapped); ` +
      `mesh ${cal.mesh.lats.length}x${cal.mesh.lons.length} nodes, ${g.nodesFilled} interpolated`,
  );
  console.log("");
  console.log("diagnostic projection fits (not used for mapping):");
  console.log("projection      lat step  rms px  max px  iso rms  9°-step rms");
  for (const c of cal.projectionFits) {
    const cells = [
      c.projection.padEnd(15),
      `${c.latStepDeg.toFixed(2).padStart(7)}°`,
      c.rmsPx.toFixed(2).padStart(7),
      c.maxPx.toFixed(1).padStart(7),
      c.isotropicRmsPx.toFixed(2).padStart(8),
      c.conventionStepRmsPx.toFixed(2).padStart(12),
    ];
    console.log(cells.join(" "));
  }
  console.log("");
  console.log(
    `mesh leave-one-out: ${loo.rmsPx} px RMS, ${loo.maxPx} px max over ${loo.crossings} crossings ` +
      `(tolerance ${cal.tolerance.leaveOneOutRmsPx} px RMS)`,
  );
  console.log(
    `mesh round trip pixel->lon/lat->pixel: ${trip.maxPx} px max over ${trip.samples} in-oval points, ` +
      `${trip.unmapped} unmapped (tolerance ${cal.tolerance.roundTripMaxPx} px)`,
  );
}

function main(argv: string[]): number {
  const [command, ...rest] = argv;
  if (command !== "calibrate") {
    console.error("usage: npm run trace -- calibrate [--max-residual <px>]");
    return 2;
  }
  const flag = rest.indexOf("--max-residual");
  const maxResidual = flag >= 0 ? Number(rest[flag + 1]) : DEFAULT_MAX_RESIDUAL_PX;
  if (!Number.isFinite(maxResidual) || maxResidual <= 0) {
    console.error("--max-residual needs a positive number of pixels");
    return 2;
  }
  const cal = calibrate(maxResidual);
  writeFileSync(CALIBRATION_PATH, formatJson(cal));
  printReport(cal);
  console.log(`wrote ${relative(REPO_ROOT, CALIBRATION_PATH)}`);
  if (!cal.withinTolerance) {
    console.error("\nthe mesh calibration is outside tolerance; calibration.json is marked withinTolerance: false");
    return 1;
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
