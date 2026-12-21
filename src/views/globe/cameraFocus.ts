// Camera focus for the globe (AESTHETICS.md §6): swings the camera around the origin until
// it looks straight down at a domain centre, keeping its current distance (an off-centre focus
// may move in, see `offsetFocusDistance`). The camera always
// looks at the origin (OrbitControls' fixed target), so a position fully defines the view.
// Pure math with an injected clock: no three.js, no DOM, testable with plain numbers.
import { lonLatToVec3 } from "../../geo/coords.ts";
import type { LonLat, Vec3 } from "../../geo/coords.ts";

/** Camera focus to domain: 800 ms (AESTHETICS.md §6). */
export const FOCUS_DURATION_MS = 800;

/**
 * Latitude limit for the focus target. OrbitControls keeps the camera off the exact poles
 * (`Spherical.makeSafe`), and `lookAt` with a +y up vector is undefined there.
 */
export const MAX_FOCUS_LAT = 89;

/**
 * Steepest allowed view of an off-centre focus point: the angle (degrees) between the globe's
 * surface normal there and the line to the camera. Beyond it the domain looks squashed near
 * the rim, so the focus moves the camera in (`offsetFocusDistance`).
 */
export const MAX_OFFSET_INCIDENCE_DEG = 60;

/** Closest camera distance a focus may move in to (matches the controls' `MIN_DISTANCE`). */
export const DEFAULT_MIN_FOCUS_DISTANCE = 1.3;

/** Below this angle (radians) between two directions, slerp falls back to a normalised lerp. */
const SLERP_EPSILON = 1e-6;

/**
 * CSS `cubic-bezier(x1, y1, x2, y2)` as a function of progress `t` in [0, 1]. Solves
 * x(s) = t for the curve parameter with Newton's method, falling back to bisection.
 */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  const sampleX = (s: number) => ((ax * s + bx) * s + cx) * s;
  const sampleY = (s: number) => ((ay * s + by) * s + cy) * s;
  const slopeX = (s: number) => (3 * ax * s + 2 * bx) * s + cx;

  const solveS = (t: number): number => {
    let s = t;
    for (let i = 0; i < 8; i++) {
      const error = sampleX(s) - t;
      if (Math.abs(error) < 1e-7) return s;
      const slope = slopeX(s);
      if (Math.abs(slope) < 1e-6) break;
      s -= error / slope;
    }
    let lo = 0;
    let hi = 1;
    s = t;
    for (let i = 0; i < 40; i++) {
      const x = sampleX(s);
      if (Math.abs(x - t) < 1e-7) break;
      if (x < t) lo = s;
      else hi = s;
      s = (lo + hi) / 2;
    }
    return s;
  };

  return (t: number) => {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    return sampleY(solveS(t));
  };
}

/** `cubic-bezier(0.22, 1, 0.36, 1)`: the shared easing for camera and map moves. */
export const focusEasing = cubicBezier(0.22, 1, 0.36, 1);

function length(v: Vec3): number {
  return Math.hypot(v.x, v.y, v.z);
}

function scale(v: Vec3, k: number): Vec3 {
  return { x: v.x * k, y: v.y * k, z: v.z * k };
}

function normalize(v: Vec3): Vec3 {
  const len = length(v);
  return len === 0 ? { x: 0, y: 0, z: 1 } : scale(v, 1 / len);
}

function dot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

