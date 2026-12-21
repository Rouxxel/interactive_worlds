// @vitest-environment jsdom
// The 2D map against the real Battleworld pack (read with Vite `?raw`, as integrity.test.ts does).
import type { Feature, FeatureCollection } from "geojson";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import domainsRaw from "../../../public/data/battleworld/domains.json?raw";
import mapRaw from "../../../public/data/battleworld/map.geojson?raw";
import { PlanetDataContext } from "../../App.tsx";
import { DomainsFileSchema, PlanetFeatureCollectionSchema } from "../../data/schema.ts";
import type { PlanetData } from "../../data/schema.ts";
import { pickDomain } from "../../geo/pick.ts";
import { rewindForD3 } from "../../geo/winding.ts";
import { createStore, type AppStore } from "../../state/store.ts";
import { SHIELD_TOLERANCE_PX } from "./DomainPaths.tsx";
import MapView, { FALLBACK_SIZE } from "./MapView.tsx";
import { zoomIdentity, zoomTransform } from "d3-zoom";
import {
  bindZoom,
  createMapProjection,
  cubicBezier,
  DOMAIN_LIST_PX,
  mapInsets,
  focusTransform,
  FOCUS_MIN_ZOOM,
  INSPECTOR_DRAWER_PX,
  visibleArea,
  visibleCenter,
} from "./mapTransform.ts";
import type { MapInsets, MapSize } from "./mapTransform.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const domainsFile = DomainsFileSchema.parse(JSON.parse(domainsRaw));
const PLANET: PlanetData = {
  domains: domainsFile.domains,
  byId: new Map(domainsFile.domains.map((domain) => [domain.id, domain])),
  features: rewindForD3(PlanetFeatureCollectionSchema.parse(JSON.parse(mapRaw)) as FeatureCollection),
};
/**
 * The real pack has no unclaimed land since F-22, but the renderer keeps it as a generic
 * capability; this copy adds a small synthetic unclaimed patch (RFC 7946 winding) to test it.
 */
const PLANET_WITH_UNCLAIMED: PlanetData = {
  ...PLANET,
  features: rewindForD3({
    ...PLANET.features,
    features: [
      ...PLANET.features.features,
      {
        type: "Feature",
        id: "unclaimed-1",
        properties: { kind: "unclaimed" },
        geometry: { type: "Polygon", coordinates: [[[-100, -60], [-96, -60], [-96, -56], [-100, -56], [-100, -60]]] },
      },
    ],
  }),
};
const TINY_IDS = ["spider-island", "marville", "the-eye-of-agamotto", "manhattan", "hala-field"];
const PARITY_SAMPLES = 20;

/**
 * Stubs matchMedia so every `prefers-reduced-motion: reduce` query matches (pan-to becomes instant),
 * and `min-width` queries match only when `wide` (the inspector is then a right drawer).
 */
function stubReducedMotion(wide = false): void {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: query.includes("reduce") || (wide && query.includes("min-width")),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
}

/** Seeded PRNG (mulberry32), so the "random" parity points are the same on every run. */
function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Ring = Array<[number, number]>;

/** Parses the absolute `M`/`L`/`Z` path data d3-geo emits for polygons into rings. */
function ringsOf(d: string): Ring[] {
  const rings: Ring[] = [];
  for (const [, command, args] of d.matchAll(/([MLZ])([^MLZ]*)/g)) {
    const numbers = args.split(/[ ,]+/).filter((s) => s !== "").map(Number);
    if (command === "M") rings.push([]);
    for (let i = 0; i + 1 < numbers.length; i += 2) rings[rings.length - 1].push([numbers[i], numbers[i + 1]]);
  }
  return rings;
}

