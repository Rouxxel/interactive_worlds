import type { Feature, FeatureCollection, Geometry, Position } from "geojson";
import { describe, expect, it } from "vitest";
import type { PlanetData } from "../data/schema";
import { pickDomain } from "./pick";
import { prepareDomain, placeDomainLabels } from "./labels";
import type { LabelViewport } from "./labels";
import { rewindForD3 } from "./winding";

/** RFC 7946 counter-clockwise rectangle ring (same helper style as pick.test.ts). */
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

function planet(features: Feature[]): PlanetData {
  const fc: FeatureCollection = { type: "FeatureCollection", features };
  return { domains: [], byId: new Map(), features: rewindForD3(fc) };
}

/** Equirectangular viewport: `k` screen px per degree on both axes. */
function equirect(k: number): LabelViewport["project"] {
  return (lon, lat) => ({ x: (lon + 180) * k, y: (90 - lat) * k });
}

function viewportFor(data: PlanetData, k: number): LabelViewport {
  return {
    project: equirect(k),
    isFree: (lon, lat) => pickDomain({ lon, lat }, data, 0.5) === null,
  };
}

const SIZE = { widthPx: 60, heightPx: 14 };

describe("placeDomainLabels", () => {
  it("places a large region's label inside, near the centre", () => {
    const data = planet([feature("doomstadt", "region", { type: "Polygon", coordinates: rect(0, 0, 40, 40) })]);
    const prepared = prepareDomain(data.features.features[0]);
    const placements = placeDomainLabels(prepared, SIZE, viewportFor(data, 4));

    expect(placements).toHaveLength(1);
    const p = placements[0];
    expect(p.inside).toBe(true);
    expect(p.leaderTo).toBeNull();
    // Centred on the 0–40 region, not flung to an edge.
    expect(p.center.lon).toBeGreaterThan(10);
    expect(p.center.lon).toBeLessThan(30);
    expect(p.center.lat).toBeGreaterThan(10);
    expect(p.center.lat).toBeLessThan(30);
    expect(pickDomain(p.center, data, 0.5)).toBe("doomstadt");
  });

  it("moves a tiny region's label outside onto water with a leader anchor", () => {
    const data = planet([feature("tiny-isle", "region", { type: "Polygon", coordinates: rect(0, 0, 8, 8) })]);
    const prepared = prepareDomain(data.features.features[0]);
    const placements = placeDomainLabels(prepared, SIZE, viewportFor(data, 4));

    expect(placements).toHaveLength(1);
    const p = placements[0];
    expect(p.inside).toBe(false);
    expect(p.leaderTo).not.toBeNull();
    // The label sits on free space (water here — the only feature is the isle).
    expect(pickDomain(p.center, data, 0.5)).toBeNull();
    // The leader anchor lands on the region's edge (0–8 box, boundary-inclusive slack).
    expect(p.leaderTo!.lon).toBeGreaterThanOrEqual(-1);
    expect(p.leaderTo!.lon).toBeLessThanOrEqual(9);
    expect(p.leaderTo!.lat).toBeGreaterThanOrEqual(-1);
    expect(p.leaderTo!.lat).toBeLessThanOrEqual(9);
  });

  it("returns no placement when only other regions' land is available", () => {
    // target boxed on all four sides by neighbouring regions out to ±170°/±85° —
    // the outside search cannot reach open water within its depth.
    const data = planet([
      feature("target", "region", { type: "Polygon", coordinates: rect(0, 0, 10, 10) }),
      feature("west", "region", { type: "Polygon", coordinates: rect(-170, -85, 0, 85) }),
      feature("east", "region", { type: "Polygon", coordinates: rect(10, -85, 170, 85) }),
      feature("north", "region", { type: "Polygon", coordinates: rect(0, 10, 10, 85) }),
      feature("south", "region", { type: "Polygon", coordinates: rect(0, -85, 10, 0) }),
    ]);
    const prepared = prepareDomain(data.features.features[0]);
    const placements = placeDomainLabels(prepared, SIZE, viewportFor(data, 4));

    expect(placements).toEqual([]);
  });

  it("hides the label below the zoom-gate threshold", () => {
    const data = planet([feature("doomstadt", "region", { type: "Polygon", coordinates: rect(0, 0, 40, 40) })]);
    const prepared = prepareDomain(data.features.features[0]);
    // k = 0.5 → the 40° region projects to 20×20 px, under the 24 px gate.
    const placements = placeDomainLabels(prepared, SIZE, viewportFor(data, 0.5));

    expect(placements).toEqual([]);
  });

  it("yields two placements for a domain crossing the ±180 seam", () => {
    const data = planet([
      feature("the-deadlands", "region", {
        type: "MultiPolygon",
        coordinates: [rect(160, -20, 180, 20), rect(-180, -20, -160, 20)],
      }),
    ]);
    const prepared = prepareDomain(data.features.features[0]);
    expect(prepared.crossesSeam).toBe(true);

    const placements = placeDomainLabels(prepared, { widthPx: 40, heightPx: 12 }, viewportFor(data, 4));

    expect(placements).toHaveLength(2);
    const lons = placements.map((p) => p.center.lon);
    expect(lons.some((lon) => lon > 0)).toBe(true);
    expect(lons.some((lon) => lon < 0)).toBe(true);
    for (const p of placements) {
      expect(p.inside).toBe(true);
      expect(pickDomain(p.center, data, 0.5)).toBe("the-deadlands");
    }
  });

  it("keeps outside placements on their own seam side", () => {
    const data = planet([
      feature("the-deadlands", "region", {
        type: "MultiPolygon",
        coordinates: [rect(160, -20, 180, 20), rect(-180, -20, -160, 20)],
      }),
    ]);
    const prepared = prepareDomain(data.features.features[0]);
    // Force the outside path with an oversized label: each side's candidates must
    // respect its longitude sign rather than drifting across the seam.
    const placements = placeDomainLabels(prepared, { widthPx: 120, heightPx: 30 }, viewportFor(data, 4));

    expect(placements).toHaveLength(2);
    const signs = placements.map((p) => Math.sign(p.center.lon));
    expect(signs).toContain(1);
    expect(signs).toContain(-1);
    for (const p of placements) {
      expect(p.inside).toBe(false);
      expect(pickDomain(p.center, data, 0.5)).toBeNull();
    }
  });
});
