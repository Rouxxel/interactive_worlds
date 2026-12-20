import { useEffect, useMemo } from "react";
import { BufferAttribute, BufferGeometry } from "three";
import type { Color } from "three";
import { usePlanetData } from "../../App.tsx";
import { borderPolylines } from "../../geo/borders.ts";

/** Just above the sphere surface (radius 1), so borders never z-fight with the fills. */
export const BORDER_RADIUS = 1.002;
/** Great-circle sample spacing in degrees: segments stay close to the curved surface. */
const BORDER_STEP_DEG = 1;

interface BorderLinesProps {
  /** The `domain-border` token colour. */
  color: Color;
}

/**
 * Domain borders as hairline `LineSegments` (ARCHITECTURE.md §2). Depth testing stays on,
 * so the sphere hides the lines on the far side.
 */
export function BorderLines({ color }: BorderLinesProps) {
  const data = usePlanetData();

  const geometry = useMemo(() => {
    const positions = borderPolylines(data, BORDER_STEP_DEG);
    for (let i = 0; i < positions.length; i++) positions[i] *= BORDER_RADIUS;
    const result = new BufferGeometry();
    result.setAttribute("position", new BufferAttribute(positions, 3));
    return result;
  }, [data]);

  useEffect(() => () => geometry.dispose(), [geometry]);

  return (
    <lineSegments geometry={geometry}>
      <lineBasicMaterial color={color} toneMapped={false} />
    </lineSegments>
  );
}
