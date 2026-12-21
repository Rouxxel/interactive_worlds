import { act, StrictMode, useContext, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App, { PlanetDataContext, ViewReadyGateContext } from "./App.tsx";
import { loadPlanet, PlanetLoadError } from "./data/loadPlanet.ts";
import type { Domain, PlanetData } from "./data/schema.ts";
import { appStore } from "./state/store.ts";

vi.mock("./data/loadPlanet.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./data/loadPlanet.ts")>();
  return { ...actual, loadPlanet: vi.fn() };
});

/** Lets a test make the fake globe hold the boot overlay, like the real one until its first frame. */
const globeGate = vi.hoisted(() => ({ hold: false, release: null as (() => void) | null }));

// The real globe needs WebGL; the stand-in proves the view mounts with the data in context.
vi.mock("./views/globe/GlobeView.tsx", () => ({
  default: function FakeGlobeView() {
    const data = useContext(PlanetDataContext);
    const gate = useContext(ViewReadyGateContext);
    useEffect(() => {
      if (!globeGate.hold || gate === null) return;
      const release = gate.hold();
      globeGate.release = release;
      return release;
    }, [gate]);
    return <div data-testid="globe-view">{data?.domains.length}</div>;
  },
}));

// React only enables act() warnings-free rendering when this flag is set.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockedLoad = vi.mocked(loadPlanet);

