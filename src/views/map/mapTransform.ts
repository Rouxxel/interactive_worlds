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

export interface MapSize {
  width: number;
  height: number;
}

/** The oval world projection, fitted so the whole sphere fills `size` (PRD §2). */
export function createMapProjection(size: MapSize): GeoProjection {
  return geoNaturalEarth1().fitSize([size.width, size.height], { type: "Sphere" });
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

/** The transform that centres map point `point` at zoom `max(current, FOCUS_MIN_ZOOM)` (before clamping). */
export function focusTransform(point: [number, number], current: ZoomTransform, size: MapSize): ZoomTransform {
  const k = Math.min(MAX_ZOOM, Math.max(current.k, FOCUS_MIN_ZOOM));
  return transformOf({ cx: point[0], cy: point[1], k }, size);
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
  /** Centres map point `point`, over 600 ms or instantly. */
  focus(point: [number, number], animate: boolean): void;
  destroy(): void;
}

/**
 * Binds d3-zoom (1×–8×, panning clamped to the map) to `target`, calling `onTransform` on every
 * change. A focus move is cancelled as soon as the user drags, scrolls or pinches.
 */
export function bindZoom(target: HTMLElement, size: MapSize, onTransform: (t: ZoomTransform) => void): MapZoom {
  const bounds: [[number, number], [number, number]] = [
    [0, 0],
    [size.width, size.height],
  ];
  let frame: number | null = null;
  const cancel = () => {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
  };

  const behavior = zoom<HTMLElement, unknown>()
    .scaleExtent([MIN_ZOOM, MAX_ZOOM])
    .extent(bounds)
    .translateExtent(bounds)
    .on("start", (event: D3ZoomEvent<HTMLElement, unknown>) => {
      if (event.sourceEvent !== null && event.sourceEvent !== undefined) cancel();
    })
    .on("zoom", (event: D3ZoomEvent<HTMLElement, unknown>) => onTransform(event.transform));

  const selection = select(target);
  selection.call(behavior);
  selection.call(behavior.transform, zoomIdentity);
  const clamp = (t: ZoomTransform) => behavior.constrain()(t, bounds, bounds);

  return {
    focus(point, animate) {
      cancel();
      const from = zoomTransform(target);
      const to = clamp(focusTransform(point, from, size));
      if (!animate || typeof requestAnimationFrame !== "function") {
        selection.call(behavior.transform, to);
        return;
      }
      const start = performance.now();
      const step = (now: number) => {
        const progress = Math.min(1, (now - start) / FOCUS_DURATION_MS);
        selection.call(behavior.transform, clamp(interpolateView(from, to, easeOutExpoLike(progress), size)));
        frame = progress < 1 ? requestAnimationFrame(step) : null;
      };
      frame = requestAnimationFrame(step);
    },
    destroy() {
      cancel();
      selection.on(".zoom", null);
    },
  };
}
