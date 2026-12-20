// d3-geo reads polygon rings with spherical winding opposite to RFC 7946: an RFC 7946
// counter-clockwise exterior ring is the *complement* of the intended area for d3
// (geoArea > 2π). Normalize every polygon so d3 sees the smaller, intended region.
import { geoArea } from "d3-geo";
import type { Feature, FeatureCollection, Geometry, Polygon, Position } from "geojson";

const HEMISPHERE_STERADIANS = 2 * Math.PI;

function rewindPolygonRings(rings: Position[][]): Position[][] {
  const polygon: Polygon = { type: "Polygon", coordinates: rings };
  if (geoArea(polygon) <= HEMISPHERE_STERADIANS) return rings;
  return rings.map((ring) => [...ring].reverse());
}

function rewindGeometry(geometry: Geometry): Geometry {
  switch (geometry.type) {
    case "Polygon":
      return { ...geometry, coordinates: rewindPolygonRings(geometry.coordinates) };
    case "MultiPolygon":
      return { ...geometry, coordinates: geometry.coordinates.map(rewindPolygonRings) };
    case "GeometryCollection":
      return { ...geometry, geometries: geometry.geometries.map(rewindGeometry) };
    default:
      return geometry;
  }
}

/**
 * Returns a copy of `fc` in which every polygon (Polygon / MultiPolygon member) has a
 * d3 `geoArea` of at most 2π. Polygons already in d3 winding are left untouched, so the
 * function is idempotent. Line geometries are returned unchanged. Assumes no single
 * polygon legitimately covers more than a hemisphere.
 */
export function rewindForD3(fc: FeatureCollection): FeatureCollection {
  return {
    ...fc,
    features: fc.features.map(
      (feature): Feature => ({
        ...feature,
        geometry: feature.geometry === null ? feature.geometry : rewindGeometry(feature.geometry),
      }),
    ),
  };
}
