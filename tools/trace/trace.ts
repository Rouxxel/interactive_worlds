// Dev-only authoring tool for each world's map data (never imported by src/).
// Run with `npm run trace -- [--world <slug>] <command>`; Node strips the types, so keep this file
// erasable TS. `--world` (default battleworld) picks the reference image and the per-world inputs:
//   documentation/references/<slug>.(jpeg|jpg|png)    reference image (first one that exists)
//   tools/trace/worlds/<slug>/calibration.json        output of calibrate, input of extract
//   tools/trace/worlds/<slug>/seeds.json              input of extract
//
// Commands:
//   calibrate [--max-residual <px>]  Detect the reference graticule crossings, build the
//                                    pixel <-> lon/lat correction mesh, check it (leave-one-out
//                                    and round trip), write the world's calibration.json.
//                                    Standard projections are fitted as diagnostics only.
//   extract <id|--all> [--out <path>] Grow seeded colour masks (seeds.json) over the reference,
//                                    trace and inverse-map their outlines, and print a draft
//                                    RFC 7946 FeatureCollection (stdout, or --out outside public/).
//   extract --submap <domain-id> [--out <path>]
//                                    Crop a sub-map inset, grow its configured district seeds,
//                                    and print a planar 0-1000 FeatureCollection (y down).
//   overlay [--base <git-ref>] [--changed-only] --out <dir> [--margin <px>]
//                                    Write temporary before/after reference-crop PNGs for
//                                    geometry review (implemented in overlay.ts).
//
// The reference image is local-only material: the tool never copies, embeds or writes its pixels
// into committed or shipped output. Overlay PNGs are temporary review crops written outside the repo.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, extname, relative, resolve } from "node:path";
import { inflateSync } from "node:zlib";
import { fileURLToPath, pathToFileURL } from "node:url";
import { contours } from "d3-contour";
import { geoNaturalEarth1, type GeoProjection } from "d3-geo";
import { geoMollweide, geoRobinson } from "d3-geo-projection";
import type { LineString, MultiLineString, MultiPolygon, Polygon } from "geojson";
import { decode } from "jpeg-js";

const TOOL_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(TOOL_DIR, "../..");
const DEFAULT_MAX_RESIDUAL_PX = 4;

// ---------------------------------------------------------------------------
// Worlds: --world argument and per-world paths
// ---------------------------------------------------------------------------

export const DEFAULT_WORLD = "battleworld";
/** Reference image extensions, in lookup order. */
export const REFERENCE_EXTENSIONS = ["jpeg", "jpg", "png"] as const;
/** World slugs as used in public/data/<slug>/ and the registry: lowercase words joined by hyphens. */
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export interface WorldPaths {
  slug: string;
  /** tools/trace/worlds/<slug>/ */
  dir: string;
  calibration: string;
  seeds: string;
  /** tools/trace/worlds/<slug>/submaps/ */
  submaps: string;
  /** documentation/references/<slug>.<ext> for every supported extension, in lookup order. */
  referenceCandidates: string[];
}

export function worldPaths(slug: string, repoRoot = REPO_ROOT): WorldPaths {
  const dir = resolve(repoRoot, "tools/trace/worlds", slug);
  return {
    slug,
    dir,
    calibration: resolve(dir, "calibration.json"),
    seeds: resolve(dir, "seeds.json"),
    submaps: resolve(dir, "submaps"),
    referenceCandidates: REFERENCE_EXTENSIONS.map((ext) => resolve(repoRoot, "documentation/references", `${slug}.${ext}`)),
  };
}

/** The first existing reference image of a world, or null when there is none. */
export function findReference(paths: WorldPaths, exists: (path: string) => boolean = existsSync): string | null {
  return paths.referenceCandidates.find((p) => exists(p)) ?? null;
}

export type WorldArgs = { world: string; rest: string[] } | { error: string };

/** Takes `--world <slug>` (before or after the command) out of argv; the world defaults to battleworld. */
export function parseWorldArgs(argv: string[]): WorldArgs {
  const rest: string[] = [];
  let world: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    let value: string;
    if (arg === "--world") value = argv[++i] ?? "";
    else if (arg.startsWith("--world=")) value = arg.slice("--world=".length);
    else {
      rest.push(arg);
      continue;
    }
    if (world !== null) return { error: "--world given more than once" };
    if (!SLUG_PATTERN.test(value)) {
      return { error: value ? `--world: invalid slug "${value}" (lowercase letters, digits and hyphens)` : "--world needs a slug" };
    }
    world = value;
  }
  return { world: world ?? DEFAULT_WORLD, rest };
}

const DEFAULT_PATHS = worldPaths(DEFAULT_WORLD);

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

