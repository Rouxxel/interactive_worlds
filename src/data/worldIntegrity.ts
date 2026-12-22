// Test-only: the integrity checks every world pack must pass (ARCHITECTURE.md §3 "Geometry
// invariants" and §5.6). Generic over worlds: legend size, tiny ids and walls come from the
// pack itself, never from a hard-coded list. Each check is a pure function that returns its
// violations (empty = pass), so a test can also prove that a broken pack is caught.
// `describeWorldIntegrity` registers the Vitest suite for one pack. Never imported by the app.
import { geoArea, geoContains, geoDistance } from "d3-geo";
import type { Feature, FeatureCollection, Geometry, Position } from "geojson";
import { describe, expect, it } from "vitest";
import { rewindForD3 } from "../geo/winding";
import { submapIdViolations, submapLayerViolations } from "./loadSubmap";
import {
  DomainsFileSchema,
  PlanetFeatureCollectionSchema,
  SubmapFileSchema,
  SubmapGeoSchema,
  WorldManifestSchema,
} from "./schema";
import type { Domain, SubmapFeature, SubmapFile, WorldManifest } from "./schema";

/** The three files of a world pack, as raw text. */
export interface WorldPackFiles {
  readonly manifest: string;
  readonly domains: string;
  readonly map: string;
}

/** A pack that matched the zod contract, with its geometry rewound for d3. */
export interface WorldPack {
  readonly folder: string;
  readonly manifest: WorldManifest;
  readonly planet: string;
  readonly domains: readonly Domain[];
  readonly features: readonly Feature[];
}

const HEMISPHERE = 2 * Math.PI;
const SPHERE = 4 * Math.PI;
const GRID_STEP_DEG = 0.5;
const MAX_OVERLAP_FRACTION = 0.0001; // 0.01 % of the smaller polygon
const WALL_CENTER_TOLERANCE_DEG = 1;
const OVERLAP_TEST_TIMEOUT_MS = 60_000; // grid sampling grows with the pack (about 5 s for 14 domains)
const SUMMARY_WORDS = { min: 40, max: 120 };
const NEIGHBOUR_DISTANCE_DEG = 0.2; // borders this close count as shared for the colour rule
/** PRD §2 tiny domains are "too small to hit reliably": each covers less than this share of the sphere. */
const MAX_TINY_SPHERE_FRACTION = 0.0025;
/** AESTHETICS.md §2 red band: no domain fill within this many degrees of hue of `accent`. */
const RED_BAND_DEG = 25;
const DEG = Math.PI / 180;

export interface ThemeColours {
  /** The `domain-1…n` fill tokens, in token order. */
  readonly palette: readonly string[];
  /** The `accent` token: selection, the selection pulse and walls. */
  readonly accent: string;
}

/** Every theme file (`src/themes/<theme>.css`) as text; vitest.config.ts opts them out of CSS stubbing. */
const THEME_FILES = import.meta.glob<string>("../themes/*.css", { query: "?raw", import: "default", eager: true });

/**
 * Reads the colour tokens of a theme stylesheet: the `--color-domain-N` fills (ordered by N) and
 * `--color-accent`. Returns `undefined` when the stylesheet declares no domain tokens or no accent,
 * so a theme without them gets only the generic checks.
 */
export function parseThemeColours(css: string): ThemeColours | undefined {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const domains = new Map<number, string>();
  let accent: string | undefined;
  for (const match of clean.matchAll(/--color-(domain-(\d+)|accent)\s*:\s*([^;]+);/gi)) {
    const value = match[3].trim().toLowerCase();
    if (match[2] === undefined) accent = value;
    else domains.set(Number(match[2]), value);
  }
  if (domains.size === 0 || accent === undefined) return undefined;
  const palette = [...domains.entries()].sort(([a], [b]) => a - b).map(([, value]) => value);
  return { palette, accent };
}

/** Colour tokens of theme id `theme` (`WorldManifest.theme`), read from `src/themes/<theme>.css`. */
export function themeColours(theme: string): ThemeColours | undefined {
  const css = THEME_FILES[`../themes/${theme}.css`];
  return css ? parseThemeColours(css) : undefined;
}

type PolygonRings = Position[][];

