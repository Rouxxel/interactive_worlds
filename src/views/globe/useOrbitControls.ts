import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useRef, useState } from "react";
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
  const controlsRef = useRef<OrbitControls | null>(null);
  const bindingRef = useRef<AutoRotateBinding | null>(null);
  const heldRef = useRef(false);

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