export function readCalibration(path = DEFAULT_PATHS.calibration): CalibrationFile {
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
  const img = loadRgba(path);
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

export function calibrate(referencePath: string, maxResidualPx = DEFAULT_MAX_RESIDUAL_PX): CalibrationFile {
  const img = loadGray(referencePath);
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
      file: relative(REPO_ROOT, referencePath).replaceAll("\\", "/"),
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
// Extraction: seeded colour masks -> draft GeoJSON
// ---------------------------------------------------------------------------
//
// The core works on any in-memory RGBA image and any pixel -> lon/lat function, so tests can use
// small synthetic images and a linear mapping. The CLI feeds it the reference and the mesh.
//
// 1. Walls are traced first, column by column along their coloured stroke (full resolution).
// 2. The image is box-downsampled by `scale` and every pixel is classified: outside the map,
//    water (saturated cyan-blue), grid (light grey grid lines and white labels), barrier (dark
//    borders and the wall band) or land. Colours are blurred over land pixels only, in CIE Lab, so
//    grid pixels take the colour of the land around them.
// 3. Seeded region growing: all seeds grow at once, cheapest pixel first, and a land or grid
//    pixel joins a region while its colour is within the region's tolerance (CIE76 delta E to the
//    running mean). Barriers and water stop the growth.
// 4. Fill: what is left (borders, shaded land, out-of-tolerance texture) goes to the
//    geodesically nearest region, crossing at most `fillNeutralSteps` grid/barrier pixels in a row.
// 5. Clean-up: an opening per region, only the components holding a seed survive, and holes
//    enclosed by a single region are filled.
// 6. Outlines: d3-contour on each region mask, inverse-mapped, simplified to `simplifyDeg`, wound
//    RFC 7946 style (exterior counter-clockwise). Several parts make a MultiPolygon.

export type FeatureKind = "region" | "wall" | "unclaimed";
const FEATURE_KINDS: readonly FeatureKind[] = ["region", "wall", "unclaimed"];

export interface SeedEntry {
  /** Domain id (`Feature.id`), or `unclaimed-<n>` for unlabelled land. */
  id: string;
  kind: FeatureKind;
  legendNumber?: number;
  /** Region: CIE76 delta E from the region's mean colour. Wall: delta E from the stroke colour. */
  tolerance: number;
  /** Reference pixels [x, y]. Edge-split domains get one per side; a wall gets one per stroke. */
  seeds: Point[];
}

/**
 * Label art drawn over water (a pointer arrow, its outline and drop shadow) that the colour test
 * would read as land: pixels inside `polygon` (reference pixels) count as water.
 */
export interface LabelMask {
  note?: string;
  polygon: Point[];
}

export interface SeedsFile {
  note?: string;
  /** Downsampling factor used for the region masks. */
  scale: number;
  features: SeedEntry[];
  /** Optional label-art masks (see LabelMask). */
  masks?: LabelMask[];
}

export interface RgbaImage {
  width: number;
  height: number;
  /** RGBA bytes, row-major. */
  data: ArrayLike<number>;
}

export type PixelToLonLat = (pixel: Point) => Point | null;

export interface ExtractOptions {
  /** Integer box-downsampling factor before segmentation (default 1). */
  scale?: number;
  /** Full-resolution pixel test for "inside the map" (default: the whole image). */
  inside?: (x: number, y: number) => boolean;
  /** Masked box-blur radius in downsampled pixels (default 3). */
  blurRadius?: number;
  /** Opening/closing radius separating thin grid lines from water (default 2). */
  waterCloseRadius?: number;
  /** Most grid or barrier pixels in a row the fill may cross (default 6). */
  fillNeutralSteps?: number;
  /** Most unclaimed land pixels in a row the fill may claim (default 20). */
  fillLandSteps?: number;
  /**
   * Growth continues past the tolerance up to tolerance x relax (default 2.5), still cheapest
   * first, so texture and shading go to the most similar neighbouring region; only pixels within
   * the tolerance update the region's mean colour.
   */
  relax?: number;
  /** Opening radius in downsampled pixels: removes arrows and thin leaks (default 2). */
  openRadius?: number;
  /** Largest enclosed hole that is filled, in downsampled pixels (default 4000). */
  holeMaxPx?: number;
  /** Douglas-Peucker tolerance in degrees (default 0.1). */
  simplifyDeg?: number;
  /** Longitudes within this many degrees of +-180 snap to +-180 (default 0.5). */
  edgeSnapDeg?: number;
  /** Smallest contour ring kept, in the mapped coordinate system's square units (default 0.02). */
  minRingArea?: number;
  /** Half-width of the wall band, in full-resolution pixels, kept out of land growth (default 14). */
  wallHalfWidthPx?: number;
  /** Label-art polygons in full-resolution pixels; pixels inside them count as water (default none). */
  masks?: Point[][];
  /**
   * After cleaning, unlabelled non-water pixels (the dark border lines between regions, the wall
   * band, coast outlines) go to the nearest region up to this many full-resolution pixels away
   * (default 16), so neighbours meet along one border instead of leaving a false water gap.
   */
  absorbPx?: number;
  /**
   * Water enclosed by land and smaller than this many full-resolution pixels goes to the nearest
   * region (default 4000): on the reference such pockets are the beam's light-blue wash over land
   * or a cyan grid line drawn over land, not lakes.
   */
  lakeMaxPx?: number;
  /** Smallest offshore islet kept, in full-resolution pixels (default 16; smaller ones are listed as dropped). */
  isletMinPx?: number;
  /** An islet joins a region within this many full-resolution pixels (default 120). */
  isletReachPx?: number;
  /** Largest CIE76 delta E between an islet and the region it joins (default 30). */
  isletMaxDeltaE?: number;
  /**
   * The drawn grid lines as full-resolution pixel polylines. When given, the water opening only
   * drops thin water within `gridBandPx` of a grid line, so narrow real channels (between islets
   * and their island) stay water. Default: none (every thin water line is opened away).
   */
  gridLines?: Point[][];
  /** Half-width of the grid-line band, in full-resolution pixels (default 12). */
  gridBandPx?: number;
  /**
   * Mapped coordinates are planar units rather than lon/lat: do not clamp them to the degree
   * ranges or snap x to +-180 (default false). Used by the sub-map extractor.
   */
  planar?: boolean;
  /** Assign unseeded offshore islets to a nearby matching region (default true). */
  assignIslets?: boolean;
  /**
   * Let border absorption continue through unlabelled land (default true). Sub-maps set this false:
   * scenery that belongs to no district must not be claimed, while dark outlines and label pixels
   * still join the district they border.
   */
  absorbLand?: boolean;
  /**
   * Replace masked pixels with the nearest unmasked land/water pixel (default false, preserving
   * whole-world behaviour). Sub-maps use this because their arrows can cross district artwork:
   * interior art samples the district around it, while exterior art samples the water.
   */
  inpaintMasks?: boolean;
}

export interface ExtractedFeature {
  type: "Feature";
  id: string;
  properties: { kind: FeatureKind };
  geometry: Polygon | MultiPolygon | LineString | MultiLineString;
}

export interface FeatureStats {
  id: string;
  kind: FeatureKind;
  /** Region: mask pixels (downsampled). Wall: polyline vertices. */
  size: number;
  parts: number;
  warnings: string[];
}

/** An offshore islet: a land component the seeds did not reach, surrounded by water. */
export interface IsletInfo {
  /** Centre, full-resolution pixels. */
  pixel: Point;
  /** Size in full-resolution pixels. */
  sizePx: number;
  /** Bounding box [x0, y0, x1, y1], full-resolution pixels. */
  box: [number, number, number, number];
  /** Region id it joined, or null when dropped. */
  id: string | null;
  /** Why it joined that region (colour match, nearest) or was dropped. */
  reason: string;
}

export interface ExtractResult {
  collection: { type: "FeatureCollection"; features: ExtractedFeature[] };
  stats: FeatureStats[];
  /** Every islet considered, joined or dropped. */
  islets: IsletInfo[];
  /** Final label image (downsampled; -1 = no feature), indexed like `areas`. For diagnostics. */
  labels: Int32Array;
  /** Pixel class per downsampled pixel (0 outside, 1 water, 2 barrier, 3 grid, 4 land). For diagnostics. */
  classes: Uint8Array;
  width: number;
  height: number;
}

/** Validates seeds.json content; throws with the offending entry named. */
export function parseSeeds(value: unknown): SeedsFile {
  const fail = (msg: string): never => {
    throw new Error(`seeds.json: ${msg}`);
  };
  if (typeof value !== "object" || value === null) fail("not an object");
  const file = value as Partial<SeedsFile>;
  if (!Number.isInteger(file.scale) || (file.scale ?? 0) < 1) fail("scale must be a positive integer");
  if (!Array.isArray(file.features)) fail("features must be an array");
  const ids = new Set<string>();
  const okPoint = (p: unknown) =>
    Array.isArray(p) && p.length === 2 && p.every((c) => typeof c === "number" && Number.isFinite(c));
  for (const f of file.features ?? []) {
    const name = typeof f?.id === "string" ? f.id : JSON.stringify(f);
    if (typeof f?.id !== "string" || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(f.id)) fail(`bad id ${name}`);
    if (ids.has(f.id)) fail(`duplicate id ${f.id}`);
    ids.add(f.id);
    if (!FEATURE_KINDS.includes(f.kind)) fail(`${name}: kind must be one of ${FEATURE_KINDS.join(", ")}`);
    if (f.kind === "unclaimed" && !/^unclaimed-\d+$/.test(f.id)) fail(`${name}: unclaimed ids are unclaimed-<n>`);
    if (!(typeof f.tolerance === "number" && f.tolerance > 0)) fail(`${name}: tolerance must be > 0`);
    if (!Array.isArray(f.seeds) || f.seeds.length === 0 || !f.seeds.every(okPoint)) {
      fail(`${name}: seeds must be a non-empty array of [x, y] pixels`);
    }
  }
  if (file.masks !== undefined) {
    if (!Array.isArray(file.masks)) fail("masks must be an array");
    (file.masks ?? []).forEach((m, i) => {
      if (!Array.isArray(m?.polygon) || m.polygon.length < 3 || !m.polygon.every(okPoint)) {
        fail(`masks[${i}]: polygon must be an array of at least 3 [x, y] pixels`);
      }
    });
  }
  return file as SeedsFile;
}

export function readSeeds(path = DEFAULT_PATHS.seeds): SeedsFile {
  return parseSeeds(JSON.parse(readFileSync(path, "utf8")));
}

// --- colour ------------------------------------------------------------------

const SRGB_LINEAR = Float64Array.from({ length: 256 }, (_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});

const labF = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);

/** sRGB bytes (fractional values are rounded) -> CIE Lab (D65). */
export function rgbToLab(r: number, g: number, b: number): [number, number, number] {
  const lin = (c: number) => SRGB_LINEAR[Math.max(0, Math.min(255, Math.round(c)))];
  const R = lin(r);
  const G = lin(g);
  const B = lin(b);
  const fx = labF((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047);
  const fy = labF(0.2126 * R + 0.7152 * G + 0.0722 * B);
  const fz = labF((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

const labDistance = (a: ArrayLike<number>, b: ArrayLike<number>) =>
  Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

function hueOf(r: number, g: number, b: number): number {
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (d === 0) return 0;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}

const CLASS_OUTSIDE = 0;
const CLASS_WATER = 1;
/** Dark borders and the wall band: no region grows across them; the fill crosses a few pixels. */
const CLASS_BARRIER = 2;
/** Light grey grid lines and white labels: they take the colour of the land around them. */
const CLASS_GRID = 3;
const CLASS_LAND = 4;

/** Water is saturated cyan-blue; grid is light and grey (lines, labels); barrier is very dark. */
function classifyColour(r: number, g: number, b: number): number {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const sat = max === 0 ? 0 : (max - min) / max;
  const hue = hueOf(r, g, b);
  if (hue >= 175 && hue <= 206 && b > r + 30 && ((sat > 0.25 && max > 110) || max > 170)) return CLASS_WATER;
  if (min > 165 && sat < 0.22) return CLASS_GRID;
  if (max < 40) return CLASS_BARRIER;
  return CLASS_LAND;
}

// --- raster helpers ----------------------------------------------------------

const NEIGHBOURS_4 = (w: number) => [-1, 1, -w, w];

/** True when stepping from p by `off` (one of NEIGHBOURS_4) stays on the grid. */
const onGrid = (p: number, off: number, w: number, n: number) => {
  const q = p + off;
  if (q < 0 || q >= n) return false;
  const x = p % w;
  return !((off === -1 && x === 0) || (off === 1 && x === w - 1));
};

/** Square dilation of a 0/1 mask (separable sliding window). */
function dilate(mask: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const pass = (src: Uint8Array, len: number, lines: number, stride: number, step: number) => {
    const out = new Uint8Array(src.length);
    for (let l = 0; l < lines; l++) {
      const base = l * stride;
      let count = 0;
      for (let i = 0; i < Math.min(r, len); i++) count += src[base + i * step];
      for (let i = 0; i < len; i++) {
        if (i + r < len) count += src[base + (i + r) * step];
        if (i - r - 1 >= 0) count -= src[base + (i - r - 1) * step];
        out[base + i * step] = count > 0 ? 1 : 0;
      }
    }
    return out;
  };
  return pass(pass(mask, w, h, w, 1), h, w, 1, w);
}

function erode(mask: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const inv = mask.map((v) => 1 - v);
  return dilate(inv, w, h, r).map((v) => 1 - v);
}

/** Grid lines are 5-6 px wide: compare a pixel with the pixels this far away on either side. */
const GRID_LINE_HALF_PX = 7;
/** How much brighter (min channel) than both sides a grid-line pixel is. */
const GRID_RIDGE_MIN = 10;
/** Smallest land share of the blur window that lets a grid pixel take the land colour. */
const GRID_MIN_LAND = 0.35;

interface Segmentation {
  w: number;
  h: number;
  scale: number;
  /** CLASS_* per downsampled pixel. */
  cls: Uint8Array;
  /** Blurred Lab, 3 floats per pixel (meaningful where hasColour). */
  lab: Float32Array;
  /** 1 where region growing may use the pixel: land, and grid pixels with land in blur reach. */
  hasColour: Uint8Array;
  /** 1 on water-coloured grid-line pixels not shown to lie over land: the border absorption skips them. */
  wetGrid: Uint8Array;
}

function segment(
  img: RgbaImage,
  o: Required<ExtractOptions>,
  wallBand: Uint8Array | null,
): Segmentation {
  const { scale, inside } = o;
  const w = Math.floor(img.width / scale);
  const h = Math.floor(img.height / scale);
  const n = w * h;
  const cls = new Uint8Array(n).fill(CLASS_OUTSIDE);
  const raw = new Float32Array(3 * n);
  const lo = new Float32Array(n);
  const half = scale / 2;
  const s2 = scale * scale;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (!inside(x * scale + half, y * scale + half)) continue;
      let r = 0;
      let g = 0;
      let b = 0;
      for (let j = 0; j < scale; j++) {
        for (let i = 0; i < scale; i++) {
          const k = 4 * ((y * scale + j) * img.width + x * scale + i);
          r += img.data[k];
          g += img.data[k + 1];
          b += img.data[k + 2];
        }
      }
      r /= s2;
      g /= s2;
      b /= s2;
      cls[p] = wallBand?.[p] ? CLASS_BARRIER : classifyColour(r, g, b);
      lo[p] = Math.min(r, g, b);
      const lab = rgbToLab(r, g, b);
      raw[3 * p] = lab[0];
      raw[3 * p + 1] = lab[1];
      raw[3 * p + 2] = lab[2];
    }
  }

  // Rasterize the configured label/arrow masks once, in the downsampled pixel grid. With
  // inpainting enabled, each masked pixel copies the nearest unmasked land/water pixel before any
  // further classification: arrow art inside a district becomes district-coloured, while exterior
  // arrow art becomes water-coloured.
  const masked = new Uint8Array(n);
  for (const polygon of o.masks) {
    const xs = polygon.map((pt) => pt[0]);
    const ys = polygon.map((pt) => pt[1]);
    const mx0 = Math.max(0, Math.floor(Math.min(...xs) / scale));
    const mx1 = Math.min(w - 1, Math.ceil(Math.max(...xs) / scale));
    const my0 = Math.max(0, Math.floor(Math.min(...ys) / scale));
    const my1 = Math.min(h - 1, Math.ceil(Math.max(...ys) / scale));
    for (let y = my0; y <= my1; y++) {
      for (let x = mx0; x <= mx1; x++) {
        const p = y * w + x;
        if (cls[p] !== CLASS_OUTSIDE && pointInPolygon([x * scale + half, y * scale + half], polygon)) masked[p] = 1;
      }
    }
  }
  if (o.inpaintMasks) {
    const sourceCls = cls.slice();
    const sourceLo = lo.slice();
    const sourceRaw = raw.slice();
    const reach = Math.max(4, Math.ceil(12 / scale));
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = y * w + x;
        if (!masked[p]) continue;
        let best = -1;
        let bestD = Infinity;
        for (let dy = -reach; dy <= reach; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          for (let dx = -reach; dx <= reach; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= w) continue;
            const q = yy * w + xx;
            if (masked[q] || (sourceCls[q] !== CLASS_LAND && sourceCls[q] !== CLASS_WATER)) continue;
            const d2 = dx * dx + dy * dy;
            if (d2 < bestD) {
              bestD = d2;
              best = q;
            }
          }
        }
        if (best < 0) continue;
        cls[p] = sourceCls[best];
        lo[p] = sourceLo[best];
        for (let c = 0; c < 3; c++) raw[3 * p + c] = sourceRaw[3 * best + c];
      }
    }
  }

  // The semi-transparent grid lines only lighten the land: find them as thin bright ridges in
  // min(R, G, B) across the line. Texture highlights caught too are harmless (grid pixels take the
  // blurred colour of the land around them).
  const d = Math.max(1, Math.round(GRID_LINE_HALF_PX / scale));
  const ridge = (p: number, step: number) => lo[p] - Math.max(lo[p - step], lo[p + step]) > GRID_RIDGE_MIN;
  for (let y = d; y < h - d; y++) {
    for (let x = d; x < w - d; x++) {
      const p = y * w + x;
      if (cls[p] === CLASS_LAND && (ridge(p, d) || ridge(p, d * w))) cls[p] = CLASS_GRID;
    }
  }
  // The grid is drawn in a light cyan that passes the water test where it crosses land: an opening
  // of the water mask drops such thin lines back to grid. Grid lines crossing water are not water
  // either; the closing that follows turns them into water.
  const rawWater = cls.map((c) => (c === CLASS_WATER ? 1 : 0));
  const water = dilate(erode(rawWater, w, h, o.waterCloseRadius), w, h, o.waterCloseRadius);
  const band = o.gridLines.length > 0 ? rasterBand(o.gridLines, w, h, scale, o.gridBandPx) : null;
  // With the grid lines known, the opening is decided per place instead:
  // - thin water away from the grid lines is a narrow channel (between an islet and its island)
  //   when it opens onto open water; light streaks in the land texture are enclosed by land;
  // - water-coloured pixels on a grid line are judged by what lies beyond the line: water on both
  //   sides along some direction (open sea, or a channel the line crosses) keeps them water, land
  //   on both sides (a cyan grid line drawn over land) makes them grid.
  const thin = new Uint8Array(n);
  const wetGrid = new Uint8Array(n);
  for (let p = 0; p < n; p++) if (rawWater[p] && !water[p]) thin[p] = band && !band[p] ? 1 : 2;
  if (band) {
    const reach = 2 * Math.max(1, Math.round(o.gridBandPx / scale)) + 2;
    // What lies beyond the band from p along (dx, dy): 1 water, 0 land, -1 nothing in reach.
    const beyond = (x: number, y: number, dx: number, dy: number) => {
      for (let d = 1; d <= reach; d++) {
        const xx = x + d * dx;
        const yy = y + d * dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) return -1;
        const q = yy * w + xx;
        if (band[q]) continue;
        if (cls[q] === CLASS_OUTSIDE) return -1;
        return water[q] || thin[q] === 1 ? 1 : 0;
      }
      return -1;
    };
    const keep: number[] = [];
    const drop: number[] = [];
    for (let p = 0; p < n; p++) {
      if (!band[p] || !rawWater[p]) continue;
      const x = p % w;
      const y = (p - x) / w;
      let wet = false;
      let dry = false;
      let seesWater = false;
      for (const [dx, dy] of [[1, 0], [0, 1], [1, 1], [1, -1]]) {
        const ahead = beyond(x, y, dx, dy);
        const behind = beyond(x, y, -dx, -dy);
        if (ahead === 1 && behind === 1) wet = true;
        if (ahead === 0 && behind === 0) dry = true;
        if (ahead === 1 || behind === 1) seesWater = true;
      }
      if (wet) keep.push(p);
      else if (dry && !seesWater) drop.push(p);
    }
    for (const p of keep) if (!water[p]) thin[p] = 1;
    for (const p of drop) {
      water[p] = 0;
      thin[p] = 3; // a grid line over land
    }
    for (let p = 0; p < n; p++) if (thin[p] === 2) wetGrid[p] = 1;
    const channel = thin.map((t) => (t === 1 ? 1 : 0));
    const { comp } = components(channel, w);
    const open = new Set<number>();
    const nb = NEIGHBOURS_4(w);
    for (let p = 0; p < n; p++) {
      if (!channel[p]) continue;
      for (const off of nb) if (onGrid(p, off, w, n) && water[p + off] && !channel[p + off]) open.add(comp[p]);
    }
    for (let p = 0; p < n; p++) if (channel[p] && open.has(comp[p])) water[p] = 1;
  }
  for (let p = 0; p < n; p++) if (rawWater[p] && !water[p]) cls[p] = CLASS_GRID;
  const closed = erode(dilate(water, w, h, o.waterCloseRadius), w, h, o.waterCloseRadius);
  for (let p = 0; p < n; p++) if (closed[p] && cls[p] === CLASS_GRID) cls[p] = CLASS_WATER;
  // Label art over water (pointer arrows with their outline and shadow) is grey and white, so the
  // colour test calls it land or grid and the nearest region grows along it: the masks make it water.
  // With inpainting the pixels have already been replaced instead, so there is no mask-shaped hole.
  if (!o.inpaintMasks) for (let p = 0; p < n; p++) if (masked[p]) cls[p] = CLASS_WATER;

  // Box blur over land pixels only (summed-area tables), so water and grid never tint the land.
  // Grid pixels get the blurred colour of the land around them; with no land in reach they are
  // left out of region growing (hasColour 0).
  const W1 = w + 1;
  const sums = [0, 1, 2, 3].map(() => new Float64Array(W1 * (h + 1)));
  const rowSum = new Float64Array(4);
  for (let y = 0; y < h; y++) {
    rowSum.fill(0);
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (cls[p] === CLASS_LAND) {
        rowSum[0] += raw[3 * p];
        rowSum[1] += raw[3 * p + 1];
        rowSum[2] += raw[3 * p + 2];
        rowSum[3] += 1;
      }
      const q = (y + 1) * W1 + x + 1;
      for (let c = 0; c < 4; c++) sums[c][q] = sums[c][q - W1] + rowSum[c];
    }
  }
  const lab = new Float32Array(3 * n);
  const hasColour = new Uint8Array(n);
  const r = o.blurRadius;
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (cls[p] !== CLASS_LAND && cls[p] !== CLASS_GRID) continue;
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(w, x + r + 1);
      const box = (c: number) =>
        sums[c][y1 * W1 + x1] - sums[c][y0 * W1 + x1] - sums[c][y1 * W1 + x0] + sums[c][y0 * W1 + x0];
      const count = box(3);
      // A grid pixel needs mostly land around it: white arrows and grid lines over water do not.
      if (count === 0 || (cls[p] === CLASS_GRID && count < GRID_MIN_LAND * (x1 - x0) * (y1 - y0))) continue;
      hasColour[p] = 1;
      for (let c = 0; c < 3; c++) lab[3 * p + c] = box(c) / count;
    }
  }
  return { w, h, scale, cls, lab, hasColour, wetGrid };
}

