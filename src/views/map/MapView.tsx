import { geoGraticule, geoPath } from "d3-geo";
import type { ZoomTransform } from "d3-zoom";
import { zoomIdentity, zoomTransform } from "d3-zoom";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent, MouseEvent as ReactMouseEvent, RefObject } from "react";
import { usePlanetData } from "../../App.tsx";
import { prepareDomain } from "../../geo/labels.ts";
import type { PreparedDomain } from "../../geo/labels.ts";
import { appStore, useAppState } from "../../state/store.ts";
import type { AppState, AppStore } from "../../state/store.ts";
import CompassRose from "../../ui/CompassRose.tsx";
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
import GraticuleLabels, { computeGraticuleLabels } from "./GraticuleLabels.tsx";
import { computeRegionLabels, placeRegionLabels, RegionLabels, ringsOfPath } from "./RegionLabels.tsx";
import type { PreparedLabelDomain, RegionLabelItem } from "./RegionLabels.tsx";
import ZoomControls from "./ZoomControls.tsx";

/** Used until the container has been measured (and in jsdom, which has no layout). */
export const FALLBACK_SIZE: MapSize = { width: 960, height: 540 };
/** AESTHETICS §9: the graticule is a static 15° grid. */
const GRATICULE_STEP_DEG = 15;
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
  /**
   * False while the view is kept alive but hidden (F-45): the map pauses its label compute
   * and clears any stale hover. Defaults to true for standalone renders and tests.
   */
  active?: boolean;
}

/**
 * The 2D flat map (PRD §2): the same `map.geojson` in `geoNaturalEarth1`, as SVG paths with
 * `data-domain-id`, so hover and click come straight from the element. d3-zoom pans and zooms
 * (1×–8×) by rewriting one `<g transform>`; React never re-renders the paths for a zoom frame.
 * Must never import three (it is its own lazily loaded chunk).
 */
