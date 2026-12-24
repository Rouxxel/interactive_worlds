import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { loadWorld, PlanetLoadError, type PlanetLoadErrorKind } from "./data/loadPlanet.ts";
import type { PlanetData, WorldData } from "./data/schema.ts";
import { appStore, isView, useAppState } from "./state/store.ts";
import type { AppState, View } from "./state/store.ts";
import { resolveWorld, startUrlSync } from "./state/urlSync.ts";
import DomainList from "./ui/DomainList.tsx";
import EmptyAtlas from "./ui/EmptyAtlas.tsx";
import ErrorState from "./ui/ErrorState.tsx";
import Header from "./ui/Header.tsx";
import Inspector from "./ui/Inspector.tsx";
import LoadingState from "./ui/LoadingState.tsx";
import { WorldManifestContext } from "./worlds/WorldContext.ts";
import { DEFAULT_WORLD } from "./worlds/registry.ts";

// three.js is ~250 KB gzip: keep the globe in its own lazily loaded chunk. The map is its own
// chunk too, so a visitor only downloads the renderer they look at.
const loadGlobeView = () => import("./views/globe/GlobeView.tsx");
const loadMapView = () => import("./views/map/MapView.tsx");
const loadSubmapOverlay = () => import("./views/submap/SubmapOverlay.tsx");
const GlobeView = lazy(loadGlobeView);
const MapView = lazy(loadMapView);
const SubmapOverlay = lazy(loadSubmapOverlay);
const VIEW_COMPONENTS: Record<View, typeof GlobeView | typeof MapView> = { globe: GlobeView, map: MapView };

/**
 * Starts downloading the chunk of the view the URL asks for (`?view=`, else the globe), so it
 * loads in parallel with the planet data instead of after it. The world's `defaultView` is not
 * known yet (it arrives with the manifest); a wrong guess only costs an early chunk download. `lazy()` later reuses the same
 * module request. A failed download is ignored here: the view's Suspense load reports it.
 */
function preloadInitialView(): void {
  const view = new URLSearchParams(window.location.search).get("view");
  const load = view === "map" ? loadMapView : loadGlobeView;
  load().catch(() => undefined);
}

/**
 * Lets a view keep the boot overlay up after it has mounted, until it has drawn its first
 * frame (the globe compiles its shaders and paints its texture over several tasks first).
 * `hold()` returns the matching release; the overlay leaves once the view has mounted and
 * every hold is released.
 */
export interface ViewReadyGate {
  hold(): () => void;
}

export const ViewReadyGateContext = createContext<ViewReadyGate | null>(null);

class ReadyGate implements ViewReadyGate {
  private holds = 0;
  private mounted = false;
  private readonly onReady: () => void;

  constructor(onReady: () => void) {
    this.onReady = onReady;
  }

  hold(): () => void {
    this.holds += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.holds -= 1;
      this.check();
    };
  }

  markMounted(): void {
    this.mounted = true;
    this.check();
  }

  // Checked again a microtask later: StrictMode releases and re-takes a hold in one go.
  private check(): void {
    if (!this.mounted || this.holds > 0) return;
    queueMicrotask(() => {
      if (this.mounted && this.holds === 0) this.onReady();
    });
  }
}

/** AESTHETICS §6: the view toggle crossfades over 250 ms (the `duration-250` class below). */
export const VIEW_CROSSFADE_MS = 250;

/**
 * The loaded planet. Provided by `App` only once loading succeeded, so every view
 * and panel below it can read the data without handling a loading case.
 */
export const PlanetDataContext = createContext<PlanetData | null>(null);

/** Reads the loaded planet. Only valid below `App`'s provider (i.e. inside a view). */
export function usePlanetData(): PlanetData {
  const data = useContext(PlanetDataContext);
  if (data === null) throw new Error("usePlanetData() used outside the loaded PlanetDataContext");
  return data;
}

/**
 * Applies a world's theme (ARCHITECTURE.md §5.5): `src/themes/*.css` scope their token values by
 * `[data-world="<slug>"]`, so the attribute sits on `<html>`. There it also reaches portals,
 * overlays and the body background, and canvas/WebGL code that reads tokens through
 * `getComputedStyle(document.documentElement)` sees the themed values. `index.html` ships
 * `data-world` set to the default world, so the boot screen is themed before any script runs.
 */