/** Even-odd point-in-polygon test (the polygon need not be closed). */
function pointInPolygon([x, y]: Point, polygon: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Nearest land pixel to a downsampled point within `reach`, or -1. */
function nearestLand(seg: Segmentation, x: number, y: number, reach: number): number {
  let best = -1;
  let bestD = Infinity;
  for (let j = -reach; j <= reach; j++) {
    for (let i = -reach; i <= reach; i++) {
      const xx = x + i;
      const yy = y + j;
      if (xx < 0 || yy < 0 || xx >= seg.w || yy >= seg.h) continue;
      const p = yy * seg.w + xx;
      const d = i * i + j * j;
      if (seg.cls[p] === CLASS_LAND && d < bestD) {
        bestD = d;
        best = p;
      }
    }
  }
  return best;
}

/** Weight of the seed neighbourhood's colour in a region's running mean, in pixels. */
const SEED_PRIOR = 20;

/** Seeded region growing; returns the label image (-1 = unlabelled) and the seed pixels per region. */
function growRegions(
  seg: Segmentation,
  regions: SeedEntry[],
  relax: number,
): { labels: Int32Array; seedPixels: number[][] } {
  const { w, h, cls, lab, hasColour } = seg;
  const n = w * h;
  const seedReach = Math.max(3, Math.round(24 / seg.scale));
  const seedPixels: number[][] = regions.map((region) =>
    region.seeds.map(([sx, sy]) => {
      const p = nearestLand(seg, Math.floor(sx / seg.scale), Math.floor(sy / seg.scale), seedReach);
      if (p < 0) throw new Error(`${region.id}: seed (${sx}, ${sy}) is not on land`);
      return p;
    }),
  );
  // Every seed grows as its own unit with its own mean colour (a domain may have differently
  // coloured patches); units map back to their region at the end.
  const unitRegion = seedPixels.flatMap((pixels, k) => pixels.map(() => k));
  const unitSeed = seedPixels.flat();
  const U = unitSeed.length;
  const STRIDE = 1024;
  if (U >= STRIDE) throw new Error(`at most ${STRIDE - 1} seeds`);
  const tol = unitRegion.map((k) => regions[k].tolerance);
  const reach = tol.map((t) => t * relax);
  const sums = new Float64Array(4 * U);
  const units = new Int32Array(n).fill(-1);
  const NB = 4 * Math.ceil(Math.max(...reach, 1)) + 2;
  const buckets: number[][] = Array.from({ length: NB }, () => []);
  let cur = 0;
  const distTo = (p: number, u: number) => {
    const c = sums[4 * u + 3];
    return Math.hypot(
      lab[3 * p] - sums[4 * u] / c,
      lab[3 * p + 1] - sums[4 * u + 1] / c,
      lab[3 * p + 2] - sums[4 * u + 2] / c,
    );
  };
  const offsets = NEIGHBOURS_4(w);
  const pushNeighbours = (p: number, u: number) => {
    for (const off of offsets) {
      if (!onGrid(p, off, w, n)) continue;
      const q = p + off;
      if (!hasColour[q] || units[q] !== -1) continue;
      const d = distTo(q, u);
      if (d > reach[u]) continue;
      const b = Math.min(NB - 1, Math.floor(d * 4));
      buckets[b].push(q * STRIDE + u);
      if (b < cur) cur = b;
    }
  };
  unitSeed.forEach((p0, u) => {
    // Seed colour: mean of the land pixels around the seed.
    const x0 = p0 % w;
    const y0 = (p0 - x0) / w;
    const acc = [0, 0, 0, 0];
    for (let j = -3; j <= 3; j++) {
      for (let i = -3; i <= 3; i++) {
        const xx = x0 + i;
        const yy = y0 + j;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const q = yy * w + xx;
        if (cls[q] !== CLASS_LAND) continue;
        for (let c = 0; c < 3; c++) acc[c] += lab[3 * q + c];
        acc[3] += 1;
      }
    }
    for (let c = 0; c < 3; c++) sums[4 * u + c] = (acc[c] / acc[3]) * SEED_PRIOR;
    sums[4 * u + 3] = SEED_PRIOR;
    if (units[p0] === -1) units[p0] = u;
  });
  unitSeed.forEach((p, u) => {
    if (units[p] === u) pushNeighbours(p, u);
  });
  for (;;) {
    while (cur < NB && buckets[cur].length === 0) cur++;
    if (cur >= NB) break;
    const e = buckets[cur].pop() as number;
    const u = e % STRIDE;
    const p = (e - u) / STRIDE;
    if (units[p] !== -1) continue;
    units[p] = u;
    // Only pixels within the tolerance refine the mean, so relaxed growth cannot drag it away.
    if (cur / 4 <= tol[u]) {
      for (let c = 0; c < 3; c++) sums[4 * u + c] += lab[3 * p + c];
      sums[4 * u + 3] += 1;
    }
    pushNeighbours(p, u);
  }
  const labels = units.map((u) => (u === -1 ? -1 : unitRegion[u]));
  return { labels, seedPixels };
}

/** Breadth-first fill of unlabelled non-water pixels from the labelled ones. */
function fillRegions(seg: Segmentation, labels: Int32Array, o: Required<ExtractOptions>): void {
  const { w, cls } = seg;
  const n = labels.length;
  const queue = new Int32Array(n);
  const landRun = new Uint16Array(n);
  const neutralRun = new Uint16Array(n);
  let head = 0;
  let tail = 0;
  for (let p = 0; p < n; p++) if (labels[p] !== -1) queue[tail++] = p;
  const offsets = NEIGHBOURS_4(w);
  while (head < tail) {
    const p = queue[head++];
    for (const off of offsets) {
      if (!onGrid(p, off, w, n)) continue;
      const q = p + off;
      if (labels[q] !== -1) continue;
      if (cls[q] === CLASS_LAND) {
        if (landRun[p] + 1 > o.fillLandSteps) continue;
        landRun[q] = landRun[p] + 1;
        neutralRun[q] = 0;
      } else if (cls[q] === CLASS_GRID || cls[q] === CLASS_BARRIER) {
        if (neutralRun[p] + 1 > o.fillNeutralSteps) continue;
        neutralRun[q] = neutralRun[p] + 1;
        landRun[q] = landRun[p];
      } else {
        continue;
      }
      labels[q] = labels[p];
      queue[tail++] = q;
    }
  }
}

/** Square opening of every region at once (pixels beyond the image border count as interior). */
function openRegions(labels: Int32Array, w: number, h: number, r: number): Int32Array {
  const n = labels.length;
  const same = (x: number, y: number, k: number) => x < 0 || y < 0 || x >= w || y >= h || labels[y * w + x] === k;
  const eroded = new Int32Array(n).fill(-1);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const k = labels[y * w + x];
      if (k === -1) continue;
      let keep = true;
      for (let j = -r; j <= r && keep; j++) for (let i = -r; i <= r; i++) if (!same(x + i, y + j, k)) keep = false;
      if (keep) eroded[y * w + x] = k;
    }
  }
  const out = new Int32Array(n).fill(-1);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const k = labels[y * w + x];
      if (k === -1) continue;
      let hit = false;
      for (let j = -r; j <= r && !hit; j++) {
        for (let i = -r; i <= r && !hit; i++) {
          const xx = x + i;
          const yy = y + j;
          hit = xx >= 0 && yy >= 0 && xx < w && yy < h && eroded[yy * w + xx] === k;
        }
      }
      if (hit) out[y * w + x] = k;
    }
  }
  return out;
}