/** Parses the three files with the app's zod schemas; throws with the reason on a contract break. */
export function parseWorldPack(folder: string, files: WorldPackFiles): WorldPack {
  const manifest = WorldManifestSchema.safeParse(JSON.parse(files.manifest));
  const domainsFile = DomainsFileSchema.safeParse(JSON.parse(files.domains));
  const map = PlanetFeatureCollectionSchema.safeParse(JSON.parse(files.map));
  if (!manifest.success) throw new Error(`${folder}/world.json does not match WorldManifestSchema`);
  if (!domainsFile.success) throw new Error(`${folder}/domains.json does not match DomainsFileSchema`);
  if (!map.success) throw new Error(`${folder}/map.geojson does not match PlanetFeatureCollectionSchema`);
  return {
    folder,
    manifest: manifest.data,
    planet: domainsFile.data.planet,
    domains: domainsFile.data.domains,
    features: rewindForD3(map.data as FeatureCollection).features,
  };
}

function featureId(feature: Feature): string {
  return String(feature.id);
}

function kindOf(feature: Feature): unknown {
  return feature.properties?.kind;
}

function polygonsOf(geometry: Geometry): PolygonRings[] {
  if (geometry.type === "Polygon") return [geometry.coordinates];
  if (geometry.type === "MultiPolygon") return geometry.coordinates;
  return [];
}

function linesOf(geometry: Geometry): Position[][] {
  if (geometry.type === "LineString") return [geometry.coordinates];
  if (geometry.type === "MultiLineString") return geometry.coordinates;
  return [];
}

function areaOf(feature: Feature): number {
  return polygonsOf(feature.geometry).reduce((sum, rings) => sum + geoArea({ type: "Polygon", coordinates: rings }), 0);
}

function areaFeatures(pack: WorldPack): Feature[] {
  // Polygon walls are excluded from the overlap test: they intentionally share borders
  // with their neighbours and the grid-sampling check would always flag those shared edges.
  return pack.features.filter((f) => kindOf(f) === "region" || kindOf(f) === "unclaimed");
}

/** Area features INCLUDING polygon walls — used for fill texture and border generation only. */
export function areaAndWallFeatures(pack: WorldPack): Feature[] {
  return pack.features.filter((f) => kindOf(f) === "region" || kindOf(f) === "unclaimed" || (kindOf(f) === "wall" && polygonsOf(f.geometry).length > 0));
}

/** HSL hue (degrees, 0–360) of a `#rrggbb` colour; greys report 0. */
export function hueOf(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const delta = max - Math.min(r, g, b);
  if (delta === 0) return 0;
  const sector = max === r ? ((g - b) / delta + 6) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
  return sector * 60;
}

/** Shortest distance between two hues on the colour wheel. */
export function hueDistance(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return Math.min(d, 360 - d);
}

/** Minimum great-circle distance (degrees) from `p` to a polyline, sampling segments every ≤ 0.1°. */
function distanceToLinesDeg(p: Position, lines: Position[][]): number {
  let best = Infinity;
  for (const line of lines) {
    for (let i = 0; i < line.length - 1; i++) {
      const [a, b] = [line[i], line[i + 1]];
      const steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.1));
      for (let k = 0; k <= steps; k++) {
        const q: [number, number] = [a[0] + ((b[0] - a[0]) * k) / steps, a[1] + ((b[1] - a[1]) * k) / steps];
        best = Math.min(best, geoDistance(p as [number, number], q) / DEG);
      }
    }
  }
  return best;
}

/** Solid angle (steradians) of a grid cell centred at `lat`. */
function cellArea(lat: number): number {
  const half = GRID_STEP_DEG / 2;
  return GRID_STEP_DEG * DEG * (Math.sin((lat + half) * DEG) - Math.sin((lat - half) * DEG));
}

/**
 * Grid samples (cell centres on the global 0.5° grid) inside each polygon part. Only cells
 * inside the part's lon/lat bounding box are tested; edge-split domains are MultiPolygons, so
 * no single part crosses the antimeridian.
 */
function sampleCells(feature: Feature): Set<number> {
  const cells = new Set<number>();
  const cols = 360 / GRID_STEP_DEG;
  for (const rings of polygonsOf(feature.geometry)) {
    const polygon = { type: "Polygon" as const, coordinates: rings };
    let [minLon, minLat, maxLon, maxLat] = [180, 90, -180, -90];
    for (const [lon, lat] of rings[0]) {
      minLon = Math.min(minLon, lon);
      maxLon = Math.max(maxLon, lon);
      minLat = Math.min(minLat, lat);
      maxLat = Math.max(maxLat, lat);
    }
    const col0 = Math.max(0, Math.floor((minLon + 180) / GRID_STEP_DEG));
    const col1 = Math.min(cols - 1, Math.floor((maxLon + 180) / GRID_STEP_DEG));
    const row0 = Math.max(0, Math.floor((minLat + 90) / GRID_STEP_DEG));
    const row1 = Math.min(180 / GRID_STEP_DEG - 1, Math.floor((maxLat + 90) / GRID_STEP_DEG));
    for (let row = row0; row <= row1; row++) {
      const lat = -90 + (row + 0.5) * GRID_STEP_DEG;
      for (let col = col0; col <= col1; col++) {
        const lon = -180 + (col + 0.5) * GRID_STEP_DEG;
        if (geoContains(polygon, [lon, lat])) cells.add(row * cols + col);
      }
    }
  }
  return cells;
}

