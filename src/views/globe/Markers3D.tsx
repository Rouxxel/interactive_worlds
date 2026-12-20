import { useFrame, useThree } from "@react-three/fiber";
import type { CSSProperties, MouseEvent, PointerEvent } from "react";
import { useMemo } from "react";
import { Vector3 } from "three";
import type { Camera } from "three";
import { usePlanetData } from "../../App.tsx";
import type { Domain } from "../../data/schema.ts";
import { lonLatToVec3 } from "../../geo/coords.ts";
import type { Vec3 } from "../../geo/coords.ts";
import { appStore, useAppState } from "../../state/store.ts";
import type { AppState, AppStore } from "../../state/store.ts";

/** Minimum hit target of a marker, in CSS px (AESTHETICS.md §8 touch targets). */
export const MARKER_HIT_PX = 44;
/** Markers sit on the globe surface (radius 1). */
const MARKER_RADIUS = 1;

/**
 * `true` when a point on the sphere faces the camera: the dot product of the surface normal
 * (the point itself, for a sphere centred on the origin) and the direction from the point to
 * the camera is not negative. A marker whose point faces away is hidden.
 */
export function isFacingCamera(point: Vec3, cameraPosition: Vec3): boolean {
  const toCamera = {
    x: cameraPosition.x - point.x,
    y: cameraPosition.y - point.y,
    z: cameraPosition.z - point.z,
  };
  return point.x * toCamera.x + point.y * toCamera.y + point.z * toCamera.z >= 0;
}

/** Mono label of a tiny-domain marker: `#<legendNumber> <name>`. */
export function markerLabel(domain: Pick<Domain, "legendNumber" | "name">): string {
  return `#${domain.legendNumber} ${domain.name}`;
}

/** The tiny domains (PRD §2) in legend order. */
export function tinyDomains(domains: readonly Domain[]): Domain[] {
  return domains.filter((domain) => domain.tiny === true).sort((a, b) => a.legendNumber - b.legendNumber);
}

/**
 * Marker buttons by domain id. The DOM layer registers its buttons here and the projector
 * inside the canvas moves them every frame, so a camera move never re-renders React.
 */
export class MarkerRegistry {
  private readonly elements = new Map<string, HTMLElement>();

  attach(id: string, element: HTMLElement): void {
    this.elements.set(id, element);
    // Hidden until the first frame has placed it.
    placeMarker(element, null);
  }

  detach(id: string, element: HTMLElement): void {
    if (this.elements.get(id) === element) this.elements.delete(id);
  }

  get(id: string): HTMLElement | undefined {
    return this.elements.get(id);
  }
}

/**
 * Moves a marker's centre to `screen` (CSS px from the overlay's top-left corner), or hides it
 * when `screen` is `null`. A hidden marker gets the `hidden` attribute, so it is neither
 * rendered, focusable, clickable nor in the accessibility tree.
 */
export function placeMarker(element: HTMLElement, screen: { x: number; y: number } | null): void {
  if (screen === null) {
    if (!element.hidden) element.hidden = true;
    return;
  }
  element.style.transform = `translate(${screen.x.toFixed(1)}px, ${screen.y.toFixed(1)}px) translate(-50%, -50%)`;
  if (element.hidden) element.hidden = false;
}

interface Anchor {
  id: string;
  point: Vector3;
}

const scratch = new Vector3();

/** Projects every anchor through the camera and places its marker (module-level: it mutates the camera's matrices). */
function projectMarkers(
  registry: MarkerRegistry,
  anchors: readonly Anchor[],
  camera: Camera,
  size: { width: number; height: number },
): void {
  // OrbitControls and the camera focus moved the camera this frame; the matrices catch up only at render.
  camera.updateMatrixWorld();
  for (const anchor of anchors) {
    const element = registry.get(anchor.id);
    if (element === undefined) continue;
    if (!isFacingCamera(anchor.point, camera.position)) {
      placeMarker(element, null);
      continue;
    }
    scratch.copy(anchor.point).project(camera);
    // Off-screen anchors (the globe overflows narrow viewports) hide too, so Tab never lands on them.
    const onScreen = Math.abs(scratch.x) <= 1 && Math.abs(scratch.y) <= 1;
    placeMarker(
      element,
      onScreen ? { x: ((scratch.x + 1) / 2) * size.width, y: ((1 - scratch.y) / 2) * size.height } : null,
    );
  }
}

