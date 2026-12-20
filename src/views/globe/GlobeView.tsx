import { Canvas } from "@react-three/fiber";
import { useMemo } from "react";
import { Color } from "three";
import type { FillPalette } from "../../geo/fillTexture.ts";
import { BorderLines } from "./BorderLines.tsx";
import { PlanetMesh } from "./PlanetMesh.tsx";
import { ShieldWall } from "./ShieldWall.tsx";
import { useOrbitControls } from "./useOrbitControls.ts";

/** Starting camera distance: between the 1.3–4 clamps, with the whole globe in frame. */
const CAMERA_DISTANCE = 2.8;

/** Reads an AESTHETICS colour token (a CSS custom property from `index.css`) as a CSS colour string. */
function readToken(name: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  if (value === "") throw new Error(`Missing colour token ${name}`);
  return value;
}

/** Every token colour the globe uses, read once at mount. */
function readGlobeColors() {
  const palette: FillPalette = {
    water: readToken("--color-water"),
    unclaimed: readToken("--color-unclaimed"),
    unclaimedHatch: readToken("--color-unclaimed-hatch"),
  };
  return {
    palette,
    border: new Color(readToken("--color-domain-border")),
    accent: new Color(readToken("--color-accent")),
  };
}

function Globe() {
  useOrbitControls();
  const colors = useMemo(() => readGlobeColors(), []);

  return (
    <>
      <PlanetMesh palette={colors.palette} />
      <BorderLines color={colors.border} />
      <ShieldWall color={colors.accent} />
    </>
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
