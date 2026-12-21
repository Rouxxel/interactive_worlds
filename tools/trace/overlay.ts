// Dev-only before/after overlay renderer for geometry reviews (never imported by src/).
// Invoked through `npm run trace -- [--world <slug>] overlay ...`; see README.md.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { crc32, deflateSync } from "node:zlib";
import type { Feature, LineString, MultiLineString, MultiPolygon, Polygon } from "geojson";
import {
  cropImage,
  findReference,
  loadRgba,
  lonLatToPixel,
  parseWorldArgs,
  readCalibration,
  worldPaths,
  type Calibration,
  type Point,
  type RgbaImage,
  type SubmapCrop,
  type WorldPaths,
} from "./trace.ts";

const TOOL_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(TOOL_DIR, "../..");
const DEFAULT_BASE_REF = "origin/main";
const DEFAULT_MARGIN_PX = 32;
const MAP_FILE = "map.geojson";

export type OverlayGeometry = Polygon | MultiPolygon | LineString | MultiLineString;
export type OverlayFeature = Feature<OverlayGeometry> & { id: string };
export interface OverlayFeatureCollection {
  type: "FeatureCollection";
  features: OverlayFeature[];
}

type Rgb = [number, number, number];
/** Base geometry: red, 3 px wide. */
export const OLD_OUTLINE: Rgb = [230, 20, 35];
/** Working-tree geometry: cyan, 1 px wide over the old stroke. */
export const NEW_OUTLINE: Rgb = [0, 220, 255];
/** Context geometry from the working tree: white, 1 px wide. */
export const NEIGHBOUR_OUTLINE: Rgb = [245, 245, 245];

const ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

// ---------------------------------------------------------------------------
// GeoJSON loading and changed-feature detection
// ---------------------------------------------------------------------------

const isPosition = (value: unknown): boolean =>
  Array.isArray(value) && value.length >= 2 && Number.isFinite(value[0]) && Number.isFinite(value[1]);

const isPositionList = (value: unknown): boolean => Array.isArray(value) && value.length > 0 && value.every(isPosition);

function validCoordinates(type: OverlayGeometry["type"], coordinates: unknown): boolean {
  if (type === "LineString") return isPositionList(coordinates);
  if (type === "MultiLineString") return Array.isArray(coordinates) && coordinates.length > 0 && coordinates.every(isPositionList);
  if (type === "Polygon") {
    return Array.isArray(coordinates) && coordinates.length > 0 && coordinates.every(isPositionList);
  }
  return (
    Array.isArray(coordinates) &&
    coordinates.length > 0 &&
    coordinates.every((polygon) => Array.isArray(polygon) && polygon.length > 0 && polygon.every(isPositionList))
  );
}

/**
 * Validates the small GeoJSON subset this tool consumes. Feature ids are file names too, so they
 * must use the same slug shape as the data contract instead of being escaped later.
 */
export function parseMapGeoJson(value: unknown, label = MAP_FILE): OverlayFeatureCollection {
  const fail = (message: string): never => {
    throw new Error(`${label}: ${message}`);
  };
  if (!value || typeof value !== "object" || (value as { type?: unknown }).type !== "FeatureCollection") {
    fail("expected a GeoJSON FeatureCollection");
  }
  const rawFeatures = (value as { features?: unknown }).features;
  if (!Array.isArray(rawFeatures)) fail("features must be an array");
  const featureList = rawFeatures as unknown[];
  const seen = new Set<string>();
  const features = featureList.map((raw, index): OverlayFeature => {
    if (!raw || typeof raw !== "object" || (raw as { type?: unknown }).type !== "Feature") {
      fail(`features[${index}] is not a Feature`);
    }
    const feature = raw as { id?: unknown; geometry?: unknown };
    if (typeof feature.id !== "string" || !ID_PATTERN.test(feature.id)) {
      fail(`features[${index}] needs a lowercase hyphenated string id`);
    }
    const id = feature.id as string;
    if (seen.has(id)) fail(`duplicate feature id "${id}"`);
    seen.add(id);
    if (!feature.geometry || typeof feature.geometry !== "object") {
      fail(`${id}: geometry must be Polygon, MultiPolygon, LineString or MultiLineString`);
    }
    const geometry = feature.geometry as { type?: unknown; coordinates?: unknown };
    if (
      geometry.type !== "Polygon" &&
      geometry.type !== "MultiPolygon" &&
      geometry.type !== "LineString" &&
      geometry.type !== "MultiLineString"
    ) {
      fail(`${id}: geometry must be Polygon, MultiPolygon, LineString or MultiLineString`);
    }
    const geometryType = geometry.type as OverlayGeometry["type"];
    if (!validCoordinates(geometryType, geometry.coordinates)) fail(`${id}: malformed geometry coordinates`);
    return { ...(raw as object), id, geometry: feature.geometry as OverlayGeometry } as OverlayFeature;
  });
  return { type: "FeatureCollection", features };
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) out[key] = stableValue((value as Record<string, unknown>)[key]);
    return out;
  }
  return value;
}

