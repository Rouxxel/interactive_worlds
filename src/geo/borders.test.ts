import type { Feature, FeatureCollection, Geometry, Position } from "geojson";
import { describe, expect, it } from "vitest";
import mapRaw from "../../public/data/battleworld/map.geojson?raw";
import type { PlanetData } from "../data/schema";
import { borderPolylines, borderPolylineSteps } from "./borders";
import { vec3ToLonLat } from "./coords";
import type { Vec3 } from "./coords";
import { rewindForD3 } from "./winding";

const DEG = Math.PI / 180;
const EPS_DEG = 1e-3;

/** RFC 7946 counter-clockwise rectangle ring. */
function rect(west: number, south: number, east: number, north: number): Position[][] {
  return [
    [
      [west, south],
      [east, south],
      [east, north],
      [west, north],
      [west, south],
    ],
  ];
}

function feature(id: string, kind: string, geometry: Geometry): Feature {
  return { type: "Feature", id, properties: { kind }, geometry };
}

/** Borders ignore domains, so the fixtures carry geometry only. */
function planet(features: Feature[]): PlanetData {
  const fc: FeatureCollection = { type: "FeatureCollection", features };
  return { domains: [], byId: new Map(), features: rewindForD3(fc) };
}

function segments(positions: Float32Array): [Vec3, Vec3][] {
  const out: [Vec3, Vec3][] = [];
  for (let i = 0; i < positions.length; i += 6) {
    out.push([
      { x: positions[i], y: positions[i + 1], z: positions[i + 2] },
      { x: positions[i + 3], y: positions[i + 4], z: positions[i + 5] },
    ]);
  }
  return out;
}

function arcDeg(a: Vec3, b: Vec3): number {
  // Chord-based, which stays accurate for the short Float32 segments (acos does not).
  const chord = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  return (2 * Math.asin(Math.min(1, chord / 2))) / DEG;
}

/** Segments whose both endpoints lie on the given meridian between the two latitudes. */
function onMeridian(segs: [Vec3, Vec3][], lon: number, south: number, north: number): [Vec3, Vec3][] {
  return segs.filter((seg) =>
    seg.every((v) => {
      const p = vec3ToLonLat(v);
      const dLon = Math.abs(((p.lon - lon + 540) % 360) - 180);
      return dLon < EPS_DEG && p.lat > south - EPS_DEG && p.lat < north + EPS_DEG;
    }),
  );
}

/** Total arc (degrees) of the segments. */
function length(segs: [Vec3, Vec3][]): number {
  return segs.reduce((sum, [a, b]) => sum + arcDeg(a, b), 0);
}

