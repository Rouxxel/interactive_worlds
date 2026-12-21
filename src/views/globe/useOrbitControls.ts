import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useRef, useState } from "react";
import { PerspectiveCamera } from "three";
import type { Camera } from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

/** Camera distance clamps (globe radius is 1); the max grows on narrow screens (`maxDistanceFor`). */
export const MIN_DISTANCE = 1.3;
export const MAX_DISTANCE = 4;
/** Starting camera distance on landscape screens; GlobeView's camera starts here too. */
export const START_DISTANCE = 2.8;
/** Room around the whole globe when it is fitted to the viewport (10 %). */
export const FIT_MARGIN = 1.1;
/** Vertical fov used when the camera is not a PerspectiveCamera (matches GlobeView). */
const FALLBACK_FOV_DEG = 45;

/** Canvas size in CSS px. */
export interface Viewport {
  width: number;
  height: number;
}

const DEG_TO_RAD = Math.PI / 180;

/** Distance at which a radius-1 sphere exactly spans a field of view with this half-angle. */
function distanceToFit(halfAngleRad: number): number {
  return 1 / Math.sin(halfAngleRad);
}

/** Horizontal half-angle of a camera with vertical fov `fovDeg` on a viewport of `aspect` (w / h). */
function horizontalHalfFov(aspect: number, fovDeg: number): number {
  return Math.atan(Math.tan((fovDeg / 2) * DEG_TO_RAD) * aspect);
}

/**
 * Farthest zoom-out for the canvas aspect: 4, or further when needed so the whole globe plus a
 * 10 % margin fits both across and top to bottom (a 375 × 812 phone needs about 5.85 at 45°).
 */
export function maxDistanceFor(aspect: number, fovDeg: number): number {
  const narrowestHalfFov = Math.min(horizontalHalfFov(aspect, fovDeg), (fovDeg / 2) * DEG_TO_RAD);
  return Math.max(MAX_DISTANCE, distanceToFit(narrowestHalfFov) * FIT_MARGIN);
}

/**
 * First-load camera distance: 2.8, or further on portrait screens so the whole globe plus a
 * 10 % margin fits across. Landscape keeps 2.8, which already shows the globe top to bottom.
 */
export function startDistanceFor(aspect: number, fovDeg: number): number {
  return Math.max(START_DISTANCE, distanceToFit(horizontalHalfFov(aspect, fovDeg)) * FIT_MARGIN);
}

function isMeasured({ width, height }: Viewport): boolean {
  return width > 0 && height > 0;
}

/**
 * Sets `maxDistance` for the viewport (call on mount and on every resize). A camera beyond a new,
 * smaller limit is pulled in by OrbitControls on its next update. Unmeasured canvases are ignored.
 */
export function fitControlsToViewport(
  controls: Pick<OrbitControlsSettings, "maxDistance">,
  viewport: Viewport,
  fovDeg: number,
): void {
  if (!isMeasured(viewport)) return;
  controls.maxDistance = maxDistanceFor(viewport.width / viewport.height, fovDeg);
}

/**
 * Moves `position` along its current direction to the start distance for the viewport.
 * Returns `false` (and leaves it alone) while the canvas is unmeasured.
 */
export function placeAtStartDistance(
  position: { x: number; y: number; z: number },
  viewport: Viewport,
  fovDeg: number,
): boolean {
  if (!isMeasured(viewport)) return false;
  const length = Math.hypot(position.x, position.y, position.z);
  if (length === 0) return false;
  const scale = startDistanceFor(viewport.width / viewport.height, fovDeg) / length;
  position.x *= scale;
  position.y *= scale;
  position.z *= scale;
  return true;
}

function cameraFovDeg(camera: Camera): number {
  return camera instanceof PerspectiveCamera ? camera.fov : FALLBACK_FOV_DEG;
}

/**
 * Places the camera at the start distance (module-level: it mutates the R3F camera) and refreshes
 * its world matrix, so a click before the next frame already raycasts from there.
 */
function placeCameraAtStart(camera: Camera, viewport: Viewport): boolean {
  if (!placeAtStartDistance(camera.position, viewport, cameraFovDeg(camera))) return false;
  camera.updateMatrixWorld();
  return true;
}

/**
 * OrbitControls measures `autoRotateSpeed` in revolutions per 60 s
 * (angle per second = 2π / 60 × speed), so 1.0 is one turn a minute: 6°/s.
 */
export const AUTO_ROTATE_SPEED = 1;

/** Idle time after the last pointer or wheel event before auto-rotate resumes. */
export const AUTO_ROTATE_RESUME_MS = 30_000;

export const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

/** The subset of OrbitControls the policy below touches. */
export type OrbitControlsSettings = Pick<
  OrbitControls,
  "enablePan" | "enableDamping" | "minDistance" | "maxDistance" | "autoRotate" | "autoRotateSpeed"
>;

/** Static configuration: no pan, damped, distance-clamped, auto-rotate on unless reduced motion. */
export function configureOrbitControls(controls: OrbitControlsSettings, reducedMotion: boolean): void {
  controls.enablePan = false;
  controls.enableDamping = true;
  controls.minDistance = MIN_DISTANCE;
  controls.maxDistance = MAX_DISTANCE;
  controls.autoRotateSpeed = AUTO_ROTATE_SPEED;
  controls.autoRotate = !reducedMotion;
}

