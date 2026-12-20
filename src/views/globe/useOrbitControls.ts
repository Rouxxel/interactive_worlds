import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useRef } from "react";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

/** Camera distance clamps (globe radius is 1). */
export const MIN_DISTANCE = 1.3;
export const MAX_DISTANCE = 4;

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
 * Stops auto-rotate on the first pointer or wheel event on `target` and resumes it after
 * `AUTO_ROTATE_RESUME_MS` without one. While reduced motion matches, auto-rotate stays off.
 * Returns a cleanup function that removes every listener and pending timer.
 */
export function bindAutoRotate(
  controls: OrbitControlsSettings,
  target: EventTarget,
  reducedMotionQuery: MediaQueryList | null,
): () => void {
  let reducedMotion = reducedMotionQuery?.matches ?? false;
  let resumeTimer: ReturnType<typeof setTimeout> | undefined;

  const clearResume = () => {
    if (resumeTimer !== undefined) clearTimeout(resumeTimer);
    resumeTimer = undefined;
  };

  const onInteraction = () => {
    controls.autoRotate = false;
    clearResume();
    if (reducedMotion) return;
    resumeTimer = setTimeout(() => {
      resumeTimer = undefined;
      if (!reducedMotion) controls.autoRotate = true;
    }, AUTO_ROTATE_RESUME_MS);
  };

  const onReducedMotionChange = (event: MediaQueryListEvent) => {
    reducedMotion = event.matches;
    clearResume();
    controls.autoRotate = !reducedMotion;
  };

  configureOrbitControls(controls, reducedMotion);
  target.addEventListener("pointerdown", onInteraction);
  target.addEventListener("wheel", onInteraction, { passive: true });
  reducedMotionQuery?.addEventListener("change", onReducedMotionChange);

  return () => {
    clearResume();
    target.removeEventListener("pointerdown", onInteraction);
    target.removeEventListener("wheel", onInteraction);
    reducedMotionQuery?.removeEventListener("change", onReducedMotionChange);
  };
}

/** Attaches globe OrbitControls to the R3F camera and canvas; call inside `<Canvas>`. */
export function useOrbitControls(): void {
  const camera = useThree((state) => state.camera);
  const domElement = useThree((state) => state.gl.domElement);
  const controlsRef = useRef<OrbitControls | null>(null);

  useEffect(() => {
    const controls = new OrbitControls(camera, domElement);
    const unbind = bindAutoRotate(controls, domElement, getReducedMotionQuery());
    controlsRef.current = controls;
    return () => {
      controlsRef.current = null;
      unbind();
      controls.dispose();
    };
  }, [camera, domElement]);

  // Damping and auto-rotate only advance when update() runs every frame.
  useFrame((_, delta) => {
    controlsRef.current?.update(delta);
  });
}
