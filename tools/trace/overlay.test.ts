// Synthetic geometry and in-memory rasters only: the reference map is local-only and never read in tests.
import { describe, expect, it } from "vitest";
import { decodePng, type Calibration, type RgbaImage } from "./trace.ts";
import {
  NEW_OUTLINE,
  NEIGHBOUR_OUTLINE,
  OLD_OUTLINE,
  changedFeatureIds,
  createOverlayImages,
  cropForGeometries,
  encodePng,
  geometryChanged,
  parseMapGeoJson,
  parseOverlayArgs,
  type OverlayFeature,
  type OverlayFeatureCollection,
  type OverlayGeometry,
} from "./overlay.ts";

function linearCalibration(width = 201, height = 101): Calibration {
  const cx = (width - 1) / 2;
  const bottom = height - 1;
  return {
    convention: "test linear calibration",
    latStepDeg: 90,
    lonStepDeg: 180,
    outline: { cx, top: 0, bottom, halfWidth: Array(height).fill(cx) },
    mesh: {
      lats: [90, 0, -90],
      lons: [-180, 0, 180],
      nodes: [
        [
          [0, 0],
          [cx, 0],
          [width - 1, 0],
        ],
        [
          [0, bottom / 2],
          [cx, bottom / 2],
          [width - 1, bottom / 2],
        ],
        [
          [0, bottom],
          [cx, bottom],
          [width - 1, bottom],
        ],
      ],
    },
  };
}

function polygonFeature(id: string, minLon: number, maxLon: number, minLat: number, maxLat: number): OverlayFeature {
  return {
    type: "Feature",
    id,
    properties: { kind: "region" },
    geometry: {
      type: "Polygon",
      coordinates: [
        [
          [minLon, minLat],
          [maxLon, minLat],
          [maxLon, maxLat],
          [minLon, maxLat],
          [minLon, minLat],
        ],
      ],
    },
  };
}

function collection(features: OverlayFeature[]): OverlayFeatureCollection {
  return { type: "FeatureCollection", features };
}

function solidImage(width: number, height: number, rgb: [number, number, number]): RgbaImage {
  const data = new Uint8Array(4 * width * height);
  for (let i = 0; i < width * height; i++) data.set([...rgb, 255], 4 * i);
  return { width, height, data };
}

function countColour(image: RgbaImage, colour: readonly [number, number, number]): number {
  let count = 0;
  for (let i = 0; i < image.width * image.height; i++) {
    const at = 4 * i;
    if (image.data[at] === colour[0] && image.data[at + 1] === colour[1] && image.data[at + 2] === colour[2]) count++;
  }
  return count;
}

describe("changed-feature detection", () => {
  it("marks exactly the features whose geometry changed and ignores properties", () => {
    const unchanged = polygonFeature("unchanged", -40, -20, -10, 10);
    const before = polygonFeature("moved", 10, 30, -10, 10);
    const after = polygonFeature("moved", 15, 35, -5, 15);
    const base = collection([unchanged, before]);
    const current = collection([
      { ...unchanged, properties: { kind: "region", note: "metadata is not geometry" } },
      after,
    ]);

    expect(changedFeatureIds(base, current)).toEqual(["moved"]);
    expect(geometryChanged(before.geometry, after.geometry)).toBe(true);
    expect(geometryChanged(before.geometry, structuredClone(before.geometry))).toBe(false);
  });

  it("marks additions and removals in stable order", () => {
    const kept = polygonFeature("kept", -10, 10, -10, 10);
    const removed = polygonFeature("removed", 20, 30, 20, 30);
    const added = polygonFeature("added", -30, -20, 20, 30);
    expect(changedFeatureIds(collection([kept, removed]), collection([added, kept]))).toEqual(["added", "removed"]);
  });

  it("validates the feature ids and geometry subset it can render", () => {
    expect(() => parseMapGeoJson(collection([polygonFeature("ok-id", 0, 1, 0, 1)]))).not.toThrow();
    expect(() => parseMapGeoJson(collection([{ ...polygonFeature("Bad_ID", 0, 1, 0, 1), id: "Bad_ID" }]))).toThrow(/id/);
    const point = {
      type: "Feature",
      id: "point-feature",
      properties: {},
      geometry: { type: "Point", coordinates: [0, 0] },
    };
    expect(() => parseMapGeoJson({ type: "FeatureCollection", features: [point] })).toThrow(/geometry/);
  });
});

