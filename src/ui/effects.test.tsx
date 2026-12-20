// @vitest-environment jsdom
// AESTHETICS.md §6 / §9 tactical effects: the selection pulse in both views (fake timers), its
// absence under reduced motion, and a source audit for looping animations.
import type { FeatureCollection } from "geojson";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import domainsRaw from "../../public/data/battleworld/domains.json?raw";
import mapRaw from "../../public/data/battleworld/map.geojson?raw";
import { PlanetDataContext } from "../App.tsx";
import { DomainsFileSchema, PlanetFeatureCollectionSchema } from "../data/schema.ts";
import type { PlanetData } from "../data/schema.ts";
import { rewindForD3 } from "../geo/winding.ts";
import { createStore, type AppStore } from "../state/store.ts";
import { GlobePulseLayer, graticulePositions, parseHexWithAlpha } from "../views/globe/GlobeView.tsx";
import { MarkerRegistry } from "../views/globe/Markers3D.tsx";
import MapView from "../views/map/MapView.tsx";
import { SELECTION_PULSE_MS } from "./selectionPulse.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const domainsFile = DomainsFileSchema.parse(JSON.parse(domainsRaw));
const PLANET: PlanetData = {
  domains: domainsFile.domains,
  byId: new Map(domainsFile.domains.map((domain) => [domain.id, domain])),
  features: rewindForD3(PlanetFeatureCollectionSchema.parse(JSON.parse(mapRaw)) as FeatureCollection),
};
const REGION = "doomstadt";
const OTHER = "utopolis";
const TINY = "manhattan";

/** Stubs matchMedia: `prefers-reduced-motion: reduce` matches only when `reduced` is set. */
function stubMotion(reduced: boolean): void {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: reduced && query.includes("reduce"),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
}

type Layer = "map" | "globe";

describe.each<Layer>(["map", "globe"])("selection pulse (%s)", (layer) => {
  let container: HTMLDivElement;
  let root: Root;
  let store: AppStore;
  let registry: MarkerRegistry;

  const pulses = () => [...container.querySelectorAll<HTMLElement | SVGElement>("[data-selection-pulse]")];
  const select = (id: string | null) => act(() => store.select(id));
  const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));

  function mount(initialSelection: string | null = null): void {
    store = createStore({ selectedId: initialSelection });
    registry = new MarkerRegistry();
    act(() => {
      root.render(
        <PlanetDataContext value={PLANET}>
          {layer === "map" ? <MapView store={store} /> : <GlobePulseLayer registry={registry} store={store} />}
        </PlanetDataContext>,
      );
    });
  }

  beforeEach(() => {
    vi.useFakeTimers();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("mounts one accent ring per select and unmounts it after 600 ms", () => {
    stubMotion(false);
    mount();
    expect(pulses()).toHaveLength(0);

    select(REGION);
    expect(pulses()).toHaveLength(1);
    expect(pulses()[0].dataset.selectionPulse).toBe(REGION);
    const ring = pulses()[0].querySelector("circle");
    expect(ring?.getAttribute("class")).toContain("selection-pulse");
    expect(ring?.getAttribute("class")).toContain("stroke-accent");
    if (layer === "globe") expect(registry.get(REGION)).toBe(pulses()[0]);

    advance(SELECTION_PULSE_MS - 1);
    expect(pulses()).toHaveLength(1);
    advance(1);
    expect(pulses()).toHaveLength(0);
    if (layer === "globe") expect(registry.get(REGION)).toBeUndefined();

    // It never replays on its own: still gone long after.
    advance(5 * SELECTION_PULSE_MS);
    expect(pulses()).toHaveLength(0);
  });

  it("restarts for a new selection and stops when the selection clears", () => {
    stubMotion(false);
    mount();
    select(REGION);
    advance(300);
    const first = pulses()[0];

    select(TINY);
    expect(pulses()).toHaveLength(1);
    expect(pulses()[0].dataset.selectionPulse).toBe(TINY);
    expect(pulses()[0]).not.toBe(first); // a fresh element, so the CSS animation starts over
    advance(300);
    expect(pulses()).toHaveLength(1); // the new pulse runs its own full 600 ms
    advance(300);
    expect(pulses()).toHaveLength(0);

    select(OTHER);
    expect(pulses()).toHaveLength(1);
    select(null);
    expect(pulses()).toHaveLength(0);
  });

  it("does not pulse for the selection present at mount (deep link or view toggle)", () => {
    stubMotion(false);
    mount(REGION);
    expect(pulses()).toHaveLength(0);
    select(OTHER);
    expect(pulses()).toHaveLength(1);
  });

  it("never appears under prefers-reduced-motion", () => {
    stubMotion(true);
    mount();
    for (const id of [REGION, TINY, OTHER]) {
      select(id);
      expect(pulses()).toHaveLength(0);
      advance(SELECTION_PULSE_MS);
      expect(pulses()).toHaveLength(0);
    }
  });
});

describe("static effects", () => {
  it("the map draws the scanline overlay over its view area", () => {
    stubMotion(false);
    const container = document.createElement("div");
    const root = createRoot(container);
    act(() => {
      root.render(
        <PlanetDataContext value={PLANET}>
          <MapView store={createStore()} />
        </PlanetDataContext>,
      );
    });
    const overlay = container.querySelector(".scanlines");
    expect(overlay?.getAttribute("aria-hidden")).toBe("true");
    expect(overlay?.getAttribute("class")).toContain("pointer-events-none");
    act(() => root.unmount());
    vi.unstubAllGlobals();
  });

  it("the globe graticule is a 15° grid: 24 meridians and 11 parallels", () => {
    const positions = graticulePositions(15, 2, 1);
    // 24 meridians × 90 samples + 11 parallels × 180 samples, 6 floats per segment.
    expect(positions.length).toBe((24 * 90 + 11 * 180) * 6);
    for (let i = 0; i < positions.length; i += 3) {
      expect(Math.hypot(positions[i], positions[i + 1], positions[i + 2])).toBeCloseTo(1, 6);
    }
  });

  it("reads the graticule token's alpha byte as opacity", () => {
    const { color, opacity } = parseHexWithAlpha("#ffffff14");
    expect(color.getHexString()).toBe("ffffff");
    expect(opacity).toBeCloseTo(0x14 / 255, 6);
    expect(parseHexWithAlpha("#d9d9d9").opacity).toBe(1);
  });
});

describe("motion audit (AESTHETICS §9: no looping animation)", () => {
  // index.css is audited by the issue's grep: Vitest stubs every CSS import (even `?raw`) to "".
  const sources = import.meta.glob<string>(["../**/*.{ts,tsx}", "!../**/*.test.{ts,tsx}"], {
    query: "?raw",
    import: "default",
    eager: true,
  });

  it("no TypeScript source repeats an animation forever", () => {
    expect(Object.keys(sources).length).toBeGreaterThan(10);
    for (const [file, source] of Object.entries(sources)) {
      expect(source, file).not.toMatch(/repeat:\s*Infinity|repeat\(\s*Infinity|animate-(spin|ping|pulse|bounce)/);
    }
  });
});