/** Connected components (4-neighbour) of equal value; returns the component id per pixel. */
function components(values: ArrayLike<number>, w: number): { comp: Int32Array; sizes: number[] } {
  const n = values.length;
  const comp = new Int32Array(n).fill(-1);
  const sizes: number[] = [];
  const stack = new Int32Array(n);
  const offsets = NEIGHBOURS_4(w);
  for (let s = 0; s < n; s++) {
    if (comp[s] !== -1) continue;
    const id = sizes.length;
    const v = values[s];
    let top = 0;
    stack[top++] = s;
    comp[s] = id;
    let size = 0;
    while (top > 0) {
      const p = stack[--top];
      size++;
      for (const off of offsets) {
        if (!onGrid(p, off, w, n)) continue;
        const q = p + off;
        if (comp[q] !== -1 || values[q] !== v) continue;
        comp[q] = id;
        stack[top++] = q;
      }
    }
    sizes.push(size);
  }
  return { comp, sizes };
}

/** Keeps the seed components of each region (its largest one if every seed was opened away). */
function keepSeedComponents(labels: Int32Array, w: number, seedPixels: number[][]): void {
  const { comp, sizes } = components(labels, w);
  const keep = new Set<number>();
  const largest = new Map<number, number>();
  for (let p = 0; p < labels.length; p++) {
    const k = labels[p];
    if (k === -1) continue;
    const best = largest.get(k);
    if (best === undefined || sizes[comp[p]] > sizes[best]) largest.set(k, comp[p]);
  }
  seedPixels.forEach((pixels, k) => {
    const own = pixels.filter((p) => labels[p] === k).map((p) => comp[p]);
    for (const c of own) keep.add(c);
    const best = largest.get(k);
    if (own.length === 0 && best !== undefined) keep.add(best);
  });
  for (let p = 0; p < labels.length; p++) if (labels[p] !== -1 && !keep.has(comp[p])) labels[p] = -1;
}

/** Fills unlabelled holes that a single region encloses (not touching the image edge). */
function fillHoles(labels: Int32Array, w: number, h: number, maxPx: number): void {
  const n = labels.length;
  const free = labels.map((k) => (k === -1 ? 0 : 1));
  const { comp, sizes } = components(free, w);
  const MIXED = -2;
  const owner = new Map<number, number>();
  const offsets = NEIGHBOURS_4(w);
  for (let p = 0; p < n; p++) {
    if (free[p] !== 0) continue;
    const c = comp[p];
    const x = p % w;
    const y = (p - x) / w;
    if (x === 0 || y === 0 || x === w - 1 || y === h - 1) owner.set(c, MIXED);
    if (owner.get(c) === MIXED) continue;
    for (const off of offsets) {
      if (!onGrid(p, off, w, n)) continue;
      const k = labels[p + off];
      if (k === -1) continue;
      const prev = owner.get(c);
      if (prev === undefined) owner.set(c, k);
      else if (prev !== k) owner.set(c, MIXED);
    }
  }
  for (let p = 0; p < n; p++) {
    if (free[p] !== 0) continue;
    const k = owner.get(comp[p]);
    if (k !== undefined && k >= 0 && sizes[comp[p]] <= maxPx) labels[p] = k;
  }
}

/**
 * Multi-source breadth-first growth of every region into the unlabelled non-water pixels at most
 * `steps` away: the dark border lines, the wall band and the coast outlines go to the nearest
 * region, so neighbours share one border and no false water gap is left between them.
 */
function absorbBorders(seg: Segmentation, labels: Int32Array, steps: number, absorbLand = true): void {
  if (steps <= 0) return;
  const { w, cls } = seg;
  const n = labels.length;
  const dist = new Int32Array(n).fill(-1);
  const queue = new Int32Array(n);
  let head = 0;
  let tail = 0;
  for (let p = 0; p < n; p++) {
    if (labels[p] !== -1) {
      dist[p] = 0;
      queue[tail++] = p;
    }
  }
  // Grid and label pixels with no land colour around them lie over water unless no water is near.
  const wet = dilate(
    cls.map((c) => (c === CLASS_WATER ? 1 : 0)),
    w,
    seg.h,
    3,
  );
  const offsets = NEIGHBOURS_4(w);
  while (head < tail) {
    const p = queue[head++];
    if (dist[p] >= steps) continue;
    for (const off of offsets) {
      if (!onGrid(p, off, w, n)) continue;
      const q = p + off;
      if (labels[q] !== -1 || cls[q] === CLASS_WATER || cls[q] === CLASS_OUTSIDE || seg.wetGrid[q]) continue;
      if (cls[q] === CLASS_LAND && !absorbLand) continue; // sub-map scenery belonging to no district
      if (cls[q] === CLASS_GRID && !seg.hasColour[q] && wet[q]) continue; // a grid line or label over water
      labels[q] = labels[p];
      dist[q] = dist[p] + 1;
      queue[tail++] = q;
    }
  }
  // Grid lines over water next to a coast pick up land colour from the blur: peel absorbed grid
  // pixels off from the water side, so they do not stick out of the coast as spurs.
  for (let pass = 0; pass < steps; pass++) {
    const peel: number[] = [];
    for (let i = 0; i < tail; i++) {
      const p = queue[i];
      if (dist[p] <= 0 || cls[p] !== CLASS_GRID || labels[p] === -1) continue;
      for (const off of offsets) {
        if (onGrid(p, off, w, n) && labels[p + off] === -1 && cls[p + off] !== CLASS_OUTSIDE) {
          peel.push(p);
          break;
        }
      }
    }
    if (peel.length === 0) break;
    for (const p of peel) labels[p] = -1;
  }
}

/** Islets darker than ISLET_BLACK_L join the nearest region; darker than ISLET_DARK_L or greyer than ISLET_GREY_CHROMA they count as uncoloured. */
const ISLET_BLACK_L = 26;
const ISLET_DARK_L = 35;
const ISLET_GREY_CHROMA = 12;
const ISLET_DISTANCE_WEIGHT = 0.1;

/**
 * Pockets of unlabelled pixels (water or not) enclosed by labelled land, up to `maxPx` downsampled
 * pixels, are split between the surrounding regions by nearest region.
 */
function fillEnclosedWater(seg: Segmentation, labels: Int32Array, maxPx: number): void {
  const { w, cls } = seg;
  const n = labels.length;
  const seen = new Uint8Array(n);
  const claim = new Uint8Array(n);
  const offsets = NEIGHBOURS_4(w);
  const stack: number[] = [];
  for (let s = 0; s < n; s++) {
    if (seen[s] || labels[s] !== -1 || cls[s] === CLASS_OUTSIDE) continue;
    const pocket: number[] = [];
    let open = false;
    seen[s] = 1;
    stack.push(s);
    while (stack.length > 0) {
      const p = stack.pop() as number;
      pocket.push(p);
      for (const off of offsets) {
        if (!onGrid(p, off, w, n) || cls[p + off] === CLASS_OUTSIDE) {
          open = true;
          continue;
        }
        const q = p + off;
        if (seen[q] || labels[q] !== -1) continue;
        seen[q] = 1;
        stack.push(q);
      }
      if (pocket.length > maxPx) open = true;
    }
    if (!open) for (const p of pocket) claim[p] = 1;
  }
  const queue: number[] = [];
  for (let p = 0; p < n; p++) if (labels[p] !== -1) queue.push(p);
  for (let head = 0; head < queue.length; head++) {
    const p = queue[head];
    for (const off of offsets) {
      if (!onGrid(p, off, w, n)) continue;
      const q = p + off;
      if (!claim[q] || labels[q] !== -1) continue;
      labels[q] = labels[p];
      queue.push(q);
    }
  }
}

/** Specks (label components this small, e.g. corner pixels the border absorption left) join the neighbour around them. */
const SPECK_MAX_PX = 3;

/** Relabels label components of at most `maxPx` pixels to their most common 4-neighbour label. */
function mergeSpecks(labels: Int32Array, w: number, maxPx: number): void {
  const n = labels.length;
  const { comp, sizes } = components(labels, w);
  const offsets = NEIGHBOURS_4(w);
  const votes = new Map<number, Map<number, number>>();
  for (let p = 0; p < n; p++) {
    if (labels[p] < 0 || sizes[comp[p]] > maxPx) continue;
    let v = votes.get(comp[p]);
    if (!v) votes.set(comp[p], (v = new Map()));
    for (const off of offsets) {
      if (!onGrid(p, off, w, n)) continue;
      const k = labels[p + off];
      if (k >= 0 && k !== labels[p]) v.set(k, (v.get(k) ?? 0) + 1);
    }
  }
  const target = new Map<number, number>();
  for (const [c, v] of votes) {
    let best = -1;
    let most = 0;
    for (const [k, count] of v) if (count > most) [best, most] = [k, count];
    if (best >= 0) target.set(c, best);
  }
  for (let p = 0; p < n; p++) {
    const k = labels[p] >= 0 ? target.get(comp[p]) : undefined;
    if (k !== undefined) labels[p] = k;
  }
}

/** Label of the region nearest to `pixels` (breadth-first, at most `reach` steps), or -1. */
function nearestLabel(labels: Int32Array, w: number, h: number, pixels: number[], reach: number): number {
  const n = w * h;
  const dist = new Map<number, number>();
  const queue = pixels.slice();
  for (const p of pixels) dist.set(p, 0);
  const offsets = NEIGHBOURS_4(w);
  for (let head = 0; head < queue.length; head++) {
    const p = queue[head];
    const d = dist.get(p) as number;
    if (labels[p] >= 0) return labels[p];
    if (d >= reach) continue;
    for (const off of offsets) {
      if (!onGrid(p, off, w, n) || dist.has(p + off)) continue;
      dist.set(p + off, d + 1);
      queue.push(p + off);
    }
  }
  return -1;
}

/**
 * Offshore islets: components of unlabelled non-water pixels. Each joins the region within reach
 * whose local colour is closest (CIE76 up to `isletMaxDeltaE`); an islet with no colour of its
 * own (only outline and grid pixels) joins the nearest region. Islets under `isletMinPx` and
 * islets with no matching region are dropped; every one is reported.
 */