function cellLat(cell: number): number {
  return -90 + (Math.floor(cell / (360 / GRID_STEP_DEG)) + 0.5) * GRID_STEP_DEG;
}

/** Longitude difference wrapped into [-180, 180], so the antimeridian is not a border. */
function wrapLon(delta: number): number {
  if (delta > 180) return delta - 360;
  if (delta < -180) return delta + 360;
  return delta;
}

/**
 * Distance (degrees, local equirectangular: longitude scaled by cos(lat) at `p`) from `p`
 * to the segment a-b. The segment is shifted as a whole across the antimeridian, never split.
 */
function segmentDistanceDeg(p: Position, a: Position, b: Position): number {
  const k = Math.cos(p[1] * DEG);
  const ax = wrapLon(a[0] - p[0]);
  const [x1, y1] = [ax * k, a[1] - p[1]];
  const [x2, y2] = [(ax + b[0] - a[0]) * k, b[1] - p[1]];
  const [dx, dy] = [x2 - x1, y2 - y1];
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, -(x1 * dx + y1 * dy) / len2)) : 0;
  return Math.hypot(x1 + t * dx, y1 + t * dy);
}

interface RegionOutline {
  id: string;
  rings: Position[][];
  /** [minLon, minLat, maxLon, maxLat] */
  bbox: [number, number, number, number];
  touchesEdge: boolean;
}

function outlineOf(feature: Feature): RegionOutline {
  const rings = polygonsOf(feature.geometry).flat();
  const points = rings.flat();
  const lons = points.map((p) => p[0]);
  const lats = points.map((p) => p[1]);
  const bbox: RegionOutline["bbox"] = [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)];
  return { id: featureId(feature), rings, bbox, touchesEdge: bbox[0] <= -179.9 || bbox[2] >= 179.9 };
}

/** True when some vertex of one outline lies within `limitDeg` of a border segment of the other. */
function bordersWithin(a: RegionOutline, b: RegionOutline, limitDeg: number): boolean {
  if (a.bbox[1] > b.bbox[3] + limitDeg || b.bbox[1] > a.bbox[3] + limitDeg) return false;
  const lonSlack = 3 * limitDeg; // a degree of longitude is shorter than limitDeg away from the equator
  const wraps = a.touchesEdge && b.touchesEdge;
  if (!wraps && (a.bbox[0] > b.bbox[2] + lonSlack || b.bbox[0] > a.bbox[2] + lonSlack)) return false;
  for (const [from, to] of [
    [a, b],
    [b, a],
  ]) {
    for (const ring of from.rings) {
      for (const p of ring) {
        for (const other of to.rings) {
          for (let i = 0; i < other.length - 1; i++) {
            if (segmentDistanceDeg(p, other[i], other[i + 1]) <= limitDeg) return true;
          }
        }
      }
    }
  }
  return false;
}

// --- Checks: each returns its violations; an empty list is a pass. ---

/** `world.json` slug and `domains.json` planet equal the folder; legend numbers are exactly 1..legendSize. */
export function legendViolations(pack: WorldPack): string[] {
  const { manifest, domains, folder } = pack;
  const out: string[] = [];
  if (manifest.slug !== folder) out.push(`world.json slug "${manifest.slug}" is not the folder "${folder}"`);
  if (pack.planet !== folder) out.push(`domains.json planet "${pack.planet}" is not the folder "${folder}"`);
  if (domains.length !== manifest.legendSize) {
    out.push(`legendSize ${manifest.legendSize}, but ${domains.length} domains`);
  }
  const legend = domains.map((d) => d.legendNumber).sort((a, b) => a - b);
  const expected = Array.from({ length: manifest.legendSize }, (_, i) => i + 1);
  if (legend.join() !== expected.join()) out.push(`legend numbers [${legend.join()}] are not 1..${manifest.legendSize}`);
  return out;
}

/** Domain ids, feature ids and legend numbers are each unique. */
export function duplicateViolations(pack: WorldPack): string[] {
  const out: string[] = [];
  const check = (label: string, values: readonly (string | number)[]) => {
    const seen = new Set<string | number>();
    for (const value of values) {
      if (seen.has(value)) out.push(`duplicate ${label} ${String(value)}`);
      seen.add(value);
    }
  };
  check("domain id", pack.domains.map((d) => d.id));
  check("feature id", pack.features.map(featureId));
  check("legend number", pack.domains.map((d) => d.legendNumber));
  return out;
}

