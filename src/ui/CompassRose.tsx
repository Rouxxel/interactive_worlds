// 8-point compass rose floating over both views (F-47, AESTHETICS.md §5): N, NE, E, SE, S,
// SW, W, NW on a subtle plate in the bottom-right controls corner. Decorative only — it never
// intercepts pointer events and is aria-hidden. On the 2D map it is static (the projection is
// north-up); on the globe an in-canvas projector counter-rotates the marker ring `<g>` with
// the camera azimuth each frame (direct DOM transform, no React re-render).
import { useSyncExternalStore, type CSSProperties, type Ref } from "react";
import { DRAWER_QUERY } from "./Inspector.tsx";

/** Where floating chrome sits: the bottom-right corner, left of the open drawer, or above the open sheet. */
export type CompassRosePlacement = "corner" | "beside-drawer" | "above-sheet";

/**
 * Position classes per placement: 16 px from the edges, plus the 400 px drawer (≥ 768 px) or the
 * collapsed 60 % sheet (below) when the inspector is open — the same convention as `ZoomControls`.
 */
export const FLOATING_PLACEMENT_CLASS: Record<CompassRosePlacement, string> = {
  corner: "right-space-4 bottom-space-4",
  "beside-drawer": "right-[calc(400px+var(--spacing-space-4))] bottom-space-4",
  "above-sheet": "right-space-4 bottom-[calc(60dvh+var(--spacing-space-4))]",
};

/**
 * The same placements stacked above the map's zoom pair: two `size-11` (44 px) buttons, a 1 px
 * divider and the 1 px border make the stack 91 px tall; it keeps its own 16 px bottom margin,
 * so the rose floats `space-3` above the stack's top edge.
 */
const STACKED_PLACEMENT_CLASS: Record<CompassRosePlacement, string> = {
  corner: "right-space-4 bottom-[calc(91px+var(--spacing-space-3)+var(--spacing-space-4))]",
  "beside-drawer":
    "right-[calc(400px+var(--spacing-space-4))] bottom-[calc(91px+var(--spacing-space-3)+var(--spacing-space-4))]",
  "above-sheet":
    "right-space-4 bottom-[calc(60dvh+91px+var(--spacing-space-3)+var(--spacing-space-4))]",
};

function subscribeDrawerQuery(onChange: () => void): () => void {
  if (typeof window.matchMedia !== "function") return () => {};
  const list = window.matchMedia(DRAWER_QUERY);
  list.addEventListener("change", onChange);
  return () => list.removeEventListener("change", onChange);
}

/** jsdom lacks matchMedia: the inspector is then a sheet, as in `Inspector.tsx`. */
const isDrawerWidth = () => typeof window.matchMedia === "function" && window.matchMedia(DRAWER_QUERY).matches;

/** The floating chrome's placement for an open or closed inspector at the current width. */
export function useCompassRosePlacement(inspectorOpen: boolean): CompassRosePlacement {
  const isDrawer = useSyncExternalStore(subscribeDrawerQuery, isDrawerWidth, isDrawerWidth);
  if (!inspectorOpen) return "corner";
  return isDrawer ? "beside-drawer" : "above-sheet";
}

/**
 * Clockwise-positive CSS rotation (deg, normalised to [0, 360)) for the marker ring given the
 * camera azimuth in radians. The ring counter-rotates with the globe: azimuth is three's
 * `Spherical.theta` (`atan2(x, z)` of the camera position, what `getAzimuthalAngle` reports),
 * so the markers turn by the negative azimuth and keep indicating world north while the world
 * spins (user decision, F-47).
 */
export function compassRotationDeg(azimuthRad: number): number {
  const deg = (-azimuthRad * 180) / Math.PI;
  return ((deg % 360) + 360) % 360;
}