/**
 * v1 uses an exact structural geometry compare (object keys order-insensitive, coordinate order
 * significant). Any coordinate addition, removal or numeric difference marks the feature changed.
 */
export function geometryChanged(before: OverlayGeometry, after: OverlayGeometry): boolean {
  return JSON.stringify(stableValue(before)) !== JSON.stringify(stableValue(after));
}

function byId(collection: OverlayFeatureCollection): Map<string, OverlayFeature> {
  return new Map(collection.features.map((feature) => [feature.id, feature]));
}

/** Ids whose geometry differs, plus ids present on only one side, in stable feature order. */
export function changedFeatureIds(base: OverlayFeatureCollection, current: OverlayFeatureCollection): string[] {
  const beforeById = byId(base);
  const afterById = byId(current);
  const changed: string[] = [];
  for (const after of current.features) {
    const before = beforeById.get(after.id);
    if (!before || geometryChanged(before.geometry, after.geometry)) changed.push(after.id);
  }
  for (const before of base.features) if (!afterById.has(before.id)) changed.push(before.id);
  return changed;
}

/** Union of ids in stable order: current feature order first, then base-only removals. */
export function allFeatureIds(base: OverlayFeatureCollection, current: OverlayFeatureCollection): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const feature of [...current.features, ...base.features]) {
    if (!seen.has(feature.id)) {
      seen.add(feature.id);
      ids.push(feature.id);
    }
  }
  return ids;
}

// ---------------------------------------------------------------------------
// Crop maths: lon/lat geometry -> calibrated reference pixels
// ---------------------------------------------------------------------------

const asPoint = (position: number[]): Point => [position[0], position[1]];

/** Polygon rings and line strings of a geometry as open sequences of lon/lat positions. */
export function linesOfGeometry(geometry: OverlayGeometry): Point[][] {
  if (geometry.type === "Polygon") return geometry.coordinates.map((ring) => ring.map(asPoint));
  if (geometry.type === "MultiPolygon") return geometry.coordinates.flatMap((polygon) => polygon.map((ring) => ring.map(asPoint)));
  if (geometry.type === "LineString") return [geometry.coordinates.map(asPoint)];
  return geometry.coordinates.map((line) => line.map(asPoint));
}

/** Every explicit vertex of a geometry. */
export function geometryPositions(geometry: OverlayGeometry): Point[] {
  return linesOfGeometry(geometry).flat();
}

export interface LonLatBounds {
  minLon: number;
  maxLon: number;
  minLat: number;
  maxLat: number;
}

export function lonLatBounds(geometries: OverlayGeometry[]): LonLatBounds | null {
  const positions = geometries.flatMap(geometryPositions);
  if (positions.length === 0) return null;
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const [lon, lat] of positions) {
    minLon = Math.min(minLon, lon);
    maxLon = Math.max(maxLon, lon);
    minLat = Math.min(minLat, lat);
    maxLat = Math.max(maxLat, lat);
  }
  return { minLon, maxLon, minLat, maxLat };
}

/**
 * Integer crop rectangle (exclusive bottom/right) around the union of the supplied geometries.
 * The lon/lat bbox perimeter is sampled as well as every vertex because the correction mesh is not
 * affine; the resulting pixel extents then grow by `marginPx` and clamp to the reference bounds.
 */