function fakePlanet(ids: string[]): PlanetData {
  const domains = ids.map(
    (id, index): Domain => ({
      id,
      legendNumber: index + 1,
      name: id,
      kind: "region",
      summary: `${id} summary`,
      tags: [],
      color: "#555555",
      center: { lat: 0, lon: 0 },
      loreStatus: "verified",
    }),
  );
  return {
    domains,
    byId: new Map(domains.map((domain) => [domain.id, domain])),
    features: { type: "FeatureCollection", features: [] },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Lets pending promises (the load, the lazy view import) settle inside act(). */
async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function mockReducedMotion(reduce: boolean): void {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: reduce && query === "(prefers-reduced-motion: reduce)",
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
}

describe("App", () => {
  let container: HTMLDivElement;
  let root: Root;

  const status = () => container.querySelector('[role="status"]');
  const alert = () => container.querySelector('[role="alert"]');
  const globe = () => container.querySelector('[data-testid="globe-view"]');

  beforeEach(() => {
    window.history.replaceState(null, "", "/");
    appStore.select(null);
    appStore.setView("globe");
    mockedLoad.mockReset();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it("renders the main landmark", () => {
    mockedLoad.mockReturnValue(new Promise(() => {}));
    act(() => root.render(<App />));
    const main = container.querySelector("main");
    expect(main).not.toBeNull();
    expect(container.querySelectorAll("main")).toHaveLength(1);
  });

  it("shows the boot sequence while loading, then the view with the data in context", async () => {
    const load = deferred<PlanetData>();
    mockedLoad.mockReturnValue(load.promise);
    act(() => root.render(<App />));

    expect(mockedLoad).toHaveBeenCalledWith("battleworld");
    expect(status()?.textContent).toContain("ACQUIRING BATTLEWORLD…");
    expect(globe()).toBeNull();

    load.resolve(fakePlanet(["doomstadt", "utopolis"]));
    await flush();

    expect(globe()?.textContent).toBe("2");
    expect(status()).toBeNull();
    expect(container.querySelectorAll("main")).toHaveLength(1);
  });

  it("keeps the boot overlay up while the view holds the ready gate", async () => {
    globeGate.hold = true;
    try {
      mockedLoad.mockResolvedValue(fakePlanet(["doomstadt"]));
      act(() => root.render(<App />));
      await flush();
      expect(globe()).not.toBeNull();
      expect(status()).not.toBeNull();

      act(() => globeGate.release?.());
      await flush();
      expect(status()).toBeNull();
    } finally {
      globeGate.hold = false;
      globeGate.release = null;
    }
  });

  it("shows the error for a rejected load and recovers on RETRY", async () => {
    mockedLoad.mockRejectedValueOnce(new PlanetLoadError("schema", "bad pack"));
    act(() => root.render(<App />));
    await flush();

    expect(alert()?.getAttribute("data-error-kind")).toBe("schema");
    expect(alert()?.textContent).toContain("DATA CONTRACT VIOLATION");
    expect(status()).toBeNull();
    expect(globe()).toBeNull();

    mockedLoad.mockResolvedValueOnce(fakePlanet(["doomstadt"]));
    const retry = [...container.querySelectorAll("button")].find((button) => button.textContent === "RETRY");
    act(() => retry?.click());
    expect(alert()).toBeNull();
    expect(status()).not.toBeNull();

    await flush();
    expect(mockedLoad).toHaveBeenCalledTimes(2);
    expect(globe()).not.toBeNull();
    expect(alert()).toBeNull();
  });

  it("maps a non-PlanetLoadError rejection to the network message", async () => {
    mockedLoad.mockRejectedValueOnce(new TypeError("boom"));
    act(() => root.render(<App />));
    await flush();
    expect(alert()?.getAttribute("data-error-kind")).toBe("network");
  });

  it("selects the domain from ?domain= after the load and keeps the URL in sync", async () => {
    window.history.replaceState(null, "", "/?domain=doomstadt");
    const load = deferred<PlanetData>();
    mockedLoad.mockReturnValue(load.promise);
    act(() => root.render(<App />));
    expect(appStore.getSnapshot().selectedId).toBeNull();

    load.resolve(fakePlanet(["doomstadt", "utopolis"]));
    await flush();
    expect(appStore.getSnapshot().selectedId).toBe("doomstadt");

    act(() => appStore.select("utopolis"));
    expect(window.location.search).toBe("?domain=utopolis");
  });

  it("opens the inspector for a deep-linked domain outside the main landmark", async () => {
    window.history.replaceState(null, "", "/?domain=doomstadt");
    mockedLoad.mockResolvedValue(fakePlanet(["doomstadt", "utopolis"]));
    act(() => root.render(<App />));
    await flush();
    const inspector = container.querySelector('[role="complementary"]');
    expect(inspector?.querySelector("h2")?.textContent).toBe("doomstadt");
    expect(container.querySelector("main")?.contains(inspector ?? null)).toBe(false);
    expect(container.querySelectorAll("main")).toHaveLength(1);
  });

  it("loads once and syncs the URL once under StrictMode, and stops syncing on unmount", async () => {
    window.history.replaceState(null, "", "/?domain=doomstadt");
    mockedLoad.mockResolvedValue(fakePlanet(["doomstadt", "utopolis"]));
    act(() =>
      root.render(
        <StrictMode>
          <App />
        </StrictMode>,
      ),
    );
    await flush();
    expect(mockedLoad).toHaveBeenCalledTimes(1);
    expect(appStore.getSnapshot().selectedId).toBe("doomstadt");

    const replaceState = vi.spyOn(window.history, "replaceState");
    act(() => appStore.select("utopolis"));
    expect(replaceState).toHaveBeenCalledTimes(1);

    act(() => root.unmount());
    root = createRoot(container); // afterEach unmounts again
    replaceState.mockClear();
    act(() => appStore.select("doomstadt"));
    expect(replaceState).not.toHaveBeenCalled();
    replaceState.mockRestore();
  });

  it("types the boot lines in when motion is allowed", () => {
    vi.useFakeTimers();
    try {
      mockReducedMotion(false);
      mockedLoad.mockReturnValue(new Promise(() => {}));
      act(() => root.render(<App />));
      expect(status()?.getAttribute("data-typing")).toBe("true");
      expect(container.querySelector('[data-boot-line="0"]')?.textContent).toBe("");
      act(() => vi.advanceTimersByTime(1200));
      expect(container.querySelector('[data-boot-line="0"]')?.textContent).toBe("ACQUIRING BATTLEWORLD…");
    } finally {
      vi.useRealTimers();
    }
  });

  it("renders the boot lines instantly under reduced motion", async () => {
    mockReducedMotion(true);
    const load = deferred<PlanetData>();
    mockedLoad.mockReturnValue(load.promise);
    act(() => root.render(<App />));

    expect(status()?.getAttribute("data-typing")).toBe("false");
    expect(container.querySelector('[data-boot-line="0"]')?.textContent).toBe("ACQUIRING BATTLEWORLD…");
  });
});