/**
 * Every claimed feature (region or wall) pairs with exactly one domain of the same kind, and
 * vice versa: a wall feature exists only where `domains.json` declares a wall domain.
 */
export function pairingViolations(pack: WorldPack): string[] {
  const out: string[] = [];
  const claimed = pack.features.filter((f) => kindOf(f) !== "unclaimed");
  const byId = new Map(pack.domains.map((d) => [d.id, d]));
  for (const feature of claimed) {
    const domain = byId.get(featureId(feature));
    if (!domain) out.push(`feature ${featureId(feature)} (${String(kindOf(feature))}) has no domain`);
    else if (domain.kind !== kindOf(feature)) {
      out.push(`feature ${featureId(feature)} is a ${String(kindOf(feature))}, its domain a ${domain.kind}`);
    }
  }
  const featureIds = new Set(claimed.map(featureId));
  for (const domain of pack.domains) if (!featureIds.has(domain.id)) out.push(`domain ${domain.id} has no feature`);
  return out;
}

/** Every polygon has a d3 geoArea in (0, 2π) after rewinding. */
export function areaViolations(pack: WorldPack): string[] {
  const out: string[] = [];
  for (const feature of areaFeatures(pack)) {
    for (const rings of polygonsOf(feature.geometry)) {
      const area = geoArea({ type: "Polygon", coordinates: rings });
      if (!(area > 0 && area < HEMISPHERE)) out.push(`${featureId(feature)} has a polygon of area ${area}`);
    }
  }
  return out;
}

/** Every center lies inside its geometry (walls: within 1° of the line). */
export function centerViolations(pack: WorldPack): string[] {
  const out: string[] = [];
  const byId = new Map(pack.features.map((f) => [featureId(f), f]));
  for (const domain of pack.domains) {
    const feature = byId.get(domain.id);
    if (!feature) continue; // reported by pairingViolations
    const point: [number, number] = [domain.center.lon, domain.center.lat];
    if (domain.kind === "wall") {
      // Polygon wall: use geoContains; line wall: use distance to line.
      if (polygonsOf(feature.geometry).length > 0) {
        if (!geoContains(feature, point)) out.push(`${domain.id} center lies outside its geometry`);
      } else {
        const distance = distanceToLinesDeg(point, linesOf(feature.geometry));
        if (distance > WALL_CENTER_TOLERANCE_DEG) out.push(`${domain.id} center is ${distance.toFixed(2)}° off its wall`);
      }
    } else if (!geoContains(feature, point)) {
      out.push(`${domain.id} center lies outside its geometry`);
    }
  }
  return out;
}

/** No two land polygons overlap by more than 0.01 % of the smaller one (0.5° grid). */
export function overlapViolations(pack: WorldPack): string[] {
  const sampled = areaFeatures(pack).map((f) => ({ id: featureId(f), area: areaOf(f), cells: sampleCells(f) }));
  const out: string[] = [];
  for (let i = 0; i < sampled.length; i++) {
    for (let j = i + 1; j < sampled.length; j++) {
      const [a, b] = [sampled[i], sampled[j]];
      let shared = 0;
      for (const cell of a.cells) if (b.cells.has(cell)) shared += cellArea(cellLat(cell));
      if (shared > MAX_OVERLAP_FRACTION * Math.min(a.area, b.area)) out.push(`${a.id} / ${b.id}`);
    }
  }
  return out;
}

/** No two regions whose borders come within 0.2° share a colour. */
export function neighbourColourClashes(pack: WorldPack): string[] {
  const colorOf = new Map(pack.domains.map((d) => [d.id, d.color.toLowerCase()]));
  const outlines = pack.features.filter((f) => kindOf(f) === "region").map(outlineOf);
  const out: string[] = [];
  for (let i = 0; i < outlines.length; i++) {
    for (let j = i + 1; j < outlines.length; j++) {
      const [a, b] = [outlines[i], outlines[j]];
      if (colorOf.get(a.id) !== colorOf.get(b.id)) continue;
      if (bordersWithin(a, b, NEIGHBOUR_DISTANCE_DEG)) out.push(`${a.id} / ${b.id} (${String(colorOf.get(a.id))})`);
    }
  }
  return out;
}

/** The ids marked `tiny: true` in the pack's own data. */
export function tinyIds(pack: WorldPack): string[] {
  return pack.domains.filter((d) => d.tiny === true).map((d) => d.id);
}