function assignIslets(
  seg: Segmentation,
  labels: Int32Array,
  o: Required<ExtractOptions>,
  areas: SeedEntry[],
): IsletInfo[] {
  const { w, h, cls, lab, hasColour, scale } = seg;
  const n = labels.length;
  const free = new Int32Array(n);
  for (let p = 0; p < n; p++) {
    free[p] = labels[p] === -1 && cls[p] !== CLASS_WATER && cls[p] !== CLASS_OUTSIDE && !seg.wetGrid[p] && (cls[p] !== CLASS_GRID || hasColour[p]) ? 1 : 0;
  }
  const { comp } = components(free, w);
  const members = new Map<number, number[]>();
  for (let p = 0; p < n; p++) {
    if (!free[p]) continue;
    const list = members.get(comp[p]);
    if (list) list.push(p);
    else members.set(comp[p], [p]);
  }
  const reach = Math.max(1, Math.round(o.isletReachPx / scale));
  const minPx = o.isletMinPx / (scale * scale);
  const out: IsletInfo[] = [];
  const offsets = NEIGHBOURS_4(w);
  const assigned: [number[], number][] = [];
  for (const pixels of members.values()) {
    let sx = 0;
    let sy = 0;
    let x0 = w;
    let y0 = h;
    let x1 = 0;
    let y1 = 0;
    const own = [0, 0, 0, 0];
    let edge = false;
    for (const p of pixels) {
      for (const off of offsets) if (!onGrid(p, off, w, n) || cls[p + off] === CLASS_OUTSIDE) edge = true;
      const x = p % w;
      const y = (p - x) / w;
      sx += x;
      sy += y;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
      if (cls[p] === CLASS_LAND && hasColour[p]) {
        for (let c = 0; c < 3; c++) own[c] += lab[3 * p + c];
        own[3]++;
      }
    }
    const pixel: Point = [Math.round(((sx / pixels.length) + 0.5) * scale), Math.round(((sy / pixels.length) + 0.5) * scale)];
    const sizePx = pixels.length * scale * scale;
    const box: [number, number, number, number] = [x0 * scale, y0 * scale, (x1 + 1) * scale, (y1 + 1) * scale];
    if (edge) continue; // the oval outline, not an islet
    if (pixels.length < minPx) {
      out.push({ pixel, sizePx, box, id: null, reason: "too small" });
      continue;
    }
    // Regions within reach: nearest distance and the local mean colour of their land pixels.
    const near = new Map<number, { d: number; acc: number[] }>();
    for (let y = Math.max(0, y0 - reach); y <= Math.min(h - 1, y1 + reach); y++) {
      for (let x = Math.max(0, x0 - reach); x <= Math.min(w - 1, x1 + reach); x++) {
        const p = y * w + x;
        const k = labels[p];
        if (k < 0) continue;
        const dx = x < x0 ? x0 - x : x > x1 ? x - x1 : 0;
        const dy = y < y0 ? y0 - y : y > y1 ? y - y1 : 0;
        const d = Math.hypot(dx, dy);
        if (d > reach) continue;
        let e = near.get(k);
        if (!e) near.set(k, (e = { d, acc: [0, 0, 0, 0] }));
        e.d = Math.min(e.d, d);
        if (cls[p] === CLASS_LAND && hasColour[p]) {
          for (let c = 0; c < 3; c++) e.acc[c] += lab[3 * p + c];
          e.acc[3]++;
        }
      }
    }
    if (near.size === 0) {
      out.push({ pixel, sizePx, box, id: null, reason: "no region in reach" });
      continue;
    }
    if (own[3] === 0) {
      // Only outline, grid or label pixels: arrow tips and label art, not land.
      out.push({ pixel, sizePx, box, id: null, reason: "no colour of its own" });
      continue;
    }
    const mean = own.slice(0, 3).map((v) => v / own[3]);
    // Nearest region, measured from the islet's coloured pixels (its outline can touch others).
    const nearest = () => nearestLabel(labels, w, h, pixels.filter((p) => cls[p] === CLASS_LAND && hasColour[p]), reach);
    let best: number;
    let reason: string;
    if (mean[0] < ISLET_BLACK_L) {
      // A near-black islet shows no domain colour at all: it joins the nearest region.
      best = nearest();
      reason = "nearest (dark)";
    } else {
      // Colour decides; between similar colours the nearer region wins (ISLET_DISTANCE_WEIGHT
      // delta E per downsampled pixel of distance).
      best = -1;
      let bestE = Infinity;
      let bestScore = Infinity;
      for (const [k, e] of near) {
        if (e.acc[3] === 0) continue;
        const dE = labDistance(mean, e.acc.slice(0, 3).map((v) => v / e.acc[3]));
        const score = dE + ISLET_DISTANCE_WEIGHT * e.d;
        if (score < bestScore) [best, bestE, bestScore] = [k, dE, score];
      }
      if (best >= 0 && bestE <= o.isletMaxDeltaE) {
        reason = `colour (delta E ${bestE.toFixed(1)})`;
      } else if (mean[0] < ISLET_DARK_L || Math.hypot(mean[1], mean[2]) < ISLET_GREY_CHROMA) {
        // No colour match, but a dark or grey (uncoloured) islet still joins the nearest region.
        best = nearest();
        reason = `nearest (uncoloured, delta E ${bestE.toFixed(1)})`;
      } else {
        out.push({ pixel, sizePx, box, id: null, reason: `no colour match (delta E ${bestE.toFixed(1)})` });
        continue;
      }
    }
    if (best < 0) {
      out.push({ pixel, sizePx, box, id: null, reason: "no region in reach" });
      continue;
    }
    assigned.push([pixels, best]);
    out.push({ pixel, sizePx, box, id: areas[best].id, reason });
  }
  for (const [pixels, k] of assigned) for (const p of pixels) labels[p] = k;
  return out;
}

// --- geometry ----------------------------------------------------------------

type Ring = Point[];

/** Planar signed area (shoelace); positive for counter-clockwise rings in lon/lat. */
export function ringArea(ring: Ring): number {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    a += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  }
  return a / 2;
}

function segmentDistance(p: Point, a: Point, b: Point): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

/** Douglas-Peucker on an open polyline (endpoints kept). */
export function simplifyLine(points: Point[], tolerance: number): Point[] {
  if (points.length <= 2) return points.slice();
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length > 0) {
    const [a, b] = stack.pop() as [number, number];
    let far = -1;
    let farD = tolerance;
    for (let i = a + 1; i < b; i++) {
      const d = segmentDistance(points[i], points[a], points[b]);
      if (d > farD) {
        farD = d;
        far = i;
      }
    }
    if (far !== -1) {
      keep[far] = 1;
      stack.push([a, far], [far, b]);
    }
  }
  return points.filter((_, i) => keep[i] === 1);
}

/**
 * Douglas-Peucker for one arc, run in a canonical direction (from its lexicographically smaller
 * end), so the two regions that share the arc simplify it to the same vertices.
 */
function simplifyArc(points: Point[], tolerance: number): Point[] {
  const first = points[0];
  const last = points[points.length - 1];
  const flip = first[0] > last[0] || (first[0] === last[0] && first[1] > last[1]);
  if (!flip) return simplifyLine(points, tolerance);
  return simplifyLine(points.slice().reverse(), tolerance).reverse();
}

/**
 * A contour ring (full-resolution pixels, closed) -> a simplified closed lon/lat ring, or null if
 * it collapses. The ring is split into runs of vertices with the same neighbour across them
 * (`across`, per vertex), and each run is simplified on its own with both ends kept. The border
 * two regions share is the same run of pixel-edge midpoints in both rings, so both get the same
 * simplified border and no sliver or overlap opens between them (only a pinhole of under a
 * pixel can remain where three regions meet).
 */
function simplifySharedRing(
  pixels: Point[],
  across: number[],
  toLonLat: PixelToLonLat,
  o: Required<ExtractOptions>,
): Ring | null {
  const pts: Point[] = [];
  const side: number[] = [];
  const m = pixels.length - 1; // the ring repeats its first vertex at the end
  for (let i = 0; i < m; i++) {
    const [p] = toCoordinatePath([pixels[i]], toLonLat, o.edgeSnapDeg, o.planar);
    if (!p) continue;
    const last = pts[pts.length - 1];
    if (last && last[0] === p[0] && last[1] === p[1]) continue;
    pts.push(p);
    side.push(across[i]);
  }
  while (pts.length > 1 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]) {
    pts.pop();
    side.pop();
  }
  const len = pts.length;
  if (len < 3) return null;
  let start = -1;
  for (let i = 0; i < len && start < 0; i++) if (side[i] !== side[(i + len - 1) % len]) start = i;
  if (start < 0) return simplifyRing([...pts, pts[0]], o.simplifyDeg);
  const out: Point[] = [];
  let run: Point[] = [];
  for (let k = 0; k < len; k++) {
    const i = (start + k) % len;
    run.push(pts[i]);
    if (side[(i + 1) % len] !== side[i] || k === len - 1) {
      out.push(...(run.length > 2 ? simplifyArc(run, o.simplifyDeg) : run));
      run = [];
    }
  }
  if (out.length < 3) return null;
  out.push(out[0]);
  return out;
}

/** Douglas-Peucker on a closed ring, split at its first vertex and the vertex farthest from it. */
function simplifyRing(ring: Ring, tolerance: number): Ring {
  const open = ring.slice(0, -1);
  if (open.length < 4) return ring;
  let far = 0;
  let farD = -1;
  for (let i = 1; i < open.length; i++) {
    const d = Math.hypot(open[i][0] - open[0][0], open[i][1] - open[0][1]);
    if (d > farD) {
      farD = d;
      far = i;
    }
  }
  const a = simplifyLine(open.slice(0, far + 1), tolerance);
  const b = simplifyLine([...open.slice(far), open[0]], tolerance);
  return [...a, ...b.slice(1)];
}

const roundCoord = (v: number) => Math.round(v * 1e4) / 1e4;

/**
 * Full-resolution pixels -> rounded mapped coordinates, consecutive duplicates dropped. Lon/lat
 * output is clamped to the degree ranges and snapped to +-180; planar output keeps its own units.
 */
function toCoordinatePath(pixels: Point[], toPoint: PixelToLonLat, edgeSnapDeg: number, planar = false): Point[] {
  const out: Point[] = [];
  for (const pixel of pixels) {
    const ll = toPoint(pixel);
    if (!ll) continue;
    let x = ll[0];
    let y = ll[1];
    if (!planar) {
      x = Math.max(-180, Math.min(180, x));
      if (Math.abs(x) > 180 - edgeSnapDeg) x = Math.sign(x) * 180;
      y = Math.max(-90, Math.min(90, y));
    }
    const p: Point = [roundCoord(x), roundCoord(y)];
    const last = out[out.length - 1];
    if (!last || last[0] !== p[0] || last[1] !== p[1]) out.push(p);
  }
  return out;
}

/** Smallest ring kept, in square degrees (smaller rings are tracing noise). */
const MIN_RING_DEG2 = 0.02;
/** Regions under this many full-resolution pixels are flagged for a manual check. */
const SMALL_REGION_PX = 4000;

/** The raster shape `regionGeometry` needs; a full Segmentation satisfies it structurally. */
interface RasterShape {
  w: number;
  h: number;
  scale: number;
}

function regionGeometry(
  labels: Int32Array,
  seg: RasterShape,
  k: number,
  toLonLat: PixelToLonLat,
  o: Required<ExtractOptions>,
): Polygon | MultiPolygon | null {
  const { w, h } = seg;
  let x0 = w;
  let y0 = h;
  let x1 = -1;
  let y1 = -1;
  for (let p = 0; p < labels.length; p++) {
    if (labels[p] !== k) continue;
    const x = p % w;
    const y = (p - x) / w;
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
  }
  if (x1 < 0) return null;
  // Crop with one pixel of padding; at the image edge d3-contour closes rings along the boundary.
  const px0 = Math.max(0, x0 - 1);
  const py0 = Math.max(0, y0 - 1);
  const cw = Math.min(w, x1 + 2) - px0;
  const ch = Math.min(h, y1 + 2) - py0;
  const values = new Array<number>(cw * ch).fill(0);
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) if (labels[(y + py0) * w + x + px0] === k) values[y * cw + x] = 1;
  }
  const [shape] = contours().size([cw, ch]).thresholds([0.5])(values);
  const polygons: Ring[][] = [];
  for (const poly of shape.coordinates) {
    const rings: Ring[] = [];
    poly.forEach((ring, i) => {
      // What lies across each contour vertex: it sits midway between an inside pixel centre and
      // an outside one (pixel (i, j) has its centre at (i + 0.5, j + 0.5)).
      const across = ring.map(([x, y]) => {
        const gx = x + px0;
        const gy = y + py0;
        const cells: Point[] = Number.isInteger(gx)
          ? [[gx - 1, Math.floor(gy)], [gx, Math.floor(gy)]]
          : [[Math.floor(gx), gy - 1], [Math.floor(gx), gy]];
        for (const [cx, cy] of cells) {
          if (cx < 0 || cy < 0 || cx >= w || cy >= h) return -1;
          const label = labels[cy * w + cx];
          if (label !== k) return label;
        }
        return -1;
      });
      const pixels = ring.map(([x, y]) => [(x + px0) * seg.scale, (y + py0) * seg.scale] as Point);
      let ll = simplifySharedRing(pixels, across, toLonLat, o);
      if (!ll) return;
      if (ll.length < 4 || Math.abs(ringArea(ll)) < o.minRingArea) return;
      // A hole is only kept when its exterior survived.
      if (i > 0 && rings.length === 0) return;
      if ((i === 0) !== ringArea(ll) > 0) ll = ll.reverse();
      rings.push(ll);
    });
    if (rings.length > 0) polygons.push(rings);
  }
  if (polygons.length === 0) return null;
  return polygons.length === 1
    ? { type: "Polygon", coordinates: polygons[0] }
    : { type: "MultiPolygon", coordinates: polygons };
}

