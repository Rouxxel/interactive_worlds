// Densified domain border polylines on the unit sphere (ARCHITECTURE.md §2). Edges are
// great-circle arcs (as d3 draws them in the fill texture), sampled with `geoInterpolate`
// so the straight segments of a three `LineSegments` hug the sphere.
import { geoDistance, geoInterpolate } from "d3-geo";
import type { Feature, Geometry, Position } from "geojson";
import type { PlanetData } from "../data/schema";
import { lonLatToVec3 } from "./coords";

const RAD_TO_DEG = 180 / Math.PI;
/** Endpoints closer than this grid (degrees) are treated as the same vertex. */
const QUANTUM_DEG = 1e-6;
/** Lower bound for the sample spacing, so a tiny step cannot explode the vertex count. */
const MIN_STEP_DEG = 0.01;
const ANTIMERIDIAN = 180;

type LonLatPair = [number, number];

/** An edge lying on the ±180 meridian, as a latitude interval on one side of the cut. */
interface SeamEdge {
  east: boolean;
  lo: number;
  hi: number;
  owner: string;
}

function areaRings(geometry: Geometry): Position[][] {
  if (geometry.type === "Polygon") return geometry.coordinates;
  if (geometry.type === "MultiPolygon") return geometry.coordinates.flat();
  return [];
}

function quantize(value: number): number {
  return Math.round(value / QUANTUM_DEG);
}

/** Vertex key: longitude ±180 is one meridian, and every longitude is the same pole. */
function vertexKey(p: LonLatPair): string {
  const lat = quantize(p[1]);
  if (Math.abs(lat) === quantize(90)) return `pole:${lat}`;
  const lon = quantize(p[0]) === quantize(-ANTIMERIDIAN) ? quantize(ANTIMERIDIAN) : quantize(p[0]);
  return `${lon}:${lat}`;
}

function edgeKey(a: LonLatPair, b: LonLatPair): string {
  const ka = vertexKey(a);
  const kb = vertexKey(b);
  return ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
}

function onSameSideOfSeam(a: LonLatPair, b: LonLatPair): boolean {
  return Math.abs(a[0]) === ANTIMERIDIAN && a[0] === b[0] && a[1] !== b[1];
}

function featureId(feature: Feature, index: number): string {
  return feature.id === undefined ? `#${index}` : String(feature.id);
}

/** Appends the arc a→b as unit-sphere segments no longer than `stepDeg` of arc. */
function pushArc(out: number[], a: LonLatPair, b: LonLatPair, stepDeg: number): void {
  const steps = Math.max(1, Math.ceil((geoDistance(a, b) * RAD_TO_DEG) / stepDeg));
  const interpolate = geoInterpolate(a, b);
  let prev = lonLatToVec3(a[0], a[1], 1);
  for (let s = 1; s <= steps; s++) {
    const [lon, lat] = s === steps ? b : interpolate(s / steps);
    const next = lonLatToVec3(lon, lat, 1);
    out.push(prev.x, prev.y, prev.z, next.x, next.y, next.z);
    prev = next;
  }
}

function ownerAt(edges: SeamEdge[], east: boolean, lat: number): string | null {
  const edge = edges.find((e) => e.east === east && e.lo < lat && lat < e.hi);
  return edge === undefined ? null : edge.owner;
}

/**
 * Edges on the ±180 meridian are where the flat source map was cut, not necessarily
 * borders. Splits them into latitude intervals and keeps only those where the owner on
 * the east side (+180) differs from the west side (-180), including coast against water.
 */
function pushSeamBorders(out: number[], edges: SeamEdge[], stepDeg: number): void {
  const breaks = [...new Set(edges.flatMap((e) => [e.lo, e.hi]))].sort((x, y) => x - y);
  for (let i = 1; i < breaks.length; i++) {
    const lo = breaks[i - 1];
    const hi = breaks[i];
    const mid = (lo + hi) / 2;
    if (ownerAt(edges, true, mid) === ownerAt(edges, false, mid)) continue;
    pushArc(out, [ANTIMERIDIAN, lo], [ANTIMERIDIAN, hi], stepDeg);
  }
}

/**
 * Returns the outlines of every region and unclaimed area as unit-sphere position pairs
 * for a `LineSegments` geometry (x1, y1, z1, x2, y2, z2, …). Each ring edge is sampled
 * along its great circle at most `stepDeg` apart (clamped to ≥ 0.01°). An edge shared by
 * two areas (same endpoints, either direction) is emitted once. Walls are excluded, and
 * edges along the ±180 cut are kept only where the areas on either side differ.
 */
export function borderPolylines(data: PlanetData, stepDeg: number): Float32Array {
  const build = borderPolylineSteps(data, stepDeg);
  for (const step of build.steps) step();
  return build.result();
}

/**
 * The same computation as `borderPolylines`, split into ordered steps (one per area feature)
 * and a final `result()` to call after the last step. A caller can spread the steps over
 * several tasks, so building the borders never blocks the main thread for long.
 */
export function borderPolylineSteps(
  data: PlanetData,
  stepDeg: number,
): { steps: (() => void)[]; result: () => Float32Array } {
  const step = Math.max(MIN_STEP_DEG, stepDeg);
  const out: number[] = [];
  const seen = new Set<string>();
  const seam: SeamEdge[] = [];
  const steps: (() => void)[] = [];

  data.features.features.forEach((feature, index) => {
    const kind = feature.properties?.kind;
    const geometry = feature.geometry;
    if ((kind !== "region" && kind !== "unclaimed" && kind !== "wall") || geometry === null) return;
    if (kind === "wall" && geometry.type !== "Polygon" && geometry.type !== "MultiPolygon") return;
    const owner = featureId(feature, index);
    steps.push(() => {
      for (const ring of areaRings(geometry)) {
        for (let i = 1; i < ring.length; i++) {
          const a: LonLatPair = [ring[i - 1][0], ring[i - 1][1]];
          const b: LonLatPair = [ring[i][0], ring[i][1]];
          if (onSameSideOfSeam(a, b)) {
            seam.push({ east: a[0] > 0, lo: Math.min(a[1], b[1]), hi: Math.max(a[1], b[1]), owner });
            continue;
          }
          if (vertexKey(a) === vertexKey(b)) continue; // repeated vertex or an edge along a pole
          const key = edgeKey(a, b);
          if (seen.has(key)) continue;
          seen.add(key);
          pushArc(out, a, b, step);
        }
      }
    });
  });

  return {
    steps,
    result: () => {
      pushSeamBorders(out, seam, step);
      return new Float32Array(out);
    },
  };
}
