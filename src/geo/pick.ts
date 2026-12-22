// Hit-testing a geographic point against the planet's features (ARCHITECTURE.md §2–3).
import { geoContains, geoDistance, geoInterpolate } from "d3-geo";
import type { Feature, Geometry, Position } from "geojson";
import type { PlanetData } from "../data/schema";

const RAD_TO_DEG = 180 / Math.PI;
/** Upper bound for the spacing of samples along a wall line, in degrees. */
const MAX_WALL_STEP_DEG = 1;
/** Lower bound for the spacing, so a tiny tolerance cannot explode the sample count. */
const MIN_WALL_STEP_DEG = 0.01;

type LonLatPair = [number, number];

function wallLines(geometry: Geometry): Position[][] {
  if (geometry.type === "LineString") return [geometry.coordinates];
  if (geometry.type === "MultiLineString") return geometry.coordinates;
  return [];
}

/**
 * Minimum angular distance (degrees) from `p` to the line, measured to samples placed
 * along each great-circle segment with `geoInterpolate` at most `stepDeg` apart.
 */
function distanceToLinesDeg(p: LonLatPair, lines: Position[][], stepDeg: number): number {
  let min = Infinity;
  for (const line of lines) {
    for (let i = 0; i < line.length; i++) {
      const b: LonLatPair = [line[i][0], line[i][1]];
      if (i === 0) {
        min = Math.min(min, geoDistance(p, b));
        continue;
      }
      const a: LonLatPair = [line[i - 1][0], line[i - 1][1]];
      const steps = Math.ceil((geoDistance(a, b) * RAD_TO_DEG) / stepDeg);
      const interpolate = geoInterpolate(a, b);
      for (let s = 1; s <= steps; s++) {
        min = Math.min(min, geoDistance(p, interpolate(s / steps)));
      }
    }
  }
  return min * RAD_TO_DEG;
}

function featureId(feature: Feature): string | null {
  return feature.id === undefined ? null : String(feature.id);
}

/**
 * Returns the id of the domain at `p`, or `null` for unclaimed land and water.
 * A wall (The Shield) wins over a containing region when `p` is within
 * `wallToleranceDeg` of its line; the nearest wall wins if several qualify.
 * A polygon wall wins when `p` lies inside it, like a filled region.
 * `data.features` must be in d3 winding (as produced by `loadWorld`).
 */
export function pickDomain(p: { lon: number; lat: number }, data: PlanetData, wallToleranceDeg: number): string | null {
  const point: LonLatPair = [p.lon, p.lat];
  // Sample at most half the tolerance apart so a point on the line between two
  // vertices still lands within tolerance of a sample.
  const stepDeg = Math.min(MAX_WALL_STEP_DEG, Math.max(MIN_WALL_STEP_DEG, wallToleranceDeg / 2));

  let wallId: string | null = null;
  let wallDistance = Infinity;
  for (const feature of data.features.features) {
    if (feature.properties?.kind !== "wall" || feature.geometry === null) continue;
    if (feature.geometry.type === "Polygon" || feature.geometry.type === "MultiPolygon") continue;
    const distance = distanceToLinesDeg(point, wallLines(feature.geometry), stepDeg);
    if (distance <= wallToleranceDeg && distance < wallDistance) {
      wallDistance = distance;
      wallId = featureId(feature);
    }
  }
  if (wallId !== null) return wallId;

  for (const feature of data.features.features) {
    if (feature.properties?.kind !== "wall" || feature.geometry === null) continue;
    if (feature.geometry.type !== "Polygon" && feature.geometry.type !== "MultiPolygon") continue;
    if (geoContains(feature, point)) return featureId(feature);
  }

  for (const feature of data.features.features) {
    if (feature.properties?.kind !== "region" || feature.geometry === null) continue;
    if (geoContains(feature, point)) return featureId(feature);
  }
  return null;
}
