// Dev-only authoring tool for the Battleworld map data (never imported by src/).
// Run with `npm run trace -- <command>`; Node strips the types, so keep this file erasable TS.
//
// Commands:
//   calibrate [--max-residual <px>]  Detect the reference graticule, fit candidate projections,
//                                    write tools/trace/calibration.json and print residuals.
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
// Pixel <-> lon/lat
// ---------------------------------------------------------------------------

export type ProjectionName = "robinson" | "mollweide" | "naturalEarth1";
export type Point = [number, number];

export interface Calibration {
  projection: ProjectionName;
  /** Pixels per unit-projection unit, [x, y]; x and y may differ (non-uniform print scaling). */
  scale: Point;
  /** Pixel position of the unit projection's origin (lon 0, lat 0). */
  translate: Point;
}

const PROJECTIONS: Record<ProjectionName, () => GeoProjection> = {
  robinson: geoRobinson,
  mollweide: geoMollweide,
  naturalEarth1: geoNaturalEarth1,
};

function unitProjection(name: ProjectionName): GeoProjection {
  return PROJECTIONS[name]().scale(1).translate([0, 0]);
}

/** Reference-image pixel of a [lon, lat] (degrees), or null if the projection rejects it. */
export function lonLatToPixel(cal: Calibration, lonLat: Point): Point | null {
  const p = unitProjection(cal.projection)(lonLat);
  if (!p) return null;
  return [cal.scale[0] * p[0] + cal.translate[0], cal.scale[1] * p[1] + cal.translate[1]];
}

/** [lon, lat] (degrees) of a reference-image pixel, or null outside the projection's domain. */
export function pixelToLonLat(cal: Calibration, pixel: Point): Point | null {
  const invert = unitProjection(cal.projection).invert;
  if (!invert) return null;
  const u = (pixel[0] - cal.translate[0]) / cal.scale[0];
  const v = (pixel[1] - cal.translate[1]) / cal.scale[1];
  const lonLat = invert([u, v]);
  if (!lonLat || !Number.isFinite(lonLat[0]) || !Number.isFinite(lonLat[1])) return null;
  return [lonLat[0], lonLat[1]];
}

export function readCalibration(path = CALIBRATION_PATH): CalibrationFile {
  return JSON.parse(readFileSync(path, "utf8")) as CalibrationFile;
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
  return { width: img.width, height: img.height, v, background };
}

/** Line-response offsets: a 5-6 px wide grid line is brighter than pixels LINE_HALF px away. */
const LINE_HALF = 7;
const at = (img: Gray, x: number, y: number) => img.v[y * img.width + x];
const horizontalLine = (img: Gray, x: number, y: number) =>
  at(img, x, y) - (at(img, x, y - LINE_HALF) + at(img, x, y + LINE_HALF)) / 2;
const verticalLine = (img: Gray, x: number, y: number) =>
  at(img, x, y) - (at(img, x - LINE_HALF, y) + at(img, x + LINE_HALF, y)) / 2;

/** The legend panels sit left of this column; the oval starts right of it. */
const LEFT_SCAN_START = 680;

interface Outline {
  cx: number;
  cy: number;
  top: number;
  bottom: number;
  maxHalfWidth: number;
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
  const halfWidth = (y: number) => {
    const r = Math.max(top, Math.min(bottom, y));
    const y0 = Math.floor(r);
    const y1 = Math.min(bottom, y0 + 1);
    return right[y0] + (right[y1] - right[y0]) * (r - y0) - cx;
  };
  return { cx, cy, top, bottom, maxHalfWidth: maxRight - cx, halfWidth };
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
    let y = y0;
    let misses = 0;
    for (let x = Math.round(o.cx); Math.abs(x - o.cx) < o.halfWidth(y) - 12; x += dir * STEP) {
      let best = -Infinity;
      let bestY = y;
      for (let yy = y - 2; yy <= y + 2; yy++) {
        let s = 0;
        for (let k = -10; k <= 10; k++) s += horizontalLine(img, x + k, yy);
        if (s > best) [best, bestY] = [s, yy];
      }
      if (best / 21 > MIN_RESPONSE) {
        y = bestY;
        pts.push([x, y]);
        misses = 0;
      } else if (++misses > MAX_MISSES) break;
    }
  }
  return pts;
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

