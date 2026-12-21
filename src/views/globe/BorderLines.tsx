import { useEffect, useState } from "react";
import { BufferAttribute, BufferGeometry, Sphere, Vector3 } from "three";
import type { Color } from "three";
import { usePlanetData } from "../../App.tsx";
import { borderPolylineSteps } from "../../geo/borders.ts";
import { runInSlices } from "./timeSlice.ts";

/** Just above the sphere surface (radius 1), so borders never z-fight with the fills. */
export const BORDER_RADIUS = 1.002;
/** Great-circle sample spacing in degrees: segments stay close to the curved surface. */
const BORDER_STEP_DEG = 1;

interface BorderLinesProps {
  /** The `domain-border` token colour. */
  color: Color;
  /** Called once the border geometry is built (it is built over several tasks). */
  onReady?: () => void;
}

/** Wraps the unit-sphere border positions in a geometry at `BORDER_RADIUS`. */
function createBorderGeometry(positions: Float32Array): BufferGeometry {
  for (let i = 0; i < positions.length; i++) positions[i] *= BORDER_RADIUS;
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(positions, 3));
  // Every vertex lies on the sphere, so the bounds are known: three need not scan them all.
  geometry.boundingSphere = new Sphere(new Vector3(), BORDER_RADIUS);
  return geometry;
}

/**
 * Domain borders as hairline `LineSegments` (ARCHITECTURE.md §2). Depth testing stays on,
 * so the sphere hides the lines on the far side. Nothing is drawn until the geometry is built.
 */
export function BorderLines({ color, onReady }: BorderLinesProps) {
  const data = usePlanetData();
  const [geometry, setGeometry] = useState<BufferGeometry | null>(null);

  useEffect(() => {
    const build = borderPolylineSteps(data, BORDER_STEP_DEG);
    let built: BufferGeometry | null = null;
    const cancel = runInSlices(build.steps, () => {
      built = createBorderGeometry(build.result());
      setGeometry(built);
      onReady?.();
    });
    return () => {
      cancel();
      built?.dispose();
    };
  }, [data, onReady]);

  if (geometry === null) return null;
  return (
    <lineSegments geometry={geometry}>
      <lineBasicMaterial color={color} toneMapped={false} />
    </lineSegments>
  );
}