describe("crop maths", () => {
  const cal = linearCalibration();

  it("crops the union of before and after geometry bounds plus the margin", () => {
    const before = polygonFeature("moved", 10, 30, -10, 10).geometry;
    const after = polygonFeature("moved", 15, 35, -5, 15).geometry;
    expect(cropForGeometries(cal, 201, 101, [before, after], 5)).toEqual({ x: 100, y: 36, width: 25, height: 25 });
  });

  it("clamps the crop to the reference image bounds", () => {
    const edge = polygonFeature("edge", -180, -179, 89, 90).geometry;
    expect(cropForGeometries(cal, 201, 101, [edge], 5)).toEqual({ x: 0, y: 0, width: 6, height: 6 });
  });

  it("keeps the full margin when a vertex lands exactly on a pixel coordinate", () => {
    const pointLine: OverlayGeometry = {
      type: "LineString",
      coordinates: [
        [0, 0],
        [0, 0],
      ],
    };
    expect(cropForGeometries(cal, 201, 101, [pointLine], 2)).toEqual({ x: 98, y: 48, width: 5, height: 5 });
  });

  it("rejects geometry that does not project into the calibrated oval", () => {
    const outside: OverlayGeometry = {
      type: "LineString",
      coordinates: [
        [-190, 0],
        [-185, 0],
      ],
    };
    expect(() => cropForGeometries(cal, 201, 101, [outside], 5)).toThrow(/does not project/);
  });
});

describe("overlay raster rendering", () => {
  it("produces exactly one PNG-sized raster for one changed feature, with all three outlines", () => {
    const targetBefore = polygonFeature("target", -20, 0, -10, 10);
    const targetAfter = polygonFeature("target", -15, 5, -5, 15);
    const neighbour = polygonFeature("neighbour", 5, 25, -10, 10);
    const base = collection([targetBefore, neighbour]);
    const current = collection([targetAfter, neighbour]);
    const reference = solidImage(201, 101, [15, 15, 20]);

    const overlays = createOverlayImages({
      reference,
      calibration: linearCalibration(),
      base,
      current,
      changedOnly: true,
      marginPx: 4,
    });

    expect(overlays).toHaveLength(1);
    expect(overlays[0].id).toBe("target");
    const decoded = decodePng(encodePng(overlays[0].image));
    expect([decoded.width, decoded.height]).toEqual([overlays[0].image.width, overlays[0].image.height]);
    expect(Array.from(decoded.data)).toEqual(Array.from(overlays[0].image.data));
    expect(countColour(decoded, OLD_OUTLINE)).toBeGreaterThan(0);
    expect(countColour(decoded, NEW_OUTLINE)).toBeGreaterThan(0);
    expect(countColour(decoded, NEIGHBOUR_OUTLINE)).toBeGreaterThan(0);
  });

  it("without --changed-only renders every feature, including unchanged ones", () => {
    const before = polygonFeature("moved", -20, 0, -10, 10);
    const after = polygonFeature("moved", -15, 5, -5, 15);
    const same = polygonFeature("same", 10, 25, -10, 10);
    const overlays = createOverlayImages({
      reference: solidImage(201, 101, [15, 15, 20]),
      calibration: linearCalibration(),
      base: collection([before, same]),
      current: collection([after, same]),
      changedOnly: false,
      marginPx: 2,
    });
    expect(overlays.map((overlay) => overlay.id)).toEqual(["moved", "same"]);
  });
});

describe("parseOverlayArgs", () => {
  it("applies the documented defaults", () => {
    expect(parseOverlayArgs(["--out", "review-pngs"])).toEqual({
      base: "origin/main",
      changedOnly: false,
      out: "review-pngs",
      marginPx: 32,
    });
  });

  it("parses every option in either separate or equals form", () => {
    expect(parseOverlayArgs(["--base", "HEAD~1", "--changed-only", "--out=review", "--margin", "12"])).toEqual({
      base: "HEAD~1",
      changedOnly: true,
      out: "review",
      marginPx: 12,
    });
    expect(parseOverlayArgs(["--base=HEAD~1", "--out", "review", "--margin=0"])).toMatchObject({ base: "HEAD~1", marginPx: 0 });
  });

  it.each([
    ["a missing output", [], /out/],
    ["a missing base", ["--out", "x", "--base"], /base/],
    ["a negative margin", ["--out", "x", "--margin", "-1"], /margin/],
    ["a repeated flag", ["--out", "x", "--changed-only", "--changed-only"], /more than once/],
    ["an unknown option", ["--out", "x", "--wat"], /unknown overlay option/],
    ["a positional argument", ["--out", "x", "extra"], /unexpected/],
  ])("rejects %s", (_, argv, message) => {
    const result = parseOverlayArgs(argv);
    expect("error" in result && result.error).toMatch(message);
  });
});
