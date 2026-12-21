// Synthetic in-memory images only: the reference map is local-only and never read in tests.
import { resolve } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_WORLD,
  cropImage,
  decodePng,
  extractFeatures,
  extractSubmapFeatures,
  findReference,
  parseExtractArgs,
  parseSeeds,
  parseSubmapConfig,
  parseWorldArgs,
  planarPixelMapping,
  ringArea,
  simplifyLine,
  traceWall,
  worldPaths,
  type ExtractedFeature,
  type PixelToLonLat,
  type Point,
  type RgbaImage,
  type SeedEntry,
  type SubmapConfig,
} from "./trace.ts";

type Rgb = [number, number, number];

const RED: Rgb = [210, 45, 40];
const GREEN: Rgb = [40, 170, 70];
const WATER: Rgb = [60, 160, 205];
const WALL: Rgb = [200, 190, 70];
const BLACK: Rgb = [0, 0, 0];
const GREY: Rgb = [150, 150, 150];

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

const labelAt = (result: ReturnType<typeof extractFeatures>, x: number, y: number) => result.labels[y * result.width + x];

function labelsIn(result: ReturnType<typeof extractFeatures>, x0: number, x1: number, y0: number, y1: number): number[] {
  const out: number[] = [];
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) out.push(labelAt(result, x, y));
  return out;
}

/** Every [x, y] position nested in a Polygon or MultiPolygon coordinates array. */
function positionTuples(value: unknown): Point[] {
  if (!Array.isArray(value)) return [];
  if (value.length === 2 && typeof value[0] === "number" && typeof value[1] === "number") return [value as Point];
  return value.flatMap((entry) => positionTuples(entry));
}

