import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AUTO_ROTATE_RESUME_MS,
  AUTO_ROTATE_SPEED,
  bindAutoRotate,
  configureOrbitControls,
  getReducedMotionQuery,
  MAX_DISTANCE,
  MIN_DISTANCE,
  REDUCED_MOTION_QUERY,
  type OrbitControlsSettings,
} from "./useOrbitControls.ts";

// The policy is tested without WebGL or a React tree; the R3F hooks are never called here.
vi.mock("@react-three/fiber", () => ({ useFrame: vi.fn(), useThree: vi.fn() }));

function mockControls(): OrbitControlsSettings {
  return {
    enablePan: true,
    enableDamping: false,
    minDistance: 0,
    maxDistance: Infinity,
    autoRotate: false,
    autoRotateSpeed: 2,
  };
}

type ChangeListener = (event: MediaQueryListEvent) => void;

/** A controllable MediaQueryList; `set()` flips `matches` and fires `change`. */
function mockMediaQuery(matches: boolean) {
  const listeners = new Set<ChangeListener>();
  const query = {
    matches,
    media: REDUCED_MOTION_QUERY,
    addEventListener: vi.fn((_type: string, listener: ChangeListener) => listeners.add(listener)),
    removeEventListener: vi.fn((_type: string, listener: ChangeListener) => listeners.delete(listener)),
  };
  const set = (next: boolean) => {
    query.matches = next;
    for (const listener of listeners) listener({ matches: next } as MediaQueryListEvent);
  };
  return { query: query as unknown as MediaQueryList, set, listeners };
}

describe("configureOrbitControls", () => {
  it("disables pan, enables damping and clamps distance to 1.3–4", () => {
    const controls = mockControls();
    configureOrbitControls(controls, false);
    expect(controls.enablePan).toBe(false);
    expect(controls.enableDamping).toBe(true);
    expect(controls.minDistance).toBe(1.3);
    expect(controls.maxDistance).toBe(4);
    expect([MIN_DISTANCE, MAX_DISTANCE]).toEqual([1.3, 4]);
  });

  it("auto-rotates at about 6°/s", () => {
    const controls = mockControls();
    configureOrbitControls(controls, false);
    expect(controls.autoRotate).toBe(true);
    expect(controls.autoRotateSpeed).toBe(AUTO_ROTATE_SPEED);
    // OrbitControls turns (2π / 60) × autoRotateSpeed radians per second.
    const degreesPerSecond = ((2 * Math.PI) / 60) * controls.autoRotateSpeed * (180 / Math.PI);
    expect(degreesPerSecond).toBeCloseTo(6);
  });

  it("leaves auto-rotate off under reduced motion", () => {
    const controls = mockControls();
    configureOrbitControls(controls, true);
    expect(controls.autoRotate).toBe(false);
    expect(controls.minDistance).toBe(1.3);
    expect(controls.maxDistance).toBe(4);
  });
});

describe("getReducedMotionQuery", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("queries prefers-reduced-motion through matchMedia", () => {
    const { query } = mockMediaQuery(true);
    const matchMedia = vi.fn(() => query);
    vi.stubGlobal("matchMedia", matchMedia);
    expect(getReducedMotionQuery()).toBe(query);
    expect(matchMedia).toHaveBeenCalledWith("(prefers-reduced-motion: reduce)");
  });

  it("returns null when matchMedia is unavailable", () => {
    vi.stubGlobal("matchMedia", undefined);
    expect(getReducedMotionQuery()).toBeNull();
  });
});

