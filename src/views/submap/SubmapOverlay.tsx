// Modal district-map overlay (ARCHITECTURE.md §6.6, AESTHETICS.md §5 "Overlay panel").
// The chunk must stay small: it uses geoIdentity for planar geometry and a small local pan/zoom
// implementation instead of pulling in the map view or three.js.
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode,
  RefObject,
} from "react";
import { PlanetLoadError } from "../../data/loadPlanet.ts";
import type { PlanetLoadErrorKind } from "../../data/loadPlanet.ts";
import { loadSubmap } from "../../data/loadSubmap.ts";
import type { District, SubmapData, SubmapLayer, WorldData } from "../../data/schema.ts";
import { appStore, useAppState } from "../../state/store.ts";
import type { AppState, AppStore, SubmapState } from "../../state/store.ts";
import ErrorState from "../../ui/ErrorState.tsx";
import Tooltip from "../../ui/Tooltip.tsx";
import ZoomControls from "../map/ZoomControls.tsx";
import { buildSubmapGeometry, SubmapPaths } from "./SubmapPaths.tsx";
import type { SubmapSize } from "./SubmapPaths.tsx";

/** Used until the map area has been measured (and in jsdom, which has no layout). */
const FALLBACK_SIZE: SubmapSize = { width: 640, height: 420 };
const MIN_ZOOM = 1;
const MAX_ZOOM = 8;
const ZOOM_EPSILON = 1e-6;
const ZOOM_STEP = 1.5;
const CLOSE_MS = 200;
const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

interface PanZoom {
  x: number;
  y: number;
  k: number;
}

const IDENTITY: PanZoom = { x: 0, y: 0, k: 1 };
type PointerPosition = { x: number; y: number } | null;

type LoadState =
  | { status: "loading" }
  | { status: "ready"; submap: SubmapData }
  | { status: "error"; kind: PlanetLoadErrorKind };

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia(REDUCED_MOTION_QUERY).matches;
}

