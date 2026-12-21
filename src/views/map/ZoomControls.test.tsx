// @vitest-environment jsdom
// The 2D map's zoom buttons (F-07), mounted in MapView against the real Battleworld pack.
import type { FeatureCollection } from "geojson";
import { zoomTransform } from "d3-zoom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import domainsRaw from "../../../public/data/battleworld/domains.json?raw";
import mapRaw from "../../../public/data/battleworld/map.geojson?raw";
import { PlanetDataContext } from "../../App.tsx";
import { DomainsFileSchema, PlanetFeatureCollectionSchema } from "../../data/schema.ts";
import type { PlanetData } from "../../data/schema.ts";
import { rewindForD3 } from "../../geo/winding.ts";
import { createStore, type AppStore } from "../../state/store.ts";
import MapView, { FALLBACK_SIZE } from "./MapView.tsx";
import { MAX_ZOOM, MIN_ZOOM, ZOOM_STEP, ZOOM_STEP_DURATION_MS } from "./mapTransform.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const domainsFile = DomainsFileSchema.parse(JSON.parse(domainsRaw));
const PLANET: PlanetData = {
  domains: domainsFile.domains,
  byId: new Map(domainsFile.domains.map((domain) => [domain.id, domain])),
  features: rewindForD3(PlanetFeatureCollectionSchema.parse(JSON.parse(mapRaw)) as FeatureCollection),
};

/** Stubs matchMedia: `reduce` matches when `reduced`, `min-width` queries only when `wide`. */
function stubMedia({ reduced, wide }: { reduced: boolean; wide: boolean }): void {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: (reduced && query.includes("reduce")) || (wide && query.includes("min-width")),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
}

/** Replaces requestAnimationFrame with a queue the test flushes at chosen timestamps. */
function stubFrames(): { flush: (now: number) => void; pending: () => number } {
  let queue: FrameRequestCallback[] = [];
  let id = 0;
  vi.stubGlobal(
    "requestAnimationFrame",
    vi.fn((callback: FrameRequestCallback) => {
      queue.push(callback);
      return ++id;
    }),
  );
  vi.stubGlobal(
    "cancelAnimationFrame",
    vi.fn(() => {
      queue = [];
    }),
  );
  return {
    flush(now: number) {
      const run = queue;
      queue = [];
      for (const callback of run) callback(now);
    },
    pending: () => queue.length,
  };
}

