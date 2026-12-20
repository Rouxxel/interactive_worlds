// Synthetic in-memory images only: the reference map is local-only and never read in tests.
import { describe, expect, it } from "vitest";
import {
  extractFeatures,
  parseSeeds,
  ringArea,
  simplifyLine,
  traceWall,
  type ExtractedFeature,
  type PixelToLonLat,
  type Point,
  type RgbaImage,
  type SeedEntry,
} from "./trace.ts";

type Rgb = [number, number, number];

const RED: Rgb = [210, 45, 40];
const GREEN: Rgb = [40, 170, 70];
const WATER: Rgb = [60, 160, 205];
const WALL: Rgb = [200, 190, 70];

function paint(width: number, height: number, colourAt: (x: number, y: number) => Rgb): RgbaImage {
  const data = new Uint8Array(4 * width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = colourAt(x, y);
      data.set([r, g, b, 255], 4 * (y * width + x));
    }
  }
  return { width, height, data };
}

/** The whole image is the map: x 0..width -> lon -180..180, y 0..height -> lat 90..-90. */
const linear =
  (width: number, height: number): PixelToLonLat =>
  ([x, y]) => [(x / width) * 360 - 180, 90 - (y / height) * 180];

const region = (id: string, seeds: Point[], tolerance = 14): SeedEntry => ({ id, kind: "region", tolerance, seeds });

/** Rings of a Polygon or MultiPolygon, one array of rings per part. */
function polygonsOf(geometry: ExtractedFeature["geometry"]): Point[][][] {
  if (geometry.type === "Polygon") return [geometry.coordinates as Point[][]];
  if (geometry.type === "MultiPolygon") return geometry.coordinates as Point[][][];
  throw new Error(`not a polygon: ${geometry.type}`);
}

/** Planar area in square degrees (exteriors counter-clockwise, holes clockwise). */
const area = (geometry: ExtractedFeature["geometry"]) =>
  polygonsOf(geometry)
    .flat()
    .reduce((sum, ring) => sum + ringArea(ring), 0);

describe("extractFeatures", () => {
  const W = 200;
  const H = 100;

  it.each([1, 2])("splits a two-colour image into two polygons of the right area (scale %i)", (scale) => {
    const img = paint(W, H, (x) => (x < W / 2 ? RED : GREEN));
    const { collection } = extractFeatures(img, [region("west", [[50, 50]]), region("east", [[150, 50]])], linear(W, H), {
      scale,
    });
    expect(collection.features.map((f) => [f.id, f.properties.kind, f.geometry.type])).toEqual([
      ["west", "region", "Polygon"],
      ["east", "region", "Polygon"],
    ]);
    const expected = 180 * 180;
    for (const feature of collection.features) {
      expect(Math.abs(area(feature.geometry) - expected) / expected).toBeLessThan(0.05);
      // RFC 7946: exterior rings counter-clockwise.
      const [[exterior]] = polygonsOf(feature.geometry);
      expect(ringArea(exterior)).toBeGreaterThan(0);
      expect(exterior[0]).toEqual(exterior[exterior.length - 1]);
    }
  });

  it("returns an edge-split blob as a MultiPolygon clipped at +-180", () => {
    const inBlob = (x: number, y: number) => y >= 30 && y < 70 && (x < 30 || x >= W - 30);
    const img = paint(W, H, (x, y) => (inBlob(x, y) ? RED : WATER));
    const { collection } = extractFeatures(img, [region("split", [[10, 50], [W - 10, 50]])], linear(W, H));
    const [feature] = collection.features;
    expect(feature.geometry.type).toBe("MultiPolygon");
    const parts = polygonsOf(feature.geometry);
    expect(parts).toHaveLength(2);
    const lons = parts.map((part) => part[0].map(([lon]) => lon));
    expect(lons.map((l) => Math.min(...l)).sort((a, b) => a - b)[0]).toBe(-180);
    expect(lons.map((l) => Math.max(...l)).sort((a, b) => b - a)[0]).toBe(180);
    for (const l of lons) expect(Math.max(...l) - Math.min(...l)).toBeLessThan(60);
    // Each part: 30 x 40 px = 54 deg x 72 deg.
    const expected = 54 * 72;
    for (const part of parts) expect(Math.abs(ringArea(part[0]) - expected) / expected).toBeLessThan(0.05);
  });

  it("traces a wall stroke as a LineString and keeps it out of the regions", () => {
    const img = paint(W, H, (_, y) => (y >= 48 && y < 54 ? WALL : y < 48 ? RED : GREEN));
    const wall: SeedEntry = { id: "wall", kind: "wall", tolerance: 20, seeds: [[100, 50]] };
    const { collection, stats } = extractFeatures(
      img,
      [region("north", [[100, 20]]), wall, region("south", [[100, 80]])],
      linear(W, H),
    );
    expect(collection.features.map((f) => f.id)).toEqual(["north", "wall", "south"]);
    const line = collection.features[1];
    expect(line.properties.kind).toBe("wall");
    if (line.geometry.type !== "LineString") throw new Error(`expected a LineString, got ${line.geometry.type}`);
    const coords = line.geometry.coordinates as Point[];
    expect(coords[0][0]).toBe(-180);
    expect(coords[coords.length - 1][0]).toBeGreaterThan(177);
    for (const [, lat] of coords) expect(Math.abs(lat - (90 - (51 / H) * 180))).toBeLessThan(1);
    expect(stats.every((s) => s.warnings.length === 0)).toBe(true);
  });

  it("names the entry whose seed is not on land", () => {
    const img = paint(W, H, () => WATER);
    expect(() => extractFeatures(img, [region("lost", [[100, 50]])], linear(W, H))).toThrow(/lost/);
  });
});

describe("traceWall", () => {
  it("follows a gently sloped stroke across a gap", () => {
    const strokeY = (x: number) => 40 + x * 0.1;
    const img = paint(300, 100, (x, y) =>
      Math.abs(y - strokeY(x)) < 3 && (x < 140 || x > 170) ? WALL : WATER,
    );
    const line = traceWall(img, [20, 42], 20);
    expect(line[0][0]).toBe(0);
    expect(line[line.length - 1][0]).toBeGreaterThan(290);
    for (const [x, y] of line) expect(Math.abs(y - strokeY(x))).toBeLessThan(2);
  });
});

describe("simplifyLine", () => {
  it("drops points within the tolerance and keeps corners", () => {
    const pts: Point[] = [[0, 0], [1, 0.01], [2, 0], [2, 1], [2.02, 2]];
    expect(simplifyLine(pts, 0.1)).toEqual([[0, 0], [2, 0], [2.02, 2]]);
  });
});

describe("parseSeeds", () => {
  const ok = { scale: 2, features: [{ id: "a", kind: "region", tolerance: 10, seeds: [[1, 2]] }] };

  it("accepts a valid file", () => {
    expect(parseSeeds(ok).features[0].id).toBe("a");
  });

  it.each([
    ["a duplicate id", { ...ok, features: [...ok.features, ...ok.features] }, /duplicate/],
    ["an unknown kind", { ...ok, features: [{ ...ok.features[0], kind: "lake" }] }, /kind/],
    ["a bad unclaimed id", { ...ok, features: [{ ...ok.features[0], kind: "unclaimed" }] }, /unclaimed-<n>/],
    ["a missing seed", { ...ok, features: [{ ...ok.features[0], seeds: [] }] }, /seeds/],
    ["a bad scale", { ...ok, scale: 0 }, /scale/],
  ])("rejects %s", (_, value, message) => {
    expect(() => parseSeeds(value)).toThrow(message);
  });
});