export function applyWorldTheme(slug: string): void {
  document.documentElement.dataset.world = slug;
}

type LoadState =
  | { status: "loading" }
  | { status: "ready"; data: WorldData }
  | { status: "error"; kind: PlanetLoadErrorKind };

/**
 * One view layer: the view plus a sibling that tells the gate once the view chunk has rendered.
 * Keep the shared shell above this layer until it has mounted and released all first-frame holds.
 * `active` is false while the layer is kept alive but hidden (F-45): the view pauses its
 * per-frame work (the globe's render loop, the map's label compute) until shown again.
 */
function ViewLayer({
  Component,
  view,
  active,
}: {
  Component: (typeof VIEW_COMPONENTS)[View];
  view: View;
  active: boolean;
}) {
  const [ready, setReady] = useState(false);
  const [gate] = useState(() => new ReadyGate(() => setReady(true)));
  const data = usePlanetData();
  return (
    <ViewReadyGateContext value={gate}>
      <Suspense fallback={null}>
        <Component active={active} />
        <OnMounted gate={gate} />
      </Suspense>
      {active && !ready && (
        <>
          <EmptyAtlas view={view} />
          <LoadingState domainCount={data.domains.length} />
        </>
      )}
    </ViewReadyGateContext>
  );
}

/** Mounted after the view inside its Suspense boundary, so its effect runs once the view chunk has rendered. */
function OnMounted({ gate }: { gate: ReadyGate }) {
  useEffect(() => gate.markMounted(), [gate]);
  return null;
}

const selectView = (state: AppState) => state.view;
const selectSubmapDomainId = (state: AppState) => (state.submap.open ? state.selectedId : null);

/**
 * Keep-alive view layers (F-45): every view the user has opened stays mounted. The outgoing
 * view fades out but is NOT unmounted — for the globe that keeps its WebGL context, compiled
 * shaders, painted fill textures and camera state, so switching back costs one frame instead
 * of a full re-entry (context creation, shader compiles, texture paint and warm-up, seconds on
 * a phone). The globe pauses its render loop while hidden (`frameloop="never"` in GlobeView),
 * so an invisible canvas never burns GPU. On a switch the outgoing layer fades out and the
 * incoming one fades in over it; under reduced motion the swap is instant. Each layer has its
 * own Suspense boundary, so the first visit's chunk loading never hides the current view. Both
 * views focus the persisted selection when they mount.
 */
function ViewStage() {
  const view = useAppState(selectView);
  const [visited, setVisited] = useState<readonly View[]>(() => [view]);

  // Adjust state during render (not in an effect) so the incoming view mounts in the same commit.
  const layers: readonly View[] = visited.includes(view) ? visited : [...visited, view];
  if (layers !== visited) setVisited(layers);

  return layers.map((layerView) => {
    const Component = VIEW_COMPONENTS[layerView];
    const outgoing = layerView !== view;
    return (
      <div
        key={layerView}
        data-view-layer={layerView}
        inert={outgoing}
        className={`absolute inset-0 transition-opacity duration-250 ease-out motion-reduce:transition-none ${
          outgoing ? "pointer-events-none opacity-0" : "opacity-100"
        }`}
      >
        <ViewLayer Component={Component} view={layerView} active={!outgoing} />
      </div>
    );
  });
}

/**
 * Layout shell: resolves the world from `?world=` (unknown slugs fall back to the default), loads
 * it, then the view fills the viewport on `bg`; the chrome floats over it. The manifest is provided through
 * `WorldManifestContext`, so no component names a world itself.
 */