// --- walls -------------------------------------------------------------------

const WALL_STEP_PX = 6;
const WALL_REACH_PX = 14;
const WALL_MAX_GAP_PX = 150;
/** The direction comes from a least-squares fit over the last WALL_FIT_POINTS centres, clamped. */
const WALL_FIT_POINTS = 12;
const WALL_MAX_SLOPE = 0.25;

function pixelLab(img: RgbaImage, x: number, y: number): [number, number, number] {
  const k = 4 * (y * img.width + x);
  return rgbToLab(img.data[k], img.data[k + 1], img.data[k + 2]);
}

function fittedSlope(points: Point[]): number {
  const n = points.length;
  if (n < 2) return 0;
  const mx = points.reduce((s, p) => s + p[0], 0) / n;
  const my = points.reduce((s, p) => s + p[1], 0) / n;
  let sxy = 0;
  let sxx = 0;
  for (const [x, y] of points) {
    sxy += (x - mx) * (y - my);
    sxx += (x - mx) ** 2;
  }
  const slope = sxx === 0 ? 0 : sxy / sxx;
  return Math.max(-WALL_MAX_SLOPE, Math.min(WALL_MAX_SLOPE, slope));
}

/**
 * Follows a wall stroke left and right from a seed on it: in each column, the centre of the run of
 * stroke-coloured pixels nearest the predicted row. Returns the polyline in full-resolution pixels,
 * ending on the map edge where the stroke reaches it.
 */
export function traceWall(
  img: RgbaImage,
  seed: Point,
  tolerance: number,
  inside: (x: number, y: number) => boolean = () => true,
): Point[] {
  const sx = Math.round(seed[0]);
  const sy = Math.round(seed[1]);
  const acc = [0, 0, 0];
  let count = 0;
  for (let j = -1; j <= 1; j++) {
    for (let i = -1; i <= 1; i++) {
      const xx = Math.max(0, Math.min(img.width - 1, sx + i));
      const yy = Math.max(0, Math.min(img.height - 1, sy + j));
      const lab = pixelLab(img, xx, yy);
      for (let c = 0; c < 3; c++) acc[c] += lab[c];
      count++;
    }
  }
  const ref = acc.map((v) => v / count);
  const ok = (x: number, y: number) => x >= 0 && y >= 0 && x < img.width && y < img.height && inside(x, y);
  const isWall = (x: number, y: number) => ok(x, y) && labDistance(pixelLab(img, x, y), ref) <= tolerance;
  const centreAt = (x: number, yPred: number): number | null => {
    const yp = Math.round(yPred);
    let best: number | null = null;
    let bestD = Infinity;
    for (let y = yp - WALL_REACH_PX; y <= yp + WALL_REACH_PX; y++) {
      if (!isWall(x, y)) continue;
      let start = y;
      while (start > yp - 3 * WALL_REACH_PX && isWall(x, start - 1)) start--;
      let end = y;
      while (end < yp + 3 * WALL_REACH_PX && isWall(x, end + 1)) end++;
      const centre = (start + end) / 2;
      if (Math.abs(centre - yPred) < bestD) {
        bestD = Math.abs(centre - yPred);
        best = centre;
      }
      y = end;
    }
    return best;
  };
  const y0 = centreAt(sx, sy);
  if (y0 === null) throw new Error(`wall seed (${sx}, ${sy}) is not on the stroke`);
  const start: Point = [sx, y0];
  const walk = (dir: number): Point[] => {
    const pts: Point[] = [];
    let y = y0;
    let slope = 0;
    let lastX = sx;
    for (let x = sx + dir * WALL_STEP_PX; Math.abs(x - lastX) <= WALL_MAX_GAP_PX; x += dir * WALL_STEP_PX) {
      const predict = (xx: number) => y + slope * (xx - lastX);
      if (!ok(x, Math.round(predict(x)))) {
        // Close the line on the map edge.
        let ex = lastX;
        while (ok(ex + dir, Math.round(predict(ex + dir)))) ex += dir;
        if (ex !== lastX) pts.push([ex, predict(ex)]);
        break;
      }
      const c = centreAt(x, predict(x));
      if (c === null) continue;
      pts.push([x, c]);
      slope = fittedSlope([start, ...pts].slice(-WALL_FIT_POINTS));
      y = c;
      lastX = x;
    }
    return pts;
  };
  return [...walk(-1).reverse(), start, ...walk(1)];
}

/** Marks downsampled pixels within `halfWidth` full-resolution pixels of the polylines. */
function rasterBand(lines: Point[][], w: number, h: number, scale: number, halfWidth: number): Uint8Array {
  const band = new Uint8Array(w * h);
  const r = halfWidth / scale;
  for (const line of lines) {
    for (let i = 0; i + 1 < line.length; i++) {
      const a: Point = [line[i][0] / scale, line[i][1] / scale];
      const b: Point = [line[i + 1][0] / scale, line[i + 1][1] / scale];
      const xa = Math.max(0, Math.floor(Math.min(a[0], b[0]) - r));
      const xb = Math.min(w - 1, Math.ceil(Math.max(a[0], b[0]) + r));
      const ya = Math.max(0, Math.floor(Math.min(a[1], b[1]) - r));
      const yb = Math.min(h - 1, Math.ceil(Math.max(a[1], b[1]) + r));
      for (let y = ya; y <= yb; y++) {
        for (let x = xa; x <= xb; x++) if (segmentDistance([x + 0.5, y + 0.5], a, b) <= r) band[y * w + x] = 1;
      }
    }
  }
  return band;
}

const DEFAULT_EXTRACT: Required<ExtractOptions> = {
  scale: 1,
  inside: () => true,
  blurRadius: 3,
  waterCloseRadius: 2,
  fillNeutralSteps: 6,
  fillLandSteps: 20,
  relax: 2.5,
  openRadius: 2,
  holeMaxPx: 4000,
  simplifyDeg: 0.1,
  edgeSnapDeg: 0.5,
  minRingArea: MIN_RING_DEG2,
  wallHalfWidthPx: 14,
  masks: [],
  absorbPx: 16,
  lakeMaxPx: 4000,
  isletMinPx: 16,
  isletReachPx: 120,
  isletMaxDeltaE: 30,
  gridLines: [],
  gridBandPx: 12,
  planar: false,
  assignIslets: true,
  absorbLand: true,
  inpaintMasks: false,
};

/** Runs the whole extraction on an in-memory image; features come out in seed order. */
export function extractFeatures(
  img: RgbaImage,
  seeds: SeedEntry[],
  toLonLat: PixelToLonLat,
  options: ExtractOptions = {},
): ExtractResult {
  const o: Required<ExtractOptions> = { ...DEFAULT_EXTRACT, ...options };
  const walls = seeds.filter((s) => s.kind === "wall");
  const areas = seeds.filter((s) => s.kind !== "wall");
  const wallLines = new Map<string, Point[][]>(
    walls.map((wall) => [wall.id, wall.seeds.map((seed) => traceWall(img, seed, wall.tolerance, o.inside))]),
  );
  const w = Math.floor(img.width / o.scale);
  const h = Math.floor(img.height / o.scale);
  const band = walls.length > 0 ? rasterBand([...wallLines.values()].flat(), w, h, o.scale, o.wallHalfWidthPx) : null;
  const seg = segment(img, o, band);
  const { labels: grown, seedPixels } = growRegions(seg, areas, o.relax);
  fillRegions(seg, grown, o);
  const labels = openRegions(grown, w, h, o.openRadius);
  keepSeedComponents(labels, w, seedPixels);
  fillHoles(labels, w, h, o.holeMaxPx);
  absorbBorders(seg, labels, Math.ceil(o.absorbPx / o.scale), o.absorbLand);
  fillEnclosedWater(seg, labels, o.lakeMaxPx / (o.scale * o.scale));
  const islets = o.assignIslets ? assignIslets(seg, labels, o, areas) : [];
  fillHoles(labels, w, h, o.holeMaxPx);
  mergeSpecks(labels, w, SPECK_MAX_PX);

  const pixels = new Array<number>(areas.length).fill(0);
  for (const k of labels) if (k >= 0) pixels[k]++;
  const features: ExtractedFeature[] = [];
  const stats: FeatureStats[] = [];
  for (const entry of seeds) {
    const warnings: string[] = [];
    let geometry: ExtractedFeature["geometry"] | null;
    let size: number;
    if (entry.kind === "wall") {
      const lines = (wallLines.get(entry.id) ?? [])
        .map((line) => simplifyLine(toCoordinatePath(line, toLonLat, o.edgeSnapDeg, o.planar), o.simplifyDeg))
        .filter((line) => line.length >= 2);
      size = lines.reduce((s, l) => s + l.length, 0);
      geometry =
        lines.length === 0
          ? null
          : lines.length === 1
            ? { type: "LineString", coordinates: lines[0] }
            : { type: "MultiLineString", coordinates: lines };
    } else {
      const k = areas.indexOf(entry);
      size = pixels[k];
      geometry = regionGeometry(labels, seg, k, toLonLat, o);
    }
    if (!geometry) throw new Error(`${entry.id}: no geometry could be traced (${size} px)`);
    const parts = geometry.type === "MultiPolygon" || geometry.type === "MultiLineString" ? geometry.coordinates.length : 1;
    const isletCount = islets.filter((i) => i.id === entry.id).length;
    if (entry.kind !== "wall" && parts > entry.seeds.length + isletCount) {
      warnings.push(`${parts} parts from ${entry.seeds.length} seed(s) and ${isletCount} islet(s)`);
    }
    if (entry.kind !== "wall" && size * o.scale * o.scale < SMALL_REGION_PX) {
      warnings.push(`small: ${size * o.scale * o.scale} px at full resolution`);
    }
    features.push({ type: "Feature", id: entry.id, properties: { kind: entry.kind }, geometry });
    stats.push({ id: entry.id, kind: entry.kind, size, parts, warnings });
  }
  return { collection: { type: "FeatureCollection", features }, stats, islets, labels, classes: seg.cls, width: w, height: h };
}

// --- sub-maps ----------------------------------------------------------------

/** Dark internal district borders left after `absorbPx` are closed for layer outlines, not districts. */
const SUBMAP_OUTLINE_CLOSE_PX = 3;

