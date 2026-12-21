import { MeshBasicMaterial, PerspectiveCamera, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import { lonLatToVec3, vec3ToLonLat } from "../../geo/coords.ts";
import type { Vec3 } from "../../geo/coords.ts";
import {
  applyFadeOpacity,
  cubicBezier,
  easeOut,
  HOVER_FADE_MS,
  OpacityFade,
  offsetFocusDirection,
  FOCUS_DURATION_MS,
  focusEasing,
  focusPosition,
  MAX_FOCUS_LAT,
  screenPxToSurfaceDeg,
  slerpDirection,
  startCameraFocus,
} from "./cameraFocus.ts";

const DOOMSTADT = { lon: 3.68, lat: 9.57 };
/** The globe's starting camera: on +z at distance 2.8, looking at lon -90, lat 0. */
const START: Vec3 = { x: 0, y: 0, z: 2.8 };

function expectVec(actual: Vec3, expected: Vec3, digits = 6) {
  expect(actual.x).toBeCloseTo(expected.x, digits);
  expect(actual.y).toBeCloseTo(expected.y, digits);
  expect(actual.z).toBeCloseTo(expected.z, digits);
}

function len(v: Vec3) {
  return Math.hypot(v.x, v.y, v.z);
}

describe("cubicBezier", () => {
  it("pins the endpoints and clamps outside [0, 1]", () => {
    expect(focusEasing(0)).toBe(0);
    expect(focusEasing(1)).toBe(1);
    expect(focusEasing(-0.5)).toBe(0);
    expect(focusEasing(2)).toBe(1);
  });

  it("is the identity for the linear curve", () => {
    const linear = cubicBezier(0, 0, 1, 1);
    for (const t of [0.1, 0.25, 0.5, 0.9]) expect(linear(t)).toBeCloseTo(t, 5);
  });

  it("matches the CSS ease-out curve: fast start, monotonic", () => {
    // cubic-bezier(0.22, 1, 0.36, 1) is already past 80 % of the move at half time.
    expect(focusEasing(0.5)).toBeGreaterThan(0.8);
    let previous = 0;
    for (let t = 0.05; t <= 1; t += 0.05) {
      const value = focusEasing(t);
      expect(value).toBeGreaterThanOrEqual(previous);
      previous = value;
    }
  });
});

describe("slerpDirection", () => {
  it("returns unit vectors on the arc between the two directions", () => {
    const a = { x: 2, y: 0, z: 0 };
    const b = { x: 0, y: 0, z: -5 };
    expectVec(slerpDirection(a, b, 0), { x: 1, y: 0, z: 0 });
    expectVec(slerpDirection(a, b, 1), { x: 0, y: 0, z: -1 });
    expectVec(slerpDirection(a, b, 0.5), { x: Math.SQRT1_2, y: 0, z: -Math.SQRT1_2 });
  });

  it("handles identical and antipodal directions", () => {
    const a = { x: 0, y: 0, z: 1 };
    expectVec(slerpDirection(a, a, 0.5), a);
    const b = { x: 0, y: 0, z: -1 };
    expectVec(slerpDirection(a, b, 1), b);
    expect(len(slerpDirection(a, b, 0.5))).toBeCloseTo(1, 6);
    expect(slerpDirection(a, b, 0.5).z).toBeCloseTo(0, 6);
  });
});

describe("focusPosition", () => {
  it("puts the camera above the centre at the given distance", () => {
    const position = focusPosition(DOOMSTADT, 2.8);
    expect(len(position)).toBeCloseTo(2.8, 6);
    const { lon, lat } = vec3ToLonLat(position);
    expect(lon).toBeCloseTo(DOOMSTADT.lon, 6);
    expect(lat).toBeCloseTo(DOOMSTADT.lat, 6);
  });

  it("keeps the camera off the poles", () => {
    expect(vec3ToLonLat(focusPosition({ lon: 0, lat: 90 }, 2)).lat).toBeCloseTo(MAX_FOCUS_LAT, 6);
    expect(vec3ToLonLat(focusPosition({ lon: 0, lat: -90 }, 2)).lat).toBeCloseTo(-MAX_FOCUS_LAT, 6);
  });
});

describe("startCameraFocus", () => {
  const T0 = 10_000;

  it("starts at the current camera position", () => {
    const focus = startCameraFocus({ from: START, center: DOOMSTADT, startMs: T0, reducedMotion: false });
    const sample = focus.sample(T0);
    expect(sample?.done).toBe(false);
    expectVec(sample!.position, START);
  });

  it("ends looking at the domain centre, at the same distance, after exactly 800 ms", () => {
    expect(FOCUS_DURATION_MS).toBe(800);
    const focus = startCameraFocus({ from: START, center: DOOMSTADT, startMs: T0, reducedMotion: false });

    const almost = focus.sample(T0 + FOCUS_DURATION_MS - 1);
    expect(almost?.done).toBe(false);

    const end = focus.sample(T0 + FOCUS_DURATION_MS);
    expect(end?.done).toBe(true);
    expectVec(end!.position, lonLatToVec3(DOOMSTADT.lon, DOOMSTADT.lat, 2.8));

    // Later samples hold the end position.
    expectVec(focus.sample(T0 + 5_000)!.position, end!.position);
  });

  it("keeps the distance and follows the easing in between", () => {
    const focus = startCameraFocus({ from: START, center: DOOMSTADT, startMs: T0, reducedMotion: false });
    const target = lonLatToVec3(DOOMSTADT.lon, DOOMSTADT.lat, 1);
    const totalAngle = Math.acos((START.z / 2.8) * target.z);
    for (const t of [0.1, 0.3, 0.5, 0.8]) {
      const position = focus.sample(T0 + t * FOCUS_DURATION_MS)!.position;
      expect(len(position)).toBeCloseTo(2.8, 6);
      const travelled = Math.acos(position.z / 2.8);
      expect(travelled / totalAngle).toBeCloseTo(focusEasing(t), 4);
    }
  });

  it("honours a custom duration", () => {
    const focus = startCameraFocus({
      from: START,
      center: DOOMSTADT,
      startMs: T0,
      reducedMotion: false,
      durationMs: 200,
    });
    expect(focus.sample(T0 + 199)?.done).toBe(false);
    expect(focus.sample(T0 + 200)?.done).toBe(true);
  });

  it("jumps straight to the end under reduced motion", () => {
    const focus = startCameraFocus({ from: START, center: DOOMSTADT, startMs: T0, reducedMotion: true });
    const sample = focus.sample(T0);
    expect(sample?.done).toBe(true);
    expectVec(sample!.position, lonLatToVec3(DOOMSTADT.lon, DOOMSTADT.lat, 2.8));
  });

  it("stops producing positions once cancelled", () => {
    const focus = startCameraFocus({ from: START, center: DOOMSTADT, startMs: T0, reducedMotion: false });
    expect(focus.sample(T0 + 100)).not.toBeNull();
    expect(focus.cancelled).toBe(false);
    focus.cancel();
    expect(focus.cancelled).toBe(true);
    expect(focus.sample(T0 + 200)).toBeNull();
    expect(focus.sample(T0 + FOCUS_DURATION_MS)).toBeNull();
  });
});

describe("screenPxToSurfaceDeg", () => {
  it("converts CSS px to degrees from the camera distance, fov and viewport height", () => {
    // d = 2, fov 90°: the surface strip is 2 world units = 2 rad tall over 900 px.
    expect(screenPxToSurfaceDeg(450, 2, 90, 900)).toBeCloseTo(180 / Math.PI, 6);
    // The default globe view: 12 px at d 2.8, fov 45°, 900 px is about 1 degree.
    const tolerance = screenPxToSurfaceDeg(12, 2.8, 45, 900);
    expect(tolerance).toBeGreaterThan(0.9);
    expect(tolerance).toBeLessThan(1.2);
  });

  it("shrinks as the camera zooms in and never goes negative", () => {
    expect(screenPxToSurfaceDeg(12, 1.3, 45, 900)).toBeLessThan(screenPxToSurfaceDeg(12, 4, 45, 900));
    expect(screenPxToSurfaceDeg(12, 0.5, 45, 900)).toBe(0);
    expect(screenPxToSurfaceDeg(12, 2, 45, 0)).toBe(0);
  });
});

/** Screen position (CSS px) of `point` for a camera at `position` looking at the origin. */
function project(point: Vec3, position: Vec3, width: number, height: number, fov = 45) {
  const camera = new PerspectiveCamera(fov, width / height, 0.1, 100);
  camera.position.set(position.x, position.y, position.z);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  const ndc = new Vector3(point.x, point.y, point.z).project(camera);
  return { x: ((ndc.x + 1) / 2) * width, y: ((1 - ndc.y) / 2) * height };
}

function scaled(v: Vec3, k: number): Vec3 {
  return { x: v.x * k, y: v.y * k, z: v.z * k };
}

describe("offsetFocusDirection (drawer-aware focus)", () => {
  const W = 1440;
  const H = 900;
  const drawer = { xPx: -200, yPx: 0, viewportWidth: W, viewportHeight: H, fovDeg: 45 };

  it("puts the domain at the x-centre of the area left of the 400 px drawer at 1440 × 900 (within 2 %)", () => {
    const visibleCentreX = (W - 400) / 2;
    for (const distance of [1.3, 2.8, 4]) {
      const direction = offsetFocusDirection(DOOMSTADT, distance, drawer);
      expect(len(direction)).toBeCloseTo(1, 9);
      const screen = project(lonLatToVec3(DOOMSTADT.lon, DOOMSTADT.lat, 1), scaled(direction, distance), W, H);
      expect(Math.abs(screen.x - visibleCentreX) / W).toBeLessThan(0.02);
      expect(Math.abs(screen.y - H / 2) / H).toBeLessThan(0.02);
    }
  });

  it("is exact (sub-pixel) across latitudes and longitudes", () => {
    for (const center of [
      { lon: -120, lat: 50 },
      { lon: 170, lat: -40 },
      { lon: 0, lat: 0 },
      { lon: 45, lat: 70 },
    ]) {
      const direction = offsetFocusDirection(center, 2.8, drawer);
      const screen = project(lonLatToVec3(center.lon, center.lat, 1), scaled(direction, 2.8), W, H);
      expect(screen.x).toBeCloseTo(520, 0);
      expect(screen.y).toBeCloseTo(450, 0);
    }
  });

  it("puts the domain in the middle of the area above a 60 % bottom sheet at 375 × 812", () => {
    const sheet = { xPx: 0, yPx: -0.3 * 812, viewportWidth: 375, viewportHeight: 812, fovDeg: 45 };
    const direction = offsetFocusDirection(DOOMSTADT, 2.8, sheet);
    const screen = project(lonLatToVec3(DOOMSTADT.lon, DOOMSTADT.lat, 1), scaled(direction, 2.8), 375, 812);
    expect(screen.x).toBeCloseTo(375 / 2, 0);
    expect(screen.y).toBeCloseTo(0.2 * 812, 0);
  });

  it("is the plain focus direction with no offset", () => {
    expectVec(
      offsetFocusDirection(DOOMSTADT, 2.8, { ...drawer, xPx: 0 }),
      lonLatToVec3(DOOMSTADT.lon, DOOMSTADT.lat, 1),
    );
  });

  it("keeps the camera off the poles and clamps offsets beyond the limb", () => {
    const pole = offsetFocusDirection({ lon: 10, lat: 89 }, 1.3, drawer);
    expect(vec3ToLonLat(pole).lat).toBeLessThanOrEqual(MAX_FOCUS_LAT + 1e-9);
    // An offset beyond the globe's limb lands on the limb instead of producing NaN.
    const far = offsetFocusDirection(DOOMSTADT, 4, { ...drawer, xPx: -700 });
    expect(Number.isFinite(far.x) && Number.isFinite(far.y) && Number.isFinite(far.z)).toBe(true);
    const n = lonLatToVec3(DOOMSTADT.lon, DOOMSTADT.lat, 1);
    expect(n.x * far.x + n.y * far.y + n.z * far.z).toBeGreaterThanOrEqual(1 / 4 - 1e-6);
  });

  it("startCameraFocus ends at the offset position and keeps the distance", () => {
    const focus = startCameraFocus({ from: START, center: DOOMSTADT, startMs: 0, reducedMotion: true, offset: drawer });
    const end = focus.sample(0)!;
    expect(end.done).toBe(true);
    expect(len(end.position)).toBeCloseTo(2.8, 9);
    expectVec(end.position, scaled(offsetFocusDirection(DOOMSTADT, 2.8, drawer), 2.8));
  });

  describe("portrait sheet focus from the fitted distance (F-21)", () => {
    const PW = 375;
    const PH = 812;
    const sheet = { xPx: 0, yPx: -0.3 * PH, viewportWidth: PW, viewportHeight: PH, fovDeg: 45 };
    const PORTRAIT_START: Vec3 = { x: 0, y: 0, z: 5.85 };

    it("moves the camera in so the domain is centred in the band above the sheet at 375 Ã— 812", () => {
      const focus = startCameraFocus({ from: PORTRAIT_START, center: DOOMSTADT, startMs: 0, reducedMotion: true, offset: sheet });
      const end = focus.sample(0)!;
      expect(end.done).toBe(true);
      const distance = len(end.position);
      expect(distance).toBeLessThanOrEqual(4);
      expect(distance).toBeGreaterThanOrEqual(1.3);
      const screen = project(lonLatToVec3(DOOMSTADT.lon, DOOMSTADT.lat, 1), end.position, PW, PH);
      expect(Math.abs(screen.x - PW / 2) / PW).toBeLessThan(0.02);
      expect(Math.abs(screen.y - (0.4 * PH) / 2) / PH).toBeLessThan(0.02);
    });

    it("eases the distance in with the move and starts where the camera is", () => {
      const focus = startCameraFocus({ from: PORTRAIT_START, center: DOOMSTADT, startMs: 0, reducedMotion: false, offset: sheet });
      expectVec(focus.sample(0)!.position, PORTRAIT_START);
      const endDistance = len(focus.sample(FOCUS_DURATION_MS)!.position);
      const mid = len(focus.sample(FOCUS_DURATION_MS / 2)!.position);
      expect(mid).toBeLessThan(5.85);
      expect(mid).toBeGreaterThan(endDistance);
      expect(mid).toBeCloseTo(5.85 + (endDistance - 5.85) * focusEasing(0.5), 6);
    });

    it("keeps the distance when the offset point is already on the globe", () => {
      for (const distance of [1.3, 2.8]) {
        const focus = startCameraFocus({
          from: { x: 0, y: 0, z: distance },
          center: DOOMSTADT,
          startMs: 0,
          reducedMotion: true,
          offset: sheet,
        });
        expect(len(focus.sample(0)!.position)).toBeCloseTo(distance, 9);
      }
    });

    it("keeps the distance on desktop (1440 Ã— 900 drawer) up to the max distance", () => {
      for (const distance of [1.3, 2.8, 4]) {
        const focus = startCameraFocus({
          from: { x: 0, y: 0, z: distance },
          center: DOOMSTADT,
          startMs: 0,
          reducedMotion: true,
          offset: drawer,
        });
        expect(len(focus.sample(0)!.position)).toBeCloseTo(distance, 9);
      }
    });
  });
});

describe("hover fade (OpacityFade)", () => {
  it("fades the overlay material opacity in over 120 ms ease-out", () => {
    expect(HOVER_FADE_MS).toBe(120);
    const fade = new OpacityFade();
    const material = new MeshBasicMaterial({ transparent: true });
    fade.to(1, 1000, false, 0);

    applyFadeOpacity(material, fade, 1000);
    expect(material.opacity).toBe(0);
    applyFadeOpacity(material, fade, 1060);
    expect(material.opacity).toBeCloseTo(easeOut(0.5), 9);
    expect(material.opacity).toBeGreaterThan(0.5); // ease-out: fast start
    applyFadeOpacity(material, fade, 1119);
    expect(material.opacity).toBeLessThan(1);
    expect(fade.running(1119)).toBe(true);
    applyFadeOpacity(material, fade, 1120);
    expect(material.opacity).toBe(1);
    expect(fade.running(1120)).toBe(false);
  });

  it("fades out from wherever it is", () => {
    const fade = new OpacityFade();
    fade.to(1, 0, false, 0);
    const mid = fade.value(30);
    fade.to(0, 30, false);
    expect(fade.value(30)).toBeCloseTo(mid, 9);
    expect(fade.value(150)).toBe(0);
  });

  it("is instant under reduced motion", () => {
    const fade = new OpacityFade();
    const material = new MeshBasicMaterial({ transparent: true, opacity: 0 });
    fade.to(1, 500, true, 0);
    applyFadeOpacity(material, fade, 500);
    expect(material.opacity).toBe(1);
    fade.to(0, 510, true);
    applyFadeOpacity(material, fade, 510);
    expect(material.opacity).toBe(0);
  });

  it("matches the CSS ease-out curve", () => {
    expect(easeOut(0)).toBe(0);
    expect(easeOut(1)).toBe(1);
    expect(easeOut(0.5)).toBeCloseTo(cubicBezier(0, 0, 0.58, 1)(0.5), 12);
  });
});