/**
 * Inside the `<Canvas>`: projects each tiny domain's centre to screen space every frame and
 * writes the CSS transform straight onto its marker button. Mount it after the controls and
 * camera focus so it sees the camera's final position for the frame.
 */
export function MarkerProjector({ registry }: { registry: MarkerRegistry }) {
  const data = usePlanetData();
  const camera = useThree((state) => state.camera);
  const size = useThree((state) => state.size);
  const anchors = useMemo<Anchor[]>(
    () =>
      tinyDomains(data.domains).map((domain) => {
        const p = lonLatToVec3(domain.center.lon, domain.center.lat, MARKER_RADIUS);
        return { id: domain.id, point: new Vector3(p.x, p.y, p.z) };
      }),
    [data],
  );

  useFrame(() => projectMarkers(registry, anchors, camera, size));
  return null;
}

/** A 3 px `bg` halo so `text` labels stay legible over every tone (AESTHETICS.md §2, §8). */
const HALO_STYLE: CSSProperties = {
  textShadow: [
    "0 0 3px var(--color-bg)",
    "1px 1px 0 var(--color-bg)",
    "-1px -1px 0 var(--color-bg)",
    "1px -1px 0 var(--color-bg)",
    "-1px 1px 0 var(--color-bg)",
  ].join(", "),
};

const HIT_STYLE: CSSProperties = { minWidth: MARKER_HIT_PX, minHeight: MARKER_HIT_PX };

const selectSelectedId = (state: AppState) => state.selectedId;

/** Clicks on a marker must not reach the canvas, whose missed-click handler clears the selection. */
function stop(event: MouseEvent | PointerEvent): void {
  event.stopPropagation();
}

interface MarkerLayerProps {
  registry: MarkerRegistry;
  /** Store to read and update; defaults to the app singleton (tests pass their own). */
  store?: AppStore;
}

/**
 * DOM overlay above the globe canvas with one label button per tiny domain (PRD §2): too small
 * to hit on the globe, so each gets a mono `#<n> <name>` label with a ≥ 44×44 px target.
 * The selected marker sits on an `accent` plate in `text-on-accent`.
 */
export function MarkerLayer({ registry, store = appStore }: MarkerLayerProps) {
  const data = usePlanetData();
  const selectedId = useAppState(selectSelectedId, store);
  const markers = useMemo(() => tinyDomains(data.domains), [data]);

  return (
    <div data-slot="globe-markers" className="pointer-events-none absolute inset-0 overflow-hidden">
      {markers.map((domain) => {
        const selected = domain.id === selectedId;
        return (
          <button
            key={domain.id}
            type="button"
            aria-label={domain.name}
            data-marker={domain.id}
            data-selected={selected ? "true" : undefined}
            ref={(element) => {
              if (element === null) return;
              registry.attach(domain.id, element);
              return () => registry.detach(domain.id, element);
            }}
            onPointerDown={stop}
            onClick={(event) => {
              stop(event);
              store.select(domain.id);
            }}
            className="group pointer-events-auto absolute top-0 left-0 flex cursor-pointer items-center justify-center rounded-control"
            style={HIT_STYLE}
          >
            <span
              aria-hidden="true"
              className={
                selected
                  ? "bg-accent px-space-1 font-mono text-mono whitespace-nowrap text-text-on-accent uppercase"
                  : "px-space-1 font-mono text-mono whitespace-nowrap text-text uppercase group-hover:text-accent-hover"
              }
              style={selected ? undefined : HALO_STYLE}
            >
              {markerLabel(domain)}
            </span>
          </button>
        );
      })}
    </div>
  );
}
