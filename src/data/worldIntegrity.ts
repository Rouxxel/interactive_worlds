// Test-only: the integrity checks every world pack must pass (ARCHITECTURE.md §3 "Geometry
// invariants" and §5.6). Generic over worlds: legend size, tiny ids and walls come from the
// pack itself, never from a hard-coded list. Each check is a pure function that returns its
// violations (empty = pass), so a test can also prove that a broken pack is caught.
// `describeWorldIntegrity` registers the Vitest suite for one pack. Never imported by the app.
import { geoArea, geoContains, geoDistance } from "d3-geo";
import type { Feature, FeatureCollection, Geometry, Position } from "geojson";
import { describe, expect, it } from "vitest";
import { rewindForD3 } from "../geo/winding";
import { DomainsFileSchema, PlanetFeatureCollectionSchema, WorldManifestSchema } from "./schema";
import type { Domain, WorldManifest } from "./schema";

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
  return pack.features.filter((f) => kindOf(f) === "region" || kindOf(f) === "unclaimed");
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
      const distance = distanceToLinesDeg(point, linesOf(feature.geometry));
      if (distance > WALL_CENTER_TOLERANCE_DEG) out.push(`${domain.id} center is ${distance.toFixed(2)}° off its wall`);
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