/** `tiny: true` sits only on regions, each covering less than 0.25 % of the sphere. */
export function tinyViolations(pack: WorldPack): string[] {
  const out: string[] = [];
  const byId = new Map(pack.features.map((f) => [featureId(f), f]));
  for (const id of tinyIds(pack)) {
    const feature = byId.get(id);
    if (!feature || kindOf(feature) !== "region") {
      out.push(`${id} is tiny but not a region`);
      continue;
    }
    const fraction = areaOf(feature) / SPHERE;
    if (fraction >= MAX_TINY_SPHERE_FRACTION) out.push(`${id} is tiny but covers ${(fraction * 100).toFixed(3)} % of the sphere`);
  }
  return out;
}

/** Every summary is 40–120 words. */
export function summaryViolations(pack: WorldPack): string[] {
  return pack.domains
    .map((d) => ({ id: d.id, words: d.summary.trim().split(/\s+/).length }))
    .filter(({ words }) => words < SUMMARY_WORDS.min || words > SUMMARY_WORDS.max)
    .map(({ id, words }) => `${id} summary has ${words} words`);
}

/** Theme colour rules (AESTHETICS.md §2) for a pack whose theme stylesheet declares domain tokens. */
export function themeColourViolations(pack: WorldPack, theme: ThemeColours): string[] {
  const out: string[] = [];
  const accentHue = hueOf(theme.accent);
  for (const domain of pack.domains) {
    const color = domain.color.toLowerCase();
    if (domain.kind === "wall") {
      if (color !== theme.accent) out.push(`wall ${domain.id} is ${color}, not the accent ${theme.accent}`);
      continue;
    }
    if (!theme.palette.includes(color)) out.push(`${domain.id} colour ${color} is not a palette token`);
    if (hueDistance(hueOf(color), accentHue) <= RED_BAND_DEG) out.push(`${domain.id} colour ${color} is in the red band`);
  }
  return out;
}

/** Registers the integrity suite for one parsed world pack. */
export function describeWorldIntegrity(pack: WorldPack): void {
  const { folder, manifest } = pack;
  const legendSize = manifest.legendSize;

  describe(`${folder} data pack: contract`, () => {
    it(`has exactly legendSize (${legendSize}) domains whose legend numbers cover 1..${legendSize}`, () => {
      expect(legendViolations(pack)).toEqual([]);
    });

    it("has no duplicate domain ids, feature ids or legend numbers", () => {
      expect(duplicateViolations(pack)).toEqual([]);
    });

    it("pairs every claimed feature with exactly one domain of the same kind (walls only where declared)", () => {
      expect(pairingViolations(pack)).toEqual([]);
    });
  });

  describe(`${folder} data pack: geometry invariants`, () => {
    it("every polygon has a d3 geoArea below 2π after rewinding", () => {
      expect(areaViolations(pack)).toEqual([]);
    });

    it("every center lies inside its geometry (walls: within 1° of the line)", () => {
      expect(centerViolations(pack)).toEqual([]);
    });

    it(
      "no two land polygons overlap by more than 0.01 % of the smaller one (0.5° grid)",
      () => {
        expect(overlapViolations(pack)).toEqual([]);
      },
      OVERLAP_TEST_TIMEOUT_MS,
    );
  });

  describe(`${folder} data pack: lore fields`, () => {
    it("every summary is 40–120 words", () => {
      expect(summaryViolations(pack)).toEqual([]);
    });

    it("every domain carries a loreStatus", () => {
      for (const domain of pack.domains) expect(["unverified", "verified"], domain.id).toContain(domain.loreStatus);
    });
  });

  describe(`${folder} data pack: colours and tiny domains`, () => {
    it(`never gives two regions whose borders come within ${NEIGHBOUR_DISTANCE_DEG}° the same color`, () => {
      expect(neighbourColourClashes(pack)).toEqual([]);
    });

    it(`marks only small regions tiny (${tinyIds(pack).length} in the data)`, () => {
      expect(tinyViolations(pack)).toEqual([]);
    });

    const theme = themeColours(manifest.theme);
    if (theme) {
      it(`the "${manifest.theme}" theme defines at least 12 distinct domain tokens, none in the red band`, () => {
        expect(theme.palette.length).toBeGreaterThanOrEqual(12);
        expect(new Set(theme.palette).size).toBe(theme.palette.length);
        for (const token of theme.palette) {
          expect(hueDistance(hueOf(token), hueOf(theme.accent)), token).toBeGreaterThan(RED_BAND_DEG);
        }
      });

      it(`colours regions with "${manifest.theme}" palette tokens outside the ${RED_BAND_DEG}° red band, walls in the accent`, () => {
        expect(themeColourViolations(pack, theme)).toEqual([]);
      });
    }
  });
}