export default function App() {
  // Resolved once; switching worlds (F-19) will change it.
  const [world] = useState(resolveWorld);
  const [attempt, setAttempt] = useState(0);
  const [load, setLoad] = useState<LoadState>({ status: "loading" });
  const view = useAppState(selectView);
  const pendingView = useRef<View | undefined>(undefined);
  const submapDomainId = useAppState(selectSubmapDomainId);
  // One request per attempt, even when StrictMode runs the effect twice.
  const pending = useRef<{ attempt: number; promise: Promise<WorldData> } | null>(null);

  useEffect(preloadInitialView, []);

  // F-45: apply a valid `?view=` before the world finishes loading. `startUrlSync` only runs
  // once the data arrives, but the keep-alive view set is chosen at the view's first commit —
  // without this a `?view=map` load would mount the globe for one commit and then boot the
  // whole WebGL globe in the background for a visitor who only wanted the map. An absent or
  // invalid `view` is left alone: urlSync applies the world's `defaultView` once it is known.
  useLayoutEffect(() => {
    const requested = new URLSearchParams(window.location.search).get("view");
    if (isView(requested)) appStore.setView(requested);
  }, []);

  // Remember a switch made before the pack arrives. URL validation still handles domain and submap.
  useLayoutEffect(() => {
    if (load.status === "ready") return;
    let previous = appStore.getSnapshot().view;
    return appStore.subscribe(() => {
      const next = appStore.getSnapshot().view;
      if (previous !== next) pendingView.current = next;
      previous = next;
    });
  }, [load.status]);

  // Until a manifest has loaded (and after a failed load) the boot and error screens wear the default world's theme.
  useEffect(() => {
    if (load.status !== "ready") applyWorldTheme(DEFAULT_WORLD);
  }, [load.status]);

  useEffect(() => {
    if (pending.current?.attempt !== attempt) {
      pending.current = { attempt, promise: loadWorld(world) };
    }
    let cancelled = false;
    pending.current.promise.then(
      (data) => {
        if (cancelled) return;
        // Before the state update, so the views read the new world's tokens on their first render.
        applyWorldTheme(data.manifest.slug);
        setLoad({ status: "ready", data });
      },
      (error: unknown) => {
        if (cancelled) return;
        setLoad({ status: "error", kind: error instanceof PlanetLoadError ? error.kind : "network" });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [attempt, world]);

  const data = load.status === "ready" ? load.data : null;
  const manifest = data?.manifest ?? null;

  // Resolve the selection and view before painting the newly available controls.
  useLayoutEffect(() => {
    if (data === null) return;
    const submapIds = new Set(data.domains.filter((domain) => domain.submap === true).map((domain) => domain.id));
    return startUrlSync(appStore, new Set(data.byId.keys()), { world, defaultView: data.manifest.defaultView, initialView: pendingView.current, submapIds });
  }, [data, world]);

  const retry = useCallback(() => {
    setLoad({ status: "loading" });
    setAttempt((count) => count + 1);
  }, []);

  return (
    <WorldManifestContext value={manifest}>
      <div className="relative h-dvh w-full overflow-hidden bg-bg text-text">
        <main className="absolute inset-0" aria-label={manifest === null ? "World view" : `${manifest.name} view`}>
          {data !== null && (
            <PlanetDataContext value={data}>
              <ViewStage />
            </PlanetDataContext>
          )}
          {load.status === "loading" && (
            <>
              <EmptyAtlas view={view} />
              <LoadingState domainCount={null} />
            </>
          )}
          {load.status === "error" && <ErrorState kind={load.kind} onRetry={retry} />}
        </main>
        <div className="absolute inset-x-0 top-0 z-10">
          <PlanetDataContext value={data}>
            <Header />
          </PlanetDataContext>
        </div>
        {/* The controls become usable with the pack, independently of either renderer. */}
        {data !== null && (
          <div className="absolute top-header left-0 z-[5]">
            <PlanetDataContext value={data}>
              <DomainList />
            </PlanetDataContext>
          </div>
        )}
        {data !== null && (
          <PlanetDataContext value={data}>
            <Inspector />
          </PlanetDataContext>
        )}
        {/* Above the active view, header, list and inspector; the view behind stays mounted. */}
        {data !== null && submapDomainId !== null && data.byId.get(submapDomainId)?.submap === true && (
          <PlanetDataContext value={data}>
            <Suspense fallback={null}>
              <SubmapOverlay world={data} domainId={submapDomainId} />
            </Suspense>
          </PlanetDataContext>
        )}
      </div>
    </WorldManifestContext>
  );
}
