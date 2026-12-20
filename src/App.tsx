import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useRef, useState } from "react";
import { loadPlanet, PlanetLoadError, type PlanetLoadErrorKind } from "./data/loadPlanet.ts";
import type { PlanetData } from "./data/schema.ts";
import { appStore, useAppState } from "./state/store.ts";
import type { AppState, View } from "./state/store.ts";
import { startUrlSync } from "./state/urlSync.ts";
import DomainList from "./ui/DomainList.tsx";
import ErrorState from "./ui/ErrorState.tsx";
import Header from "./ui/Header.tsx";
import Inspector from "./ui/Inspector.tsx";
import LoadingState from "./ui/LoadingState.tsx";

// three.js is ~250 KB gzip: keep the globe in its own lazily loaded chunk. The map is its own
// chunk too, so a visitor only downloads the renderer they look at.
const GlobeView = lazy(() => import("./views/globe/GlobeView.tsx"));
const MapView = lazy(() => import("./views/map/MapView.tsx"));
const VIEW_COMPONENTS: Record<View, typeof GlobeView | typeof MapView> = { globe: GlobeView, map: MapView };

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

type LoadState =
  | { status: "loading" }
  | { status: "ready"; data: PlanetData }
  | { status: "error"; kind: PlanetLoadErrorKind };

/** Mounted next to the view inside its Suspense boundary: fires once the view chunk has rendered. */
function OnMounted({ onMounted }: { onMounted: () => void }) {
  useEffect(onMounted, [onMounted]);
  return null;
}

const selectView = (state: AppState) => state.view;

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Mounts only the active view. On a switch the outgoing view stays mounted (inert) while it
 * fades out and the incoming one fades in, then it unmounts; under reduced motion the swap is
 * instant. Each layer has its own Suspense boundary, so the incoming chunk loading never hides
 * the outgoing view. Both views focus the persisted selection when they mount.
 */
function ViewStage({ onMounted }: { onMounted: () => void }) {
  const view = useAppState(selectView);
  const [shownView, setShownView] = useState(view);
  const [leaving, setLeaving] = useState<View | null>(null);

  // Adjust state during render (not in an effect) so the incoming view mounts in the same commit.
  if (view !== shownView) {
    setShownView(view);
    setLeaving(prefersReducedMotion() ? null : shownView);
  }

  useEffect(() => {
    if (leaving === null) return;
    const timer = setTimeout(() => setLeaving(null), VIEW_CROSSFADE_MS);
    return () => clearTimeout(timer);
  }, [leaving]);

  const layers: View[] = leaving === null || leaving === view ? [view] : [leaving, view];
  return layers.map((layerView) => {
    const Component = VIEW_COMPONENTS[layerView];
    const outgoing = layerView !== view;
    return (
      <div
        key={layerView}
        data-view-layer={layerView}
        inert={outgoing}
        className={`absolute inset-0 transition-opacity duration-250 ease-out motion-reduce:transition-none ${
          outgoing ? "pointer-events-none opacity-0" : "opacity-100 starting:opacity-0"
        }`}
      >
        <Suspense fallback={null}>
          <Component />
          <OnMounted onMounted={onMounted} />
        </Suspense>
      </div>
    );
  });
}

/** Layout shell: loads the planet, then the view fills the viewport on `bg`; the chrome floats over it. */
export default function App() {
  const [attempt, setAttempt] = useState(0);
  const [load, setLoad] = useState<LoadState>({ status: "loading" });
  const [viewReady, setViewReady] = useState(false);
  // One request per attempt, even when StrictMode runs the effect twice.
  const pending = useRef<{ attempt: number; promise: Promise<PlanetData> } | null>(null);

  useEffect(() => {
    if (pending.current?.attempt !== attempt) {
      pending.current = { attempt, promise: loadPlanet("battleworld") };
    }
    let cancelled = false;
    pending.current.promise.then(
      (data) => {
        if (!cancelled) setLoad({ status: "ready", data });
      },
      (error: unknown) => {
        if (cancelled) return;
        setLoad({ status: "error", kind: error instanceof PlanetLoadError ? error.kind : "network" });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const data = load.status === "ready" ? load.data : null;

  // The URL is authoritative at startup, so sync starts right after the load, before anything else sets state.
  useEffect(() => {
    if (data === null) return;
    return startUrlSync(appStore, new Set(data.byId.keys()));
  }, [data]);

  const retry = useCallback(() => {
    setLoad({ status: "loading" });
    setAttempt((count) => count + 1);
  }, []);

  const markViewReady = useCallback(() => setViewReady(true), []);

  return (
    <div className="relative h-dvh w-full overflow-hidden bg-bg text-text">
      <main className="absolute inset-0" aria-label="Battleworld view">
        {data !== null && (
          <PlanetDataContext value={data}>
            <ViewStage onMounted={markViewReady} />
          </PlanetDataContext>
        )}
        {/* One boot overlay across both waits (data, then the view chunk), so the typing never restarts. */}
        {load.status !== "error" && !viewReady && <LoadingState domainCount={data?.domains.length ?? null} />}
        {load.status === "error" && <ErrorState kind={load.kind} onRetry={retry} />}
      </main>
      <div className="absolute inset-x-0 top-0 z-10">
        <PlanetDataContext value={data}>
          <Header />
        </PlanetDataContext>
      </div>
      {/* Outside the view's Suspense boundary (it never waits for three.js), but only once the boot overlay is gone. */}
      {/* Left panel under the header, below the header's z-10 (its narrow search results drop over it)
          and the inspector's z-20; mounted with the inspector once the boot overlay is gone. */}
      {data !== null && viewReady && (
        <div className="absolute top-header left-0 z-[5]">
          <PlanetDataContext value={data}>
            <DomainList />
          </PlanetDataContext>
        </div>
      )}
      {data !== null && viewReady && (
        <PlanetDataContext value={data}>
          <Inspector />
        </PlanetDataContext>
      )}
    </div>
  );
}