// --- Sub-maps (ARCHITECTURE.md §6.5). Geometry is planar (0–1000, y down): no rewinding and no
// spherical maths; areas are shoelace areas, overlaps are sampled on a planar grid. ---

/** The two files of one sub-map folder, as raw text. */
export interface SubmapPackFiles {
  readonly submap: string;
  readonly map: string;
}

/** A sub-map that matched the zod contract, as authored. */
export interface SubmapPack {
  readonly world: string;
  readonly domainId: string;
  readonly file: SubmapFile;
  readonly features: readonly SubmapFeature[];
}

const SUBMAP_GRID_STEP = 2; // planar units per sample cell (500 × 500 cells over the 0–1000 box)
const SUBMAP_GRID_COLS = 1000 / SUBMAP_GRID_STEP;
const SUBMAP_NEIGHBOUR_DISTANCE = 2; // borders this close (planar units) count as shared for the colour rule
/** §6.2: a tiny district covers under 2 % of the summed area of its layer's districts. */
const MAX_TINY_LAYER_FRACTION = 0.02;

/** Parses one sub-map folder with the app's zod schemas; throws with the reason on a contract break. */
export function parseSubmapPack(world: string, domainId: string, files: SubmapPackFiles): SubmapPack {
  const where = `${world}/submaps/${domainId}`;
  const file = SubmapFileSchema.safeParse(JSON.parse(files.submap));
  const geo = SubmapGeoSchema.safeParse(JSON.parse(files.map));
  if (!file.success) throw new Error(`${where}/submap.json does not match SubmapFileSchema`);
  if (!geo.success) throw new Error(`${where}/map.geojson does not match SubmapGeoSchema`);
  return { world, domainId, file: file.data, features: geo.data.features };
}

type PlanarRing = readonly (readonly number[])[];
type PlanarPolygon = readonly PlanarRing[];

function planarPolygonsOf(feature: SubmapFeature): readonly PlanarPolygon[] {
  return feature.geometry.type === "Polygon" ? [feature.geometry.coordinates] : feature.geometry.coordinates;
}

/** Unsigned shoelace area of a ring (winding is never relied on). */
function ringArea(ring: PlanarRing): number {
  let twice = 0;
  for (let i = 0; i < ring.length - 1; i++) twice += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  return Math.abs(twice) / 2;
}

/** Planar area: each polygon's outer ring minus its holes. */
export function planarArea(feature: SubmapFeature): number {
  return planarPolygonsOf(feature).reduce(
    (sum, [outer, ...holes]) => sum + ringArea(outer) - holes.reduce((h, ring) => h + ringArea(ring), 0),
    0,
  );
}

/** Even-odd ray cast. */
function insideRing(x: number, y: number, ring: PlanarRing): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Grid cells (centres on the planar 2-unit grid) inside the feature. */
function planarSamples(feature: SubmapFeature): Set<number> {
  const cells = new Set<number>();
  for (const [outer, ...holes] of planarPolygonsOf(feature)) {
    const xs = outer.map((p) => p[0]);
    const ys = outer.map((p) => p[1]);
    const col0 = Math.max(0, Math.floor(Math.min(...xs) / SUBMAP_GRID_STEP));
    const col1 = Math.min(SUBMAP_GRID_COLS - 1, Math.floor(Math.max(...xs) / SUBMAP_GRID_STEP));
    const row0 = Math.max(0, Math.floor(Math.min(...ys) / SUBMAP_GRID_STEP));
    const row1 = Math.min(SUBMAP_GRID_COLS - 1, Math.floor(Math.max(...ys) / SUBMAP_GRID_STEP));
    for (let row = row0; row <= row1; row++) {
      const y = (row + 0.5) * SUBMAP_GRID_STEP;
      for (let col = col0; col <= col1; col++) {
        const x = (col + 0.5) * SUBMAP_GRID_STEP;
        if (insideRing(x, y, outer) && !holes.some((hole) => insideRing(x, y, hole))) cells.add(row * SUBMAP_GRID_COLS + col);
      }
    }
  }
  return cells;
}