describe("bindAutoRotate", () => {
  let target: EventTarget;
  let controls: OrbitControlsSettings;

  beforeEach(() => {
    vi.useFakeTimers();
    target = new EventTarget();
    controls = mockControls();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("configures the controls and starts auto-rotating", () => {
    bindAutoRotate(controls, target, mockMediaQuery(false).query);
    expect(controls.enablePan).toBe(false);
    expect(controls.minDistance).toBe(1.3);
    expect(controls.maxDistance).toBe(4);
    expect(controls.autoRotate).toBe(true);
  });

  it.each(["pointerdown", "wheel"])("stops on the first %s and resumes after 30 s idle", (type) => {
    bindAutoRotate(controls, target, mockMediaQuery(false).query);
    target.dispatchEvent(new Event(type));
    expect(controls.autoRotate).toBe(false);

    vi.advanceTimersByTime(AUTO_ROTATE_RESUME_MS - 1);
    expect(controls.autoRotate).toBe(false);
    vi.advanceTimersByTime(1);
    expect(controls.autoRotate).toBe(true);
    expect(AUTO_ROTATE_RESUME_MS).toBe(30_000);
  });

  it("restarts the 30 s idle window on every interaction", () => {
    bindAutoRotate(controls, target, null);
    target.dispatchEvent(new Event("pointerdown"));
    vi.advanceTimersByTime(20_000);
    target.dispatchEvent(new Event("wheel"));
    vi.advanceTimersByTime(20_000);
    expect(controls.autoRotate).toBe(false);
    vi.advanceTimersByTime(10_000);
    expect(controls.autoRotate).toBe(true);
  });

  it("never auto-rotates while reduced motion matches", () => {
    bindAutoRotate(controls, target, mockMediaQuery(true).query);
    expect(controls.autoRotate).toBe(false);
    target.dispatchEvent(new Event("pointerdown"));
    vi.advanceTimersByTime(AUTO_ROTATE_RESUME_MS * 2);
    expect(controls.autoRotate).toBe(false);
  });

  it("follows reduced-motion changes at runtime", () => {
    const media = mockMediaQuery(false);
    bindAutoRotate(controls, target, media.query);
    target.dispatchEvent(new Event("pointerdown"));
    media.set(true);
    expect(controls.autoRotate).toBe(false);
    vi.advanceTimersByTime(AUTO_ROTATE_RESUME_MS);
    expect(controls.autoRotate).toBe(false);
    media.set(false);
    expect(controls.autoRotate).toBe(true);
  });

  it("removes listeners and the pending resume on cleanup", () => {
    const media = mockMediaQuery(false);
    const unbind = bindAutoRotate(controls, target, media.query);
    target.dispatchEvent(new Event("pointerdown"));
    unbind();

    vi.advanceTimersByTime(AUTO_ROTATE_RESUME_MS);
    expect(controls.autoRotate).toBe(false);
    controls.autoRotate = true;
    target.dispatchEvent(new Event("wheel"));
    expect(controls.autoRotate).toBe(true);
    expect(media.listeners.size).toBe(0);
  });
  describe("hold (any selection)", () => {
    it("keeps auto-rotate off after an outside select until the selection is cleared and 30 s pass", () => {
      const binding = bindAutoRotate(controls, target, mockMediaQuery(false).query);
      expect(controls.autoRotate).toBe(true);

      binding.hold(true); // select(id) from the list, search, inspector or a deep link
      expect(controls.autoRotate).toBe(false);
      vi.advanceTimersByTime(AUTO_ROTATE_RESUME_MS * 4);
      expect(controls.autoRotate).toBe(false);

      binding.hold(false); // select(null)
      vi.advanceTimersByTime(AUTO_ROTATE_RESUME_MS - 1);
      expect(controls.autoRotate).toBe(false);
      vi.advanceTimersByTime(1);
      expect(controls.autoRotate).toBe(true);
    });

    it("cancels a pending resume when a selection arrives (a click on a domain)", () => {
      const binding = bindAutoRotate(controls, target, null);
      target.dispatchEvent(new Event("pointerdown"));
      binding.hold(true);
      vi.advanceTimersByTime(AUTO_ROTATE_RESUME_MS * 2);
      expect(controls.autoRotate).toBe(false);
    });

    it("releases on user interaction, which restarts the 30 s idle window", () => {
      const binding = bindAutoRotate(controls, target, null);
      binding.hold(true);
      target.dispatchEvent(new Event("wheel"));
      vi.advanceTimersByTime(AUTO_ROTATE_RESUME_MS - 1);
      expect(controls.autoRotate).toBe(false);
      vi.advanceTimersByTime(1);
      expect(controls.autoRotate).toBe(true);
      // Clearing after the release changes nothing: the hold is already gone.
      binding.hold(false);
      expect(controls.autoRotate).toBe(true);
    });

    it("repeating the current hold state changes nothing", () => {
      const binding = bindAutoRotate(controls, target, null);
      binding.hold(false);
      expect(controls.autoRotate).toBe(true);
      binding.hold(true);
      binding.hold(true);
      vi.advanceTimersByTime(AUTO_ROTATE_RESUME_MS);
      expect(controls.autoRotate).toBe(false);
    });

    it("stays off when reduced motion turns off while held", () => {
      const media = mockMediaQuery(true);
      const binding = bindAutoRotate(controls, target, media.query);
      binding.hold(true);
      media.set(false);
      expect(controls.autoRotate).toBe(false);
      binding.hold(false);
      vi.advanceTimersByTime(AUTO_ROTATE_RESUME_MS);
      expect(controls.autoRotate).toBe(true);
    });

    it("never resumes under reduced motion, held or not", () => {
      const binding = bindAutoRotate(controls, target, mockMediaQuery(true).query);
      binding.hold(true);
      binding.hold(false);
      vi.advanceTimersByTime(AUTO_ROTATE_RESUME_MS * 2);
      expect(controls.autoRotate).toBe(false);
    });

    it("leaves no timer behind after cleanup", () => {
      const binding = bindAutoRotate(controls, target, null);
      binding.hold(true);
      binding.hold(false);
      binding();
      vi.advanceTimersByTime(AUTO_ROTATE_RESUME_MS);
      expect(controls.autoRotate).toBe(false);
    });
  });
});