describe("borderPolylines", () => {
  const squares = planet([
    feature("doomstadt", "region", { type: "Polygon", coordinates: rect(0, 0, 10, 10) }),
    feature("unclaimed-1", "unclaimed", { type: "Polygon", coordinates: rect(10, 0, 20, 10) }),
    feature("the-shield", "wall", {
      type: "LineString",
      coordinates: [
        [30, -20],
        [30, 20],
      ],
    }),
  ]);

  it("returns position pairs on the unit sphere", () => {
    const positions = borderPolylines(squares, 1);
    expect(positions).toBeInstanceOf(Float32Array);
    expect(positions.length % 6).toBe(0);
    for (const seg of segments(positions)) {
      for (const v of seg) expect(Math.hypot(v.x, v.y, v.z)).toBeCloseTo(1, 6);
    }
  });

  it("emits the edge shared by two adjacent squares once", () => {
    const segs = segments(borderPolylines(squares, 1));
    // Shared edge lon 10, lat 0..10: covered exactly once (10° of arc, not 20°).
    expect(length(onMeridian(segs, 10, 0, 10))).toBeCloseTo(10, 3);
    // The unshared meridian edges are present too, once each.
    expect(length(onMeridian(segs, 0, 0, 10))).toBeCloseTo(10, 3);
    expect(length(onMeridian(segs, 20, 0, 10))).toBeCloseTo(10, 3);
  });

  it("emits a shared edge once whatever the ring direction or start vertex", () => {
    const reversedStart = planet([
      feature("a", "region", { type: "Polygon", coordinates: rect(0, 0, 10, 10) }),
      feature("b", "region", {
        type: "Polygon",
        coordinates: [
          [
            [10, 10],
            [10, 0],
            [20, 0],
            [20, 10],
            [10, 10],
          ],
        ],
      }),
    ]);
    const segs = segments(borderPolylines(reversedStart, 1));
    expect(length(onMeridian(segs, 10, 0, 10))).toBeCloseTo(10, 3);
  });

  it("keeps every segment within the step, both for 1° and a finer step", () => {
    for (const step of [1, 0.25]) {
      const segs = segments(borderPolylines(squares, step));
      expect(segs.length).toBeGreaterThan(0);
      for (const [a, b] of segs) expect(arcDeg(a, b)).toBeLessThanOrEqual(step + 1e-4);
    }
  });

  it("follows great circles: densified points lie on the arc between the vertices", () => {
    const segs = segments(borderPolylines(squares, 1));
    // The southern edge of doomstadt runs along the equator (a great circle).
    const equator = segs.filter((seg) => seg.every((v) => Math.abs(vec3ToLonLat(v).lat) < EPS_DEG));
    expect(length(equator)).toBeCloseTo(20, 3);
  });

  it("excludes walls", () => {
    const segs = segments(borderPolylines(squares, 1));
    expect(onMeridian(segs, 30, -20, 20)).toHaveLength(0);
  });

  it("drops the ±180 cut inside one area but keeps it where the areas differ", () => {
    const split = planet([
      // One region cut at the antimeridian, lat -10..10 on both sides.
      feature("the-deadlands", "region", {
        type: "MultiPolygon",
        coordinates: [rect(170, -10, 180, 10), rect(-180, -10, -170, 10)],
      }),
      // East of the cut lat 20..30 is region A; west of it lat 20..25 is unclaimed.
      feature("limbo", "region", { type: "Polygon", coordinates: rect(170, 20, 180, 30) }),
      feature("unclaimed-1", "unclaimed", { type: "Polygon", coordinates: rect(-180, 20, -170, 25) }),
    ]);
    const segs = segments(borderPolylines(split, 1));
    expect(onMeridian(segs, 180, -10, 10)).toHaveLength(0);
    // limbo vs unclaimed (20..25) and limbo vs water (25..30): both are borders, once each.
    expect(length(onMeridian(segs, 180, 20, 30))).toBeCloseTo(10, 3);
  });

  it("skips zero-length edges along a pole", () => {
    const cap = planet([
      feature("greenland", "region", {
        type: "Polygon",
        coordinates: [
          [
            [-180, 80],
            [-180, 90],
            [180, 90],
            [180, 80],
            [90, 80],
            [0, 80],
            [-90, 80],
            [-180, 80],
          ],
        ],
      }),
    ]);
    const segs = segments(borderPolylines(cap, 1));
    for (const [a, b] of segs) expect(arcDeg(a, b)).toBeGreaterThan(0);
    expect(onMeridian(segs, 180, 80, 90)).toHaveLength(0);
  });

  it("gives the same positions when run as steps", () => {
    const data = planet((JSON.parse(mapRaw) as FeatureCollection).features);
    const build = borderPolylineSteps(data, 1);
    for (const step of build.steps) step();
    expect(build.result()).toEqual(borderPolylines(data, 1));
  });

  it("handles the real Battleworld pack", () => {
    const data = planet((JSON.parse(mapRaw) as FeatureCollection).features);
    const positions = borderPolylines(data, 1);
    const segs = segments(positions);
    expect(positions.every(Number.isFinite)).toBe(true);
    expect(segs.length).toBeGreaterThan(1000);
    expect(segs.length).toBeLessThan(200_000);
    for (const [a, b] of segs) expect(arcDeg(a, b)).toBeLessThanOrEqual(1 + 1e-4);
  });
});
