import { Canvas } from "@react-three/fiber";
import { useMemo } from "react";
import { Color } from "three";
import { useOrbitControls } from "./useOrbitControls.ts";

/** Starting camera distance: between the 1.3–4 clamps, with the whole globe in frame. */
const CAMERA_DISTANCE = 2.8;

/** Reads an AESTHETICS colour token (a CSS custom property from `index.css`) as a three.js colour. */
function readColorToken(name: string): Color {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  if (value === "") throw new Error(`Missing colour token ${name}`);
  return new Color(value);
}

function Globe() {
  useOrbitControls();
  const water = useMemo(() => readColorToken("--color-water"), []);

  return (
    <mesh>
      <sphereGeometry args={[1, 96, 64]} />
      {/* Unlit and not tone-mapped, so the sphere renders exactly the token colour. */}
      <meshBasicMaterial color={water} toneMapped={false} />
    </mesh>
  );
}

/** The 3D globe view: a transparent canvas, so `bg` and the vignette show through. */
export default function GlobeView() {
  return (
    <Canvas
      gl={{ alpha: true, antialias: true }}
      camera={{ position: [0, 0, CAMERA_DISTANCE], fov: 45, near: 0.1, far: 100 }}
    >
      <Globe />
    </Canvas>
  );
}