/** Any unit vector perpendicular to the unit vector `v`. */
function perpendicular(v: Vec3): Vec3 {
  // Cross with the axis least aligned with v.
  const axis = Math.abs(v.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
  return normalize({
    x: v.y * axis.z - v.z * axis.y,
    y: v.z * axis.x - v.x * axis.z,
    z: v.x * axis.y - v.y * axis.x,
  });
}

/**
 * Spherical interpolation between the directions of `a` and `b` (any non-zero length) at
 * `t` in [0, 1]; returns a unit vector on the great circle from `a` to `b`. Antipodal
 * inputs rotate through an arbitrary perpendicular direction.
 */
export function slerpDirection(a: Vec3, b: Vec3, t: number): Vec3 {
  const ua = normalize(a);
  const ub = normalize(b);
  const angle = Math.acos(Math.min(1, Math.max(-1, dot(ua, ub))));
  if (angle < SLERP_EPSILON) {
    return normalize({ x: ua.x + (ub.x - ua.x) * t, y: ua.y + (ub.y - ua.y) * t, z: ua.z + (ub.z - ua.z) * t });
  }
  if (Math.PI - angle < SLERP_EPSILON) {
    // Go through a perpendicular midpoint: split into two quarter turns.
    const mid = perpendicular(ua);
    return t <= 0.5 ? slerpDirection(ua, mid, t * 2) : slerpDirection(mid, ub, t * 2 - 1);
  }
  const sin = Math.sin(angle);
  const wa = Math.sin((1 - t) * angle) / sin;
  const wb = Math.sin(t * angle) / sin;
  return normalize({ x: ua.x * wa + ub.x * wb, y: ua.y * wa + ub.y * wb, z: ua.z * wa + ub.z * wb });
}

/** Camera position `distance` from the origin, looking straight down at `center`. */
export function focusPosition(center: LonLat, distance: number): Vec3 {
  const lat = Math.min(MAX_FOCUS_LAT, Math.max(-MAX_FOCUS_LAT, center.lat));
  return lonLatToVec3(center.lon, lat, distance);
}

/**
 * Where on screen the focused domain should land, instead of the canvas centre: a pixel
 * offset from the centre (+x right, +y down, CSS px) plus the camera's projection.
 */
export interface FocusScreenOffset {
  /** Horizontal offset from the canvas centre in CSS px (+ right). */
  xPx: number;
  /** Vertical offset from the canvas centre in CSS px (+ down). */
  yPx: number;
  /** Canvas size in CSS px. */
  viewportWidth: number;
  viewportHeight: number;
  /** Vertical field of view of the perspective camera, in degrees. */
  fovDeg: number;
}

/**
 * Unit direction of a camera that looks at the origin from `distance` (with +y up, as
 * `lookAt` does) and sees `center` at `offset` px from the middle of the canvas rather than at
 * the middle itself. Casts the ray through that pixel against the unit globe (near hit, or the
 * limb if it misses) to get the point in camera space, then solves for the camera latitude and
 * longitude that map this point onto `center`. With no offset this is `focusPosition(center, 1)`.
 */
export function offsetFocusDirection(center: LonLat, distance: number, offset: FocusScreenOffset): Vec3 {
  const n = focusPosition(center, 1);
  const { viewportWidth: w, viewportHeight: h } = offset;
  if (w <= 0 || h <= 0 || (offset.xPx === 0 && offset.yPx === 0)) return n;

  // Ray through the pixel, in camera space (camera at +z `distance`, looking down -z).
  const tanV = Math.tan((offset.fovDeg * Math.PI) / 360);
  const ray = normalize({
    x: ((2 * offset.xPx) / w) * tanV * (w / h),
    y: ((-2 * offset.yPx) / h) * tanV,
    z: -1,
  });
  const along = distance * ray.z; // camera · ray, with the camera at (0, 0, distance)
  const disc = along * along - (distance * distance - 1);
  const t = -along - Math.sqrt(Math.max(0, disc));
  const p = normalize({ x: t * ray.x, y: t * ray.y, z: distance + t * ray.z });

  // Camera latitude: n.y = p.y·cos(lat) + p.z·sin(lat).
  const reach = Math.hypot(p.y, p.z);
  const phase = Math.atan2(p.y, p.z);
  const latLimit = (MAX_FOCUS_LAT * Math.PI) / 180;
  const lat = Math.min(latLimit, Math.max(-latLimit, Math.asin(Math.min(1, Math.max(-1, n.y / reach))) - phase));

  // Camera longitude: in the horizontal plane, n sits at angle `alpha` from the camera's
  // heading towards its right-hand (east) vector e = (h.z, 0, -h.x).
  const alpha = Math.atan2(p.x, p.z * Math.cos(lat) - p.y * Math.sin(lat));
  const ringLen = Math.hypot(n.x, n.z);
  const mx = ringLen === 0 ? 0 : n.x / ringLen;
  const mz = ringLen === 0 ? 1 : n.z / ringLen;
  const hx = Math.cos(alpha) * mx - Math.sin(alpha) * mz;
  const hz = Math.cos(alpha) * mz + Math.sin(alpha) * mx;
  return { x: Math.cos(lat) * hx, y: Math.sin(lat), z: Math.cos(lat) * hz };
}

/**
 * Camera distance for an off-centre focus. The pixel at `offset` is seen along a ray at angle
 * θ from the view axis; from distance d that ray meets the globe's surface at incidence φ with
 * sin φ = d·sin θ, and misses it entirely when d·sin θ > 1. Keeps `distance` when the point is
 * seen at most `MAX_OFFSET_INCIDENCE_DEG` off its normal, and otherwise returns the largest
 * distance where it is (never below `minDistance`). Never moves the camera out.
 */
export function offsetFocusDistance(distance: number, offset: FocusScreenOffset, minDistance = DEFAULT_MIN_FOCUS_DISTANCE): number {
  const { viewportWidth: w, viewportHeight: h } = offset;
  if (w <= 0 || h <= 0) return distance;
  const tanV = Math.tan((offset.fovDeg * Math.PI) / 360);
  const rx = ((2 * offset.xPx) / w) * tanV * (w / h);
  const ry = ((2 * offset.yPx) / h) * tanV;
  const sinTheta = Math.hypot(rx, ry) / Math.hypot(rx, ry, 1);
  if (sinTheta === 0) return distance;
  const limit = Math.sin((MAX_OFFSET_INCIDENCE_DEG * Math.PI) / 180) / sinTheta;
  if (distance <= limit) return distance;
  return Math.min(distance, Math.max(minDistance, limit));
}

export interface CameraFocusOptions {
  /**
   * Camera position when the focus starts. Its distance from the origin is kept, except that an
   * off-centre focus moves in when the offset point would sit on the globe's rim
   * (`offsetFocusDistance`).
   */
  from: Vec3;
  /** Domain centre to bring to the middle of the view. */
  center: LonLat;
  /** Clock reading (ms) at the start, from the same clock later passed to `sample`. */
  startMs: number;
  /** `prefers-reduced-motion: reduce`: the move becomes instant. */
  reducedMotion: boolean;
  /** Defaults to `FOCUS_DURATION_MS`. */
  durationMs?: number;
  /** Land the domain off-centre (clear of an open drawer or sheet); centred when omitted. */
  offset?: FocusScreenOffset;
  /** Closest distance an off-centre focus may move in to; defaults to `DEFAULT_MIN_FOCUS_DISTANCE`. */
  minDistance?: number;
}

export interface CameraFocusSample {
  /** Camera position for this moment (the camera looks at the origin). */
  position: Vec3;
  /** True once the end position is reached; later samples return the same end position. */
  done: boolean;
}

export interface CameraFocus {
  /** Camera position at clock reading `nowMs`, or `null` once cancelled. */
  sample(nowMs: number): CameraFocusSample | null;
  /** Stops the move where it is (the user grabbed the globe). */
  cancel(): void;
  readonly cancelled: boolean;
}

/** Starts a focus move. The caller applies `sample(now).position` every frame until `done`. */
export function startCameraFocus(options: CameraFocusOptions): CameraFocus {
  const { from, center, startMs, reducedMotion } = options;
  const durationMs = reducedMotion ? 0 : (options.durationMs ?? FOCUS_DURATION_MS);
  const fromDistance = length(from);
  const toDistance =
    options.offset === undefined ? fromDistance : offsetFocusDistance(fromDistance, options.offset, options.minDistance);
  const to = options.offset === undefined ? focusPosition(center, 1) : offsetFocusDirection(center, toDistance, options.offset);
  let cancelled = false;

  return {
    sample(nowMs) {
      if (cancelled) return null;
      const progress = durationMs <= 0 ? 1 : Math.min(1, Math.max(0, (nowMs - startMs) / durationMs));
      const eased = focusEasing(progress);
      const direction = slerpDirection(from, to, eased);
      return { position: scale(direction, fromDistance + (toDistance - fromDistance) * eased), done: progress >= 1 };
    },
    cancel() {
      cancelled = true;
    },
    get cancelled() {
      return cancelled;
    },
  };
}

/**
 * Converts a screen distance (CSS px) to degrees of arc on the unit globe at the point
 * facing the camera: at distance `cameraDistance` from the origin, a vertical field of view
 * of `fovDeg` spans `2·(d − 1)·tan(fov / 2)` world units at the sphere surface over
 * `viewportHeightPx` pixels, and one world unit of arc on the unit sphere is one radian.
 * Used for The Shield's 12 px pick tolerance.
 */
export function screenPxToSurfaceDeg(px: number, cameraDistance: number, fovDeg: number, viewportHeightPx: number): number {
  if (viewportHeightPx <= 0) return 0;
  const surfaceGap = Math.max(cameraDistance - 1, 0);
  const worldPerPx = (2 * surfaceGap * Math.tan((fovDeg * Math.PI) / 360)) / viewportHeightPx;
  return (px * worldPerPx * 180) / Math.PI;
}

/** Hover highlight change: 120 ms `ease-out` (AESTHETICS.md §6). */
export const HOVER_FADE_MS = 120;

/** CSS `ease-out`: `cubic-bezier(0, 0, 0.58, 1)`. */
export const easeOut = cubicBezier(0, 0, 0.58, 1);

/**
 * An opacity fade on an injected clock. `to()` retargets from wherever the fade is now (or from
 * `from` when given), and `value()` reads the eased opacity; under reduced motion every change
 * is instant.
 */
export class OpacityFade {
  private start = 0;
  private end = 0;
  private startMs = 0;

  constructor(
    private readonly durationMs: number = HOVER_FADE_MS,
    private readonly easing: (t: number) => number = easeOut,
  ) {}

  /** Opacity at clock reading `nowMs`. */
  value(nowMs: number): number {
    if (this.durationMs <= 0) return this.end;
    const progress = Math.min(1, Math.max(0, (nowMs - this.startMs) / this.durationMs));
    return this.start + (this.end - this.start) * this.easing(progress);
  }

  /** True while the fade has not reached its target at `nowMs`. */
  running(nowMs: number): boolean {
    return this.value(nowMs) !== this.end;
  }

  /** Fades to `target` starting at `nowMs`, from `from` or else the current value. */
  to(target: number, nowMs: number, reducedMotion: boolean, from?: number): void {
    const current = from ?? this.value(nowMs);
    this.startMs = nowMs;
    this.start = reducedMotion ? target : current;
    this.end = target;
  }
}

/** Writes the fade's opacity at `nowMs` to a material (or anything with an `opacity`). */
export function applyFadeOpacity(target: { opacity: number }, fade: OpacityFade, nowMs: number): void {
  target.opacity = fade.value(nowMs);
}