export interface SubmapCrop {
  /** Rectangle in reference-image pixels. */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SubmapSeedConfig {
  /** Seed pixel in reference-image coordinates (the crop offset is subtracted by the extractor). */
  x: number;
  y: number;
  /** CIE76 delta E from the district's mean colour. */
  tolerance: number;
}

export interface SubmapLayerConfig {
  id: string;
  /** District id -> its one seed. */
  seeds: Record<string, SubmapSeedConfig>;
}

export interface SubmapConfig {
  note?: string;
  domainId: string;
  crop: SubmapCrop;
  layers: SubmapLayerConfig[];
  /** Optional label/arrow polygons in reference pixels; their pixels count as water. */
  masks?: LabelMask[];
}

export interface SubmapFeature {
  type: "Feature";
  id: string;
  properties: { kind: "district" | "outline"; layer: string };
  geometry: Polygon | MultiPolygon;
}

export interface SubmapExtractResult {
  collection: { type: "FeatureCollection"; features: SubmapFeature[] };
  stats: FeatureStats[];
}

/** Validates a tools/trace/worlds/<slug>/submaps/<domain-id>.json file. */
export function parseSubmapConfig(value: unknown): SubmapConfig {
  const fail = (msg: string): never => {
    throw new Error(`submap config: ${msg}`);
  };
  if (typeof value !== "object" || value === null) fail("not an object");
  const file = value as Partial<SubmapConfig>;
  if (typeof file.domainId !== "string" || !SLUG_PATTERN.test(file.domainId)) fail("domainId must be a lowercase slug");
  if (!file.crop) fail("crop is required");
  const crop = file.crop as SubmapCrop;
  if (!Number.isInteger(crop.x) || !Number.isInteger(crop.y) || crop.x < 0 || crop.y < 0) {
    fail("crop x/y must be non-negative integer reference pixels");
  }
  if (!Number.isInteger(crop.width) || !Number.isInteger(crop.height) || crop.width < 1 || crop.height < 1) {
    fail("crop width/height must be positive integer pixels");
  }
  if (!Array.isArray(file.layers) || file.layers.length === 0) fail("layers must be a non-empty array");
  const layers = file.layers as SubmapLayerConfig[];
  const layerIds = new Set<string>();
  const districtIds = new Set<string>();
  const finite = (v: unknown) => typeof v === "number" && Number.isFinite(v);
  for (const layer of layers) {
    const name = typeof layer?.id === "string" ? layer.id : JSON.stringify(layer);
    if (typeof layer?.id !== "string" || !SLUG_PATTERN.test(layer.id)) fail(`bad layer id ${name}`);
    if (layerIds.has(layer.id)) fail(`duplicate layer id ${layer.id}`);
    layerIds.add(layer.id);
    if (typeof layer.seeds !== "object" || layer.seeds === null) fail(`${layer.id}: seeds must be an object`);
    const entries = Object.entries(layer.seeds);
    if (entries.length === 0) fail(`${layer.id}: seeds must not be empty`);
    for (const [districtId, seed] of entries) {
      if (!SLUG_PATTERN.test(districtId)) fail(`${layer.id}: bad district id ${districtId}`);
      if (districtIds.has(districtId)) fail(`duplicate district id ${districtId}`);
      districtIds.add(districtId);
      if (!finite(seed?.x) || !finite(seed?.y)) fail(`${districtId}: seed x/y must be finite reference pixels`);
      if (!finite(seed?.tolerance) || seed.tolerance <= 0) fail(`${districtId}: tolerance must be > 0`);
    }
  }
  if (file.masks !== undefined) {
    if (!Array.isArray(file.masks)) fail("masks must be an array");
    const okPoint = (p: unknown) => Array.isArray(p) && p.length === 2 && p.every(finite);
    file.masks.forEach((mask, i) => {
      if (!Array.isArray(mask?.polygon) || mask.polygon.length < 3 || !mask.polygon.every(okPoint)) {
        fail(`masks[${i}]: polygon must be an array of at least 3 [x, y] pixels`);
      }
    });
  }
  return file as SubmapConfig;
}

export function readSubmapConfig(path: string): SubmapConfig {
  return parseSubmapConfig(JSON.parse(readFileSync(path, "utf8")));
}

/** Copies an axis-aligned crop out of a reference image. */
export function cropImage(img: RgbaImage, crop: SubmapCrop): RgbaImage {
  if (crop.x + crop.width > img.width || crop.y + crop.height > img.height) {
    throw new Error(
      `crop (${crop.x}, ${crop.y}, ${crop.width}x${crop.height}) extends outside the reference (${img.width}x${img.height})`,
    );
  }
  const data = new Uint8Array(4 * crop.width * crop.height);
  for (let y = 0; y < crop.height; y++) {
    const src = 4 * ((crop.y + y) * img.width + crop.x);
    const dst = 4 * y * crop.width;
    for (let i = 0; i < 4 * crop.width; i++) data[dst + i] = img.data[src + i];
  }
  return { width: crop.width, height: crop.height, data };
}

/**
 * Crop pixels -> planar coordinates: the crop's longer side spans 0-1000 and the other keeps the
 * same scale. Image rows increase downward, so y already points down.
 */
export function planarPixelMapping(crop: SubmapCrop): PixelToLonLat {
  const scale = 1000 / Math.max(crop.width, crop.height);
  return ([x, y]) => [x * scale, y * scale];
}

/**
 * Runs the F-23 colour extraction over a sub-map crop and returns planar district features plus
 * one union outline per layer. Unlike the whole-world map, unseeded scenic land is not claimed:
 * sub-map districts are exactly the seeded areas, while their dark outlines and label pixels are.
 */
export function extractSubmapFeatures(img: RgbaImage, config: SubmapConfig): SubmapExtractResult {
  const cropped = cropImage(img, config.crop);
  const entries: SeedEntry[] = [];
  const layerOf = new Map<string, string>();
  for (const layer of config.layers) {
    for (const [districtId, seed] of Object.entries(layer.seeds)) {
      const x = seed.x - config.crop.x;
      const y = seed.y - config.crop.y;
      if (x < 0 || y < 0 || x >= config.crop.width || y >= config.crop.height) {
        throw new Error(`${districtId}: seed (${seed.x}, ${seed.y}) is outside the configured crop`);
      }
      entries.push({ id: districtId, kind: "region", tolerance: seed.tolerance, seeds: [[x, y]] });
      layerOf.set(districtId, layer.id);
    }
  }
  const masks = (config.masks ?? []).map((mask) =>
    mask.polygon.map(([x, y]) => [x - config.crop.x, y - config.crop.y] as Point),
  );
  const toPlanar = planarPixelMapping(config.crop);
  const options: ExtractOptions = {
    scale: 1,
    planar: true,
    masks,
    // Fine detail matters in a small inset: keep the opening small and simplify in planar units.
    openRadius: 1,
    simplifyDeg: 1,
    edgeSnapDeg: 0,
    minRingArea: 3,
    // Outlines/labels may join their district, but unseeded scenery (rock, stalactites) may not.
    // Dark stalactites classify as barrier pixels too, so even neutral fill/absorption stays short.
    absorbPx: 2,
    absorbLand: false,
    inpaintMasks: true,
    fillNeutralSteps: 0,
    fillLandSteps: 0,
    lakeMaxPx: 0,
    assignIslets: false,
  };
  const result = extractFeatures(cropped, entries, toPlanar, options);
  const o: Required<ExtractOptions> = { ...DEFAULT_EXTRACT, ...options };
  const features: SubmapFeature[] = result.collection.features.map((feature) => {
    const layer = layerOf.get(feature.id);
    if (!layer || (feature.geometry.type !== "Polygon" && feature.geometry.type !== "MultiPolygon")) {
      throw new Error(`${feature.id}: sub-map extraction did not produce district polygon geometry`);
    }
    return { type: "Feature", id: feature.id, properties: { kind: "district", layer }, geometry: feature.geometry };
  });

  // A layer outline is traced from the union of its district labels, so shared internal borders do
  // not become cracks in the footprint. This is raster union, not a geometric clipping operation.
  const raster: RasterShape = { w: result.width, h: result.height, scale: 1 };
  for (const layer of config.layers) {
    const wanted = new Set<number>();
    entries.forEach((entry, index) => {
      if (layerOf.get(entry.id) === layer.id) wanted.add(index);
    });
    const inside = new Uint8Array(result.labels.length);
    for (let p = 0; p < result.labels.length; p++) if (wanted.has(result.labels[p])) inside[p] = 1;
    // District extraction deliberately stops at unseeded scenic land. For a multi-district layer
    // footprint, though, the narrow dark line between two seeded districts is interior art rather
    // than a hole or a split. Close that line in the temporary union mask, then fill remaining
    // small enclosed holes; neither step changes the district geometries themselves.
    const closed =
      wanted.size > 1
        ? erode(
            dilate(inside, result.width, result.height, SUBMAP_OUTLINE_CLOSE_PX),
            result.width,
            result.height,
            SUBMAP_OUTLINE_CLOSE_PX,
          )
        : inside;
    const union = new Int32Array(result.labels.length).fill(-1);
    for (let p = 0; p < closed.length; p++) if (closed[p]) union[p] = 0;
    fillHoles(union, result.width, result.height, o.holeMaxPx);
    const geometry = regionGeometry(union, raster, 0, toPlanar, o);
    if (!geometry) throw new Error(`${layer.id}: no layer outline could be traced`);
    features.push({
      type: "Feature",
      id: `outline-${layer.id}`,
      properties: { kind: "outline", layer: layer.id },
      geometry,
    });
  }
  return { collection: { type: "FeatureCollection", features }, stats: result.stats };
}

// --- reference wiring -------------------------------------------------------

/**
 * Reference pixel -> lon/lat that never leaves the oval: rows clamp to the visible rows, and points
 * beyond or within `snapPx` of the row's outline land exactly on lon +-180.
 */
export function ovalPixelToLonLat(cal: Calibration, snapPx: number): PixelToLonLat {
  const o = cal.outline;
  const halfWidth = sampledHalfWidth(o.top, o.halfWidth);
  return ([x, y]) => {
    const yy = Math.max(o.top + 1e-6, Math.min(o.bottom - 1e-6, y));
    const hw = halfWidth(yy);
    const dx = x - o.cx;
    if (Math.abs(dx) >= hw - snapPx) {
      const ll = pixelToLonLat(cal, [o.cx + Math.sign(dx) * hw * (1 - 1e-9), yy]);
      return ll ? [Math.sign(dx) * 180, ll[1]] : null;
    }
    return pixelToLonLat(cal, [x, yy]);
  };
}

/**
 * The drawn graticule as reference-pixel polylines: the parallels at (k + 0.5) x latStepDeg and
 * the meridians at (k + 0.5) x lonStepDeg, sampled every `stepDeg` through the correction mesh.
 */
export function graticuleLines(cal: Calibration, stepDeg = 0.5): Point[][] {
  const lines: Point[][] = [];
  const trace = (at: (t: number) => Point, from: number, to: number) => {
    const line: Point[] = [];
    for (let t = from; t <= to + 1e-9; t += stepDeg) {
      const p = lonLatToPixel(cal, at(Math.min(t, to)));
      if (p) line.push(p);
    }
    if (line.length >= 2) lines.push(line);
  };
  for (let k = -Math.floor(90 / cal.latStepDeg); (k + 0.5) * cal.latStepDeg < 90; k++) {
    const lat = (k + 0.5) * cal.latStepDeg;
    if (lat > -90) trace((lon) => [lon, lat], -180, 180);
  }
  for (let k = -Math.ceil(180 / cal.lonStepDeg); (k + 0.5) * cal.lonStepDeg < 180; k++) {
    const lon = (k + 0.5) * cal.lonStepDeg;
    if (lon > -180) trace((lat) => [lon, lat], -90, 90);
  }
  return lines;
}

/** Inside test for the calibrated oval, `marginPx` inside the outline. */
export function ovalInside(cal: Calibration, marginPx: number): (x: number, y: number) => boolean {
  const o = cal.outline;
  return (x, y) => {
    const row = Math.round(y) - o.top;
    if (row < 0 || row >= o.halfWidth.length) return false;
    return Math.abs(x - o.cx) <= o.halfWidth[row] - marginPx;
  };
}

/** Decodes a JPEG or PNG reference image (by extension) to RGBA. */
export function loadRgba(path: string): RgbaImage {
  const bytes = readFileSync(path);
  if (extname(path).toLowerCase() === ".png") return decodePng(bytes);
  const img = decode(bytes, { useTArray: true, maxMemoryUsageInMB: 2048 });
  return { width: img.width, height: img.height, data: img.data };
}

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
/** Samples per pixel by PNG colour type: grey, RGB, palette, grey + alpha, RGBA. */
const PNG_CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

/** Minimal PNG decoder (8-bit, non-interlaced, any colour type) so a reference can be a PNG. */
export function decodePng(bytes: Uint8Array): RgbaImage {
  const fail = (msg: string): never => {
    throw new Error(`PNG reference: ${msg}`);
  };
  if (bytes.length < 8 || PNG_SIGNATURE.some((b, i) => bytes[i] !== b)) fail("not a PNG file");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let width = 0;
  let height = 0;
  let colourType = -1;
  let palette: Uint8Array | null = null;
  let transparency: Uint8Array | null = null;
  const idat: Uint8Array[] = [];
  for (let at = 8; at + 8 <= bytes.length; ) {
    const length = view.getUint32(at);
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    const body = bytes.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") {
      width = view.getUint32(at + 8);
      height = view.getUint32(at + 12);
      const [bitDepth, colour, , , interlace] = body.subarray(8, 13);
      colourType = colour;
      if (bitDepth !== 8) fail(`bit depth ${bitDepth} is not supported (8 only)`);
      if (!(colour in PNG_CHANNELS)) fail(`unknown colour type ${colour}`);
      if (interlace !== 0) fail("interlaced images are not supported");
    } else if (type === "PLTE") palette = body;
    else if (type === "tRNS") transparency = body;
    else if (type === "IDAT") idat.push(body);
    else if (type === "IEND") break;
    at += 12 + length;
  }
  if (width === 0 || height === 0) fail("missing IHDR");
  if (colourType === 3 && !palette) fail("palette image without PLTE");
  const channels = PNG_CHANNELS[colourType];
  const stride = width * channels;
  const raw = inflateSync(Buffer.concat(idat));
  if (raw.length < height * (stride + 1)) fail("truncated image data");
  // Undo the per-row filters (bytes per pixel = channels at 8 bits per sample).
  const px = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const row = y * stride;
    if (filter > 4) fail(`unknown row filter ${filter}`);
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? px[row + i - channels] : 0;
      const b = y > 0 ? px[row - stride + i] : 0;
      const c = i >= channels && y > 0 ? px[row - stride + i - channels] : 0;
      let pred = 0;
      if (filter === 1) pred = a;
      else if (filter === 2) pred = b;
      else if (filter === 3) pred = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      px[row + i] = (raw[src + i] + pred) & 255;
    }
  }
  const data = new Uint8Array(4 * width * height);
  for (let i = 0; i < width * height; i++) {
    const o = 4 * i;
    const p = i * channels;
    if (colourType === 0 || colourType === 4) {
      data[o] = data[o + 1] = data[o + 2] = px[p];
      data[o + 3] = colourType === 4 ? px[p + 1] : 255;
    } else if (colourType === 2 || colourType === 6) {
      data.set(px.subarray(p, p + 3), o);
      data[o + 3] = colourType === 6 ? px[p + 3] : 255;
    } else {
      const k = px[p];
      data.set((palette as Uint8Array).subarray(3 * k, 3 * k + 3), o);
      data[o + 3] = transparency && k < transparency.length ? transparency[k] : 255;
    }
  }
  return { width, height, data };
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