export interface Intersection {
  x: number;
  y: number;
  lon: number;
  lat: number;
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
    intersections,
  };
}

// ---------------------------------------------------------------------------
// Fitting
// ---------------------------------------------------------------------------

interface Fit extends Calibration {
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

/** Least-squares scale + translate (independent x/y scale) for one projection and lat step. */
function fitProjection(
  name: ProjectionName,
  points: PixelIntersection[],
  latStepDeg: number,
  lonStepDeg: number,
): Fit {
  const proj = unitProjection(name);
  const uv = points.map((p) => proj([p.col * lonStepDeg, p.row * latStepDeg])!);
  const [sx, tx] = linearFit(
    uv.map((q) => q[0]),
    points.map((p) => p.x),
  );
  const [sy, ty] = linearFit(
    uv.map((q) => q[1]),
    points.map((p) => p.y),
  );
  const residuals = points.map((p, i) => Math.hypot(sx * uv[i][0] + tx - p.x, sy * uv[i][1] + ty - p.y));
  // Isotropic comparison: one scale for both axes.
  const u = uv.flatMap((q) => [q[0], q[1]]);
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
  for (let i = 0; i < n; i++) {
    iso += (s * (u[2 * i] - mu[0]) + mp[0] - points[i].x) ** 2 + (s * (u[2 * i + 1] - mu[1]) + mp[1] - points[i].y) ** 2;
  }
  return {
    projection: name,
    scale: [sx, sy],
    translate: [tx, ty],
    latStepDeg,
    rmsPx: Math.sqrt(residuals.reduce((a, r) => a + r * r, 0) / n),
    maxPx: Math.max(...residuals),
    isotropicRmsPx: Math.sqrt(iso / n),
  };
}

export interface CalibrationFile extends Calibration {
  /** RMS distance (px) between detected intersections and the fitted projection. */
  residualPx: number;
  maxResidualPx: number;
  tolerancePx: number;
  withinTolerance: boolean;
  reference: { file: string; width: number; height: number };
  grid: {
    latStepDeg: number;
    lonStepDeg: number;
    parallels: number;
    meridians: number;
    parallelSpacingPx: number;
    meridianSpacingPx: number;
    ovalCentrePx: Point;
    ovalHalfWidthPx: number;
    visibleRowsPx: Point;
  };
  candidates: {
    projection: ProjectionName;
    latStepDeg: number;
    rmsPx: number;
    maxPx: number;
    isotropicRmsPx: number;
    countedStepRmsPx: number;
  }[];
  intersections: Intersection[];
}

const round = (v: number, digits = 2) => Number(v.toFixed(digits));

export function calibrate(maxResidualPx = DEFAULT_MAX_RESIDUAL_PX): CalibrationFile {
  const img = loadGray(REFERENCE_PATH);
  const grid = detectGraticule(img);
  const o = grid.outline;
  if (grid.intersections.length < 12) {
    throw new Error(`only ${grid.intersections.length} graticule intersections detected (need >= 12)`);
  }
  // x is linear in longitude for every candidate, so the lon step only labels the meridians:
  // count the meridian spacings across the widest row of the oval (the +-180 degree edges).
  const lonStepDeg = 180 / (o.maxHalfWidth / grid.meridianSpacingPx);
  // Counted lat step: parallel spacings between the centre row and the highest visible oval row.
  const countedLatStep = 90 / Math.round((o.cy - o.top) / grid.parallelSpacingPx);

  const names = Object.keys(PROJECTIONS) as ProjectionName[];
  const fits = names.map((name) => {
    let best: Fit | null = null;
    // The lat step changes the fit non-linearly, so scan it and keep the best.
    for (let step = 4; step <= 12.0001; step += 0.05) {
      const fit = fitProjection(name, grid.intersections, step, lonStepDeg);
      if (!best || fit.rmsPx < best.rmsPx) best = fit;
    }
    const counted = fitProjection(name, grid.intersections, countedLatStep, lonStepDeg);
    return { best: best!, counted };
  });
  const chosen = fits.reduce((a, b) => (b.best.rmsPx < a.best.rmsPx ? b : a)).best;

  return {
    projection: chosen.projection,
    scale: [round(chosen.scale[0], 4), round(chosen.scale[1], 4)],
    translate: [round(chosen.translate[0]), round(chosen.translate[1])],
    residualPx: round(chosen.rmsPx),
    maxResidualPx: round(chosen.maxPx),
    tolerancePx: maxResidualPx,
    withinTolerance: chosen.rmsPx <= maxResidualPx,
    reference: {
      file: relative(REPO_ROOT, REFERENCE_PATH).replaceAll("\\", "/"),
      width: img.width,
      height: img.height,
    },
    grid: {
      latStepDeg: round(chosen.latStepDeg),
      lonStepDeg: round(lonStepDeg, 3),
      parallels: grid.parallels,
      meridians: grid.meridians,
      parallelSpacingPx: round(grid.parallelSpacingPx),
      meridianSpacingPx: round(grid.meridianSpacingPx),
      ovalCentrePx: [round(o.cx, 1), round(o.cy, 1)],
      ovalHalfWidthPx: round(o.maxHalfWidth, 1),
      visibleRowsPx: [o.top, o.bottom],
    },
    candidates: fits.map(({ best, counted }) => ({
      projection: best.projection,
      latStepDeg: round(best.latStepDeg),
      rmsPx: round(best.rmsPx),
      maxPx: round(best.maxPx),
      isotropicRmsPx: round(best.isotropicRmsPx),
      countedStepRmsPx: round(counted.rmsPx),
    })),
    intersections: grid.intersections.map((p) => ({
      x: round(p.x, 1),
      y: round(p.y, 1),
      lon: round(p.col * lonStepDeg, 3),
      lat: round(p.row * chosen.latStepDeg, 3),
    })),
  };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function printReport(cal: CalibrationFile): void {
  const g = cal.grid;
  console.log(`reference ${cal.reference.file} (${cal.reference.width}x${cal.reference.height})`);
  console.log(
    `oval centre (${g.ovalCentrePx.join(", ")}) px, half-width ${g.ovalHalfWidthPx} px, visible rows ${g.visibleRowsPx.join("-")}`,
  );
  console.log(
    `graticule: ${g.parallels} parallels every ${g.parallelSpacingPx} px, ${g.meridians} meridians every ${g.meridianSpacingPx} px at the equator`,
  );
  console.log(`intersections used in the fit: ${cal.intersections.length}`);
  console.log("");
  console.log("projection      lat step  rms px  max px  iso rms  counted-step rms");
  for (const c of cal.candidates) {
    console.log(
      `${c.projection.padEnd(15)} ${c.latStepDeg.toFixed(2).padStart(7)}° ${c.rmsPx.toFixed(2).padStart(7)} ${c.maxPx
        .toFixed(1)
        .padStart(7)} ${c.isotropicRmsPx.toFixed(2).padStart(8)} ${c.countedStepRmsPx.toFixed(2).padStart(17)}`,
    );
  }
  console.log("");
  console.log(
    `best: ${cal.projection}, scale [${cal.scale.join(", ")}], translate [${cal.translate.join(", ")}], residual ${cal.residualPx} px (tolerance ${cal.tolerancePx} px)`,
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
  writeFileSync(CALIBRATION_PATH, `${JSON.stringify(cal, null, 2)}\n`);
  printReport(cal);
  console.log(`wrote ${relative(REPO_ROOT, CALIBRATION_PATH)}`);
  if (!cal.withinTolerance) {
    console.error(
      `\nno candidate projection fits the reference graticule within ${cal.tolerancePx} px (best ${cal.residualPx} px RMS); calibration.json is marked withinTolerance: false`,
    );
    return 1;
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