/** Planar distance from `p` to the segment a-b. */
function planarSegmentDistance(p: readonly number[], a: readonly number[], b: readonly number[]): number {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

/** True when some vertex of one feature lies within `limit` of a border segment of the other. */
function planarBordersWithin(a: SubmapFeature, b: SubmapFeature, limit: number): boolean {
  const ringsA = planarPolygonsOf(a).flat();
  const ringsB = planarPolygonsOf(b).flat();
  for (const [from, to] of [
    [ringsA, ringsB],
    [ringsB, ringsA],
  ]) {
    for (const ring of from) {
      for (const p of ring) {
        for (const other of to) {
          for (let i = 0; i < other.length - 1; i++) if (planarSegmentDistance(p, other[i], other[i + 1]) <= limit) return true;
        }
      }
    }
  }
  return false;
}

function districtFeatures(sp: SubmapPack): SubmapFeature[] {
  return sp.features.filter((f) => f.properties.kind === "district");
}

/** Every unordered pair of district features that share a layer. */
function sameLayerPairs(sp: SubmapPack): [SubmapFeature, SubmapFeature][] {
  const districts = districtFeatures(sp);
  const pairs: [SubmapFeature, SubmapFeature][] = [];
  for (let i = 0; i < districts.length; i++) {
    for (let j = i + 1; j < districts.length; j++) {
      if (districts[i].properties.layer === districts[j].properties.layer) pairs.push([districts[i], districts[j]]);
    }
  }
  return pairs;
}

/** Ids: `domainId` is the folder; district ids are unique and equal the district feature ids. */
export function submapIdIntegrity(sp: SubmapPack): string[] {
  return submapIdViolations(sp.domainId, sp.file, sp.features);
}

/** Layers: unique ids; every district's and outline's layer exists (the loader's rules). */
export function submapLayerIntegrity(sp: SubmapPack): string[] {
  return submapLayerViolations(sp.file, sp.features);
}

/** No two districts of the same layer overlap by more than 0.01 % of the smaller one (planar grid). */
export function submapOverlapViolations(sp: SubmapPack): string[] {
  const samples = new Map(districtFeatures(sp).map((f) => [f.id, planarSamples(f)]));
  const out: string[] = [];
  for (const [a, b] of sameLayerPairs(sp)) {
    const [cellsA, cellsB] = [samples.get(a.id), samples.get(b.id)];
    if (!cellsA || !cellsB) continue;
    let shared = 0;
    for (const cell of cellsA) if (cellsB.has(cell)) shared += SUBMAP_GRID_STEP * SUBMAP_GRID_STEP;
    if (shared > MAX_OVERLAP_FRACTION * Math.min(planarArea(a), planarArea(b))) out.push(`${a.id} / ${b.id}`);
  }
  return out;
}

/** No two districts of the same layer whose borders come within the planar tolerance share a colour. */
export function submapNeighbourColourClashes(sp: SubmapPack): string[] {
  const colorOf = new Map(sp.file.districts.map((d) => [d.id, d.color.toLowerCase()]));
  const out: string[] = [];
  for (const [a, b] of sameLayerPairs(sp)) {
    const color = colorOf.get(a.id);
    if (color === undefined || color !== colorOf.get(b.id)) continue;
    if (planarBordersWithin(a, b, SUBMAP_NEIGHBOUR_DISTANCE)) out.push(`${a.id} / ${b.id} (${color})`);
  }
  return out;
}

/** District colours are palette tokens of the world theme, outside its accent (red) band. */
export function submapThemeColourViolations(sp: SubmapPack, theme: ThemeColours): string[] {
  const out: string[] = [];
  const accentHue = hueOf(theme.accent);
  for (const district of sp.file.districts) {
    const color = district.color.toLowerCase();
    if (!theme.palette.includes(color)) out.push(`${district.id} colour ${color} is not a palette token`);
    if (hueDistance(hueOf(color), accentHue) <= RED_BAND_DEG) out.push(`${district.id} colour ${color} is in the red band`);
  }
  return out;
}

/** A `tiny` district covers under 2 % of the summed area of its layer's districts. */
export function submapTinyViolations(sp: SubmapPack): string[] {
  const out: string[] = [];
  const features = new Map(districtFeatures(sp).map((f) => [f.id, f]));
  for (const district of sp.file.districts.filter((d) => d.tiny === true)) {
    const feature = features.get(district.id);
    if (!feature) continue; // reported by submapIdIntegrity
    const layerArea = districtFeatures(sp)
      .filter((f) => f.properties.layer === feature.properties.layer)
      .reduce((sum, f) => sum + planarArea(f), 0);
    const fraction = layerArea > 0 ? planarArea(feature) / layerArea : 1;
    if (fraction >= MAX_TINY_LAYER_FRACTION) {
      out.push(`${district.id} is tiny but covers ${(fraction * 100).toFixed(2)} % of layer ${feature.properties.layer}`);
    }
  }
  return out;
}

/** Every district summary is 40–120 words (the domain lore rule). */
export function submapSummaryViolations(sp: SubmapPack): string[] {
  return sp.file.districts
    .map((d) => ({ id: d.id, words: d.summary.trim().split(/\s+/).length }))
    .filter(({ words }) => words < SUMMARY_WORDS.min || words > SUMMARY_WORDS.max)
    .map(({ id, words }) => `${id} summary has ${words} words`);
}

/** A domain has `submap: true` if and only if `submaps/<domain-id>/` exists (`folders`). */
export function submapFlagViolations(domains: readonly Domain[], folders: readonly string[]): string[] {
  const out: string[] = [];
  const present = new Set(folders);
  const ids = new Set(domains.map((d) => d.id));
  for (const domain of domains) {
    if (domain.submap === true && !present.has(domain.id)) out.push(`${domain.id} has submap: true but no submaps/${domain.id}/`);
    if (domain.submap !== true && present.has(domain.id)) out.push(`submaps/${domain.id}/ exists but ${domain.id} has no submap: true`);
  }
  for (const folder of present) if (!ids.has(folder)) out.push(`submaps/${folder}/ is not a domain`);
  return out;
}

/** Registers the integrity suite for one parsed sub-map. */
export function describeSubmapIntegrity(sp: SubmapPack, theme: ThemeColours | undefined): void {
  describe(`${sp.world} sub-map ${sp.domainId}`, () => {
    it("has unique district ids that equal the district feature ids", () => {
      expect(submapIdIntegrity(sp)).toEqual([]);
    });

    it("names only layers it declares (unique layer ids, outline-<layer> outlines)", () => {
      expect(submapLayerIntegrity(sp)).toEqual([]);
    });

    it("has no two districts of the same layer overlapping (other layers may)", () => {
      expect(submapOverlapViolations(sp)).toEqual([]);
    });

    it(`never gives neighbouring districts of a layer the same colour`, () => {
      expect(submapNeighbourColourClashes(sp)).toEqual([]);
    });

    it(`marks only districts under ${MAX_TINY_LAYER_FRACTION * 100} % of their layer tiny`, () => {
      expect(submapTinyViolations(sp)).toEqual([]);
    });

    it("gives every district a 40–120 word summary", () => {
      expect(submapSummaryViolations(sp)).toEqual([]);
    });

    if (theme) {
      it(`colours districts with theme palette tokens outside the ${RED_BAND_DEG}° red band`, () => {
        expect(submapThemeColourViolations(sp, theme)).toEqual([]);
      });
    }
  });
}

/**
 * Registers the sub-map suite for one world: the flag <=> folder rule, both files per folder,
 * and `describeSubmapIntegrity` for every flagged domain. `files` maps a folder (domain id)
 * to the files found in it; a world with no sub-maps passes with an empty map.
 */
export function describeWorldSubmaps(pack: WorldPack, files: ReadonlyMap<string, Partial<SubmapPackFiles>>): void {
  const flagged = pack.domains.filter((d) => d.submap === true).map((d) => d.id);
  describe(`${pack.folder} sub-maps (${flagged.length} flagged)`, () => {
    it("sets submap: true on a domain if and only if submaps/<domain-id>/ exists", () => {
      expect(submapFlagViolations(pack.domains, [...files.keys()])).toEqual([]);
    });

    it.each([...files.keys()])("ships submap.json and map.geojson in submaps/%s/", (domainId) => {
      expect(files.get(domainId)?.submap).toBeTypeOf("string");
      expect(files.get(domainId)?.map).toBeTypeOf("string");
    });
  });
  const theme = themeColours(pack.manifest.theme);
  for (const domainId of flagged) {
    const found = files.get(domainId);
    if (found?.submap === undefined || found.map === undefined) continue; // reported above
    describeSubmapIntegrity(parseSubmapPack(pack.folder, domainId, { submap: found.submap, map: found.map }), theme);
  }
}

/**
 * Groups `import.meta.glob` results for `<prefix><domain-id>/{submap.json,map.geojson}` by
 * folder. Keys outside `prefix` are ignored.
 */
export function submapFilesByFolder(prefix: string, globbed: Record<string, string>): Map<string, Partial<SubmapPackFiles>> {
  const out = new Map<string, Partial<SubmapPackFiles>>();
  for (const [path, text] of Object.entries(globbed)) {
    if (!path.startsWith(prefix)) continue;
    const match = /^([^/]+)\/(submap\.json|map\.geojson)$/.exec(path.slice(prefix.length));
    if (!match) continue;
    const entry = out.get(match[1]) ?? {};
    if (match[2] === "submap.json") out.set(match[1], { ...entry, submap: text });
    else out.set(match[1], { ...entry, map: text });
  }
  return out;
}
