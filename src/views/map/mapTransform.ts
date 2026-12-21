// Projection, pan/zoom and screen-space anchoring for the 2D map (ARCHITECTURE.md §2,
// AESTHETICS.md §6). No React here: MapView binds these to its DOM nodes.
import { geoNaturalEarth1 } from "d3-geo";
import type { GeoProjection } from "d3-geo";
import { select } from "d3-selection";
import { zoom, zoomIdentity, zoomTransform } from "d3-zoom";
import type { D3ZoomEvent, ZoomTransform } from "d3-zoom";

/** PRD §2: scroll or pinch zooms between 1× and 8×. */
export const MIN_ZOOM = 1;
export const MAX_ZOOM = 8;
/** Pan-to on selection zooms in to at least this, since at 1× the whole map is in frame and cannot pan. */
export const FOCUS_MIN_ZOOM = 2;
/** AESTHETICS §6: 2D pan/zoom to a domain takes 600 ms with the shared cubic-bezier(0.22, 1, 0.36, 1). */
export const FOCUS_DURATION_MS = 600;
/** One press of the zoom buttons scales by this factor (×1.5 in, ÷1.5 out). */
export const ZOOM_STEP = 1.5;
/** A zoom-button step eases over 200 ms (CSS `ease-out`), instant under reduced motion. */
export const ZOOM_STEP_DURATION_MS = 200;
/** Scales within this of a limit count as at the limit (`k` is a float after interpolation). */
export const ZOOM_EPSILON = 1e-6;

export interface MapSize {
  width: number;
  height: number;
}

/** Width of the inspector's right drawer at ≥ 768 px (`w-[400px]` in `src/ui/Inspector.tsx`). */
export const INSPECTOR_DRAWER_PX = 400;
/** Height of the collapsed bottom sheet below 768 px, as a fraction of the viewport (`SHEET_COLLAPSED`). */
export const INSPECTOR_SHEET_FRACTION = 0.6;

/** How the inspector covers the map: a right drawer (≥ 768 px), a bottom sheet (below) or not at all. */
export type InspectorLayout = "drawer" | "sheet" | "none";

/** A screen rectangle `[[x0, y0], [x1, y1]]` in CSS px, as d3-zoom's `extent`. */
export type ScreenRect = [[number, number], [number, number]];

/**
 * The part of the map the open inspector leaves visible: left of the 400 px drawer, or above the
 * 60 % sheet; the whole viewport when it is closed. A panel that would cover the whole axis is
 * ignored, so the rect is never empty.
 */
export function visibleArea(
  size: MapSize,
  layout: InspectorLayout,
  sheetFraction: number = INSPECTOR_SHEET_FRACTION,
): ScreenRect {
  let { width, height } = size;
  if (layout === "drawer" && width > INSPECTOR_DRAWER_PX) width -= INSPECTOR_DRAWER_PX;
  if (layout === "sheet" && sheetFraction < 1) height *= 1 - sheetFraction;
  return [
    [0, 0],
    [width, height],
  ];
}

/**
 * The screen point a pan-to centres the selection on: the middle of `visibleArea`, i.e.
 * x = (width − 400) / 2 beside the drawer and y = (0.4 × height) / 2 above the sheet.
 */
export function visibleCenter(
  size: MapSize,
  layout: InspectorLayout,
  sheetFraction: number = INSPECTOR_SHEET_FRACTION,
): [number, number] {
  const [[x0, y0], [x1, y1]] = visibleArea(size, layout, sheetFraction);
  return [(x0 + x1) / 2, (y0 + y1) / 2];
}

/** Height of the floating header (`--spacing-header`), used where the token cannot be read (jsdom). */
export const HEADER_FALLBACK_PX = 48;
/** Air between the fitted oval and the edges of the area it is fitted to (`--spacing-space-3`). */
export const MAP_MARGIN_PX = 12;
/** Width of the open domain list on the left (`w-[280px]` in `src/ui/DomainList.tsx`). */
export const DOMAIN_LIST_PX = 280;

/**
 * The floating header's height in CSS px, from the `--spacing-header` token. The header sits over
 * the top of `<main>`, and so over the top of the map.
 */
export function headerHeightPx(): number {
  if (typeof document === "undefined" || typeof getComputedStyle !== "function") return HEADER_FALLBACK_PX;
  const value = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--spacing-header"));
  return Number.isFinite(value) && value >= 0 ? value : HEADER_FALLBACK_PX;
}

/** Chrome floating over the map's edges, in CSS px: the header on top, the open domain list on the left. */
export interface MapInsets {
  top: number;
  left: number;
}

/** The insets of the app's chrome: the header always, the 280 px domain list when it opens by default. */
export function mapInsets(listOpen: boolean): MapInsets {
  return { top: headerHeightPx(), left: listOpen ? DOMAIN_LIST_PX : 0 };
}