export function cropForGeometries(
  cal: Calibration,
  imageWidth: number,
  imageHeight: number,
  geometries: OverlayGeometry[],
  marginPx: number,
): SubmapCrop {
  if (!Number.isFinite(marginPx) || marginPx < 0) throw new Error("crop margin must be a non-negative number of pixels");
  const bounds = lonLatBounds(geometries);
  if (!bounds) throw new Error("cannot crop a feature without coordinates");
  const samples = geometries.flatMap(geometryPositions);
  const lonSteps = Math.max(1, Math.ceil((bounds.maxLon - bounds.minLon) / 2));
  const latSteps = Math.max(1, Math.ceil((bounds.maxLat - bounds.minLat) / 2));
  for (let i = 0; i <= lonSteps; i++) {
    const lon = bounds.minLon + ((bounds.maxLon - bounds.minLon) * i) / lonSteps;
    samples.push([lon, bounds.minLat], [lon, bounds.maxLat]);
  }
  for (let i = 0; i <= latSteps; i++) {
    const lat = bounds.minLat + ((bounds.maxLat - bounds.minLat) * i) / latSteps;
    samples.push([bounds.minLon, lat], [bounds.maxLon, lat]);
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const sample of samples) {
    const pixel = lonLatToPixel(cal, sample);
    if (!pixel) continue;
    minX = Math.min(minX, pixel[0]);
    maxX = Math.max(maxX, pixel[0]);
    minY = Math.min(minY, pixel[1]);
    maxY = Math.max(maxY, pixel[1]);
  }
  if (!Number.isFinite(minX)) throw new Error("the feature geometry does not project inside the calibrated reference oval");

  const x = Math.max(0, Math.floor(minX - marginPx));
  const y = Math.max(0, Math.floor(minY - marginPx));
  // Bottom/right are exclusive pixel indices. floor()+1 (rather than ceil()) also includes the
  // edge pixel when a projected vertex lands exactly on an integer coordinate.
  const right = Math.min(imageWidth, Math.floor(maxX + marginPx) + 1);
  const bottom = Math.min(imageHeight, Math.floor(maxY + marginPx) + 1);
  return { x, y, width: Math.max(1, right - x), height: Math.max(1, bottom - y) };
}

// ---------------------------------------------------------------------------
// Raster rendering and PNG output
// ---------------------------------------------------------------------------

function paintPixel(image: RgbaImage, x: number, y: number, colour: Rgb): void {
  if (x < 0 || y < 0 || x >= image.width || y >= image.height) return;
  const data = image.data as Uint8Array;
  const at = 4 * (y * image.width + x);
  data[at] = colour[0];
  data[at + 1] = colour[1];
  data[at + 2] = colour[2];
  data[at + 3] = 255;
}

function paintSquare(image: RgbaImage, x: number, y: number, radius: number, colour: Rgb): void {
  for (let yy = y - radius; yy <= y + radius; yy++) for (let xx = x - radius; xx <= x + radius; xx++) paintPixel(image, xx, yy, colour);
}

function drawSegment(image: RgbaImage, a: Point, b: Point, colour: Rgb, radius: number): void {
  const steps = Math.max(1, Math.ceil(Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]))));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    paintSquare(image, Math.round(a[0] + (b[0] - a[0]) * t), Math.round(a[1] + (b[1] - a[1]) * t), radius, colour);
  }
}

const segmentNearCrop = (image: RgbaImage, a: Point, b: Point, radius: number): boolean =>
  Math.max(a[0], b[0]) >= -radius &&
  Math.min(a[0], b[0]) < image.width + radius &&
  Math.max(a[1], b[1]) >= -radius &&
  Math.min(a[1], b[1]) < image.height + radius;

/** Draws every ring/line of a geometry into a crop, in crop-local pixel coordinates. */
export function drawGeometryOnCrop(
  image: RgbaImage,
  cal: Calibration,
  crop: SubmapCrop,
  geometry: OverlayGeometry,
  colour: Rgb,
  radius: number,
  maxJumpPx: number,
): void {
  for (const line of linesOfGeometry(geometry)) {
    let previous: Point | null = null;
    for (const lonLat of line) {
      const projected = lonLatToPixel(cal, lonLat);
      if (!projected) {
        previous = null;
        continue;
      }
      const point: Point = [projected[0] - crop.x, projected[1] - crop.y];
      if (
        previous &&
        Math.abs(point[0] - previous[0]) <= maxJumpPx &&
        segmentNearCrop(image, previous, point, radius)
      ) {
        drawSegment(image, previous, point, colour, radius);
      }
      previous = point;
    }
  }
}

export interface OverlayImage {
  id: string;
  crop: SubmapCrop;
  image: RgbaImage;
}

export interface CreateOverlayOptions {
  reference: RgbaImage;
  calibration: Calibration;
  base: OverlayFeatureCollection;
  current: OverlayFeatureCollection;
  marginPx?: number;
  changedOnly?: boolean;
}

