import { geoGraticule, geoPath } from "d3-geo";
import type { ZoomTransform } from "d3-zoom";
import { zoomTransform } from "d3-zoom";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent, MouseEvent as ReactMouseEvent, RefObject } from "react";
import { usePlanetData } from "../../App.tsx";
import { appStore, useAppState } from "../../state/store.ts";
import type { AppState, AppStore } from "../../state/store.ts";
import { useSelectionPulse } from "../../ui/selectionPulse.ts";
import { LIST_OPEN_QUERY } from "../../ui/DomainList.tsx";
import { DRAWER_QUERY, SHEET_COLLAPSED } from "../../ui/Inspector.tsx";
import Tooltip from "../../ui/Tooltip.tsx";
import { useWorldManifest } from "../../worlds/WorldContext.ts";
import { DomainHighlights, DomainLabels, DomainPaths, WallPaths } from "./DomainPaths.tsx";
import type { MapAnchor, MapShape } from "./DomainPaths.tsx";
import {
  applyLayerTransform,
  bindZoom,
  createMapProjection,
  mapInsets,
  MAX_ZOOM,
  MIN_ZOOM,
  placeAnchors,
  prefersReducedMotion,
  visibleArea,
  ZOOM_EPSILON,
  ZOOM_STEP,
} from "./mapTransform.ts";
import type { MapSize, MapZoom } from "./mapTransform.ts";
import { Markers2D } from "./Markers2D.tsx";
import ZoomControls from "./ZoomControls.tsx";

/** Used until the container has been measured (and in jsdom, which has no layout). */
export const FALLBACK_SIZE: MapSize = { width: 960, height: 540 };
/** AESTHETICS §9: the graticule is a static 15° grid. */
const GRATICULE_STEP_DEG = 15;
/** All region names show from this zoom on; below it only the selected label does, so 1× is not a wall of text. */
export const LABEL_ZOOM = 2;
/** Spacing of the unclaimed-land hatch lines, in px at 1×. */
const HATCH_PX = 6;
/** Starting radius of the selection pulse ring in screen px; `.selection-pulse` scales it 8×. */
export const PULSE_RADIUS_PX = 6;

type PointerPosition = { x: number; y: number } | null;

const selectSelectedId = (state: AppState) => state.selectedId;
const selectHoveredId = (state: AppState) => state.hoveredId;

/** Tracks the element's size with a ResizeObserver (absent in jsdom: the fallback size stays). */
function useElementSize(ref: RefObject<HTMLElement | null>): MapSize {
  const [size, setSize] = useState<MapSize>(FALLBACK_SIZE);
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const width = Math.round(element.clientWidth);
      const height = Math.round(element.clientHeight);
      if (width === 0 || height === 0) return;
      setSize((previous) => (previous.width === width && previous.height === height ? previous : { width, height }));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return size;
}

/** The inspector opens with a selection: a right drawer at ≥ 768 px, a bottom sheet below (jsdom: sheet). */
function inspectorLayout(): "drawer" | "sheet" {
  return typeof window.matchMedia === "function" && window.matchMedia(DRAWER_QUERY).matches ? "drawer" : "sheet";
}

/** The domain list starts open at ≥ 1024 px (jsdom: closed), so the map needs room to pan clear of it. */
function listOpensByDefault(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia(LIST_OPEN_QUERY).matches;
}

/** The domain id under an event target: a region path, the Shield's hit stroke or a tiny marker. */
function domainIdOf(target: EventTarget | null): string | null {
  if (!(target instanceof Element)) return null;
  return target.closest<HTMLElement | SVGElement>("[data-domain-id]")?.dataset.domainId ?? null;
}

function isUnclaimed(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest("[data-unclaimed-id]") !== null;
}

export interface MapViewProps {
  /** Defaults to the app-wide store; tests pass their own. */
  store?: AppStore;
}

/**
 * The 2D flat map (PRD §2): the same `map.geojson` in `geoNaturalEarth1`, as SVG paths with
 * `data-domain-id`, so hover and click come straight from the element. d3-zoom pans and zooms
 * (1×–8×) by rewriting one `<g transform>`; React never re-renders the paths for a zoom frame.
 * Must never import three (it is its own lazily loaded chunk).
 */