/**
 * The oval world projection (PRD §2), fitted with a `MAP_MARGIN_PX` margin into the part of `size`
 * below the floating header (`top`), so at 1× the whole oval is in view. The list panel is not
 * subtracted (it can be closed); the pan extent leaves room to slide the map clear of it instead.
 */
export function createMapProjection(size: MapSize, top: number = headerHeightPx()): GeoProjection {
  const m = MAP_MARGIN_PX;
  const y0 = Math.min(top + m, Math.max(0, size.height - 2 * m));
  return geoNaturalEarth1().fitExtent(
    [
      [m, y0],
      [Math.max(m + 1, size.width - m), Math.max(y0 + 1, size.height - m)],
    ],
    { type: "Sphere" },
  );
}

/**
 * CSS `cubic-bezier(x1, y1, x2, y2)` as an easing function of `t` in [0, 1]. Solves x(s) = t with
 * Newton's method, falling back to bisection where the slope is too flat. (d3-ease has no bezier.)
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

  return (t: number) => {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    let s = t;
    for (let i = 0; i < 8; i++) {
      const error = sampleX(s) - t;
      if (Math.abs(error) < 1e-6) return sampleY(s);
      const slope = slopeX(s);
      if (Math.abs(slope) < 1e-6) break;
      s -= error / slope;
    }
    let lo = 0;
    let hi = 1;
    s = t;
    for (let i = 0; i < 30; i++) {
      const x = sampleX(s);
      if (Math.abs(x - t) < 1e-6) break;
      if (x < t) lo = s;
      else hi = s;
      s = (lo + hi) / 2;
    }
    return sampleY(s);
  };
}

/** The app-wide motion easing (AESTHETICS §6). */
export const easeOutExpoLike = cubicBezier(0.22, 1, 0.36, 1);
/** CSS `ease-out`, for the short zoom-button steps. */
export const easeOut = cubicBezier(0, 0, 0.58, 1);

/** `prefers-reduced-motion: reduce`; false where matchMedia does not exist (tests). */
export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

interface View {
  /** Map point (projected px at 1×) at the centre of the viewport. */
  cx: number;
  cy: number;
  k: number;
}

function viewOf(t: ZoomTransform, size: MapSize): View {
  return { cx: (size.width / 2 - t.x) / t.k, cy: (size.height / 2 - t.y) / t.k, k: t.k };
}

function transformOf(view: View, size: MapSize): ZoomTransform {
  return zoomIdentity.translate(size.width / 2 - view.k * view.cx, size.height / 2 - view.k * view.cy).scale(view.k);
}

/** Samples the move from `from` to `to` at eased progress `e`: the centre moves linearly, the scale geometrically. */
export function interpolateView(from: ZoomTransform, to: ZoomTransform, e: number, size: MapSize): ZoomTransform {
  const a = viewOf(from, size);
  const b = viewOf(to, size);
  const k = a.k * Math.pow(b.k / a.k, e);
  return transformOf({ cx: a.cx + (b.cx - a.cx) * e, cy: a.cy + (b.cy - a.cy) * e, k }, size);
}

/**
 * The transform that centres map point `point` in the screen rect `area` (default: the whole
 * viewport), before clamping. It zooms to `max(current, FOCUS_MIN_ZOOM)`, or further (up to
 * MAX_ZOOM) when a point near the map's edge could not otherwise be centred without panning the
 * map off the area: beside the drawer, the eastern domains need a little more than 2×.
 */
export function focusTransform(
  point: [number, number],
  current: ZoomTransform,
  size: MapSize,
  area: ScreenRect = [
    [0, 0],
    [size.width, size.height],
  ],
): ZoomTransform {
  const [[x0, y0], [x1, y1]] = area;
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  // Centred at zoom k, the map covers the area while k·p ≥ c − a0 and k·(size − p) ≥ a1 − c on each axis.
  const fits = (p: number, extent: number, c: number, a0: number, a1: number) =>
    Math.max(p > 0 ? (c - a0) / p : Infinity, p < extent ? (a1 - c) / (extent - p) : Infinity);
  const needed = Math.max(fits(point[0], size.width, cx, x0, x1), fits(point[1], size.height, cy, y0, y1));
  const k = Math.min(MAX_ZOOM, Math.max(current.k, FOCUS_MIN_ZOOM, needed));
  return zoomIdentity.translate(cx - k * point[0], cy - k * point[1]).scale(k);
}

/**
 * Moves every element under `root` that carries `data-anchor-x`/`data-anchor-y` (a map point
 * in projected px at 1×) to that point's screen position under `t`. Labels and markers live
 * outside the zoomed layer, so they keep their size (and 44 px hit targets) at every zoom.
 */
export function placeAnchors(root: Element | null, t: ZoomTransform): void {
  if (root === null) return;
  for (const element of root.querySelectorAll<HTMLElement | SVGElement>("[data-anchor-x]")) {
    const x = t.x + t.k * Number(element.dataset.anchorX);
    const y = t.y + t.k * Number(element.dataset.anchorY);
    if (element instanceof SVGElement) element.setAttribute("transform", `translate(${x} ${y})`);
    else element.style.transform = `translate(${x}px, ${y}px)`;
  }
}