/** Even-odd point-in-path over all rings: what the browser's fill hit-test does for these paths. */
function pathContains(rings: Ring[], [x, y]: [number, number]): boolean {
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

describe("cubicBezier", () => {
  it("matches the endpoints and eases out", () => {
    const ease = cubicBezier(0.22, 1, 0.36, 1);
    expect(ease(0)).toBe(0);
    expect(ease(1)).toBe(1);
    expect(ease(0.5)).toBeGreaterThan(0.85);
    let previous = 0;
    for (let t = 0.05; t <= 1; t += 0.05) {
      expect(ease(t)).toBeGreaterThanOrEqual(previous);
      previous = ease(t);
    }
  });

  it("is the identity for the linear curve", () => {
    const linear = cubicBezier(0.25, 0.25, 0.75, 0.75);
    expect(linear(0.3)).toBeCloseTo(0.3, 5);
  });
});

describe("visibleCenter / pan-to offset", () => {
  const DESKTOP: MapSize = { width: 1440, height: 900 };
  const PHONE: MapSize = { width: 375, height: 812 };

  /** The screen position of `id`'s centre after an instant pan-to through d3-zoom (with its clamping). */
  function panTo(id: string, size: MapSize, layout: "drawer" | "sheet"): [number, number] {
    const target = document.createElement("div");
    document.body.appendChild(target);
    try {
      const controller = bindZoom(target, size, () => {});
      const { center } = PLANET.byId.get(id)!;
      const point = createMapProjection(size)([center.lon, center.lat])!;
      controller.setVisibleArea(visibleArea(size, layout), false);
      controller.focus(point, false);
      const t = zoomTransform(target);
      controller.destroy();
      return [t.x + t.k * point[0], t.y + t.k * point[1]];
    } finally {
      target.remove();
    }
  }

  it("is the middle left of the 400 px drawer, and above the 60 % sheet", () => {
    expect(visibleCenter(DESKTOP, "drawer")).toEqual([(1440 - INSPECTOR_DRAWER_PX) / 2, 450]);
    expect(visibleCenter(PHONE, "sheet")[0]).toBe(375 / 2);
    expect(visibleCenter(PHONE, "sheet")[1]).toBeCloseTo((0.4 * 812) / 2, 6);
    expect(visibleCenter(DESKTOP, "none")).toEqual([720, 450]);
    // A panel that would cover the whole axis leaves the viewport centre.
    expect(visibleCenter({ width: 300, height: 600 }, "drawer")).toEqual([150, 300]);
  });

  it("puts the focused point at the centre of the visible area, at 2× when that fits", () => {
    const t = focusTransform([500, 300], zoomIdentity, DESKTOP, visibleArea(DESKTOP, "drawer"));
    expect(t.k).toBe(FOCUS_MIN_ZOOM);
    expect(t.x + t.k * 500).toBeCloseTo(520, 6);
    expect(t.y + t.k * 300).toBeCloseTo(450, 6);
  });

  it("zooms past 2× when a point near the edge could not be centred otherwise", () => {
    // At 2× the map's right edge would sit at 520 + 2 × 240 = 1000 px, short of the drawer at 1040 px.
    const t = focusTransform([1200, 450], zoomIdentity, DESKTOP, visibleArea(DESKTOP, "drawer"));
    expect(t.k).toBeCloseTo(520 / 240, 6);
    expect(t.x + t.k * 1200).toBeCloseTo(520, 6);
    expect(t.x + t.k * DESKTOP.width).toBeCloseTo(1040, 6);
  });

  it("centres a domain at x ≈ (1440 − 400) / 2 with the drawer open at 1440 × 900", () => {
    const [x, y] = panTo("the-wastelands", DESKTOP, "drawer");
    expect(Math.abs(x - (1440 - 400) / 2)).toBeLessThanOrEqual(0.02 * ((1440 - 400) / 2));
    expect(Math.abs(y - 450)).toBeLessThanOrEqual(0.02 * 450);
  });

  it("centres a domain at y ≈ 0.4 × 812 / 2 with the sheet open at 375 × 812", () => {
    const [, y] = panTo("manhattan", PHONE, "sheet");
    expect(Math.abs(y - (0.4 * 812) / 2)).toBeLessThanOrEqual(0.02 * ((0.4 * 812) / 2));
  });
});

/*
 * F-06: the 48 px header floats over the top of <main>, and the map sits under it. The oval must be
 * fitted below the header at 1×, and at any zoom the pan extent must let its top come clear of it.
 * The short viewports (a 1280 × 720 or 1440 × 760 browser window, a 1024 × 600 netbook) are where a
 * fit to the whole of <main> put the oval's top under the header.
 */
describe("map vs the floating header (F-06)", () => {
  const HEADER_PX = 48;
  /** The fit must leave at least this much air between the header and the oval's top. */
  const MIN_MARGIN_PX = 8;
  const SIZES: MapSize[] = [
    { width: 1440, height: 900 },
    { width: 1024, height: 768 },
    { width: 1280, height: 720 },
    { width: 1440, height: 760 },
    { width: 1024, height: 600 },
    // The user's window in the F-06 report, and another short one: height-limited fits.
    { width: 1024, height: 441 },
    { width: 1280, height: 500 },
  ];

  /**
   * Binds the zoom at `size`, zooms to `k` around the map's centre, then drags the map by
   * (dx, dy) with the mouse, as far as d3-zoom's clamping allows; returns the final transform.
   */
  function dragged(size: MapSize, k: number, dx: number, dy: number, insets?: MapInsets) {
    const target = document.createElement("div");
    document.body.appendChild(target);
    try {
      const controller = bindZoom(target, size, () => {}, insets);
      if (k !== 1) controller.focus([size.width / 2, size.height / 2], false);
      // d3-zoom listens for the move on `event.view`; jsdom rejects vitest's window there, so set it after.
      const mouse = (type: string, x: number, y: number) => {
        const event = new MouseEvent(type, { clientX: x, clientY: y, bubbles: true });
        Object.defineProperty(event, "view", { value: window });
        return event;
      };
      const [x0, y0] = [size.width / 2, size.height / 2];
      target.dispatchEvent(mouse("mousedown", x0, y0));
      window.dispatchEvent(mouse("mousemove", x0 + dx, y0 + dy));
      window.dispatchEvent(mouse("mouseup", x0 + dx, y0 + dy));
      const t = zoomTransform(target);
      controller.destroy();
      return t;
    } finally {
      target.remove();
    }
  }

  afterEach(async () => {
    vi.unstubAllGlobals();
    // A drag makes d3 swallow the next click until a 0 ms timeout clears it; let it run.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  for (const size of SIZES) {
    const label = `${size.width} × ${size.height}`;

    it(`fits the whole oval below the header at 1× (${label})`, () => {
      const projection = createMapProjection(size);
      const [, top] = projection([0, 90])!;
      const [, bottom] = projection([0, -90])!;
      const [west] = projection([-180, 0])!;
      const [east] = projection([180, 0])!;
      expect(top).toBeGreaterThanOrEqual(HEADER_PX + MIN_MARGIN_PX);
      expect(bottom).toBeLessThanOrEqual(size.height);
      expect(west).toBeGreaterThanOrEqual(0);
      expect(east).toBeLessThanOrEqual(size.width);
    });

    it(`lets the oval's top be panned clear of the header at 2× (${label})`, () => {
      const pole = createMapProjection(size)([0, 90])!;
      const t = dragged(size, FOCUS_MIN_ZOOM, 0, size.height);
      expect(t.k).toBe(FOCUS_MIN_ZOOM);
      expect(t.y + t.k * pole[1]).toBeGreaterThanOrEqual(HEADER_PX);
    });
  }

  it("lets the western edge be panned clear of the open 280 px domain list (≥ 1024 px)", () => {
    const size: MapSize = { width: 1024, height: 768 };
    const west = createMapProjection(size)([-180, 0])!;
    const t = dragged(size, FOCUS_MIN_ZOOM, size.width, 0, mapInsets(true));
    expect(t.k).toBe(FOCUS_MIN_ZOOM);
    expect(t.x + t.k * west[0]).toBeGreaterThanOrEqual(DOMAIN_LIST_PX);
  });
});

describe("MapView (real pack)", () => {
  let container: HTMLDivElement;
  let root: Root;
  let store: AppStore;

  const regionPaths = () => [...container.querySelectorAll<SVGPathElement>("path[data-domain-id]")];
  const pathFor = (id: string) => container.querySelector<SVGPathElement>(`path[data-domain-id="${id}"]`);
  const click = (element: Element) =>
    act(() => {
      element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

  const renderPlanet = (planet: PlanetData) =>
    act(() => {
      root.render(
        <PlanetDataContext value={planet}>
          <MapView store={store} />
        </PlanetDataContext>,
      );
    });

  beforeEach(() => {
    stubReducedMotion();
    store = createStore();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    renderPlanet(PLANET);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it("renders 40 region paths plus 1 wall path, and no unclaimed land (F-22)", () => {
    const paths = regionPaths();
    const kinds = paths.map((path) => PLANET.byId.get(path.dataset.domainId ?? "")?.kind);
    expect(kinds.filter((kind) => kind === "region")).toHaveLength(40);
    expect(kinds.filter((kind) => kind === "wall")).toHaveLength(1);
    expect(paths).toHaveLength(41);
    for (const path of paths) expect(path.getAttribute("d")).toMatch(/^M/);

    expect(container.querySelectorAll("path[data-unclaimed-id]")).toHaveLength(0);
  });

  it("hatches unclaimed land when a pack has some (generic capability)", () => {
    renderPlanet(PLANET_WITH_UNCLAIMED);
    const unclaimed = container.querySelectorAll<SVGPathElement>("path[data-unclaimed-id]");
    expect(unclaimed).toHaveLength(1);
    expect(unclaimed[0].getAttribute("fill")).toMatch(/^url\(#map-hatch-/);
  });

  it("draws The Shield as a 2 px accent line under a 12 px-tolerance hit stroke", () => {
    const hit = pathFor("the-shield");
    expect(hit?.getAttribute("stroke-width")).toBe(String(SHIELD_TOLERANCE_PX * 2));
    expect(hit?.getAttribute("pointer-events")).toBe("stroke");
    const line = container.querySelector('path[data-wall-line="the-shield"]');
    expect(line?.getAttribute("stroke-width")).toBe("2");
    expect(line?.getAttribute("class")).toContain("stroke-accent");
    expect(line?.getAttribute("vector-effect")).toBe("non-scaling-stroke");
  });

  it("selects a domain when its path is clicked, and shows its label on an accent plate", () => {
    click(pathFor("doomstadt")!);
    expect(store.getSnapshot().selectedId).toBe("doomstadt");
    expect(container.querySelector('[data-highlight="selected"]')).not.toBeNull();
    expect(container.querySelector('g[data-label="doomstadt"] rect')?.getAttribute("class")).toContain("fill-accent");

    click(pathFor("the-shield")!);
    expect(store.getSnapshot().selectedId).toBe("the-shield");
    expect(container.querySelector('path[data-wall-line="the-shield"]')?.getAttribute("stroke-width")).toBe("4");
  });

  it("shows no region names without a selection at 1× or 4×, and exactly one (the selected) with one (F-12)", () => {
    const mapView = container.querySelector<HTMLElement>('[data-testid="map-view"]')!;
    const labels = () => [...container.querySelectorAll<SVGElement>("[data-label]")];
    const markerIds = () => [...container.querySelectorAll<HTMLButtonElement>("button[data-marker]")].map((m) => m.dataset.marker).sort();
    expect(zoomTransform(mapView).k).toBe(1);
    expect(labels()).toHaveLength(0);
    expect(markerIds()).toEqual([...TINY_IDS].sort());

    const zoomIn = container.querySelector<HTMLButtonElement>('button[aria-label="Zoom in"]')!;
    while (zoomTransform(mapView).k < 4) {
      act(() => {
        zoomIn.click();
      });
    }
    expect(zoomTransform(mapView).k).toBeGreaterThanOrEqual(4);
    expect(labels()).toHaveLength(0);
    expect(markerIds()).toEqual([...TINY_IDS].sort());

    act(() => store.select("the-wastelands"));
    expect(labels().map((label) => label.dataset.label)).toEqual(["the-wastelands"]);
    expect(labels()[0].querySelector("rect")?.getAttribute("class")).toContain("fill-accent");
    expect(labels()[0].querySelector("text")?.getAttribute("class")).toContain("fill-text-on-accent");
    expect(labels()[0].closest('[aria-hidden="true"]')?.getAttribute("class")).toContain("pointer-events-none");
    expect(markerIds()).toEqual([...TINY_IDS].sort());

    act(() => store.select(null));
    expect(labels()).toHaveLength(0);
  });

  it("ignores clicks on unclaimed land, and clears the selection on water", () => {
    renderPlanet(PLANET_WITH_UNCLAIMED);
    act(() => store.select("doomstadt"));
    click(container.querySelector("path[data-unclaimed-id]")!);
    expect(store.getSnapshot().selectedId).toBe("doomstadt");

    click(container.querySelector("path[data-water]")!);
    expect(store.getSnapshot().selectedId).toBeNull();
  });

  it("renders the 5 tiny-domain markers as labelled buttons that select", () => {
    const markers = [...container.querySelectorAll<HTMLButtonElement>("button[data-marker]")];
    expect(markers.map((marker) => marker.dataset.marker).sort()).toEqual([...TINY_IDS].sort());
    for (const marker of markers) {
      expect(marker.getAttribute("aria-label")).toBe(PLANET.byId.get(marker.dataset.marker ?? "")?.name);
      // 44×44 CSS px hit target (h-11/w-11 at the 4 px spacing unit), outside the zoomed layer.
      expect(marker.className).toMatch(/\bh-11\b/);
      expect(marker.className).toMatch(/\bw-11\b/);
    }
    click(markers.find((marker) => marker.dataset.marker === "manhattan")!);
    expect(store.getSnapshot().selectedId).toBe("manhattan");
    expect(markers.find((marker) => marker.dataset.marker === "manhattan")?.getAttribute("aria-pressed")).toBe("true");
  });

  it("hovers the domain under the pointer and shows its name in the tooltip", () => {
    act(() => {
      pathFor("doomstadt")!.dispatchEvent(
        new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse", clientX: 10, clientY: 10 }),
      );
    });
    expect(store.getSnapshot().hoveredId).toBe("doomstadt");
    expect(container.querySelector('[data-testid="tooltip"]')?.textContent).toBe("Doomstadt");
    expect(container.querySelector('[data-highlight="hover"]')).not.toBeNull();
  });

  it("sets touch-action: none on the map SVG", () => {
    expect(container.querySelector('[data-testid="map-view"] svg')?.getAttribute("class")).toContain("touch-none");
  });

  it("pans to the selected domain (instantly under reduced motion), centring it above the sheet at ≥ 2×", () => {
    act(() => store.select("doomstadt"));
    const transform = container.querySelector('[data-testid="map-view"] svg > g')?.getAttribute("transform") ?? "";
    const match = /translate\(([-\d.e]+),([-\d.e]+)\) scale\(([-\d.e]+)\)/.exec(transform);
    expect(match).not.toBeNull();
    const [x, y, k] = match!.slice(1).map(Number);
    expect(k).toBe(FOCUS_MIN_ZOOM);
    const { center } = PLANET.byId.get("doomstadt")!;
    const [px, py] = createMapProjection(FALLBACK_SIZE)([center.lon, center.lat])!;
    // jsdom matches no min-width query, so the inspector is the 60 % bottom sheet.
    expect(x + k * px).toBeCloseTo(FALLBACK_SIZE.width / 2, 0);
    expect(y + k * py).toBeCloseTo((0.4 * FALLBACK_SIZE.height) / 2, 0);
  });

  it("centres the selected domain left of the drawer when the viewport is ≥ 768 px", () => {
    vi.unstubAllGlobals();
    stubReducedMotion(true);
    act(() => store.select("doomstadt"));
    const transform = container.querySelector('[data-testid="map-view"] svg > g')?.getAttribute("transform") ?? "";
    const match = /translate\(([-\d.e]+),([-\d.e]+)\) scale\(([-\d.e]+)\)/.exec(transform);
    expect(match).not.toBeNull();
    const [x, y, k] = match!.slice(1).map(Number);
    const { center } = PLANET.byId.get("doomstadt")!;
    const [px, py] = createMapProjection(FALLBACK_SIZE)([center.lon, center.lat])!;
    expect(x + k * px).toBeCloseTo((FALLBACK_SIZE.width - INSPECTOR_DRAWER_PX) / 2, 0);
    expect(y + k * py).toBeCloseTo(FALLBACK_SIZE.height / 2, 0);
  });

  /*
   * Parity (ARCHITECTURE.md §2): the map hit-tests SVG paths, everything else uses pickDomain.
   * jsdom cannot hit-test SVG, so this reproduces the browser's test from the rendered DOM:
   * parse each rendered region path's `d` and find the topmost path whose fill contains the
   * screen point (the path a click there would land on). That id must equal
   * pickDomain(projection.invert(point)) for 20 seeded random land points. Points within the
   * Shield's tolerance are skipped, since there the wall's hit stroke (not a fill) takes the click.
   */
  it("agrees with pickDomain for 20 random land points", () => {
    const projection = createMapProjection(FALLBACK_SIZE);
    const pxPerDeg = (projection.scale() * Math.PI) / 180;
    const wallToleranceDeg = SHIELD_TOLERANCE_PX / pxPerDeg;
    const regions = regionPaths()
      .filter((path) => PLANET.byId.get(path.dataset.domainId ?? "")?.kind === "region")
      .map((path) => ({ id: path.dataset.domainId!, rings: ringsOf(path.getAttribute("d") ?? "") }));
    const random = mulberry32(41);

    let checked = 0;
    for (let attempt = 0; attempt < 5000 && checked < PARITY_SAMPLES; attempt++) {
      const point: [number, number] = [random() * FALLBACK_SIZE.width, random() * FALLBACK_SIZE.height];
      const lonLat = projection.invert?.(point);
      if (lonLat === null || lonLat === undefined) continue;
      // invert() extrapolates past the oval: keep only points that round-trip (inside the sphere).
      const back = projection(lonLat);
      if (Math.abs(lonLat[1]) > 90 || back === null || Math.hypot(back[0] - point[0], back[1] - point[1]) > 0.01) continue;
      const lonLatPoint = { lon: lonLat[0], lat: lonLat[1] };
      const expected = pickDomain(lonLatPoint, PLANET, 0);
      if (expected === null) continue; // water or unclaimed land
      if (pickDomain(lonLatPoint, PLANET, 2 * wallToleranceDeg) !== expected) continue; // near the Shield

      const hits = regions.filter((region) => pathContains(region.rings, point));
      expect(hits.at(-1)?.id, `screen point ${point.join(",")}`).toBe(expected);
      checked++;
    }
    expect(checked).toBe(PARITY_SAMPLES);
  });

  it("gives The Shield to points on its line, within the 12 px tolerance", () => {
    const projection = createMapProjection(FALLBACK_SIZE);
    const wallToleranceDeg = SHIELD_TOLERANCE_PX / ((projection.scale() * Math.PI) / 180);
    const wall = PLANET.features.features.find((feature: Feature) => feature.properties?.kind === "wall")!;
    if (wall.geometry.type !== "LineString") throw new Error("expected a LineString wall");
    const vertex = wall.geometry.coordinates[Math.floor(wall.geometry.coordinates.length / 2)];
    const [x, y] = projection([vertex[0], vertex[1]])!;
    const lonLat = projection.invert!([x, y + SHIELD_TOLERANCE_PX / 2])!;
    expect(pickDomain({ lon: lonLat[0], lat: lonLat[1] }, PLANET, wallToleranceDeg)).toBe("the-shield");
  });
});
