import { act, StrictMode, useContext, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App, { PlanetDataContext, ViewReadyGateContext } from "./App.tsx";
import { loadWorld, PlanetLoadError } from "./data/loadPlanet.ts";
import type { Domain, WorldData, WorldManifest } from "./data/schema.ts";
import { appStore } from "./state/store.ts";

vi.mock("./data/loadPlanet.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./data/loadPlanet.ts")>();
  return { ...actual, loadWorld: vi.fn() };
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

const mockedLoad = vi.mocked(loadWorld);

/** A synthetic manifest (no real world name), so the tests prove the chrome reads it. */
const MANIFEST: WorldManifest = {
  slug: "battleworld",
  name: "Testworld",
  title: "INTERACTIVE WORLDS // TESTWORLD",
  bootLine: "ACQUIRING TESTWORLD…",
  universe: "Test universe",
  legendSize: 2,
  defaultView: "globe",
  theme: "battleworld",
  credits: "Test credits.",
};

function fakePlanet(ids: string[], manifest: WorldManifest = MANIFEST): WorldData {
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
    manifest,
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
    const load = deferred<WorldData>();
    mockedLoad.mockReturnValue(load.promise);
    act(() => root.render(<App />));

    expect(mockedLoad).toHaveBeenCalledWith("battleworld");
    // Before the manifest is in, the boot line is the generic one.
    expect(status()?.textContent).toContain("ACQUIRING WORLD…");
    expect(globe()).toBeNull();

    load.resolve(fakePlanet(["doomstadt", "utopolis"]));
    await flush();

    expect(globe()?.textContent).toBe("2");
    expect(status()).toBeNull();
    expect(container.querySelectorAll("main")).toHaveLength(1);
  });

  it("keeps a mode switch made before the data arrives and resolves the deep-linked selection", async () => {
    window.history.replaceState(null, "", "/?view=map&domain=doomstadt");
    const load = deferred<WorldData>();
    mockedLoad.mockReturnValue(load.promise);
    act(() => root.render(<App />));
    expect(container.querySelector("[data-shape=map]")).not.toBeNull();
    act(() => appStore.setView("globe"));
    expect(container.querySelector("[data-shape=globe]")).not.toBeNull();
    load.resolve(fakePlanet(["doomstadt"]));
    await flush();
    expect(appStore.getSnapshot().view).toBe("globe");
    expect(window.location.search).toBe("?domain=doomstadt");
    expect(container.querySelector('[role="complementary"] h2')?.textContent).toBe("doomstadt");
  });

  it("keeps the boot overlay up while the view holds the ready gate", async () => {
    globeGate.hold = true;
    try {
      mockedLoad.mockResolvedValue(fakePlanet(["doomstadt"]));
      act(() => root.render(<App />));
      await flush();
      expect(globe()).not.toBeNull();
      expect(status()).not.toBeNull();
      expect(container.querySelector("[data-shape=globe]")).not.toBeNull();
      act(() => appStore.select("doomstadt"));
      expect(container.querySelector('[role="complementary"] h2')?.textContent).toBe("doomstadt");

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
    const load = deferred<WorldData>();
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
      expect(container.querySelector('[data-boot-line="0"]')?.textContent).toBe("ACQUIRING WORLD…");
    } finally {
      vi.useRealTimers();
    }
  });

  it("renders the boot lines instantly under reduced motion", async () => {
    mockReducedMotion(true);
    const load = deferred<WorldData>();
    mockedLoad.mockReturnValue(load.promise);
    act(() => root.render(<App />));

    expect(status()?.getAttribute("data-typing")).toBe("false");
    expect(container.querySelector('[data-boot-line="0"]')?.textContent).toBe("ACQUIRING WORLD…");
  });

  it("keeps both views mounted after switching — the outgoing layer stays inert and hidden (F-45)", async () => {
    mockedLoad.mockResolvedValue(fakePlanet(["doomstadt"]));
    act(() => root.render(<App />));
    await flush();
    expect(container.querySelector('[data-view-layer="globe"]')).not.toBeNull();
    expect(container.querySelector('[data-view-layer="map"]')).toBeNull();

    act(() => appStore.setView("map"));
    await flush();
    const globeLayer = container.querySelector('[data-view-layer="globe"]');
    const mapLayer = container.querySelector('[data-view-layer="map"]');
    expect(globeLayer).not.toBeNull();
    expect(mapLayer).not.toBeNull();
    expect(globeLayer?.hasAttribute("inert")).toBe(true);
    expect(globeLayer?.className).toContain("opacity-0");
    expect(mapLayer?.hasAttribute("inert")).toBe(false);

    // Switching back does not unmount or remount anything: still exactly two layers.
    act(() => appStore.setView("globe"));
    await flush();
    expect(container.querySelectorAll("[data-view-layer]")).toHaveLength(2);
    expect(container.querySelector('[data-view-layer="map"]')?.hasAttribute("inert")).toBe(true);
  });

  it("loads the default world with no ?world= and keeps the URL clean", async () => {
    mockedLoad.mockResolvedValue(fakePlanet(["doomstadt"]));
    act(() => root.render(<App />));
    await flush();
    expect(mockedLoad).toHaveBeenCalledWith("battleworld");
    expect(window.location.search).toBe("");
  });

  it("loads ?world=battleworld and omits the default world from the URL", async () => {
    window.history.replaceState(null, "", "/?world=battleworld&domain=doomstadt#info");
    mockedLoad.mockResolvedValue(fakePlanet(["doomstadt"]));
    act(() => root.render(<App />));
    expect(mockedLoad).toHaveBeenCalledWith("battleworld");
    await flush();
    expect(window.location.search).toBe("?domain=doomstadt");
    expect(window.location.hash).toBe("#info");
    expect(appStore.getSnapshot().selectedId).toBe("doomstadt");
  });

  it("falls back to the default world for an unknown ?world= and drops the param without a history entry", async () => {
    window.history.replaceState(null, "", "/?debug=1&world=nope&view=map");
    const pushState = vi.spyOn(window.history, "pushState");
    const historyLength = window.history.length;
    mockedLoad.mockResolvedValue(fakePlanet(["doomstadt"]));
    act(() => root.render(<App />));
    expect(mockedLoad).toHaveBeenCalledWith("battleworld");
    expect(new URLSearchParams(window.location.search).has("world")).toBe(false);
    await flush();
    expect(window.location.search).toBe("?debug=1&view=map");
    expect(pushState).not.toHaveBeenCalled();
    expect(window.history.length).toBe(historyLength);
    pushState.mockRestore();
  });

  it("takes the header title, the main label and the boot line from the manifest", async () => {
    globeGate.hold = true;
    try {
      mockReducedMotion(true);
      const load = deferred<WorldData>();
      mockedLoad.mockReturnValue(load.promise);
      act(() => root.render(<App />));
      // Before load: the app name only, no world name.
      expect(container.querySelector("header h1")?.textContent).toBe("INTERACTIVE WORLDS");
      expect(container.querySelector("main")?.getAttribute("aria-label")).toBe("World view");

      load.resolve(fakePlanet(["doomstadt", "utopolis"]));
      await flush();
      // The globe still holds the overlay, so the boot lines now show the manifest's text.
      expect(container.querySelector('[data-boot-line="0"]')?.textContent).toBe("ACQUIRING TESTWORLD…");
      expect(container.querySelector('[data-boot-line="1"]')?.textContent).toBe("DOMAINS: 2");
      const heading = container.querySelector("header h1");
      expect(heading?.textContent).toBe("INTERACTIVE WORLDS // TESTWORLD");
      expect(heading?.lastChild?.textContent).toBe("TESTWORLD");
      expect(container.querySelector("main")?.getAttribute("aria-label")).toBe("Testworld view");
    } finally {
      act(() => globeGate.release?.());
      await flush();
      globeGate.hold = false;
      globeGate.release = null;
    }
  });

  it("puts data-world on <html>: the default world while booting, then the loaded manifest's slug", async () => {
    document.documentElement.dataset.world = "stale";
    const load = deferred<WorldData>();
    mockedLoad.mockReturnValue(load.promise);
    act(() => root.render(<App />));
    expect(document.documentElement.dataset.world).toBe("battleworld");

    document.documentElement.dataset.world = "stale";
    load.resolve(fakePlanet(["doomstadt"]));
    await flush();
    expect(globe()).not.toBeNull();
    expect(document.documentElement.dataset.world).toBe(MANIFEST.slug);
  });
});
