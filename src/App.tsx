import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useRef, useState } from "react";
import { loadPlanet, PlanetLoadError, type PlanetLoadErrorKind } from "./data/loadPlanet.ts";
import type { PlanetData } from "./data/schema.ts";
import { appStore } from "./state/store.ts";
import { startUrlSync } from "./state/urlSync.ts";
import ErrorState from "./ui/ErrorState.tsx";
import Header from "./ui/Header.tsx";
import Inspector from "./ui/Inspector.tsx";
import LoadingState from "./ui/LoadingState.tsx";

// three.js is ~250 KB gzip: keep the globe in its own lazily loaded chunk.
const GlobeView = lazy(() => import("./views/globe/GlobeView.tsx"));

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
            <Suspense fallback={null}>
              <GlobeView />
              <OnMounted onMounted={markViewReady} />
            </Suspense>
          </PlanetDataContext>
        )}
        {/* One boot overlay across both waits (data, then the view chunk), so the typing never restarts. */}
        {load.status !== "error" && !viewReady && <LoadingState domainCount={data?.domains.length ?? null} />}
        {load.status === "error" && <ErrorState kind={load.kind} onRetry={retry} />}
      </main>
      <div className="absolute inset-x-0 top-0 z-10">
        <Header />
      </div>
      {/* Outside the view's Suspense boundary (it never waits for three.js), but only once the boot overlay is gone. */}
      {data !== null && viewReady && (
        <PlanetDataContext value={data}>
          <Inspector />
        </PlanetDataContext>
      )}
    </div>
  );
}