describe("ZoomControls in MapView", () => {
  let container: HTMLDivElement;
  let root: Root;
  let store: AppStore;

  function mount(): void {
    store = createStore();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root.render(
        <PlanetDataContext value={PLANET}>
          <MapView store={store} />
        </PlanetDataContext>,
      );
    });
  }

  const mapView = () => container.querySelector<HTMLElement>('[data-testid="map-view"]')!;
  const scale = () => zoomTransform(mapView()).k;
  const group = () => container.querySelector<HTMLElement>('[role="group"][aria-label="Zoom"]')!;
  const button = (name: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
  const press = (name: string) =>
    act(() => {
      button(name).click();
    });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it("renders a labelled group of two named buttons, outside the zoom target", () => {
    stubMedia({ reduced: true, wide: false });
    mount();
    expect(group()).not.toBeNull();
    expect(button("Zoom in")).not.toBeNull();
    expect(button("Zoom out")).not.toBeNull();
    expect(group().contains(button("Zoom in"))).toBe(true);
    expect(group().contains(button("Zoom out"))).toBe(true);
    // A sibling of the d3-zoom target, so presses never pan, zoom or deselect the map.
    expect(mapView().contains(group())).toBe(false);
    expect(group().className).not.toMatch(/#[0-9a-f]{3,8}/i);
  });

  it("zooms ×1.5 and ÷1.5 per press within the 1–8 clamp, and disables the buttons at the limits", () => {
    stubMedia({ reduced: true, wide: false });
    mount();
    expect(scale()).toBe(MIN_ZOOM);
    expect(button("Zoom out").disabled).toBe(true);
    expect(button("Zoom in").disabled).toBe(false);

    press("Zoom in");
    expect(scale()).toBeCloseTo(ZOOM_STEP, 6);
    expect(button("Zoom out").disabled).toBe(false);
    press("Zoom in");
    expect(scale()).toBeCloseTo(ZOOM_STEP ** 2, 6);
    press("Zoom out");
    expect(scale()).toBeCloseTo(ZOOM_STEP, 6);

    // 1.5^6 ≈ 11.4, so six presses run into the 8× ceiling.
    for (let i = 0; i < 6; i++) if (!button("Zoom in").disabled) press("Zoom in");
    expect(scale()).toBe(MAX_ZOOM);
    expect(button("Zoom in").disabled).toBe(true);
    expect(button("Zoom out").disabled).toBe(false);

    press("Zoom out");
    expect(scale()).toBeCloseTo(MAX_ZOOM / ZOOM_STEP, 6);
    expect(button("Zoom in").disabled).toBe(false);
    for (let i = 0; i < 8; i++) if (!button("Zoom out").disabled) press("Zoom out");
    expect(scale()).toBe(MIN_ZOOM);
    expect(button("Zoom out").disabled).toBe(true);
  });

  it("keeps the map point at the centre of the visible area in place", () => {
    stubMedia({ reduced: true, wide: false });
    mount();
    press("Zoom in");
    press("Zoom in");
    const before = zoomTransform(mapView());
    const centre: [number, number] = [FALLBACK_SIZE.width / 2, FALLBACK_SIZE.height / 2];
    const point = before.invert(centre);
    press("Zoom in");
    const after = zoomTransform(mapView());
    expect(after.k).toBeCloseTo(before.k * ZOOM_STEP, 6);
    const [x, y] = after.apply(point);
    expect(x).toBeCloseTo(centre[0], 3);
    expect(y).toBeCloseTo(centre[1], 3);
  });

  it("is instant under reduced motion", () => {
    stubMedia({ reduced: true, wide: false });
    const frames = stubFrames();
    mount();
    press("Zoom in");
    expect(scale()).toBeCloseTo(ZOOM_STEP, 6);
    expect(frames.pending()).toBe(0);
  });

  it("eases over 200 ms otherwise, and a press mid-step compounds on its target", () => {
    stubMedia({ reduced: false, wide: false });
    const frames = stubFrames();
    mount();
    const start = performance.now();
    press("Zoom in");
    expect(scale()).toBe(MIN_ZOOM);
    act(() => frames.flush(start + ZOOM_STEP_DURATION_MS / 2));
    expect(scale()).toBeGreaterThan(MIN_ZOOM);
    expect(scale()).toBeLessThan(ZOOM_STEP);
    press("Zoom in");
    act(() => frames.flush(performance.now() + ZOOM_STEP_DURATION_MS + 1));
    expect(scale()).toBeCloseTo(ZOOM_STEP ** 2, 6);
    expect(frames.pending()).toBe(0);
  });

  it("sits in the bottom-right corner while the inspector is closed", () => {
    stubMedia({ reduced: true, wide: true });
    mount();
    expect(group().dataset.placement).toBe("corner");
    expect(group().className).toContain("right-space-4");
    expect(group().className).toContain("bottom-space-4");
  });

  it("sits left of the 400 px drawer when the inspector is open at ≥ 768 px", () => {
    stubMedia({ reduced: true, wide: true });
    mount();
    act(() => store.select("doomstadt"));
    expect(group().dataset.placement).toBe("beside-drawer");
    expect(group().className).toContain("right-[calc(400px+var(--spacing-space-4))]");
    expect(group().className).toContain("bottom-space-4");
    act(() => store.select(null));
    expect(group().dataset.placement).toBe("corner");
  });

  it("sits above the 60 % sheet when the inspector is open below 768 px", () => {
    stubMedia({ reduced: true, wide: false });
    mount();
    act(() => store.select("manhattan"));
    expect(group().dataset.placement).toBe("above-sheet");
    expect(group().className).toContain("bottom-[calc(60dvh+var(--spacing-space-4))]");
    expect(group().className).toContain("right-space-4");
  });
});
