import { geoArea } from "d3-geo";
import type { FeatureCollection, MultiPolygon, Polygon } from "geojson";
import { describe, expect, it } from "vitest";
import { rewindForD3 } from "./winding";

// RFC 7946 exterior rings are counter-clockwise (lon east = x, lat north = y).
const ccwSquare: Polygon = {
  type: "Polygon",
  coordinates: [
    [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
      [0, 0],
    ],
  ],
};

const ccwSquareWithCwHole: Polygon = {
  type: "Polygon",
  coordinates: [
    ccwSquare.coordinates[0],
    [
      [2, 2],
      [2, 8],
      [8, 8],
      [8, 2],
      [2, 2],
    ],
  ],
};

function collection(...geometries: FeatureCollection["features"][number]["geometry"][]): FeatureCollection {
  return {
    type: "FeatureCollection",
    features: geometries.map((geometry, i) => ({ type: "Feature", id: `f-${i}`, properties: {}, geometry })),
  };
}

describe("rewindForD3", () => {
  it("turns a counter-clockwise RFC 7946 square into its small d3 area", () => {
    expect(geoArea(ccwSquare)).toBeGreaterThan(2 * Math.PI);

    const rewound = rewindForD3(collection(ccwSquare));
    const area = geoArea(rewound.features[0].geometry);

    expect(area).toBeLessThan(2 * Math.PI);
    // A 10° x 10° square near the equator covers roughly 0.03 sr.
    expect(area).toBeCloseTo(0.0304, 3);
  });

  it("is idempotent", () => {
    const once = rewindForD3(collection(ccwSquare, ccwSquareWithCwHole));
    const twice = rewindForD3(once);

    expect(twice).toEqual(once);
  });

  it("keeps holes as holes", () => {
    const rewound = rewindForD3(collection(ccwSquare, ccwSquareWithCwHole));
    const [solid, holed] = rewound.features.map((f) => geoArea(f.geometry));

    expect(holed).toBeLessThan(solid);
    expect(holed).toBeGreaterThan(0);
  });

  it("rewinds each MultiPolygon member independently", () => {
    const alreadyD3 = rewindForD3(collection(ccwSquare)).features[0].geometry as Polygon;
    const mixed: MultiPolygon = {
      type: "MultiPolygon",
      coordinates: [ccwSquare.coordinates, [alreadyD3.coordinates[0].map(([lon, lat]) => [lon + 20, lat])]],
    };

    const rewound = rewindForD3(collection(mixed)).features[0].geometry as MultiPolygon;

    for (const coordinates of rewound.coordinates) {
      expect(geoArea({ type: "Polygon", coordinates })).toBeLessThan(2 * Math.PI);
    }
  });

  it("leaves line geometries and the input untouched", () => {
    const line: FeatureCollection = collection({
      type: "LineString",
      coordinates: [
        [0, 0],
        [10, 10],
      ],
    });
    const input = collection(ccwSquare);
    const snapshot = structuredClone(input);

    expect(rewindForD3(line)).toEqual(line);
    rewindForD3(input);
    expect(input).toEqual(snapshot);
  });
});
