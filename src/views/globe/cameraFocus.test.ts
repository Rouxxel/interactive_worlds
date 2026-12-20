import { describe, expect, it } from "vitest";
import { lonLatToVec3, vec3ToLonLat } from "../../geo/coords.ts";
import type { Vec3 } from "../../geo/coords.ts";
import {
  cubicBezier,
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