/** Tracks the element's size with a ResizeObserver (absent in jsdom: the fallback size stays). */
function useElementSize(ref: RefObject<HTMLElement | null>, enabled: boolean): SubmapSize {
  const [size, setSize] = useState<SubmapSize>(FALLBACK_SIZE);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!enabled || element === null || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const width = Math.round(element.clientWidth);
      const height = Math.round(element.clientHeight);
      if (width === 0 || height === 0) return;
      setSize((previous) => (previous.width === width && previous.height === height ? previous : { width, height }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, enabled]);
  return size;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Keeps the projected coordinate box covering the map area. At 1× it is exactly fitted, so
 * x/y are zero; higher zooms can pan until an edge reaches the viewport edge.
 */
function clampPanZoom(t: PanZoom, size: SubmapSize): PanZoom {
  return {
    x: clamp(t.x, Math.min(0, size.width * (1 - t.k)), Math.max(0, size.width * (1 - t.k))),
    y: clamp(t.y, Math.min(0, size.height * (1 - t.k)), Math.max(0, size.height * (1 - t.k))),
    k: t.k,
  };
}

/** Zooms around a map-area point, keeping that point stationary on screen. */
function zoomAt(current: PanZoom, factor: number, point: { x: number; y: number }, size: SubmapSize): PanZoom {
  const k = clamp(current.k * factor, MIN_ZOOM, MAX_ZOOM);
  if (Math.abs(k - current.k) < ZOOM_EPSILON) return current;
  const px = (point.x - current.x) / current.k;
  const py = (point.y - current.y) / current.k;
  return clampPanZoom({ x: point.x - k * px, y: point.y - k * py, k }, size);
}

/** The district id under an event target: a district path or a tiny-district marker. */
function districtIdOf(target: EventTarget | null): string | null {
  if (!(target instanceof Element)) return null;
  return target.closest<HTMLElement | SVGElement>("[data-district-id]")?.dataset.districtId ?? null;
}

/** Lucide-style "x": 16 px, 1.5 px stroke (AESTHETICS §5). */
function CloseIcon() {
  return (
    <svg
      aria-hidden="true"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M18 6 6 18M6 6l12 12" />
    </svg>
  );
}

/** 8 px L-shaped corner strokes framing the desktop panel (AESTHETICS §4). Decorative only. */
function CornerBrackets() {
  const corner = "pointer-events-none absolute size-bracket border-text-muted";
  return (
    <>
      <span aria-hidden="true" className={`${corner} top-0 left-0 border-t border-l`} />
      <span aria-hidden="true" className={`${corner} top-0 right-0 border-t border-r`} />
      <span aria-hidden="true" className={`${corner} bottom-0 left-0 border-b border-l`} />
      <span aria-hidden="true" className={`${corner} right-0 bottom-0 border-r border-b`} />
    </>
  );
}

interface LayerToggleProps {
  layers: readonly SubmapLayer[];
  activeLayer: string;
  onChange: (layer: string) => void;
}

/** Radio-group layer switch with roving tabindex, matching the view toggle's ARIA pattern. */
function LayerToggle({ layers, activeLayer, onChange }: LayerToggleProps) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const stepOf: Partial<Record<string, -1 | 1>> = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 };
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = stepOf[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const current = layers.findIndex((layer) => layer.id === activeLayer);
    const next = (current + step + layers.length) % layers.length;
    onChange(layers[next].id);
    buttons.current[next]?.focus();
  };

  return (
    <div role="radiogroup" aria-label="Layer" className="flex shrink-0 items-center" onKeyDown={onKeyDown}>
      {layers.map((layer, index) => {
        const checked = layer.id === activeLayer;
        return (
          <button
            key={layer.id}
            ref={(element) => {
              buttons.current[index] = element;
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            data-layer={layer.id}
            onClick={() => onChange(layer.id)}
            className="group flex h-11 min-w-11 cursor-pointer items-center outline-none"
          >
            <span
              className={[
                "flex h-8 w-full items-center justify-center border border-border px-space-1 font-display text-display-sm uppercase md:px-space-2",
                index === 0 ? "rounded-l-control" : "-ml-px",
                index === layers.length - 1 ? "rounded-r-control" : "",
                checked ? "border-accent bg-accent text-text-on-accent" : "bg-surface text-text-muted group-hover:text-text",
                "group-focus-visible:relative group-focus-visible:outline-2 group-focus-visible:outline-offset-2 group-focus-visible:outline-ring group-focus-visible:outline-solid",
              ].join(" ")}
            >
              {layer.name}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function InfoRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[7.5rem_1fr] gap-space-3 border-b border-border px-space-3 py-space-2">
      <dt className="font-display text-label tracking-[0.08em] text-text-muted uppercase">{label}</dt>
      <dd className="min-w-0 text-body text-text">{children}</dd>
    </div>
  );
}

function UnverifiedBadge() {
  return (
    <span
      data-badge="unverified"
      className="rounded-control border border-dashed border-text-muted px-space-1 font-mono text-mono text-text-muted"
    >
      UNVERIFIED INTEL
    </span>
  );
}

const selectSubmapState = (state: AppState) => state.submap;

/**
 * Validates the requested district/layer against a loaded sub-map and canonicalizes the result
 * for the store/URL: a valid district implies its own layer, unknown ids fall back or drop out,
 * and the default (first) layer is `null` so `urlSync` omits it.
 */
function canonicalizeSubmapState(submap: SubmapData, state: SubmapState): Pick<SubmapState, "districtId" | "layerId"> {
  const district = state.districtId === null ? undefined : submap.byId.get(state.districtId);
  let layerId: string | null;
  if (district !== undefined) {
    layerId = district.layer;
  } else if (state.layerId !== null && submap.layers.some((layer) => layer.id === state.layerId)) {
    layerId = state.layerId;
  } else {
    layerId = null;
  }
  if (layerId === submap.layers[0]?.id) layerId = null;
  return { districtId: district?.id ?? null, layerId };
}

export interface SubmapOverlayProps {
  /** The loaded world; passed by App because PlanetDataContext is typed as the narrower PlanetData. */
  world: WorldData;
  domainId: string;
  /** Defaults to the app-wide store; tests pass their own. */
  store?: AppStore;
}

/**
 * The sub-map dialog. Loading, errors and retry are inline; open, district and layer state live
 * in the store so `urlSync` can share them. Once the lazy data pack arrives, unknown URL ids are
 * canonicalized back into the store (and thereby dropped from the URL). The dialog traps focus
 * while mounted, closes on Escape or the close button with the 200 ms reverse animation, and
 * returns focus to its opener.
 */
export default function SubmapOverlay({ world, domainId, store = appStore }: SubmapOverlayProps) {
  const titleId = useId();
  const panelRef = useRef<HTMLElement>(null);
  const mapRef = useRef<HTMLDivElement>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);

  const [attempt, setAttempt] = useState(0);
  const [load, setLoad] = useState<LoadState>({ status: "loading" });
  const [closing, setClosing] = useState(false);
  const submapState = useAppState(selectSubmapState, store);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [pointer, setPointer] = useState<PointerPosition>(null);
  const [transform, setTransform] = useState<PanZoom>(IDENTITY);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    baseX: number;
    baseY: number;
    moved: boolean;
  } | null>(null);
  const suppressClickRef = useRef(false);

  const size = useElementSize(mapRef, load.status === "ready");

  useEffect(() => {
    let cancelled = false;
    loadSubmap(world, domainId).then(
      (submap) => {
        if (!cancelled) setLoad({ status: "ready", submap });
      },
      (error: unknown) => {
        if (!cancelled) setLoad({ status: "error", kind: error instanceof PlanetLoadError ? error.kind : "network" });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [world, domainId, attempt]);

  const submap = load.status === "ready" ? load.submap : null;
  const canonical = useMemo(
    () => (submap === null ? null : canonicalizeSubmapState(submap, submapState)),
    [submap, submapState],
  );
  const activeLayer = submap === null || canonical === null ? null : (canonical.layerId ?? submap.layers[0]?.id ?? null);
  const selectedId = canonical?.districtId ?? null;

  // District/layer ids cannot be validated until this lazy pack has loaded. Writing the canonical
  // state back here keeps `urlSync` as the only module touching history while still dropping bad ids.
  useEffect(() => {
    if (canonical === null || !submapState.open) return;
    if (canonical.districtId === submapState.districtId && canonical.layerId === submapState.layerId) return;
    store.setSubmapState({ open: true, districtId: canonical.districtId, layerId: canonical.layerId });
  }, [canonical, store, submapState]);

  const geometry = useMemo(
    () => (submap === null || activeLayer === null ? null : buildSubmapGeometry(submap, size, activeLayer)),
    [submap, activeLayer, size],
  );

  // Resize refits the projection. Rendering uses this clamped copy so a resized viewport can
  // never leave the fitted plane outside its bounds; the next interaction normalizes the state.
  const viewTransform = clampPanZoom(transform, size);

  const zoomAtPoint = useCallback(
    (factor: number, point: { x: number; y: number }) => {
      setTransform((current) => zoomAt(clampPanZoom(current, size), factor, point, size));
    },
    [size],
  );
  const zoomIn = useCallback(
    () => zoomAtPoint(ZOOM_STEP, { x: size.width / 2, y: size.height / 2 }),
    [zoomAtPoint, size],
  );
  const zoomOut = useCallback(
    () => zoomAtPoint(1 / ZOOM_STEP, { x: size.width / 2, y: size.height / 2 }),
    [zoomAtPoint, size],
  );

  // React wheel listeners can be passive in modern browsers; this one must prevent map/page scrolling.
  useEffect(() => {
    const element = mapRef.current;
    if (element === null) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      zoomAtPoint(Math.exp(-event.deltaY * 0.002), { x: event.clientX - rect.left, y: event.clientY - rect.top });
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [zoomAtPoint]);

  const closeSubmap = useCallback(() => store.closeSubmap(), [store]);

  const requestClose = useCallback(() => {
    if (closing) return;
    if (prefersReducedMotion()) {
      closeSubmap();
      return;
    }
    setClosing(true);
  }, [closing, closeSubmap]);

  useEffect(() => {
    if (!closing) return;
    const timer = setTimeout(closeSubmap, CLOSE_MS);
    return () => clearTimeout(timer);
  }, [closing, closeSubmap]);

  // Initial focus goes to the dialog. On unmount it returns to the opener unless the user has
  // deliberately moved it outside the dialog (the same rule as the inspector). A deep link has no
  // opener, so it uses the inspector's OPEN DISTRICT MAP button as the specced fallback.
  useEffect(() => {
    const panel = panelRef.current;
    restoreFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panel?.focus();
    return () => {
      const active = document.activeElement;
      const focusLeftBehind = active === null || active === document.body || panel?.contains(active) === true;
      const recorded = restoreFocusRef.current;
      const opener =
        recorded?.dataset.openSubmap === domainId
          ? recorded
          : document.querySelector<HTMLElement>(`[data-open-submap="${domainId}"]`);
      if (opener?.isConnected && focusLeftBehind) opener.focus();
    };
  }, [domainId]);

  // Capture phase: this modal's Escape must not also close the inspector underneath.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        requestClose();
        return;
      }
      if (event.key !== "Tab") return;
      const panel = panelRef.current;
      if (panel === null) return;
      const focusable = [
        ...panel.querySelectorAll<HTMLElement | SVGElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ].filter((element) => element instanceof HTMLElement || element instanceof SVGElement);
      if (focusable.length === 0) {
        event.preventDefault();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      const inside = active instanceof Element && panel.contains(active);
      if (event.shiftKey && (!inside || active === panel || active === first)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (!inside || active === panel || active === last)) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [requestClose]);

  const selectLayer = useCallback(
    (layer: string) => {
      if (submap === null || layer === activeLayer) return;
      const defaultLayer = submap.layers[0]?.id ?? null;
      store.setSubmapLayer(layer === defaultLayer ? null : layer);
      setHoveredId(null);
      setPointer(null);
    },
    [activeLayer, store, submap],
  );

  const selectDistrict = useCallback(
    (id: string | null) => {
      if (id === null) {
        store.selectDistrict(null);
        return;
      }
      const district = submap?.byId.get(id);
      if (submap === null || district === undefined) return;
      const defaultLayer = submap.layers[0]?.id ?? null;
      store.setSubmapState({
        open: true,
        districtId: id,
        layerId: district.layer === defaultLayer ? null : district.layer,
      });
    },
    [store, submap],
  );

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      baseX: viewTransform.x,
      baseY: viewTransform.y,
      moved: false,
    };
    suppressClickRef.current = false;
    if (typeof event.currentTarget.setPointerCapture === "function") event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (drag !== null && drag.pointerId === event.pointerId) {
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      if (Math.abs(dx) + Math.abs(dy) >= 4) drag.moved = true;
      if (drag.moved) {
        setTransform((current) => clampPanZoom({ ...current, x: drag.baseX + dx, y: drag.baseY + dy }, size));
      }
    }
    if (event.pointerType === "touch") return;
    const id = districtIdOf(event.target);
    setHoveredId(id);
    setPointer(id === null ? null : { x: event.clientX, y: event.clientY });
  };

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (drag === null || drag.pointerId !== event.pointerId) return;
    if (drag.moved) suppressClickRef.current = true;
    dragRef.current = null;
  };

  const onPointerLeave = () => {
    setHoveredId(null);
    setPointer(null);
  };

  const onClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    selectDistrict(districtIdOf(event.target));
  };

  const retry = useCallback(() => {
    setLoad({ status: "loading" });
    setAttempt((count) => count + 1);
  }, []);
  const domainName = world.byId.get(domainId)?.name ?? domainId;
  const selected = submap !== null && selectedId !== null ? submap.byId.get(selectedId) : undefined;
  const activeDistricts = submap === null || activeLayer === null ? [] : submap.districts.filter((district) => district.layer === activeLayer);
  const hoverName = submap !== null && hoveredId !== null ? (submap.byId.get(hoveredId)?.name ?? null) : null;
  const panelMotion = closing
    ? "opacity-0 md:scale-[0.98] max-md:translate-y-8"
    : "opacity-100 scale-100 max-md:translate-y-0 starting:opacity-0 md:starting:scale-[0.98] max-md:starting:translate-y-8";

  return (
    <div className="fixed inset-0 z-40" data-testid="submap-overlay-root">
      <div
        aria-hidden="true"
        className={`absolute inset-0 bg-bg/70 transition-opacity duration-200 ease-out motion-reduce:transition-none ${
          closing ? "opacity-0" : "opacity-100 starting:opacity-0"
        }`}
      />
      <div className="absolute inset-0 flex items-center justify-center">
        <section
          ref={panelRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          tabIndex={-1}
          data-state={closing ? "closing" : "open"}
          className={`relative flex h-dvh w-screen flex-col overflow-hidden border-border bg-surface text-text transition-[opacity,transform,translate,scale] duration-200 ease-out motion-reduce:transition-none md:h-[80vh] md:w-[80vw] md:rounded-panel md:border ${panelMotion}`}
        >
          <div className="hidden md:block">
            <CornerBrackets />
          </div>
          <header className="flex h-header shrink-0 items-center border-b border-border bg-surface">
            <h2 id={titleId} className="min-w-0 flex-1 truncate px-space-2 font-display text-display-sm uppercase md:px-space-4">
              <span className="text-text-muted">{world.manifest.name}</span>
              <span aria-hidden="true" className="text-text-muted"> › </span>
              <span className="text-text">{submap?.name ?? domainName}</span>
            </h2>
            {submap !== null && submap.layers.length > 1 && activeLayer !== null && (
              <LayerToggle layers={submap.layers} activeLayer={activeLayer} onChange={selectLayer} />
            )}
            <button
              type="button"
              aria-label="Close district map"
              onClick={requestClose}
              className="flex size-11 shrink-0 cursor-pointer items-center justify-center text-text-muted hover:bg-elevated hover:text-text focus-visible:-outline-offset-4"
            >
              <CloseIcon />
            </button>
          </header>

          {load.status === "loading" && (
            <div className="flex min-h-0 flex-1 items-center justify-center bg-water">
              <p className="font-mono text-mono text-text-muted uppercase">LOADING DISTRICT MAP…</p>
            </div>
          )}
          {load.status === "error" && (
            <div className="relative min-h-0 flex-1">
              <ErrorState kind={load.kind} onRetry={retry} />
            </div>
          )}
          {submap !== null && activeLayer !== null && geometry !== null && (
            <div className="flex min-h-0 flex-1 flex-col md:flex-row">
              <div data-testid="submap-map" data-active-layer={activeLayer} className="relative min-h-0 flex-1 bg-water">
                <div
                  ref={mapRef}
                  className="absolute inset-0 touch-none overflow-hidden select-none"
                  onPointerDown={onPointerDown}
                  onPointerMove={onPointerMove}
                  onPointerUp={endDrag}
                  onPointerCancel={endDrag}
                  onPointerLeave={onPointerLeave}
                  onClick={onClick}
                >
                  <div
                    key={activeLayer}
                    className="absolute inset-0 transition-opacity duration-150 ease-out motion-reduce:transition-none starting:opacity-0"
                  >
                    <svg
                      className="block h-full w-full"
                      width={size.width}
                      height={size.height}
                      role="group"
                      aria-label={`${submap.name} district map`}
                    >
                      <g transform={`translate(${viewTransform.x} ${viewTransform.y}) scale(${viewTransform.k})`}>
                        <SubmapPaths
                          geometry={geometry}
                          byId={submap.byId}
                          hoveredId={hoveredId}
                          selectedId={selectedId}
                          onSelect={selectDistrict}
                        />
                      </g>
                    </svg>
                    <div className="pointer-events-none absolute inset-0 overflow-hidden">
                      {geometry.markers.map((marker) => {
                        const x = viewTransform.x + viewTransform.k * marker.x;
                        const y = viewTransform.y + viewTransform.k * marker.y;
                        const pressed = marker.id === selectedId;
                        const flipLabel = x > size.width - 120;
                        return (
                          <div
                            key={marker.id}
                            className="absolute top-0 left-0 h-0 w-0"
                            style={{ transform: `translate(${x}px, ${y}px)` }}
                          >
                            <button
                              type="button"
                              data-district-id={marker.id}
                              data-marker={marker.id}
                              aria-label={marker.name}
                              aria-pressed={pressed}
                              className="group pointer-events-auto absolute -top-5.5 -left-5.5 flex h-11 w-11 cursor-pointer items-center justify-center rounded-full"
                            >
                              <span
                                aria-hidden="true"
                                className={`h-2.5 w-2.5 rounded-full border-2 ${pressed ? "border-accent bg-accent" : "border-text bg-bg group-hover:border-accent-hover"}`}
                              />
                              <span
                                aria-hidden="true"
                                className={`absolute top-1/2 -translate-y-1/2 px-space-1 font-mono text-mono whitespace-nowrap uppercase ${
                                  flipLabel ? "right-full -mr-space-2" : "left-full -ml-space-2"
                                } ${pressed ? "bg-accent text-text-on-accent" : "text-text"}`}
                                style={pressed ? undefined : { WebkitTextStroke: "3px var(--color-bg)", paintOrder: "stroke fill" }}
                              >
                                {marker.name}
                              </span>
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                  <Tooltip label={hoverName} position={pointer} />
                </div>
                {/* A sibling of the pan/zoom target, so zoom presses never pan or clear the selection. */}
                <ZoomControls
                  inspectorOpen={false}
                  canZoomIn={viewTransform.k < MAX_ZOOM - ZOOM_EPSILON}
                  canZoomOut={viewTransform.k > MIN_ZOOM + ZOOM_EPSILON}
                  onZoomIn={zoomIn}
                  onZoomOut={zoomOut}
                />
              </div>

              <aside
                aria-label="District details"
                className="flex max-h-[45%] w-full shrink-0 flex-col overflow-y-auto border-t border-border bg-surface md:max-h-none md:w-80 md:border-t-0 md:border-l"
              >
                {selected === undefined ? (
                  <p className="border-b border-border px-space-3 py-space-3 font-mono text-mono text-text-muted uppercase">SELECT A DISTRICT</p>
                ) : (
                  <DistrictDetails district={selected} />
                )}
                <nav aria-label="Districts" className="flex flex-col">
                  <h3 className="border-b border-border px-space-3 py-space-2 font-display text-display-sm text-text-muted uppercase">
                    DISTRICTS <span className="font-mono text-mono">[{activeDistricts.length}]</span>
                  </h3>
                  <ul>
                    {activeDistricts.map((district) => {
                      const current = district.id === selectedId;
                      return (
                        <li key={district.id}>
                          <button
                            type="button"
                            data-district-row={district.id}
                            aria-current={current ? "true" : undefined}
                            onClick={() => selectDistrict(district.id)}
                            onKeyDown={(event) => {
                              if (event.key !== "Enter" && event.key !== " ") return;
                              event.preventDefault();
                              selectDistrict(district.id);
                            }}
                            className={`flex min-h-11 w-full cursor-pointer items-center border-l-2 px-space-3 text-left transition-colors duration-120 ease-out hover:bg-elevated focus-visible:-outline-offset-2 ${
                              current ? "border-accent bg-accent-dim text-text" : "border-transparent text-text-muted hover:text-text"
                            }`}
                          >
                            <span className="min-w-0 truncate text-label">{district.name}</span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </nav>
              </aside>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

function DistrictDetails({ district }: { district: District }) {
  const tags = district.tags ?? [];
  return (
    <div>
      <div className="bg-accent px-space-3 py-space-3 text-text-on-accent">
        <h3 className="font-display text-display-lg break-words uppercase">{district.name}</h3>
      </div>
      <dl>
        {district.universe !== undefined && <InfoRow label="Origin universe">{district.universe}</InfoRow>}
        {tags.length > 0 && (
          <InfoRow label="Tags">
            <ul className="flex flex-wrap gap-space-1" aria-label="District tags">
              {tags.map((tag) => (
                <li key={tag} className="rounded-control border border-border px-space-1 font-mono text-mono text-text-muted">
                  {tag}
                </li>
              ))}
            </ul>
          </InfoRow>
        )}
      </dl>
      {district.loreStatus === "unverified" && (
        <div className="border-b border-border px-space-3 py-space-2">
          <UnverifiedBadge />
        </div>
      )}
      <div className="px-space-3 py-space-4">
        <h4 className="mb-space-2 border-b border-border pb-space-1 font-display text-display-sm text-text uppercase">Overview</h4>
        <p className="max-w-[65ch] text-body text-text">{district.summary}</p>
      </div>
    </div>
  );
}