const USAGE = [
  "usage: npm run trace -- [--world <slug>] calibrate [--max-residual <px>]",
  "       npm run trace -- [--world <slug>] extract <id|--all> [--out <path>]",
  "       npm run trace -- [--world <slug>] extract --submap <domain-id> [--out <path>]",
  "       npm run trace -- [--world <slug>] overlay [--base <git-ref>] [--changed-only] --out <dir> [--margin <px>]",
  `       --world defaults to ${DEFAULT_WORLD}`,
].join("\n");

const repoRel = (path: string) => relative(REPO_ROOT, path).replaceAll("\\", "/");

/** The world's reference image, or null after printing which files were looked for. */
function requireReference(paths: WorldPaths): string | null {
  const reference = findReference(paths);
  if (!reference) {
    console.error(
      `no reference image for world "${paths.slug}": expected one of ${paths.referenceCandidates.map(repoRel).join(", ")} ` +
        "(local-only, never committed)",
    );
  }
  return reference;
}

function runCalibrate(paths: WorldPaths, rest: string[]): number {
  const flag = rest.indexOf("--max-residual");
  const maxResidual = flag >= 0 ? Number(rest[flag + 1]) : DEFAULT_MAX_RESIDUAL_PX;
  if (!Number.isFinite(maxResidual) || maxResidual <= 0) {
    console.error("--max-residual needs a positive number of pixels");
    return 2;
  }
  const reference = requireReference(paths);
  if (!reference) return 2;
  const cal = calibrate(reference, maxResidual);
  mkdirSync(paths.dir, { recursive: true });
  writeFileSync(paths.calibration, formatJson(cal));
  printReport(cal);
  console.log(`wrote ${repoRel(paths.calibration)}`);
  if (!cal.withinTolerance) {
    console.error("\nthe mesh calibration is outside tolerance; calibration.json is marked withinTolerance: false");
    return 1;
  }
  return 0;
}

/** Pixels inside the oval outline that segmentation ignores (the drawn outline itself). */
const OVAL_MARGIN_PX = 3;
/** Points this close to the outline map exactly onto lon +-180. */
const EDGE_SNAP_PX = 8;

/** Writes inside the repository are refused under public/ and src/ (the draft is not app data). */
function checkOutPath(path: string): string | null {
  const rel = relative(REPO_ROOT, resolve(path)).replace(/\\/g, "/");
  return /^(public|src)(\/|$)/.test(rel) ? `refusing to write a draft into ${rel}; write it outside public/ and src/` : null;
}

export interface ExtractCommandArgs {
  all: boolean;
  id?: string;
  submap?: string;
  out?: string;
}

export type ParsedExtractArgs = ExtractCommandArgs | { error: string };

/** Parses the mutually exclusive extract modes and the --out path. */
export function parseExtractArgs(rest: string[]): ParsedExtractArgs {
  const positional: string[] = [];
  let all = false;
  let submap: string | undefined;
  let out: string | undefined;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === "--all") {
      if (all) return { error: "--all given more than once" };
      all = true;
      continue;
    }
    if (arg === "--out" || arg.startsWith("--out=")) {
      if (out !== undefined) return { error: "--out given more than once" };
      const value = arg === "--out" ? rest[++i] : arg.slice("--out=".length);
      if (!value || value.startsWith("--")) return { error: "--out needs a path" };
      out = value;
      continue;
    }
    if (arg === "--submap" || arg.startsWith("--submap=")) {
      if (submap !== undefined) return { error: "--submap given more than once" };
      const value = arg === "--submap" ? rest[++i] : arg.slice("--submap=".length);
      if (!value || value.startsWith("--")) return { error: "--submap needs a domain id" };
      if (!SLUG_PATTERN.test(value)) return { error: `--submap: invalid slug "${value}" (lowercase letters, digits and hyphens)` };
      submap = value;
      continue;
    }
    if (arg.startsWith("--")) return { error: `unknown extract option ${arg}` };
    positional.push(arg);
  }
  const modes = (all ? 1 : 0) + (submap ? 1 : 0) + (positional.length > 0 ? 1 : 0);
  if (modes !== 1 || positional.length > 1) return { error: "choose exactly one of <id>, --all or --submap <domain-id>" };
  return { all, id: positional[0], submap, out };
}

function writeFeatureCollection(out: string | undefined, features: unknown): void {
  const json = `${JSON.stringify({ type: "FeatureCollection", features })}\n`;
  if (out) writeFileSync(out, json);
  else process.stdout.write(json);
}

function runExtractSubmap(paths: WorldPaths, domainId: string, out: string | undefined): number {
  const configPath = resolve(paths.submaps, `${domainId}.json`);
  if (!existsSync(configPath)) {
    console.error(`no sub-map config for world "${paths.slug}": ${repoRel(configPath)} is missing; write it first (see tools/trace/README.md)`);
    return 2;
  }
  const reference = requireReference(paths);
  if (!reference) return 2;
  const config = readSubmapConfig(configPath);
  if (config.domainId !== domainId) {
    console.error(`${repoRel(configPath)} is for domain "${config.domainId}", not "${domainId}"`);
    return 2;
  }
  const result = extractSubmapFeatures(loadRgba(reference), config);
  writeFeatureCollection(out, result.collection.features);
  const outlines = result.collection.features.filter((f) => f.properties.kind === "outline").length;
  console.error(
    `extracted ${result.stats.length} districts plus ${outlines} outlines for sub-map ${domainId}${out ? ` -> ${out}` : ""}`,
  );
  for (const s of result.stats) {
    const note = s.warnings.length > 0 ? `  CHECK: ${s.warnings.join("; ")}` : "";
    console.error(`  ${s.id.padEnd(22)} ${String(s.size).padStart(7)} px, ${s.parts} part(s)${note}`);
  }
  return 0;
}

function runExtract(paths: WorldPaths, rest: string[]): number {
  const args = parseExtractArgs(rest);
  if ("error" in args) {
    console.error(`${args.error}\n${USAGE}`);
    return 2;
  }
  if (args.out) {
    const refusal = checkOutPath(args.out);
    if (refusal) {
      console.error(refusal);
      return 2;
    }
  }
  if (args.submap) return runExtractSubmap(paths, args.submap, args.out);

  const missing: [string, string, string][] = [
    ["seeds", paths.seeds, "write it first (see tools/trace/README.md)"],
    ["calibration", paths.calibration, `run \`npm run trace -- --world ${paths.slug} calibrate\` first`],
  ];
  for (const [what, path, hint] of missing) {
    if (!existsSync(path)) {
      console.error(`no ${what} for world "${paths.slug}": ${repoRel(path)} is missing; ${hint}`);
      return 2;
    }
  }
  const reference = requireReference(paths);
  if (!reference) return 2;
  const seeds = readSeeds(paths.seeds);
  const wanted = args.all ? null : args.id;
  if (wanted && !seeds.features.some((f) => f.id === wanted)) {
    console.error(`unknown id ${wanted}; seeds.json has: ${seeds.features.map((f) => f.id).join(", ")}`);
    return 2;
  }
  const cal = readCalibration(paths.calibration);
  const result = extractFeatures(loadRgba(reference), seeds.features, ovalPixelToLonLat(cal, EDGE_SNAP_PX), {
    scale: seeds.scale,
    inside: ovalInside(cal, OVAL_MARGIN_PX),
    masks: (seeds.masks ?? []).map((m) => m.polygon),
    gridLines: graticuleLines(cal),
  });
  if (process.env.TRACE_ISLETS) {
    for (const i of result.islets) console.error(`  islet ${i.pixel.join(",")} ${i.sizePx}px [${i.box.join(",")}] -> ${i.id ?? "dropped"} (${i.reason})`);
  }
  // Every region competes for pixels, so all seeds always run; a single id only filters the output.
  const features = result.collection.features.filter((f) => !wanted || f.id === wanted);
  writeFeatureCollection(args.out, features);

  const stats = result.stats.filter((s) => !wanted || s.id === wanted);
  const counts = new Map<FeatureKind, number>();
  for (const s of stats) counts.set(s.kind, (counts.get(s.kind) ?? 0) + 1);
  const summary = [...counts].map(([kind, n]) => `${n} ${kind}`).join(", ");
  console.error(`extracted ${stats.length} features (${summary})${args.out ? ` -> ${args.out}` : ""}`);
  for (const s of stats) {
    const unit = s.kind === "wall" ? "vertices" : `px at 1/${seeds.scale}`;
    const note = s.warnings.length > 0 ? `  CHECK: ${s.warnings.join("; ")}` : "";
    console.error(`  ${s.id.padEnd(22)} ${s.kind.padEnd(9)} ${String(s.size).padStart(7)} ${unit}, ${s.parts} part(s)${note}`);
  }
  return 0;
}

/**
 * overlay.ts imports the calibration/image machinery from this module, so it runs as a child
 * entrypoint instead of forming a static module cycle. Argument validation still happens here first
 * through the shared --world parser, and the child receives the canonical world flag.
 */
function runOverlayCommand(world: string, rest: string[]): number {
  const result = spawnSync(process.execPath, [resolve(TOOL_DIR, "overlay.ts"), "--world", world, ...rest], {
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

function main(argv: string[]): number {
  const args = parseWorldArgs(argv);
  if ("error" in args) {
    console.error(`${args.error}\n${USAGE}`);
    return 2;
  }
  const paths = worldPaths(args.world);
  const [command, ...rest] = args.rest;
  if (command === "calibrate") return runCalibrate(paths, rest);
  if (command === "extract") return runExtract(paths, rest);
  if (command === "overlay") return runOverlayCommand(args.world, rest);
  console.error(USAGE);
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