/**
 * Builds one cropped raster per selected feature. The old stroke is wider than the new one so a
 * near-identical overlap still reads as the new colour while small movement leaves both visible.
 * Other working-tree features are drawn thin as context; only those crossing the crop are visible.
 */
export function createOverlayImages(options: CreateOverlayOptions): OverlayImage[] {
  const marginPx = options.marginPx ?? DEFAULT_MARGIN_PX;
  const beforeById = byId(options.base);
  const afterById = byId(options.current);
  const ids = options.changedOnly ? changedFeatureIds(options.base, options.current) : allFeatureIds(options.base, options.current);
  const out: OverlayImage[] = [];
  for (const id of ids) {
    const before = beforeById.get(id);
    const after = afterById.get(id);
    const geometries = [before?.geometry, after?.geometry].filter((geometry): geometry is OverlayGeometry => Boolean(geometry));
    if (geometries.length === 0) continue;
    const crop = cropForGeometries(options.calibration, options.reference.width, options.reference.height, geometries, marginPx);
    const image = cropImage(options.reference, crop);
    const maxJumpPx = options.reference.width / 2;
    for (const neighbour of options.current.features) {
      if (neighbour.id !== id) drawGeometryOnCrop(image, options.calibration, crop, neighbour.geometry, NEIGHBOUR_OUTLINE, 0, maxJumpPx);
    }
    if (before) drawGeometryOnCrop(image, options.calibration, crop, before.geometry, OLD_OUTLINE, 1, maxJumpPx);
    if (after) drawGeometryOnCrop(image, options.calibration, crop, after.geometry, NEW_OUTLINE, 0, maxJumpPx);
    out.push({ id, crop, image });
  }
  return out;
}

/** Encodes an RGBA raster as a non-interlaced 8-bit PNG using filter type 0 rows. */
export function encodePng(image: RgbaImage): Buffer {
  if (!Number.isInteger(image.width) || !Number.isInteger(image.height) || image.width <= 0 || image.height <= 0) {
    throw new Error("PNG image dimensions must be positive integers");
  }
  if (image.data.length < image.width * image.height * 4) throw new Error("PNG image data is shorter than width x height x 4");
  const chunk = (type: string, body: Uint8Array): Buffer => {
    const out = Buffer.alloc(12 + body.length);
    out.writeUInt32BE(body.length, 0);
    out.write(type, 4, "latin1");
    out.set(body, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + body.length)), 8 + body.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(image.width, 0);
  ihdr.writeUInt32BE(image.height, 4);
  ihdr.set([8, 6, 0, 0, 0], 8); // 8-bit RGBA, no compression/interlace choices in PNG
  const stride = image.width * 4;
  const raw = Buffer.alloc(image.height * (stride + 1));
  for (let y = 0; y < image.height; y++) {
    const rawRow = y * (stride + 1);
    raw[rawRow] = 0;
    const sourceRow = y * stride;
    for (let i = 0; i < stride; i++) raw[rawRow + 1 + i] = Number(image.data[sourceRow + i]) & 255;
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", new Uint8Array(0)),
  ]);
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

export interface OverlayCommandArgs {
  base: string;
  changedOnly: boolean;
  out: string;
  marginPx: number;
}

export type ParsedOverlayArgs = OverlayCommandArgs | { error: string };

export const OVERLAY_USAGE =
  "usage: npm run trace -- [--world <slug>] overlay [--base <git-ref>] [--changed-only] --out <dir> [--margin <px>]";

/** Parses overlay options; `--world` is removed by the shared parseWorldArgs first. */
export function parseOverlayArgs(rest: string[]): ParsedOverlayArgs {
  let base = DEFAULT_BASE_REF;
  let baseSeen = false;
  let changedOnly = false;
  let out: string | undefined;
  let marginPx = DEFAULT_MARGIN_PX;
  let marginSeen = false;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === "--changed-only") {
      if (changedOnly) return { error: "--changed-only given more than once" };
      changedOnly = true;
      continue;
    }
    if (arg === "--base" || arg.startsWith("--base=")) {
      if (baseSeen) return { error: "--base given more than once" };
      const value = arg === "--base" ? rest[++i] : arg.slice("--base=".length);
      if (!value || value.startsWith("--")) return { error: "--base needs a git ref" };
      baseSeen = true;
      base = value;
      continue;
    }
    if (arg === "--out" || arg.startsWith("--out=")) {
      const value = arg === "--out" ? rest[++i] : arg.slice("--out=".length);
      if (!value || value.startsWith("--")) return { error: "--out needs a directory" };
      if (out !== undefined) return { error: "--out given more than once" };
      out = value;
      continue;
    }
    if (arg === "--margin" || arg.startsWith("--margin=")) {
      if (marginSeen) return { error: "--margin given more than once" };
      const value = arg === "--margin" ? rest[++i] : arg.slice("--margin=".length);
      const parsed = Number(value);
      if (!value || value.startsWith("--") || !Number.isFinite(parsed) || parsed < 0) {
        return { error: "--margin needs a non-negative number of pixels" };
      }
      marginSeen = true;
      marginPx = parsed;
      continue;
    }
    if (arg.startsWith("--")) return { error: `unknown overlay option ${arg}` };
    return { error: `unexpected overlay argument ${arg}` };
  }
  if (!out) return { error: "--out needs a directory" };
  return { base, changedOnly, out, marginPx };
}