/** The 8 compass points, clockwise from north; `cardinal` marks the 4 main points. */
const POINTS: readonly { label: string; cardinal: boolean }[] = [
  { label: "N", cardinal: true },
  { label: "NE", cardinal: false },
  { label: "E", cardinal: true },
  { label: "SE", cardinal: false },
  { label: "S", cardinal: true },
  { label: "SW", cardinal: false },
  { label: "W", cardinal: true },
  { label: "NW", cardinal: false },
];

const CENTER = 48;
/** Radius of the letter labels from the centre, and of the tick's inner/outer ends. */
const LABEL_RADIUS = 27;
const TICK_INNER = 36;
const TICK_OUTER = 43;
const RING_RADIUS = 44;

/** Rotates the marker ring about the SVG centre when the globe projector writes `transform`. */
const RING_STYLE: CSSProperties = { transformBox: "view-box", transformOrigin: `${CENTER}px ${CENTER}px` };

function pointAt(radius: number, index: number): { x: number; y: number } {
  const bearing = (index * 45 * Math.PI) / 180;
  return { x: CENTER + radius * Math.sin(bearing), y: CENTER - radius * Math.cos(bearing) };
}

export interface CompassRoseProps {
  /** Whether the inspector (drawer or sheet) is open over the view. */
  inspectorOpen: boolean;
  /**
   * Stack the rose above the map's zoom pair. The globe has no on-screen zoom buttons, so it
   * floats at the corner itself (same spot the zoom pair occupies on the map).
   */
  aboveZoomControls?: boolean;
  /**
   * Ref to the rotating marker ring `<g>`; the globe's in-canvas projector writes its CSS
   * transform every frame. Omit for the static, north-up rose on the 2D map.
   */
  ringRef?: Ref<SVGGElement>;
}

/**
 * The floating compass rose: an 88 px plate (about the zoom controls' footprint) holding an
 * 8-point SVG rose. `pointer-events-none` + `aria-hidden`: orientation is decorative chrome,
 * the views' own semantics carry the content.
 */
export default function CompassRose({ inspectorOpen, aboveZoomControls = false, ringRef }: CompassRoseProps) {
  const placement = useCompassRosePlacement(inspectorOpen);
  const positionClass = aboveZoomControls ? STACKED_PLACEMENT_CLASS[placement] : FLOATING_PLACEMENT_CLASS[placement];
  return (
    <div
      aria-hidden="true"
      data-compass-rose=""
      data-placement={placement}
      className={`pointer-events-none absolute z-[1] transition-[right,bottom] duration-200 ease-out motion-reduce:transition-none ${positionClass}`}
    >
      <div className="flex size-22 items-center justify-center rounded-control border border-border bg-surface">
        <svg viewBox="0 0 96 96" className="block size-19" role="presentation">
          <circle cx={CENTER} cy={CENTER} r={RING_RADIUS} fill="none" className="stroke-border" strokeWidth={1} opacity={0.7} />
          <g ref={ringRef} style={RING_STYLE}>
            {POINTS.map(({ label, cardinal }, index) => {
              const letter = pointAt(LABEL_RADIUS, index);
              const tickInner = pointAt(TICK_INNER, index);
              const tickOuter = pointAt(TICK_OUTER, index);
              return (
                <g key={label}>
                  <line
                    x1={tickInner.x}
                    y1={tickInner.y}
                    x2={tickOuter.x}
                    y2={tickOuter.y}
                    strokeWidth={cardinal ? 2 : 1.25}
                    strokeLinecap="round"
                    className={cardinal ? "stroke-text" : "stroke-text-muted"}
                  />
                  <text
                    x={letter.x}
                    y={letter.y}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fontSize={cardinal ? 12 : 9}
                    fontWeight={cardinal ? 600 : 400}
                    className={`font-mono ${cardinal ? "fill-text" : "fill-text-muted"}`}
                  >
                    {label}
                  </text>
                </g>
              );
            })}
          </g>
          <circle cx={CENTER} cy={CENTER} r={2.5} className="fill-text-muted" />
        </svg>
      </div>
    </div>
  );
}