export function getReducedMotionQuery(): MediaQueryList | null {
  if (typeof globalThis.matchMedia !== "function") return null;
  return globalThis.matchMedia(REDUCED_MOTION_QUERY);
}

/**
 * Cleanup function returned by `bindAutoRotate`, with `hold()` attached: while held (a domain
 * is selected), auto-rotate stays off and no resume is pending.
 */
export type AutoRotateBinding = (() => void) & {
  /**
   * `hold(true)` stops auto-rotate until `hold(false)` or the next pointer/wheel interaction;
   * `hold(false)` restarts the 30 s idle window. Repeating the current state is a no-op.
   */
  hold(held: boolean): void;
};

/**
 * Stops auto-rotate on the first pointer or wheel event on `target` and resumes it after
 * `AUTO_ROTATE_RESUME_MS` without one. While reduced motion matches, auto-rotate stays off.
 * `hold(true)` (any selection) keeps it off until the selection is cleared or the user
 * interacts; both restart the 30 s idle window.
 * Returns a cleanup function that removes every listener and pending timer.
 */
export function bindAutoRotate(
  controls: OrbitControlsSettings,
  target: EventTarget,
  reducedMotionQuery: MediaQueryList | null,
): AutoRotateBinding {
  let reducedMotion = reducedMotionQuery?.matches ?? false;
  let held = false;
  let resumeTimer: ReturnType<typeof setTimeout> | undefined;

  const clearResume = () => {
    if (resumeTimer !== undefined) clearTimeout(resumeTimer);
    resumeTimer = undefined;
  };

  /** Auto-rotate off now; back on after 30 s idle unless held or reduced motion. */
  const scheduleResume = () => {
    controls.autoRotate = false;
    clearResume();
    if (reducedMotion || held) return;
    resumeTimer = setTimeout(() => {
      resumeTimer = undefined;
      if (!reducedMotion && !held) controls.autoRotate = true;
    }, AUTO_ROTATE_RESUME_MS);
  };

  // Grabbing or zooming the globe hands control back to the user: it releases a hold.
  const onInteraction = () => {
    held = false;
    scheduleResume();
  };

  const onReducedMotionChange = (event: MediaQueryListEvent) => {
    reducedMotion = event.matches;
    clearResume();
    controls.autoRotate = !reducedMotion && !held;
  };

  const hold = (next: boolean) => {
    if (next === held) return;
    held = next;
    scheduleResume();
  };

  configureOrbitControls(controls, reducedMotion);
  target.addEventListener("pointerdown", onInteraction);
  target.addEventListener("wheel", onInteraction, { passive: true });
  reducedMotionQuery?.addEventListener("change", onReducedMotionChange);

  const cleanup = () => {
    clearResume();
    target.removeEventListener("pointerdown", onInteraction);
    target.removeEventListener("wheel", onInteraction);
    reducedMotionQuery?.removeEventListener("change", onReducedMotionChange);
  };
  return Object.assign(cleanup, { hold });
}

/** Handle returned by `useOrbitControls`; stable for the component's lifetime. */
export interface AutoRotateHandle {
  /** Holds auto-rotate off while `true` (see `AutoRotateBinding.hold`); survives control rebinds. */
  hold(held: boolean): void;
}

/** Attaches globe OrbitControls to the R3F camera and canvas; call inside `<Canvas>`. */
export function useOrbitControls(): AutoRotateHandle {
  const camera = useThree((state) => state.camera);
  const domElement = useThree((state) => state.gl.domElement);
  const width = useThree((state) => state.size.width);
  const height = useThree((state) => state.size.height);
  const controlsRef = useRef<OrbitControls | null>(null);
  const bindingRef = useRef<AutoRotateBinding | null>(null);
  const heldRef = useRef(false);
  /** Whether the first-load start distance has been applied (only once, never on resize). */
  const placedRef = useRef(false);

  useEffect(() => {
    const controls = new OrbitControls(camera, domElement);
    const binding = bindAutoRotate(controls, domElement, getReducedMotionQuery());
    binding.hold(heldRef.current);
    controlsRef.current = controls;
    bindingRef.current = binding;
    return () => {
      controlsRef.current = null;
      bindingRef.current = null;
      binding();
      controls.dispose();
    };
  }, [camera, domElement]);

  // Declared after the binding effect so it runs after it (also on a rebind, which resets the
  // max to 4): fit the zoom-out limit to the canvas aspect, and the camera on first load.
  useEffect(() => {
    const viewport = { width, height };
    const controls = controlsRef.current;
    if (controls !== null) fitControlsToViewport(controls, viewport, cameraFovDeg(camera));
    if (!placedRef.current) placedRef.current = placeCameraAtStart(camera, viewport);
  }, [camera, domElement, width, height]);

  // Damping and auto-rotate only advance when update() runs every frame.
  useFrame((_, delta) => {
    controlsRef.current?.update(delta);
  });

  const [handle] = useState<AutoRotateHandle>(() => ({
    hold(held) {
      heldRef.current = held;
      bindingRef.current?.hold(held);
    },
  }));
  return handle;
}