export default function MapView({ store = appStore, active = true }: MapViewProps) {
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
  // Booleans, not the scale: they only change at the limits, so zoom frames do not re-render the map.
  const [atMinZoom, setAtMinZoom] = useState(true);
  const [atMaxZoom, setAtMaxZoom] = useState(false);
  // Current zoom transform for graticule label gating (F-50).
  const [transform, setTransform] = useState<ZoomTransform>(zoomIdentity);
  const pulse = useSelectionPulse(selectedId);

  // The header floats over the map's top and the list over its left: fit below the one, pan clear of both.
  // Re-read on every resize, since crossing 1024 px changes whether the list opens by default.
  const insets = useMemo(() => (size.width > 0 ? mapInsets(listOpensByDefault()) : mapInsets(false)), [size]);
  const projection = useMemo(() => createMapProjection(size, insets.top), [size, insets]);
  const geometry = useMemo(() => {
    const path = geoPath(projection).digits(2);
    const shapes: MapShape[] = [];
    // F-32 label layer inputs: polygon region/wall shapes are "occupied" for `isFree`,
    // unclaimed land is free but not "water"; each domain gets an F-31 `prepareDomain`.
    const occupiedIds = new Set<string>();
    const unclaimedIds = new Set<string>();
    const featureById = new Map<string, (typeof data.features.features)[number]>();
    for (const feature of data.features.features) {
      const kind = feature.properties?.kind;
      const geometryType = feature.geometry?.type;
      if (feature.id === undefined || (kind !== "region" && kind !== "wall" && kind !== "unclaimed")) continue;
      const id = String(feature.id);
      featureById.set(id, feature);
      const isPolygon = geometryType === "Polygon" || geometryType === "MultiPolygon";
      if (isPolygon && (kind === "region" || kind === "wall")) occupiedIds.add(id);
      if (isPolygon && kind === "unclaimed") unclaimedIds.add(id);
      shapes.push({ id, kind: kind as MapShape["kind"], d: path(feature) ?? "" });
    }
    const occRings = shapes.filter((s) => occupiedIds.has(s.id)).map((s) => ringsOfPath(s.d));
    const unclRings = shapes.filter((s) => unclaimedIds.has(s.id)).map((s) => ringsOfPath(s.d));
    const labelEntries: PreparedLabelDomain[] = [];
    for (const domain of data.domains) {
      const feature = featureById.get(domain.id);
      if (feature === undefined) continue;
      const prepared: PreparedDomain = prepareDomain(feature, { lon: domain.center.lon, lat: domain.center.lat });
      // Larger regions win label-vs-label de-collision; sum each seam side's degree span.
      const area = prepared.sides.reduce(
        (sum, side) => sum + (side.bounds.maxLon - side.bounds.minLon) * (side.bounds.maxLat - side.bounds.minLat),
        0,
      );
      labelEntries.push({ id: domain.id, name: domain.name, color: domain.color, prepared, area });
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
      occRings,
      unclRings,
      labelEntries,
      sphere: path({ type: "Sphere" }) ?? "",
      graticule: path(geoGraticule().step([GRATICULE_STEP_DEG, GRATICULE_STEP_DEG])()) ?? "",
      graticuleLabels: computeGraticuleLabels(projection, size.width, size.height),
    };
  }, [data, projection, size]);

  // F-43 fixed label layouts: placements + de-collision are computed ONCE per data
  // load / resize at the 1× reference — never per zoom frame or zoom settle.
  // `placeRegionLabels` only re-projects the fixed items and re-applies the
  // legibility gate on every zoom frame.
  const [labelItems, setLabelItems] = useState<RegionLabelItem[]>([]);
  const labelJob = useRef({ running: false, again: false, epoch: 0 });
  // F-43: an unmounted view's in-flight compute aborts at the next domain boundary
  // instead of burning CPU on placements nobody will render.
  const labelsAlive = useRef(true);
  // F-46: `runLabelCompute` closes over THIS render's projection/geometry, so the
  // `again` re-run inside an in-flight pass would recompute with stale inputs and
  // keep those items forever — on load the first pass runs at FALLBACK_SIZE, the
  // real size arrives mid-pass (the compute is chunked over ~seconds), and every
  // label stays in the fallback projection's pixel space while the regions render
  // in the real one. F-43 removed the zoom-settle recompute that used to mask it.
  // The ref always points at the newest closure, and `epoch` keeps only the latest
  // pass's items (an older pass finishing after a newer request drops its result).
  const runLabelComputeRef = useRef<() => void>(() => {});

  const runLabelCompute = useCallback(async () => {
    const job = labelJob.current;
    const epoch = ++job.epoch;
    if (job.running) {
      job.again = true;
      return;
    }
    job.running = true;
    try {
      const items = await computeRegionLabels({
        projection,
        k: 1,
        entries: geometry.labelEntries,
        occRings: geometry.occRings,
        unclRings: geometry.unclRings,
        cancelled: () => !labelsAlive.current,
      });
      if (labelsAlive.current && job.epoch === epoch) setLabelItems(items);
    } finally {
      job.running = false;
      if (job.again) {
        job.again = false;
        void runLabelComputeRef.current();
      }
    }
  }, [projection, geometry]);

  const applyTransform = useCallback((t: ZoomTransform) => {
    applyLayerTransform(layerRef.current, t);
    placeAnchors(labelsRef.current, t);
    placeAnchors(markersRef.current, t);
    // F-45: scope the per-frame label pass to the label layer — every `g[data-rl]` lives
    // under `labelsRef`, so scanning the whole map container was wasted work per frame.
    placeRegionLabels(labelsRef.current, t);
    setAtMinZoom(t.k <= MIN_ZOOM + ZOOM_EPSILON);
    setAtMaxZoom(t.k >= MAX_ZOOM - ZOOM_EPSILON);
    // F-50: track transform for graticule label gating.
    setTransform(t);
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
    placeRegionLabels(labelsRef.current, t);
  });

  // (Re)compute the fixed label layouts when the pack, projection or size changes
  // (runLabelCompute is rebuilt with them). Zoom never retriggers this — F-43.
  // Keep-alive (F-45): while another view is shown the map stays mounted but must not
  // burn CPU — a hidden resize would otherwise trigger a full placement pass nobody sees.
  // `labelsAlive = false` also aborts an in-flight pass at the next domain boundary.
  useEffect(() => {
    // `runLabelCompute` only changes identity when its inputs do, so this keeps the
    // ref on the newest closure — the `again` re-run above then recomputes with the
    // CURRENT projection/geometry instead of the superseded pass's stale ones.
    runLabelComputeRef.current = runLabelCompute;
    if (!active) {
      labelsAlive.current = false;
      return;
    }
    labelsAlive.current = true;
    void runLabelCompute();
  }, [runLabelCompute, active]);

  // Leaving the view must not leave a stale hover behind, and cancels any in-flight
  // label compute (it checks `labelsAlive` between domains).
  useEffect(() => {
    labelsAlive.current = true;
    return () => {
      labelsAlive.current = false;
      store.hover(null);
    };
  }, [store]);

  // Keep-alive (F-45): the view stays mounted while hidden, so the unmount cleanup above
  // no longer runs on a switch — clear the hover when this view is not the shown one.
  useEffect(() => {
    if (!active) store.hover(null);
  }, [active, store]);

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
  // F-32: the selected domain's accent plate replaces its name labels so the name is not
  // drawn twice. Tiny domains have no plate (their marker is just a dot), so theirs stay.
  const selectedDomain = selectedId === null ? undefined : data.byId.get(selectedId);
  const plateSelected = selectedDomain !== undefined && selectedDomain.tiny !== true;
  const visibleLabelItems = plateSelected ? labelItems.filter((item) => item.id !== selectedId) : labelItems;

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
            {/* F-50: graticule labels under region labels, gated by zoom. */}
            <GraticuleLabels items={geometry.graticuleLabels} transform={transform} />
            <DomainLabels anchors={geometry.labels} selectedId={selectedId} />
            {/* F-32: every domain's name, inside its borders or on a water leader line. */}
            <RegionLabels items={visibleLabelItems} />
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
      {/* Siblings of the zoom target, so their presses never pan, zoom or deselect the map.
          The compass rose is static: the projection is north-up and the map never rotates (F-47). */}
      <CompassRose inspectorOpen={selectedId !== null && data.byId.has(selectedId)} aboveZoomControls />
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
