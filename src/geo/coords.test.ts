import { SphereGeometry } from "three";
import { describe, expect, it } from "vitest";
import { lonLatToVec3, uvToLonLat, vec3ToLonLat } from "./coords";

/** Smallest absolute difference between two longitudes, accounting for the ±180 seam. */
function lonDelta(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return Math.min(d, 360 - d);
}

// Deterministic PRNG (mulberry32) so failures are reproducible.
function mulberry32(seed: number): () => number {
  let t = seed;
  return () => {
    t = (t + 0x6d2b79f5) | 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

describe("lonLatToVec3 / vec3ToLonLat", () => {
  const random = mulberry32(42);
  const edgeCases: [number, number][] = [
    [0, 90],
    [0, -90],
    [180, 0],
    [-180, 0],
    [180, 45],
    [-180, -45],
    [0, 0],
    [90, 0],
    [-90, 0],
  ];
  const points: [number, number][] = [...edgeCases];
  while (points.length < 100) points.push([random() * 360 - 180, random() * 180 - 90]);

  it("round-trips 100 points (incl. poles and ±180) within 1e-9 degrees", () => {
    expect(points).toHaveLength(100);
    for (const [lon, lat] of points) {
      const back = vec3ToLonLat(lonLatToVec3(lon, lat, 2.5));
      expect(Math.abs(back.lat - lat)).toBeLessThan(1e-9);
      // Longitude is undefined at the exact poles; everywhere else it must survive.
      if (Math.abs(lat) < 90) expect(lonDelta(back.lon, lon)).toBeLessThan(1e-9);
    }
  });

  it("places points at radius r", () => {
    const v = lonLatToVec3(37, -12, 3);
    expect(Math.hypot(v.x, v.y, v.z)).toBeCloseTo(3, 12);
  });

  it("puts the north pole at +y", () => {
    const v = lonLatToVec3(0, 90, 1);
    expect(v.y).toBeCloseTo(1, 12);
  });
});

describe("uvToLonLat", () => {
  it("matches the vertex UVs of a real three SphereGeometry", () => {
    const radius = 2;
    const geometry = new SphereGeometry(radius, 24, 12);
    const position = geometry.getAttribute("position");
    const uv = geometry.getAttribute("uv");
    const rowLength = 24 + 1;
    let sampled = 0;
    // Skip the pole rows: three offsets their u by half a segment and longitude is
    // degenerate there anyway.
    for (let i = rowLength; i < position.count - rowLength; i += 7) {
      const { lon, lat } = uvToLonLat(uv.getX(i), uv.getY(i));
      const expected = lonLatToVec3(lon, lat, radius);
      expect(expected.x).toBeCloseTo(position.getX(i), 5);
      expect(expected.y).toBeCloseTo(position.getY(i), 5);
      expect(expected.z).toBeCloseTo(position.getZ(i), 5);
      sampled++;
    }
    expect(sampled).toBeGreaterThanOrEqual(8);
  });

  it("maps the texture corners and centre", () => {
    expect(uvToLonLat(0, 0)).toEqual({ lon: -180, lat: -90 });
    expect(uvToLonLat(0.5, 0.5)).toEqual({ lon: 0, lat: 0 });
    expect(uvToLonLat(1, 1)).toEqual({ lon: 180, lat: 90 });
  });
});