export default function MapView({ store = appStore }: MapViewProps) {
  const data = usePlanetData();
  const worldName = useWorldManifest()?.name ?? null;
  const containerRef = useRef<HTMLDivElement>(null);
  const layerRef = useRef<SVGGElement>(null);
  const labelsRef = useRef<SVGGElement>(null);
  const markersRef = useRef<HTMLDivElement>(null);
  const zoomRef = useRef<MapZoom | null>(null);
  const hatchId = `map-hatch-${useId().replace(/:/g, "")}`;

  const size = useElementSize(containerRef);
  const selectedId = useAppState(selectSelectedId, store);
  const hoveredId = useAppState(selectHoveredId, store);
  const [pointer, setPointer] = useState<PointerPosition>(null);
  const [zoomedIn, setZoomedIn] = useState(false);
  // Booleans, not the scale: they only change at the limits, so zoom frames do not re-render the map.
  const [atMinZoom, setAtMinZoom] = useState(true);
  const [atMaxZoom, setAtMaxZoom] = useState(false);
  const pulse = useSelectionPulse(selectedId);

  // The header floats over the map's top and the list over its left: fit below the one, pan clear of both.
  // Re-read on every resize, since crossing 1024 px changes whether the list opens by default.
  const insets = useMemo(() => (size.width > 0 ? mapInsets(listOpensByDefault()) : mapInsets(false)), [size]);
  const projection = useMemo(() => createMapProjection(size, insets.top), [size, insets]);
  const geometry = useMemo(() => {
    const path = geoPath(projection).digits(2);
    const shapes: MapShape[] = [];
    for (const feature of data.features.features) {
      const kind = feature.properties?.kind;
      if (feature.id === undefined || (kind !== "region" && kind !== "wall" && kind !== "unclaimed")) continue;
      shapes.push({ id: String(feature.id), kind, d: path(feature) ?? "" });
    }
    const labels: MapAnchor[] = [];
    const markers: MapAnchor[] = [];
    for (const domain of data.domains) {
      const point = projection([domain.center.lon, domain.center.lat]);
      if (point === null) continue;
      const anchor = { id: domain.id, name: domain.name, x: point[0], y: point[1] };
      (domain.tiny === true ? markers : labels).push(anchor);
    }
    return {
      shapes,
      shapesById: new Map(shapes.map((shape) => [shape.id, shape])),
      labels,
      markers,
      sphere: path({ type: "Sphere" }) ?? "",
      graticule: path(geoGraticule().step([GRATICULE_STEP_DEG, GRATICULE_STEP_DEG])()) ?? "",
    };
  }, [data, projection]);

  const applyTransform = useCallback((t: ZoomTransform) => {
    applyLayerTransform(layerRef.current, t);
    placeAnchors(labelsRef.current, t);
    placeAnchors(markersRef.current, t);
    setZoomedIn(t.k >= LABEL_ZOOM);
    setAtMinZoom(t.k <= MIN_ZOOM + ZOOM_EPSILON);
    setAtMaxZoom(t.k >= MAX_ZOOM - ZOOM_EPSILON);
  }, []);

  // The zoom buttons (F-07): ×1.5 / ÷1.5 around the visible centre, 200 ms or instant.
  const zoomIn = useCallback(() => zoomRef.current?.zoomBy(ZOOM_STEP, !prefersReducedMotion()), []);
  const zoomOut = useCallback(() => zoomRef.current?.zoomBy(1 / ZOOM_STEP, !prefersReducedMotion()), []);

  // (Re)bind pan/zoom for the current size; a resize starts again from the whole map.
  useEffect(() => {
    const container = containerRef.current;
    if (container === null) return;
    const controller = bindZoom(container, size, applyTransform, insets);
    zoomRef.current = controller;
    return () => {
      controller.destroy();
      zoomRef.current = null;
    };
  }, [size, insets, applyTransform]);

  // Pan to the selection (AESTHETICS §6: 600 ms, instant under reduced motion), including a deep link at mount.
  // A selection opens the inspector, so the map is seen through the part it leaves visible and the
  // domain is centred there; closing it lets the map settle back over the whole viewport.
  useEffect(() => {
    const controller = zoomRef.current;
    if (controller === null) return;
    const animate = !prefersReducedMotion();
    const domain = selectedId === null ? undefined : data.byId.get(selectedId);
    const layout = domain === undefined ? "none" : inspectorLayout();
    controller.setVisibleArea(visibleArea(size, layout, SHEET_COLLAPSED), animate);
    if (domain === undefined) return;
    const point = projection([domain.center.lon, domain.center.lat]);
    if (point === null) return;
    controller.focus([point[0], point[1]], animate);
  }, [selectedId, data, projection, size]);

  // Labels or markers that just (re)rendered get their screen position for the current zoom.
  useLayoutEffect(() => {
    const container = containerRef.current;
    if (container === null) return;
    const t = zoomTransform(container);
    placeAnchors(labelsRef.current, t);
    placeAnchors(markersRef.current, t);
  });

  // Leaving the view must not leave a stale hover behind.
  useEffect(() => () => store.hover(null), [store]);

  const onPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      // Hover and the tooltip are for pointer devices only; touch goes straight to tap-to-select.
      if (event.pointerType === "touch") return;
      const id = domainIdOf(event.target);
      store.hover(id);
      setPointer(id === null ? null : { x: event.clientX, y: event.clientY });
    },
    [store],
  );

  const onPointerLeave = useCallback(() => {
    store.hover(null);
    setPointer(null);
  }, [store]);

  // d3-zoom swallows the click that ends a drag, so every click here is a deliberate one.
  const onClick = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      const id = domainIdOf(event.target);
      if (id !== null) store.select(id);
      else if (!isUnclaimed(event.target)) store.select(null); // empty water closes the inspector
    },
    [store],
  );

  const pulseAnchor = pulse === null ? undefined : [...geometry.labels, ...geometry.markers].find((a) => a.id === pulse.id);
  const label = hoveredId === null ? null : (data.byId.get(hoveredId)?.name ?? null);

  return (
    <>
      <div
        ref={containerRef}
        data-testid="map-view"
        className="absolute inset-0 overflow-hidden bg-bg select-none"
        onPointerMove={onPointerMove}
        onPointerLeave={onPointerLeave}
        onClick={onClick}
      >
        <svg
          className="block touch-none"
          width={size.width}
          height={size.height}
          role="img"
          aria-label={`Flat map of ${worldName ?? "the world"}`}
        >
          <defs>
            <pattern id={hatchId} patternUnits="userSpaceOnUse" width={HATCH_PX} height={HATCH_PX} patternTransform="rotate(45)">
              <rect width={HATCH_PX} height={HATCH_PX} className="fill-unclaimed" />
              <line x1={0} y1={0} x2={0} y2={HATCH_PX} className="stroke-unclaimed-hatch" strokeWidth={2} />
            </pattern>
          </defs>
          <g ref={layerRef}>
            <path d={geometry.sphere} data-water="" className="fill-water" />
            <DomainPaths shapes={geometry.shapes} byId={data.byId} hatchId={hatchId} />
            <path
              d={geometry.graticule}
              fill="none"
              className="pointer-events-none stroke-graticule"
              strokeWidth={1}
              vectorEffect="non-scaling-stroke"
            />
            <DomainHighlights shapes={geometry.shapesById} hoveredId={hoveredId} selectedId={selectedId} />
            <WallPaths shapes={geometry.shapesById} hoveredId={hoveredId} selectedId={selectedId} />
          </g>
          <g ref={labelsRef}>
            <DomainLabels anchors={geometry.labels} selectedId={selectedId} showAll={zoomedIn} />
            {/* Screen-space anchored like the labels, so the ring keeps its pixel size at every zoom. */}
            {pulse !== null && pulseAnchor !== undefined && (
              <g
                key={pulse.key}
                data-selection-pulse={pulse.id}
                data-anchor-x={pulseAnchor.x}
                data-anchor-y={pulseAnchor.y}
                className="pointer-events-none"
              >
                <circle
                  r={PULSE_RADIUS_PX}
                  fill="none"
                  className="selection-pulse stroke-accent"
                  strokeWidth={2}
                  vectorEffect="non-scaling-stroke"
                />
              </g>
            )}
          </g>
        </svg>
        {/* §6: static scanlines over the view area only, under the markers and tooltip. */}
        <div aria-hidden="true" className="scanlines pointer-events-none absolute inset-0" />
        <div ref={markersRef}>
          <Markers2D markers={geometry.markers} selectedId={selectedId} />
        </div>
        <Tooltip label={label} position={pointer} />
      </div>
      {/* A sibling of the zoom target, so its presses never pan, zoom or deselect the map. */}
      <ZoomControls
        inspectorOpen={selectedId !== null && data.byId.has(selectedId)}
        canZoomIn={!atMaxZoom}
        canZoomOut={!atMinZoom}
        onZoomIn={zoomIn}
        onZoomOut={zoomOut}
      />
    </>
  );
}