/** Writes the zoom transform onto the zoomed `<g>`. */
export function applyLayerTransform(layer: SVGGElement | null, t: ZoomTransform): void {
  layer?.setAttribute("transform", t.toString());
}

export interface MapZoom {
  /**
   * Sets the part of the viewport the map is seen through (see `visibleArea`). Panning is clamped
   * so the map still covers that area, which lets it slide clear of the inspector; a map left
   * outside the new area settles back over 600 ms, or instantly.
   */
  setVisibleArea(area: ScreenRect, animate: boolean): void;
  /** Centres map point `point` in the visible area, over 600 ms or instantly. */
  focus(point: [number, number], animate: boolean): void;
  /**
   * Zooms by `factor` around the centre of the visible area, clamped to 1×–8× and the pan extent,
   * over 200 ms or instantly. Presses during a step compound on that step's target.
   */
  zoomBy(factor: number, animate: boolean): void;
  destroy(): void;
}

/**
 * Binds d3-zoom (1×–8×, panning clamped to the map) to `target`, calling `onTransform` on every
 * change. A focus move is cancelled as soon as the user drags, scrolls or pinches. The pan extent
 * reaches `insets` beyond the map's top and left, so at every zoom the map can be dragged down
 * clear of the floating header and right clear of the domain list.
 */
export function bindZoom(
  target: HTMLElement,
  size: MapSize,
  onTransform: (t: ZoomTransform) => void,
  insets: MapInsets = mapInsets(false),
): MapZoom {
  const bounds: ScreenRect = [
    [-insets.left, -insets.top],
    [size.width, size.height],
  ];
  let visible: ScreenRect = [
    [0, 0],
    [size.width, size.height],
  ];
  let frame: number | null = null;
  /** Where the running animated move ends, so zoom steps can compound on it. */
  let pending: ZoomTransform | null = null;
  const cancel = () => {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    pending = null;
  };

  const behavior = zoom<HTMLElement, unknown>()
    .scaleExtent([MIN_ZOOM, MAX_ZOOM])
    .extent(() => visible)
    .translateExtent(bounds)
    .on("start", (event: D3ZoomEvent<HTMLElement, unknown>) => {
      if (event.sourceEvent !== null && event.sourceEvent !== undefined) cancel();
    })
    .on("zoom", (event: D3ZoomEvent<HTMLElement, unknown>) => onTransform(event.transform));

  const selection = select(target);
  selection.call(behavior);
  selection.call(behavior.transform, zoomIdentity);
  const clamp = (t: ZoomTransform) => behavior.constrain()(t, visible, bounds);

  /**
   * Moves to `to`, instantly or eased (by default over 600 ms with the shared easing);
   * `clampFrames` keeps every frame inside the bounds.
   */
  const moveTo = (
    to: ZoomTransform,
    animate: boolean,
    clampFrames: boolean,
    duration: number = FOCUS_DURATION_MS,
    ease: (t: number) => number = easeOutExpoLike,
  ) => {
    cancel();
    const from = zoomTransform(target);
    if (!animate || typeof requestAnimationFrame !== "function") {
      selection.call(behavior.transform, to);
      return;
    }
    pending = to;
    const start = performance.now();
    const step = (now: number) => {
      const progress = Math.min(1, (now - start) / duration);
      const t = interpolateView(from, to, ease(progress), size);
      selection.call(behavior.transform, clampFrames ? clamp(t) : t);
      frame = progress < 1 ? requestAnimationFrame(step) : null;
      if (frame === null) pending = null;
    };
    frame = requestAnimationFrame(step);
  };

  return {
    setVisibleArea(area, animate) {
      visible = area;
      const current = zoomTransform(target);
      const settled = clamp(current);
      if (settled.x !== current.x || settled.y !== current.y || settled.k !== current.k) moveTo(settled, animate, false);
    },
    focus(point, animate) {
      moveTo(clamp(focusTransform(point, zoomTransform(target), size, visible)), animate, true);
    },
    zoomBy(factor, animate) {
      const from = pending ?? zoomTransform(target);
      const k = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, from.k * factor));
      if (Math.abs(k - from.k) < ZOOM_EPSILON) return;
      const [[x0, y0], [x1, y1]] = visible;
      const cx = (x0 + x1) / 2;
      const cy = (y0 + y1) / 2;
      // Keep the map point under the visible centre in place: c = t + k·p before and after.
      const px = (cx - from.x) / from.k;
      const py = (cy - from.y) / from.k;
      moveTo(clamp(zoomIdentity.translate(cx - k * px, cy - k * py).scale(k)), animate, true, ZOOM_STEP_DURATION_MS, easeOut);
    },
    destroy() {
      cancel();
      selection.on(".zoom", null);
    },
  };
}