function ringContains([px, py]: Point, ring: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Point-in-polygon test for one planar Polygon coordinate array, holes excluded. */
function polygonContains(point: Point, polygon: number[][][]): boolean {
  if (!ringContains(point, polygon[0])) return false;
  return !polygon.slice(1).some((hole) => ringContains(point, hole));
}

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

  it("turns masked label art into water instead of region land", () => {
    const width = 100;
    const height = 80;
    const img = paint(width, height, (x, y) => {
      if (x >= 20 && x < 50 && y >= 20 && y < 50) return RED;
      if (x >= 50 && x < 75 && y >= 30 && y < 38) return GREY; // a wide arrow shaft into the sea
      return WATER;
    });
    const seeds = [region("red", [[30, 30]])];
    const arrowMask: Point[] = [[48, 28], [76, 28], [76, 40], [48, 40]];

    const unmasked = extractFeatures(img, seeds, linear(width, height), { openRadius: 1 });
    const masked = extractFeatures(img, seeds, linear(width, height), { openRadius: 1, masks: [arrowMask] });

    expect(labelsIn(unmasked, 50, 74, 30, 37).every((label) => label === 0)).toBe(true);
    expect(labelsIn(masked, 50, 74, 30, 37).every((label) => label === -1)).toBe(true);
  });

  it("closes a dark border gap by absorbing it into the nearest regions", () => {
    const width = 100;
    const height = 80;
    const img = paint(width, height, (x, y) => {
      if (y >= 20 && y < 60) {
        if (x >= 15 && x < 40) return RED;
        if (x >= 40 && x < 52) return BLACK;
        if (x >= 52 && x < 77) return GREEN;
      }
      return WATER;
    });
    const seeds = [region("red", [[20, 40]]), region("green", [[70, 40]])];
    const options = { fillNeutralSteps: 0 }; // keep the pre-absorption fill from crossing the stripe

    const unabsorbed = extractFeatures(img, seeds, linear(width, height), { ...options, absorbPx: 0 });
    const absorbed = extractFeatures(img, seeds, linear(width, height), { ...options, absorbPx: 16 });

    expect(labelsIn(unabsorbed, 40, 51, 25, 55).every((label) => label === -1)).toBe(true);
    expect(labelsIn(absorbed, 40, 51, 25, 55).every((label) => label >= 0)).toBe(true);
    expect(labelAt(absorbed, 44, 40)).toBe(0);
    expect(labelAt(absorbed, 48, 40)).toBe(1);
  });

  it("splits a small enclosed water pocket between the regions around it", () => {
    const width = 100;
    const height = 80;
    const img = paint(width, height, (x, y) => (Math.hypot(x - 50, y - 40) < 7 ? WATER : x < 50 ? RED : GREEN));
    const seeds = [region("red", [[20, 40]]), region("green", [[80, 40]])];

    const kept = extractFeatures(img, seeds, linear(width, height), { absorbPx: 0, lakeMaxPx: 0 });
    const filled = extractFeatures(img, seeds, linear(width, height), { absorbPx: 0, lakeMaxPx: 4000 });

    expect(labelAt(kept, 47, 40)).toBe(-1);
    expect(labelAt(kept, 53, 40)).toBe(-1);
    expect(labelAt(filled, 47, 40)).toBe(0);
    expect(labelAt(filled, 53, 40)).toBe(1);
  });

  it("adds a coloured offshore islet to its matching region and reports a tiny one as dropped", () => {
    const width = 100;
    const height = 80;
    const img = paint(width, height, (x, y) => {
      if (x >= 20 && x < 35 && y >= 20 && y < 45) return RED;
      if (x >= 55 && x < 60 && y >= 30 && y < 35) return RED;
      if (x >= 70 && x < 72 && y >= 50 && y < 52) return RED;
      return WATER;
    });

    const result = extractFeatures(img, [region("red", [[25, 30]])], linear(width, height));

    expect(result.islets).toHaveLength(2);
    expect(result.islets[0]).toMatchObject({ id: "red", sizePx: 25, pixel: [58, 33] });
    expect(result.islets[0].reason).toMatch(/^colour/);
    expect(result.islets[1]).toMatchObject({ id: null, sizePx: 4, reason: "too small" });
    expect(labelAt(result, 57, 32)).toBe(0);
    expect(labelAt(result, 70, 51)).toBe(-1);
    expect(result.collection.features[0].geometry.type).toBe("MultiPolygon");
  });

  it("keeps a narrow water channel open when the graticule lines are known", () => {
    const width = 100;
    const height = 80;
    const img = paint(width, height, (x, y) => {
      if (y >= 15 && y < 65) {
        if (x >= 10 && x < 39) return RED;
        if (x >= 42 && x < 70) return GREEN;
      }
      return WATER;
    });
    const seeds = [region("red", [[20, 40]]), region("green", [[55, 40]])];

    const withoutGrid = extractFeatures(img, seeds, linear(width, height), { absorbPx: 16 });
    const withGrid = extractFeatures(img, seeds, linear(width, height), {
      absorbPx: 16,
      gridLines: [[[5, 40], [95, 40]]], // the channel stays open even where a graticule line crosses it
      gridBandPx: 4,
    });

    for (const y of [20, 40, 60]) expect(labelAt(withoutGrid, 40, y)).toBeGreaterThanOrEqual(0);
    for (const y of [20, 40, 60]) expect(labelAt(withGrid, 40, y)).toBe(-1);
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

  it("accepts optional label masks and rejects malformed ones", () => {
    const mask = { note: "arrow over water", polygon: [[0, 0], [4, 0], [4, 4]] };
    expect(parseSeeds({ ...ok, masks: [mask] }).masks).toHaveLength(1);
    expect(() => parseSeeds({ ...ok, masks: [{ polygon: [[0, 0], [4, 0]] }] })).toThrow(/masks\[0\]/);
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

describe("parseWorldArgs", () => {
  it("defaults to battleworld and keeps the command arguments", () => {
    expect(parseWorldArgs(["extract", "--all", "--out", "x.json"])).toEqual({
      world: DEFAULT_WORLD,
      rest: ["extract", "--all", "--out", "x.json"],
    });
    expect(DEFAULT_WORLD).toBe("battleworld");
  });

  it.each([
    ["before the command", ["--world", "other-world", "calibrate", "--max-residual", "3"]],
    ["after the command", ["calibrate", "--max-residual", "3", "--world", "other-world"]],
    ["in --world= form", ["calibrate", "--world=other-world", "--max-residual", "3"]],
  ])("takes --world %s out of argv", (_, argv) => {
    expect(parseWorldArgs(argv)).toEqual({ world: "other-world", rest: ["calibrate", "--max-residual", "3"] });
  });

  it.each([
    ["a missing slug", ["calibrate", "--world"], /needs a slug/],
    ["an empty slug", ["--world=", "calibrate"], /needs a slug/],
    ["a path as slug", ["--world", "../battleworld", "calibrate"], /invalid slug/],
    ["an uppercase slug", ["--world", "BattleWorld", "calibrate"], /invalid slug/],
    ["a repeated flag", ["--world", "a", "--world", "b", "calibrate"], /more than once/],
  ])("rejects %s", (_, argv, message) => {
    const result = parseWorldArgs(argv);
    expect("error" in result && result.error).toMatch(message);
  });
});

describe("worldPaths / findReference", () => {
  const root = resolve("/repo");
  const paths = worldPaths("new-world", root);

  it("puts calibration, seeds and sub-map configs in tools/trace/worlds/<slug>/", () => {
    expect(paths.dir).toBe(resolve(root, "tools/trace/worlds/new-world"));
    expect(paths.calibration).toBe(resolve(root, "tools/trace/worlds/new-world/calibration.json"));
    expect(paths.seeds).toBe(resolve(root, "tools/trace/worlds/new-world/seeds.json"));
    expect(paths.submaps).toBe(resolve(root, "tools/trace/worlds/new-world/submaps"));
  });

  it("looks for the reference as jpeg, then jpg, then png", () => {
    expect(paths.referenceCandidates).toEqual(
      ["jpeg", "jpg", "png"].map((ext) => resolve(root, `documentation/references/new-world.${ext}`)),
    );
  });

  it("returns the first existing reference, or null", () => {
    const [jpeg, jpg, png] = paths.referenceCandidates;
    expect(findReference(paths, (p) => p === jpg || p === png)).toBe(jpg);
    expect(findReference(paths, (p) => p === png)).toBe(png);
    expect(findReference(paths, (p) => p === jpeg || p === png)).toBe(jpeg);
    expect(findReference(paths, () => false)).toBeNull();
  });
});

describe("parseExtractArgs", () => {
  it("parses a sub-map extraction with --out", () => {
    expect(parseExtractArgs(["--submap", "manhattan", "--out", "draft.geojson"])).toEqual({
      all: false,
      id: undefined,
      submap: "manhattan",
      out: "draft.geojson",
    });
    expect(parseExtractArgs(["--submap=manhattan", "--out=draft.geojson"])).toMatchObject({
      submap: "manhattan",
      out: "draft.geojson",
    });
  });

  it("still parses a single id and --all", () => {
    expect(parseExtractArgs(["doomstadt"])).toMatchObject({ all: false, id: "doomstadt" });
    expect(parseExtractArgs(["--all"])).toMatchObject({ all: true });
  });

  it.each([
    ["a missing sub-map id", ["--submap"], /needs a domain id/],
    ["an invalid sub-map id", ["--submap", "../manhattan"], /invalid slug/],
    ["conflicting modes", ["--all", "--submap", "manhattan"], /exactly one/],
    ["two positional ids", ["doomstadt", "manhattan"], /exactly one/],
    ["a missing output path", ["--all", "--out"], /needs a path/],
    ["an unknown option", ["--all", "--wat"], /unknown extract option/],
  ])("rejects %s", (_, argv, message) => {
    const result = parseExtractArgs(argv);
    expect("error" in result && result.error).toMatch(message);
  });
});

describe("sub-map config, crop and planar mapping", () => {
  const validConfig: SubmapConfig = {
    domainId: "manhattan",
    crop: { x: 10, y: 20, width: 200, height: 100 },
    layers: [
      {
        id: "surface",
        seeds: {
          west: { x: 30, y: 40, tolerance: 10 },
          east: { x: 150, y: 40, tolerance: 10 },
        },
      },
      { id: "below", seeds: { cave: { x: 80, y: 90, tolerance: 8 } } },
    ],
    masks: [{ note: "test arrow", polygon: [[10, 20], [30, 20], [30, 30]] }],
  };

  it("accepts the ARCHITECTURE §6.8 config shape", () => {
    const parsed = parseSubmapConfig(validConfig);
    expect(parsed.domainId).toBe("manhattan");
    expect(parsed.layers.map((layer) => layer.id)).toEqual(["surface", "below"]);
  });

  it.each([
    ["a bad crop", { ...validConfig, crop: { x: -1, y: 20, width: 200, height: 100 } }, /crop x\/y/],
    ["no layers", { ...validConfig, layers: [] }, /layers/],
    ["a duplicate district", {
      ...validConfig,
      layers: [validConfig.layers[0], { id: "below", seeds: { west: { x: 80, y: 90, tolerance: 8 } } }],
    }, /duplicate district/],
    ["a bad tolerance", {
      ...validConfig,
      layers: [{ id: "surface", seeds: { west: { x: 30, y: 40, tolerance: 0 } } }],
    }, /tolerance/],
    ["a malformed mask", { ...validConfig, masks: [{ polygon: [[10, 20], [30, 20]] }] }, /masks\[0\]/],
  ])("rejects %s", (_, value, message) => {
    expect(() => parseSubmapConfig(value)).toThrow(message);
  });

  it("copies exactly the configured crop rectangle", () => {
    const img = paint(4, 3, (x, y) => [x * 40, y * 80, 10]);
    const cropped = cropImage(img, { x: 1, y: 1, width: 2, height: 2 });
    expect([cropped.width, cropped.height]).toEqual([2, 2]);
    expect(Array.from({ length: 8 }, (_, i) => cropped.data[i])).toEqual([40, 80, 10, 255, 80, 80, 10, 255]);
    expect(() => cropImage(img, { x: 3, y: 1, width: 2, height: 1 })).toThrow(/outside the reference/);
  });

  it("scales the longer crop side to 1000 and keeps y pointing down", () => {
    const wide = planarPixelMapping({ x: 10, y: 20, width: 200, height: 100 });
    expect(wide([0, 0])).toEqual([0, 0]);
    expect(wide([200, 100])).toEqual([1000, 500]);
    expect(wide([20, 40])).toEqual([100, 200]);

    const tall = planarPixelMapping({ x: 0, y: 0, width: 200, height: 400 });
    expect(tall([200, 400])).toEqual([500, 1000]);
  });
});

describe("extractSubmapFeatures", () => {
  const crop = { x: 50, y: 40, width: 200, height: 100 };
  const img = paint(300, 200, (x, y) => {
    const xx = x - crop.x;
    const yy = y - crop.y;
    if (xx >= 20 && xx < 95 && yy >= 20 && yy < 80) {
      if (xx >= 30 && xx < 80 && yy >= 45 && yy < 50) return GREY; // label/arrow art across the west district
      return RED;
    }
    if (xx >= 95 && xx < 105 && yy >= 20 && yy < 80) return BLACK;
    if (xx >= 105 && xx < 180 && yy >= 20 && yy < 80) return GREEN;
    return WATER;
  });
  const config: SubmapConfig = {
    domainId: "test-domain",
    crop,
    layers: [
      {
        id: "surface",
        seeds: {
          west: { x: crop.x + 50, y: crop.y + 50, tolerance: 14 },
          east: { x: crop.x + 150, y: crop.y + 50, tolerance: 14 },
        },
      },
    ],
    masks: [
      {
        note: "grey arrow in reference pixels",
        polygon: [
          [crop.x + 25, crop.y + 40],
          [crop.x + 85, crop.y + 40],
          [crop.x + 85, crop.y + 55],
          [crop.x + 25, crop.y + 55],
        ],
      },
    ],
  };

  it("writes district features and a layer outline in planar crop coordinates", () => {
    const { collection } = extractSubmapFeatures(img, config);
    expect(collection.features.map((feature) => [feature.id, feature.properties.kind, feature.properties.layer])).toEqual([
      ["west", "district", "surface"],
      ["east", "district", "surface"],
      ["outline-surface", "outline", "surface"],
    ]);
    const outline = collection.features[2];
    expect(outline.geometry.type).toBe("Polygon");
    expect(outline.geometry.coordinates).toHaveLength(1); // the internal black border is not a hole or split
    const west = collection.features[0];
    const westPoints = positionTuples(west.geometry.coordinates);
    const xs = westPoints.map(([x]) => x);
    const ys = westPoints.map(([, y]) => y);
    // The crop is 200x100 px, so planar units are 5 per pixel: x spans 0-1000, y only 0-500.
    expect(Math.min(...xs)).toBeGreaterThan(80);
    expect(Math.min(...xs)).toBeLessThan(120);
    expect(Math.max(...xs)).toBeGreaterThan(430);
    expect(Math.max(...xs)).toBeLessThan(530);
    expect(Math.min(...ys)).toBeGreaterThan(80);
    expect(Math.max(...ys)).toBeLessThan(410);
    for (const feature of collection.features) {
      for (const [x, y] of positionTuples(feature.geometry.coordinates)) {
        expect(x).toBeGreaterThanOrEqual(0);
        expect(x).toBeLessThanOrEqual(1000);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(y).toBeLessThanOrEqual(500);
      }
    }
  });

  it("inpaints a masked arrow inside a district while leaving its exterior in water", () => {
    const crossed = paint(100, 60, (x, y) => {
      if (x >= 10 && x < 60 && y >= 10 && y < 50) {
        if (x >= 40 && y >= 28 && y < 33) return y === 30 ? GREY : BLACK;
        return RED;
      }
      if (x >= 60 && x < 90 && y >= 28 && y < 33) return y === 30 ? GREY : BLACK;
      return WATER;
    });
    const crossedConfig: SubmapConfig = {
      domainId: "test-domain",
      crop: { x: 0, y: 0, width: 100, height: 60 },
      layers: [{ id: "surface", seeds: { west: { x: 20, y: 30, tolerance: 14 } } }],
      masks: [{ note: "crossing arrow", polygon: [[40, 27], [90, 27], [90, 33], [40, 33]] }],
    };
    const { collection } = extractSubmapFeatures(crossed, crossedConfig);
    const [west] = collection.features;
    if (west.geometry.type !== "Polygon") throw new Error("west should be one Polygon");
    // This crop scales planar units by 10: x/y 55/30 inside the district is [550, 300].
    expect(polygonContains([550, 300], west.geometry.coordinates)).toBe(true);
    expect(polygonContains([750, 300], west.geometry.coordinates)).toBe(false);
    expect(Math.max(...positionTuples(west.geometry.coordinates).map(([x]) => x))).toBeLessThan(650);
  });

  it("does not claim unseeded scenic land beyond a district's outline", () => {
    const scenery = paint(100, 60, (x, y) => {
      if (y < 10 || y >= 50) return WATER;
      if (x >= 10 && x < 40) return RED;
      if (x >= 40 && x < 45) return BLACK;
      if (x >= 45 && x < 90) return GREEN; // visible artwork belonging to no district
      return WATER;
    });
    const scenicConfig: SubmapConfig = {
      domainId: "test-domain",
      crop: { x: 0, y: 0, width: 100, height: 60 },
      layers: [{ id: "surface", seeds: { west: { x: 25, y: 30, tolerance: 14 } } }],
    };
    const { collection } = extractSubmapFeatures(scenery, scenicConfig);
    const [west] = collection.features;
    const xs = positionTuples(west.geometry.coordinates).map(([x]) => x);
    // This crop scales x by 10; claiming the green scenery would reach x ~= 900.
    expect(Math.max(...xs)).toBeLessThan(500);
  });

  it("rejects a seed outside the crop", () => {
    const bad: SubmapConfig = {
      ...config,
      layers: [{ id: "surface", seeds: { lost: { x: 10, y: 10, tolerance: 10 } } }],
    };
    expect(() => extractSubmapFeatures(img, bad)).toThrow(/outside the configured crop/);
  });
});

/** Encodes a tiny non-interlaced 8-bit PNG, cycling through every row filter. */
function encodePng(width: number, height: number, colourType: number, channels: number, px: Uint8Array, extra: [string, Uint8Array][] = []) {
  const chunk = (type: string, body: Uint8Array) => {
    const out = Buffer.alloc(12 + body.length);
    out.writeUInt32BE(body.length, 0);
    out.write(type, 4, "latin1");
    out.set(body, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + body.length)), 8 + body.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, colourType, 0, 0, 0], 8);
  const stride = width * channels;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    const filter = y % 5;
    raw[y * (stride + 1)] = filter;
    for (let i = 0; i < stride; i++) {
      const at = (yy: number, ii: number) => (yy >= 0 && ii >= 0 ? px[yy * stride + ii] : 0);
      const a = at(y, i - channels);
      const b = at(y - 1, i);
      const c = at(y - 1, i - channels);
      const p = a + b - c;
      const paeth = Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c) ? a : Math.abs(p - b) <= Math.abs(p - c) ? b : c;
      const pred = [0, a, b, (a + b) >> 1, paeth][filter];
      raw[y * (stride + 1) + 1 + i] = (px[y * stride + i] - pred) & 255;
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    ...extra.map(([type, body]) => chunk(type, body)),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", new Uint8Array(0)),
  ]);
}

describe("decodePng", () => {
  const W = 7;
  const H = 6;
  const rgbAt = (x: number, y: number): Rgb => [(x * 37 + y * 11) & 255, (x * 5 + y * 53) & 255, (x * y * 17 + 200) & 255];

  it("decodes RGB through every row filter", () => {
    const px = new Uint8Array(W * H * 3);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) px.set(rgbAt(x, y), 3 * (y * W + x));
    const img = decodePng(encodePng(W, H, 2, 3, px));
    expect([img.width, img.height]).toEqual([W, H]);
    expect(img.data).toEqual(paint(W, H, rgbAt).data);
  });

  it("decodes RGBA, grey and palette images", () => {
    const rgba = decodePng(encodePng(1, 1, 6, 4, Uint8Array.from([1, 2, 3, 4])));
    expect(Array.from(rgba.data)).toEqual([1, 2, 3, 4]);
    const grey = decodePng(encodePng(2, 1, 0, 1, Uint8Array.from([9, 250])));
    expect(Array.from(grey.data)).toEqual([9, 9, 9, 255, 250, 250, 250, 255]);
    const palette = Uint8Array.from([10, 20, 30, 40, 50, 60]);
    const indexed = decodePng(encodePng(2, 1, 3, 1, Uint8Array.from([1, 0]), [["PLTE", palette], ["tRNS", Uint8Array.from([7])]]));
    expect(Array.from(indexed.data)).toEqual([40, 50, 60, 255, 10, 20, 30, 7]);
  });

  it("rejects what it cannot decode", () => {
    expect(() => decodePng(Uint8Array.from([255, 216, 255, 224, 0, 0, 0, 0]))).toThrow(/not a PNG/);
    const sixteenBit = encodePng(1, 1, 0, 1, Uint8Array.from([0]));
    sixteenBit[8 + 8 + 8] = 16; // IHDR bit depth
    expect(() => decodePng(sixteenBit)).toThrow(/bit depth 16/);
  });
});
