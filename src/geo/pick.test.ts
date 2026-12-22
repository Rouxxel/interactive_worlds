import type { Feature, FeatureCollection, Geometry, Position } from "geojson";
import { describe, expect, it } from "vitest";
import type { PlanetData } from "../data/schema";
import { pickDomain } from "./pick";
import { rewindForD3 } from "./winding";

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

const rfc7946: FeatureCollection = {
  type: "FeatureCollection",
  features: [
    feature("doomstadt", "region", { type: "Polygon", coordinates: rect(0, 0, 20, 20) }),
    feature("the-deadlands", "region", {
      type: "MultiPolygon",
      coordinates: [rect(170, -10, 180, 10), rect(-180, -10, -170, 10)],
    }),
    feature("unclaimed-1", "unclaimed", { type: "Polygon", coordinates: rect(40, 0, 50, 10) }),
    // The Shield runs north–south through the middle of doomstadt, with sparse vertices.
    feature("the-shield", "wall", {
      type: "LineString",
      coordinates: [
        [10, -30],
        [10, 50],
      ],
    }),
  ],
};

// A polygon wall filling the gap between doomstadt and unclaimed land.
const polygonWallData: PlanetData = {
  domains: [],
  byId: new Map(),
  features: rewindForD3({
    type: "FeatureCollection",
    features: [
      feature("doomstadt", "region", { type: "Polygon", coordinates: rect(0, 0, 20, 20) }),
      feature("the-shield", "wall", { type: "Polygon", coordinates: rect(20, 0, 24, 20) }),
    ],
  }),
};

const data: PlanetData = { domains: [], byId: new Map(), features: rewindForD3(rfc7946) };
const TOLERANCE = 0.5;

describe("pickDomain", () => {
  it("returns the region containing the point", () => {
    expect(pickDomain({ lon: 5, lat: 5 }, data, TOLERANCE)).toBe("doomstadt");
    expect(pickDomain({ lon: 15, lat: 18 }, data, TOLERANCE)).toBe("doomstadt");
  });

  it("returns null for unclaimed land", () => {
    expect(pickDomain({ lon: 45, lat: 5 }, data, TOLERANCE)).toBeNull();
  });

  it("returns null for water", () => {
    expect(pickDomain({ lon: -60, lat: -40 }, data, TOLERANCE)).toBeNull();
  });

  it("returns the wall id near the wall line, even between sparse vertices", () => {
    expect(pickDomain({ lon: 10.3, lat: -25 }, data, TOLERANCE)).toBe("the-shield");
    expect(pickDomain({ lon: 9.8, lat: 30 }, data, TOLERANCE)).toBe("the-shield");
  });

  it("lets the wall win over a containing region within tolerance", () => {
    expect(pickDomain({ lon: 10.2, lat: 10 }, data, TOLERANCE)).toBe("the-shield");
    expect(pickDomain({ lon: 11, lat: 10 }, data, TOLERANCE)).toBe("doomstadt");
  });

  it("respects the tolerance", () => {
    expect(pickDomain({ lon: 11, lat: -25 }, data, TOLERANCE)).toBeNull();
    expect(pickDomain({ lon: 11, lat: -25 }, data, 1.5)).toBe("the-shield");
  });

  it("picks an antimeridian MultiPolygon on both sides", () => {
    expect(pickDomain({ lon: 175, lat: 0 }, data, TOLERANCE)).toBe("the-deadlands");
    expect(pickDomain({ lon: -175, lat: 0 }, data, TOLERANCE)).toBe("the-deadlands");
    expect(pickDomain({ lon: 179.9, lat: 5 }, data, TOLERANCE)).toBe("the-deadlands");
    expect(pickDomain({ lon: -179.9, lat: -5 }, data, TOLERANCE)).toBe("the-deadlands");
  });

  it("returns a polygon wall id for points inside it", () => {
    expect(pickDomain({ lon: 22, lat: 10 }, polygonWallData, TOLERANCE)).toBe("the-shield");
    expect(pickDomain({ lon: 21, lat: 1 }, polygonWallData, TOLERANCE)).toBe("the-shield");
  });

  it("a polygon wall wins over a containing region", () => {
    const overlapping: PlanetData = {
      domains: [],
      byId: new Map(),
      features: rewindForD3({
        type: "FeatureCollection",
        features: [
          feature("doomstadt", "region", { type: "Polygon", coordinates: rect(0, 0, 30, 20) }),
          feature("the-shield", "wall", { type: "Polygon", coordinates: rect(20, 0, 24, 20) }),
        ],
      }),
    };
    expect(pickDomain({ lon: 22, lat: 10 }, overlapping, TOLERANCE)).toBe("the-shield");
    expect(pickDomain({ lon: 10, lat: 10 }, overlapping, TOLERANCE)).toBe("doomstadt");
  });
});
