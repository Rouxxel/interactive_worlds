import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { Color } from "three";
import { usePlanetData } from "../../App.tsx";
import type { FillPalette } from "../../geo/fillTexture.ts";
import { appStore, useAppState } from "../../state/store.ts";
import type { AppState } from "../../state/store.ts";
import Tooltip from "../../ui/Tooltip.tsx";
import { BorderLines } from "./BorderLines.tsx";
import { MarkerLayer, MarkerProjector, MarkerRegistry } from "./Markers3D.tsx";
import { startCameraFocus } from "./cameraFocus.ts";
import type { CameraFocus } from "./cameraFocus.ts";
import { PlanetMesh } from "./PlanetMesh.tsx";
import type { HighlightPalette } from "./PlanetMesh.tsx";
import { ShieldWall } from "./ShieldWall.tsx";
import { getReducedMotionQuery, useOrbitControls } from "./useOrbitControls.ts";

/** Starting camera distance: between the 1.3–4 clamps, with the whole globe in frame. */
const CAMERA_DISTANCE = 2.8;

type PointerPosition = { x: number; y: number } | null;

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
  const highlight: HighlightPalette = {
    text: readToken("--color-text"),
    accent: readToken("--color-accent"),
    accentDim: readToken("--color-accent-dim"),
  };
  return {
    palette,
    highlight,
    border: new Color(readToken("--color-domain-border")),
    accent: new Color(readToken("--color-accent")),
  };
}

const selectSelectedId = (state: AppState) => state.selectedId;
const selectHoveredId = (state: AppState) => state.hoveredId;

/**
 * Eases the camera to the selected domain's centre whenever the selection changes, including
 * a deep-linked selection at mount (AESTHETICS.md §6). The move cancels as soon as the user
 * grabs or zooms the globe. Must be called after `useOrbitControls()` in the same component:
 * its frame callback then runs after `controls.update()`, so the focus position wins for the
 * frames it animates, and OrbitControls simply continues from wherever the move left the camera.
 */
function useCameraFocus(): void {
  const data = usePlanetData();
  const selectedId = useAppState(selectSelectedId);
  const camera = useThree((state) => state.camera);
  const domElement = useThree((state) => state.gl.domElement);
  const focusRef = useRef<CameraFocus | null>(null);

  useEffect(() => {
    const domain = selectedId === null ? undefined : data.byId.get(selectedId);
    if (domain === undefined) return;
    const focus = startCameraFocus({
      from: { x: camera.position.x, y: camera.position.y, z: camera.position.z },
      center: domain.center,
      startMs: performance.now(),
      reducedMotion: getReducedMotionQuery()?.matches ?? false,
    });
    focusRef.current = focus;
    return () => focus.cancel();
  }, [selectedId, data, camera]);

  useEffect(() => {
    const cancel = () => {
      focusRef.current?.cancel();
      focusRef.current = null;
    };
    domElement.addEventListener("pointerdown", cancel);
    domElement.addEventListener("wheel", cancel, { passive: true });
    return () => {
      domElement.removeEventListener("pointerdown", cancel);
      domElement.removeEventListener("wheel", cancel);
    };
  }, [domElement]);

  useFrame(() => {
    const focus = focusRef.current;
    if (focus === null) return;
    const sample = focus.sample(performance.now());
    if (sample === null) {
      focusRef.current = null;
      return;
    }
    camera.position.set(sample.position.x, sample.position.y, sample.position.z);
    camera.lookAt(0, 0, 0);
    if (sample.done) focusRef.current = null;
  });
}

interface GlobeProps {
  onPointer: (position: PointerPosition) => void;
}

const Globe = memo(function Globe({ onPointer }: GlobeProps) {
  useOrbitControls();
  useCameraFocus();
  const colors = useMemo(() => readGlobeColors(), []);

  return (
    <>
      <PlanetMesh palette={colors.palette} highlight={colors.highlight} onPointer={onPointer} />
      <BorderLines color={colors.border} />
      <ShieldWall color={colors.accent} />
    </>
  );
});

/** The hovered domain's name next to the cursor (pointer devices only). */
function GlobeTooltip({ position }: { position: PointerPosition }) {
  const data = usePlanetData();
  const hoveredId = useAppState(selectHoveredId);
  const label = hoveredId === null ? null : (data.byId.get(hoveredId)?.name ?? null);
  return <Tooltip label={label} position={position} />;
}

/** The 3D globe view: a transparent canvas, so `bg` and the vignette show through. */
export default function GlobeView() {
  const [pointer, setPointer] = useState<PointerPosition>(null);
  // Shared between the projector inside the canvas and the DOM marker layer above it.
  const [markers] = useState(() => new MarkerRegistry());

  // The canvas never re-renders for pointer moves; only the tooltip does.
  const canvas = useMemo(
    () => (
      <Canvas
        gl={{ alpha: true, antialias: true }}
        camera={{ position: [0, 0, CAMERA_DISTANCE], fov: 45, near: 0.1, far: 100 }}
        // A click on empty space (no globe under the cursor, no drag) clears the selection.
        onPointerMissed={() => appStore.select(null)}
      >
        <Globe onPointer={setPointer} />
        {/* After Globe, so its frame callback sees the camera after controls and focus moved it. */}
        <MarkerProjector registry={markers} />
      </Canvas>
    ),
    [markers],
  );

  return (
    <>
      {canvas}
      <MarkerLayer registry={markers} />
      <GlobeTooltip position={pointer} />
    </>
  );
}
