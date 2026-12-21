// Integrity of the real Battleworld data pack (public/data/battleworld/) against the
// ARCHITECTURE.md §3 "Geometry invariants". Files are read as raw text (Vite `?raw`) so this
// stays inside the app tsconfig without Node types.
import { geoArea, geoContains, geoDistance } from "d3-geo";
import type { Feature, FeatureCollection, Geometry, Position } from "geojson";
import { describe, expect, it } from "vitest";
import domainsRaw from "../../public/data/battleworld/domains.json?raw";
import mapRaw from "../../public/data/battleworld/map.geojson?raw";
import { rewindForD3 } from "../geo/winding";
import { DomainsFileSchema, PlanetFeatureCollectionSchema } from "./schema";
import type { Domain } from "./schema";

const HEMISPHERE = 2 * Math.PI;
const GRID_STEP_DEG = 0.5;
const MAX_OVERLAP_FRACTION = 0.0001; // 0.01 % of the smaller polygon
const WALL_CENTER_TOLERANCE_DEG = 1;
const OVERLAP_TEST_TIMEOUT_MS = 60_000; // grid sampling grows with the pack (about 5 s for 14 domains)
const SUMMARY_WORDS = { min: 40, max: 120 };
const LEGEND_SIZE = 41;
const NEIGHBOUR_DISTANCE_DEG = 0.2; // borders this close count as shared for the colour rule
/** AESTHETICS.md §2 red band: no domain fill within this many degrees of hue of `accent`. */
const RED_BAND_DEG = 25;
/** PRD §2 tiny domains: exactly these carry `tiny: true`. */
const TINY_IDS = ["spider-island", "marville", "the-eye-of-agamotto", "manhattan", "hala-field"];
const DEG = Math.PI / 180;

/**
 * The `domain-1…12` fill tokens of src/index.css (AESTHETICS.md §2), in token order. Kept as a
 * literal because Vitest stubs every CSS import (even `?raw`) to "": change both together.
 */
const DOMAIN_PALETTE = [
  "#2b9440", "#0e9470", "#0e8f8f", "#1890b4", "#2b7bd4", "#3f57d6",
  "#6447c9", "#8b3fc4", "#b13bb3", "#d2428f", "#bd7a12", "#7f9119",
];
/** The `accent` token: selection, the selection pulse and The Shield. */
const ACCENT = "#e10600";

/** HSL hue (degrees, 0–360) of a `#rrggbb` colour; greys report 0. */
function hueOf(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const delta = max - Math.min(r, g, b);
  if (delta === 0) return 0;
  const sector = max === r ? ((g - b) / delta + 6) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
  return sector * 60;
}

/** Shortest distance between two hues on the colour wheel. */
function hueDistance(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return Math.min(d, 360 - d);
}

/** PRD §2 legend slugs, indexed by `legendNumber - 1`. */
const PRD_SLUGS = [
  "greenland", "dystopia", "domain-of-apocalypse", "egyptia", "technopolis", "valley-of-doom", "spider-island",
  "the-regency", "king-james-england", "weirdworld", "kun-lun", "utopolis", "new-mars", "doomgard",
  "higher-avalon", "arachnia", "marville", "the-eye-of-agamotto", "doomstadt", "manhattan", "the-city",
  "the-warzone", "new-quack-city", "the-far-east", "valley-of-flame", "the-hydra-empire", "2099", "hala-field",
  "the-monarchy-of-m", "sentinel-territories", "the-wastelands", "mutopia", "westchester", "killville", "arcadia",
  "bar-sinister", "limbo", "the-deadlands", "perfection", "new-xandar", "the-shield",
];

const domainsParse = DomainsFileSchema.safeParse(JSON.parse(domainsRaw));
const mapParse = PlanetFeatureCollectionSchema.safeParse(JSON.parse(mapRaw));
if (!domainsParse.success || !mapParse.success) {
  throw new Error("The data pack does not match the zod contract; see the schema tests below.");
}
const domains: Domain[] = domainsParse.data.domains;
const features: Feature[] = rewindForD3(mapParse.data as FeatureCollection).features;
const claimed = features.filter((f) => f.properties?.kind !== "unclaimed");
const areaFeatures = features.filter((f) => f.properties?.kind !== "wall");

type PolygonRings = Position[][];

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