function readBaseMap(repoRoot: string, slug: string, base: string): unknown {
  const file = `public/data/${slug}/${MAP_FILE}`;
  let text: string;
  try {
    text = execFileSync("git", ["show", `${base}:${file}`], { cwd: repoRoot, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  } catch {
    throw new Error(`could not read ${file} at git ref "${base}"`);
  }
  return JSON.parse(text);
}

const insideRepo = (repoRoot: string, path: string): boolean => {
  const rel = relative(repoRoot, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

/**
 * Runs the overlay command. Rasters deliberately refuse every in-repository output directory:
 * they embed reference-artwork pixels and are review artefacts for `$TMP`, never commitables.
 */
export function runOverlay(paths: WorldPaths, args: OverlayCommandArgs, repoRoot = REPO_ROOT): number {
  const outDir = resolve(args.out);
  if (insideRepo(repoRoot, outDir)) {
    console.error(`refusing to write overlay rasters inside the repository; use --out $TMP/<dir>`);
    return 2;
  }
  if (!existsSync(paths.calibration)) {
    console.error(`no calibration for world "${paths.slug}": ${paths.calibration} is missing; run calibrate first`);
    return 2;
  }
  const referencePath = findReference(paths);
  if (!referencePath) {
    console.error(`no reference image for world "${paths.slug}": expected documentation/references/${paths.slug}.(jpeg|jpg|png)`);
    return 2;
  }
  const currentPath = resolve(repoRoot, "public/data", paths.slug, MAP_FILE);
  if (!existsSync(currentPath)) {
    console.error(`no current map for world "${paths.slug}": ${currentPath} is missing`);
    return 2;
  }

  try {
    const base = parseMapGeoJson(readBaseMap(repoRoot, paths.slug, args.base), `${args.base}:public/data/${paths.slug}/${MAP_FILE}`);
    const current = parseMapGeoJson(JSON.parse(readFileSync(currentPath, "utf8")), `public/data/${paths.slug}/${MAP_FILE}`);
    const images = createOverlayImages({
      reference: loadRgba(referencePath),
      calibration: readCalibration(paths.calibration),
      base,
      current,
      marginPx: args.marginPx,
      changedOnly: args.changedOnly,
    });
    if (images.length === 0) {
      console.error(`overlay: no ${args.changedOnly ? "changed " : ""}features for world "${paths.slug}"`);
      return 0;
    }
    mkdirSync(outDir, { recursive: true });
    for (const overlay of images) writeFileSync(resolve(outDir, `${overlay.id}.png`), encodePng(overlay.image));
    console.error(`overlay: wrote ${images.length} PNG${images.length === 1 ? "" : "s"} to ${outDir}`);
    for (const overlay of images) {
      const c = overlay.crop;
      console.error(`  ${overlay.id}.png  crop ${c.width}x${c.height} at (${c.x}, ${c.y})`);
    }
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

export function overlayMain(argv: string[]): number {
  const worldArgs = parseWorldArgs(argv);
  if ("error" in worldArgs) {
    console.error(`${worldArgs.error}\n${OVERLAY_USAGE}`);
    return 2;
  }
  // Direct invocation may include the command word; the trace.ts dispatcher already removed it.
  const rest = worldArgs.rest[0] === "overlay" ? worldArgs.rest.slice(1) : worldArgs.rest;
  const args = parseOverlayArgs(rest);
  if ("error" in args) {
    console.error(`${args.error}\n${OVERLAY_USAGE}`);
    return 2;
  }
  return runOverlay(worldPaths(worldArgs.world), args);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = overlayMain(process.argv.slice(2));
}
