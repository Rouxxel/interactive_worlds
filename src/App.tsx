import { lazy, Suspense } from "react";
import Header from "./ui/Header.tsx";

// three.js is ~250 KB gzip: keep the globe in its own lazily loaded chunk.
const GlobeView = lazy(() => import("./views/globe/GlobeView.tsx"));

/** Layout shell: the view fills the viewport on `bg`; the chrome floats over it. */
export default function App() {
  return (
    <div className="relative h-dvh w-full overflow-hidden bg-bg text-text">
      <main className="absolute inset-0" aria-label="Battleworld view">
        <Suspense fallback={null}>
          <GlobeView />
        </Suspense>
      </main>
      <div className="absolute inset-x-0 top-0 z-10">
        <Header />
      </div>
    </div>
  );
}