function featureId(feature: Feature): string {
  return String(feature.id);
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

describe("Battleworld data pack: contract", () => {
  it("domains.json matches DomainsFileSchema", () => {
    expect(domainsParse.success).toBe(true);
  });

  it("map.geojson matches PlanetFeatureCollectionSchema", () => {
    expect(mapParse.success).toBe(true);
  });

  it("has no duplicate domain ids, feature ids or legend numbers", () => {
    const domainIds = domains.map((d) => d.id);
    const featureIds = features.map(featureId);
    const legend = domains.map((d) => d.legendNumber);
    expect(new Set(domainIds).size).toBe(domainIds.length);
    expect(new Set(featureIds).size).toBe(featureIds.length);
    expect(new Set(legend).size).toBe(legend.length);
  });

  it("uses the PRD §2 slug for every legend number, and legend numbers run 1..n without gaps", () => {
    for (const domain of domains) expect(domain.id).toBe(PRD_SLUGS[domain.legendNumber - 1]);
    const legend = domains.map((d) => d.legendNumber).sort((a, b) => a - b);
    expect(legend).toEqual(legend.map((_, i) => i + 1));
  });

  it("pairs every claimed feature with exactly one domain of the same kind, and vice versa", () => {
    const claimedIds = claimed.map(featureId).sort();
    expect(domains.map((d) => d.id).sort()).toEqual(claimedIds);
    for (const feature of claimed) {
      const domain = domains.find((d) => d.id === featureId(feature));
      expect(domain?.kind, featureId(feature)).toBe(feature.properties?.kind);
    }
  });
});

describe("Battleworld data pack: geometry invariants", () => {
  it("every polygon has a d3 geoArea below 2π after rewinding", () => {
    for (const feature of areaFeatures) {
      for (const rings of polygonsOf(feature.geometry)) {
        const area = geoArea({ type: "Polygon", coordinates: rings });
        expect(area, featureId(feature)).toBeGreaterThan(0);
        expect(area, featureId(feature)).toBeLessThan(HEMISPHERE);
      }
    }
  });

  it("every center lies inside its geometry (walls: within 1° of the line)", () => {
    const byId = new Map(features.map((f) => [featureId(f), f]));
    for (const domain of domains) {
      const feature = byId.get(domain.id);
      expect(feature, domain.id).toBeDefined();
      if (!feature) continue;
      const point: [number, number] = [domain.center.lon, domain.center.lat];
      if (domain.kind === "wall") {
        expect(distanceToLinesDeg(point, linesOf(feature.geometry)), domain.id).toBeLessThanOrEqual(
          WALL_CENTER_TOLERANCE_DEG,
        );
      } else {
        expect(geoContains(feature, point), domain.id).toBe(true);
      }
    }
  });

  it("no two land polygons overlap by more than 0.01 % of the smaller one (0.5° grid)", () => {
    const sampled = areaFeatures.map((f) => ({
      id: featureId(f),
      area: polygonsOf(f.geometry).reduce((sum, rings) => sum + geoArea({ type: "Polygon", coordinates: rings }), 0),
      cells: sampleCells(f),
    }));
    const overlaps: string[] = [];
    for (let i = 0; i < sampled.length; i++) {
      for (let j = i + 1; j < sampled.length; j++) {
        const [a, b] = [sampled[i], sampled[j]];
        let shared = 0;
        for (const cell of a.cells) if (b.cells.has(cell)) shared += cellArea(cellLat(cell));
        if (shared > MAX_OVERLAP_FRACTION * Math.min(a.area, b.area)) overlaps.push(`${a.id} / ${b.id}`);
      }
    }
    expect(overlaps).toEqual([]);
  }, OVERLAP_TEST_TIMEOUT_MS);
});

describe("Battleworld data pack: lore fields", () => {
  it("every summary is 40–120 words", () => {
    for (const domain of domains) {
      const words = domain.summary.trim().split(/\s+/).length;
      expect(words, domain.id).toBeGreaterThanOrEqual(SUMMARY_WORDS.min);
      expect(words, domain.id).toBeLessThanOrEqual(SUMMARY_WORDS.max);
    }
  });

  it("every domain carries a loreStatus", () => {
    for (const domain of domains) {
      expect(["unverified", "verified"], domain.id).toContain(domain.loreStatus);
    }
  });
});

describe("Battleworld data pack: colours (AESTHETICS.md §2)", () => {
  const regions = domains.filter((d) => d.kind === "region");

  it("defines a palette of at least 12 domain tokens, none of them in the red band", () => {
    expect(DOMAIN_PALETTE.length).toBeGreaterThanOrEqual(12);
    expect(new Set(DOMAIN_PALETTE).size).toBe(DOMAIN_PALETTE.length);
    for (const token of DOMAIN_PALETTE) {
      expect(hueDistance(hueOf(token), hueOf(ACCENT)), token).toBeGreaterThan(RED_BAND_DEG);
    }
  });

  it("colours every region with a domain palette token", () => {
    for (const domain of regions) expect(DOMAIN_PALETTE, domain.id).toContain(domain.color.toLowerCase());
  });

  it(`never fills a region with a hue within ${RED_BAND_DEG}° of the accent (red stays exclusive)`, () => {
    for (const domain of regions) {
      expect(hueDistance(hueOf(domain.color), hueOf(ACCENT)), domain.id).toBeGreaterThan(RED_BAND_DEG);
    }
  });

  it("draws the wall in the accent colour", () => {
    const walls = domains.filter((d) => d.kind === "wall");
    expect(walls.map((d) => d.id)).toEqual(["the-shield"]);
    for (const wall of walls) expect(wall.color.toLowerCase(), wall.id).toBe(ACCENT);
  });
});

describe("Battleworld data pack: completeness", () => {
  it(`has exactly ${LEGEND_SIZE} domains whose legend numbers cover 1..${LEGEND_SIZE}`, () => {
    expect(domains).toHaveLength(LEGEND_SIZE);
    const legend = domains.map((d) => d.legendNumber).sort((a, b) => a - b);
    expect(legend).toEqual(Array.from({ length: LEGEND_SIZE }, (_, i) => i + 1));
  });

  it("marks exactly the 5 PRD tiny domains with tiny: true", () => {
    const tiny = domains.filter((d) => d.tiny === true).map((d) => d.id);
    expect(tiny.sort()).toEqual([...TINY_IDS].sort());
  });

  it(`never gives two regions whose borders come within ${NEIGHBOUR_DISTANCE_DEG}° the same color`, () => {
    const colorOf = new Map(domains.map((d) => [d.id, d.color]));
    const outlines = features.filter((f) => f.properties?.kind === "region").map(outlineOf);
    const clashes: string[] = [];
    for (let i = 0; i < outlines.length; i++) {
      for (let j = i + 1; j < outlines.length; j++) {
        const [a, b] = [outlines[i], outlines[j]];
        if (colorOf.get(a.id) !== colorOf.get(b.id)) continue;
        if (bordersWithin(a, b, NEIGHBOUR_DISTANCE_DEG)) clashes.push(`${a.id} / ${b.id} (${String(colorOf.get(a.id))})`);
      }
    }
    expect(clashes).toEqual([]);
  });
});
