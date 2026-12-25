import { useThree } from "@react-three/fiber";
import { geoDistance, geoInterpolate } from "d3-geo";
import type { Position } from "geojson";
import { useEffect, useMemo } from "react";
import type { Color } from "three";
import { Line2 } from "three/addons/lines/Line2.js";
import { LineGeometry } from "three/addons/lines/LineGeometry.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { usePlanetData } from "../../App.tsx";
import type { PlanetData } from "../../data/schema.ts";
import { lonLatToVec3 } from "../../geo/coords.ts";

/** Above the borders (1.002), so The Shield always draws on top of them. */
export const SHIELD_RADIUS = 1.003;
/** Screen-space line width in CSS pixels. */
const SHIELD_WIDTH_PX = 4;
/** Maximum great-circle sample spacing, in degrees. */
const SHIELD_STEP_DEG = 1;
const RAD_TO_DEG = 180 / Math.PI;

/** Every wall polyline of `data`, as lon/lat vertex lists. Only line-geometry walls. */
function wallLines(data: PlanetData): { id: string; points: Position[] }[] {
  const lines: { id: string; points: Position[] }[] = [];
  for (const feature of data.features.features) {
    if (feature.properties?.kind !== "wall") continue;
    const { geometry } = feature;
    // Polygon walls are rendered by PlanetMesh (fill texture) and BorderLines.
    if (geometry?.type === "LineString") lines.push({ id: String(feature.id), points: geometry.coordinates });
    else if (geometry?.type === "MultiLineString") lines.push(...geometry.coordinates.map(points => ({ id: String(feature.id), points })));
  }
  return lines;
}

/** Flat xyz positions of `line` at `radius`, densified along great circles to ≤ `stepDeg`. */
function densify(line: Position[], stepDeg: number, radius: number): number[] {
  const out: number[] = [];
  const push = (lon: number, lat: number) => {
    const v = lonLatToVec3(lon, lat, radius);
    out.push(v.x, v.y, v.z);
  };
  line.forEach((point, i) => {
    const b: [number, number] = [point[0], point[1]];
    if (i === 0) {
      push(b[0], b[1]);
      return;
    }
    const a: [number, number] = [line[i - 1][0], line[i - 1][1]];
    const steps = Math.max(1, Math.ceil((geoDistance(a, b) * RAD_TO_DEG) / stepDeg));
    const interpolate = geoInterpolate(a, b);
    for (let s = 1; s < steps; s++) {
      const [lon, lat] = interpolate(s / steps);
      push(lon, lat);
    }
    push(b[0], b[1]);
  });
  return out;
}

interface ShieldWallProps {
  /** The `accent` token colour. */
  color: Color;
  visibleIds: ReadonlySet<string>;
}

/** The Shield: wall features as a screen-space `Line2` about 2 px wide (ARCHITECTURE.md §2). */
export function ShieldWall({ color, visibleIds }: ShieldWallProps) {
  const data = usePlanetData();
  const width = useThree((state) => state.size.width);
  const height = useThree((state) => state.size.height);

  const material = useMemo(
    () => new LineMaterial({ color, linewidth: SHIELD_WIDTH_PX, worldUnits: false, toneMapped: false }),
    [color],
  );

  const lines = useMemo(
    () =>
      wallLines(data)
        .filter((line) => line.points.length >= 2)
        .map((line) => {
          const geometry = new LineGeometry();
          geometry.setPositions(densify(line.points, SHIELD_STEP_DEG, SHIELD_RADIUS));
          return { id: line.id, mesh: new Line2(geometry, material) };
        }),
    [data, material],
  );

  // LineMaterial needs the viewport size (CSS px) to keep the width constant on screen.
  useEffect(() => {
    material.resolution.set(width, height);
  }, [material, width, height]);

  useEffect(() => () => material.dispose(), [material]);
  useEffect(
    () => () => {
      for (const line of lines) line.mesh.geometry.dispose();
    },
    [lines],
  );

  return (
    <group>
      {lines.map((line) => (
        <primitive key={line.mesh.uuid} object={line.mesh} visible={visibleIds.has(line.id)} />
      ))}
    </group>
  );
}
