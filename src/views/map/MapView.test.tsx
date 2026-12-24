// @vitest-environment jsdom
// The 2D map against the real Battleworld pack (read with Vite `?raw`, as integrity.test.ts does).
import type { Feature, FeatureCollection } from "geojson";
import { geoNaturalEarth1, geoPath } from "d3-geo";

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import domainsRaw from "../../../public/data/battleworld/domains.json?raw";
import mapRaw from "../../../public/data/battleworld/map.geojson?raw";
import { PlanetDataContext } from "../../App.tsx";
import { DomainsFileSchema, PlanetFeatureCollectionSchema } from "../../data/schema.ts";
import type { PlanetData } from "../../data/schema.ts";
import { prepareDomain } from "../../geo/labels.ts";
import { pickDomain } from "../../geo/pick.ts";
import { rewindForD3 } from "../../geo/winding.ts";
import { createStore, type AppStore } from "../../state/store.ts";
import { SHIELD_TOLERANCE_PX } from "./DomainPaths.tsx";
import MapView, { FALLBACK_SIZE } from "./MapView.tsx";
import { DEFAULT_MIN_REGION_PX } from "../../geo/labels.ts";
import {
  CALLOUT_WHITELIST,
  clipLeaderEnd,
  computeRegionLabels,
  LABEL_FONT_BASE_PX,
  LABEL_FONT_LADDER,
  LABEL_FONT_MIN_PX,
  labelSizePx,
  leaderStrokePads,
  placeRegionLabels,
  RegionLabels,
  ringsOfPath,
  rotatedLabelFootprint,
  segmentNearRect,
} from "./RegionLabels.tsx";
import { computeGraticuleLabels } from "./GraticuleLabels.tsx";
import type { PreparedLabelDomain, RegionLabelItem } from "./RegionLabels.tsx";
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

function leaderPoints(line: Element): number[][] {
  return (line.getAttribute("points") ?? "").trim().split(/\s+/).map(point => point.split(",").map(Number));
}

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

  it("draws The Shield as a filled accent polygon (F-29: polygon wall, not a line)", () => {
    const shieldPath = pathFor("the-shield");
    expect(shieldPath).not.toBeNull();
    // The shield is now a filled polygon via DomainPaths, same as a region.
    expect(shieldPath?.getAttribute("fill")).toBe("#e10600");
    expect(shieldPath?.getAttribute("class")).toContain("stroke-domain-border");
    // No separate line or hit-stroke element.
    expect(container.querySelector('path[data-wall-line="the-shield"]')).toBeNull();
  });

  it("selects a domain when its path is clicked, and shows its label on an accent plate", () => {
    click(pathFor("doomstadt")!);
    expect(store.getSnapshot().selectedId).toBe("doomstadt");
    expect(container.querySelector('[data-highlight="selected"]')).not.toBeNull();
    expect(container.querySelector('g[data-label="doomstadt"] rect')?.getAttribute("class")).toContain("fill-accent");

    click(pathFor("the-shield")!);
    expect(store.getSnapshot().selectedId).toBe("the-shield");
    // Polygon wall shows selected highlight just like a region.
    expect(container.querySelector('[data-highlight="selected"]')).not.toBeNull();
  });

  /*
   * F-32/F-43: every domain now carries a permanent name label (inside its borders, or —
   * for the F-43 callout whitelist only — outside on a water leader line). Placements
   * compute asynchronously once per data load at the 1× reference, so tests wait for
   * the `[data-rl]` layer to populate.
   */
  const labelGroups = () => [...container.querySelectorAll<SVGGElement>("g[data-rl]")];
  const labelTexts = () => [...container.querySelectorAll<SVGTextElement>("[data-rl-text]")];
  /**
   * Waits out the async label pass (the chunked once-per-load placement, ~4 s at the
   * 960×540 reference — F-52's fine inside-search retry added ~15%). Polls in short
   * `act` chunks rather than one fixed sleep: React only flushes updates when an
   * `act` scope exits, so the DOM is re-checked between chunks and the wait ends as
   * soon as the first label group lands (a fixed sleep raced the pass on slow
   * machines and saw zero groups).
   */
  const flushLabels = async () => {
    for (let i = 0; i < 24; i++) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 500));
      });
      if (container.querySelector("g[data-rl]") !== null) return;
    }
  };

  it("renders name labels for the regions at 1×, and the selected domain's plate replaces its own (F-32/F-43)", async () => {
    await flushLabels();
    const mapView = container.querySelector<HTMLElement>('[data-testid="map-view"]')!;
    expect(zoomTransform(mapView).k).toBe(1);
    // F-43: every domain that fits inside at the 1× reference gets a fixed layout —
    // 42 placements on the real pack at FALLBACK_SIZE (the-shield is a wall; a couple
    // of small regions only fit at larger viewports). Gated labels still render in
    // the DOM, hidden by the per-frame legibility gate.
    expect(labelGroups().length).toBeGreaterThanOrEqual(35);
    for (const group of labelGroups()) {
      expect(group.dataset.rl).toBeTruthy();
      expect(group.closest('[aria-hidden="true"]')).not.toBeNull();
      expect(group.closest(".pointer-events-none")).not.toBeNull();
    }
    // F-43: each font is a fixed size from the shrink-to-fit ladder, never zoom-driven.
    for (const text of labelTexts()) {
      const fontPx = Number(text.getAttribute("font-size"));
      expect(LABEL_FONT_LADDER).toContain(fontPx);
    }

    // The selected domain's accent plate replaces its label items — no double-draw.
    act(() => store.select("the-wastelands"));
    expect(labelGroups().filter((g) => g.dataset.rl === "the-wastelands")).toHaveLength(0);
    expect(container.querySelector('g[data-label="the-wastelands"]')).not.toBeNull();
    // A selected tiny domain gets no accent plate (its marker is a bare dot); its name
    // comes from the label layer once it clears the zoom gate.
    act(() => store.select("marville"));
    expect(container.querySelector('g[data-label="marville"]')).toBeNull();
    act(() => store.select(null));
    expect(labelGroups().filter((g) => g.dataset.rl === "the-wastelands").length).toBeGreaterThan(0);
  }, 20000);

  it("keeps label layouts fixed across zoom and gates visibility per frame (F-43)", async () => {
    await flushLabels();
    const mapView = container.querySelector<HTMLElement>('[data-testid="map-view"]')!;
    // Snapshot the fixed layout: font sizes, anchors and the placement set.
    const before = labelGroups().map((g) => ({
      id: g.dataset.rl,
      font: g.querySelector("[data-rl-text]")?.getAttribute("font-size"),
      x: g.dataset.rlX,
      y: g.dataset.rlY,
      vis: g.getAttribute("visibility"),
    }));
    const zoomIn = container.querySelector<HTMLButtonElement>('button[aria-label="Zoom in"]')!;
    while (zoomTransform(mapView).k < 4) {
      act(() => {
        zoomIn.click();
      });
    }
    expect(zoomTransform(mapView).k).toBeGreaterThanOrEqual(4);
    // F-43: no recompute on zoom — same groups, same fonts, same anchors.
    const after = labelGroups().map((g) => ({
      id: g.dataset.rl,
      font: g.querySelector("[data-rl-text]")?.getAttribute("font-size"),
      x: g.dataset.rlX,
      y: g.dataset.rlY,
      vis: g.getAttribute("visibility"),
    }));
    expect(after.length).toBe(before.length);
    for (const [i, b] of before.entries()) {
      expect(after[i].font).toBe(b.font);
      expect(after[i].x).toBe(b.x);
      expect(after[i].y).toBe(b.y);
    }
    // The legibility gate still applies per frame: Manhattan's region is ~19 px at
    // 1× (under the 24 px gate, so hidden) and clears it well before 4×.
    const manhattan = labelGroups().find((g) => g.dataset.rl === "manhattan")!;
    expect(before.find((b) => b.id === "manhattan")!.vis).toBe("hidden");
    expect(manhattan.getAttribute("visibility")).toBe("visible");
  }, 20000);

  it("keeps leader-line labels off other regions; tiny whitelisted domains call out on water (F-32/F-43, Marville)", async () => {
    await flushLabels();
    // Tiny domains sit under the 24 px legibility gate at 1×; zoom in so Marville's
    // region clears it. F-43: the placement is fixed — zoom only flips the gate.
    const mapView = container.querySelector<HTMLElement>('[data-testid="map-view"]')!;
    const zoomIn = container.querySelector<HTMLButtonElement>('button[aria-label="Zoom in"]')!;
    while (zoomTransform(mapView).k < 4) {
      act(() => {
        zoomIn.click();
      });
    }
    expect(zoomTransform(mapView).k).toBeGreaterThanOrEqual(4);
    const projection = createMapProjection(FALLBACK_SIZE);
    const wallToleranceDeg = 0;
    let outside = 0;
    for (const group of labelGroups()) {
      const lx = group.dataset.rlLx;
      const core = group.querySelector<SVGPolylineElement>("polyline[data-rl-line]");
      const underline = group.querySelector("line[data-rl-underline]");
      if (lx === undefined) {
        // Inside placements stay plain haloed text: no callout, no underline (F-35).
        expect(core).toBeNull();
        expect(underline).toBeNull();
        continue;
      }
      outside++;
      // F-35 callout: light casing + domain-colour core, underline and edge dot.
      expect(group.querySelector("polyline[data-rl-halo]")).not.toBeNull();
      expect(underline).not.toBeNull();
      const domainColor = PLANET.byId.get(group.dataset.rl ?? "")?.color;
      expect(core?.getAttribute("stroke")).toBe(domainColor);
      expect(underline?.getAttribute("stroke")).toBe(domainColor);
      expect(group.querySelector<SVGCircleElement>("circle[data-rl-dot]")?.getAttribute("fill")).toBe(domainColor);
      const lonLat = projection.invert?.([Number(group.dataset.rlX), Number(group.dataset.rlY)]);
      expect(lonLat, `label ${group.dataset.rl}`).toBeDefined();
      // The label centre must sit on water or unclaimed land — never inside a region.
      expect(pickDomain({ lon: lonLat![0], lat: lonLat![1] }, PLANET, wallToleranceDeg)).toBeNull();
    }
    expect(outside).toBeGreaterThan(0);

    // Marville (tiny, whitelisted): dot marker stays, name comes from the label
    // layer's fixed outside callout — its centre sits on water/unclaimed land.
    const marville = labelGroups().filter((g) => g.dataset.rl === "marville");
    expect(marville.length).toBeGreaterThan(0);
    const marvilleLabel = marville[0];
    const lonLat = projection.invert?.([Number(marvilleLabel.dataset.rlX), Number(marvilleLabel.dataset.rlY)]);
    const picked = pickDomain({ lon: lonLat![0], lat: lonLat![1] }, PLANET, 0);
    expect(marvilleLabel.dataset.rlLx).not.toBeUndefined();
    expect(picked).toBeNull();
    // The marker is a bare 44 px dot now — no floating name next to it.
    const marker = container.querySelector<HTMLButtonElement>('button[data-marker="marville"]')!;
    expect(marker.textContent).toBe("");
  }, 20000);

  it("draws seam-crossing domains' names on both ±180 edges, inside (F-32/F-43)", async () => {
    await flushLabels();
    // F-43: limbo / domain-of-apocalypse / greenland are NOT whitelisted, so both
    // seam sides render inside their borders — still one label per side.
    for (const id of ["limbo", "domain-of-apocalypse", "greenland"]) {
      const sides = labelGroups().filter((g) => g.dataset.rl === id);
      expect(sides.length, `${id} seam sides`).toBe(2);
      for (const side of sides) {
        expect(side.dataset.rlLx, `${id} must render inside (no callout)`).toBeUndefined();
      }
      // The two anchors sit at opposite screen edges (different projected x).
      expect(sides[0].dataset.rlX).not.toBe(sides[1].dataset.rlX);
    }
  }, 20000);

  it("gives The Shield no name label or callout — visual ID + click selection only (F-40)", async () => {
    await flushLabels();
    // No interior label and no outside arrow callout for the wall, at 1×.
    expect(labelGroups().filter((g) => g.dataset.rl === "the-shield")).toHaveLength(0);
    expect(labelTexts().some((text) => text.textContent === "The Shield")).toBe(false);
    // Selection is unaffected: clicking the wall still selects it, and the selected
    // accent plate (like the inspector) carries its name.
    click(pathFor("the-shield")!);
    expect(store.getSnapshot().selectedId).toBe("the-shield");
    expect(container.querySelector('g[data-label="the-shield"]')?.textContent).toBe("The Shield");
  }, 20000);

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
      .filter((path) => {
        const kind = PLANET.byId.get(path.dataset.domainId ?? "")?.kind;
        return kind === "region" || kind === "wall";
      })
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
      // Skip points near a line wall (tolerance ambiguity); polygon walls behave like regions.
      const wallFeature = PLANET.features.features.find((f) => f.properties?.kind === "wall" && (f.geometry?.type === "LineString" || f.geometry?.type === "MultiLineString"));
      if (wallFeature && pickDomain(lonLatPoint, PLANET, 2 * wallToleranceDeg) !== expected) continue;

      const hits = regions.filter((region) => pathContains(region.rings, point));
      expect(hits.at(-1)?.id, `screen point ${point.join(",")}`).toBe(expected);
      checked++;
    }
    expect(checked).toBe(PARITY_SAMPLES);
  });

  it("The Shield polygon path is clickable and selects the-shield (F-29)", () => {
    // The Shield is a filled polygon in DomainPaths; clicking it selects it via the SVG click handler.
    click(pathFor("the-shield")!);
    expect(store.getSnapshot().selectedId).toBe("the-shield");
  });
});

/*
 * F-36 (user report #147): at low zoom two outside callout labels used to collapse into
 * one — the greedy de-collision dropped the loser outright. Colliding labels must now be
 * repositioned beside each other (the whole callout group moves; the leader re-aims at
 * the same region-edge anchor), and a label may only be gated out when no legal
 * non-overlapping spot exists at that zoom.
 */
describe("computeRegionLabels de-collision (F-36/F-37)", () => {
  type RingSet = ReturnType<typeof ringsOfPath>;

  /** The same inputs MapView feeds `computeRegionLabels`: projected occupied/unclaimed
   *  rings plus one prepared domain per feature-backed domain. `projection` defaults to
   *  the jsdom FALLBACK_SIZE map; F-37 tests pass a 1440×900-class projection instead. */
  function realPackInputs(projection: ReturnType<typeof createMapProjection> = createMapProjection(FALLBACK_SIZE)) {
    const path = geoPath(projection).digits(2);
    const occRings: RingSet[] = [];
    const unclRings: RingSet[] = [];
    const featureById = new Map<string, (typeof PLANET.features.features)[number]>();
    for (const feature of PLANET.features.features) {
      const kind = feature.properties?.kind;
      const geometryType = feature.geometry?.type;
      if (feature.id === undefined || (kind !== "region" && kind !== "wall" && kind !== "unclaimed")) continue;
      const id = String(feature.id);
      featureById.set(id, feature);
      const isPolygon = geometryType === "Polygon" || geometryType === "MultiPolygon";
      if (isPolygon && (kind === "region" || kind === "wall")) occRings.push(ringsOfPath(path(feature) ?? ""));
      if (isPolygon && kind === "unclaimed") unclRings.push(ringsOfPath(path(feature) ?? ""));
    }
    const entries: PreparedLabelDomain[] = [];
    for (const domain of PLANET.domains) {
      const feature = featureById.get(domain.id);
      if (feature === undefined) continue;
      const prepared = prepareDomain(feature, { lon: domain.center.lon, lat: domain.center.lat });
      const area = prepared.sides.reduce(
        (sum, side) => sum + (side.bounds.maxLon - side.bounds.minLon) * (side.bounds.maxLat - side.bounds.minLat),
        0,
      );
      entries.push({ id: domain.id, name: domain.name, color: domain.color, prepared, area });
    }
    return { projection, occRings, unclRings, entries };
  }

  /** Screen-px text rects (centre + rotated-footprint half extents) of every accepted
   *  label at the 1× reference — the same footprints `computeRegionLabels` de-collides
   *  on. F-43: fonts are fixed per item (`item.fontPx`), positions are 1× map px, so
   *  the rects are zoom-invariant (gaps only grow with `k`). */
  function labelRects(items: readonly RegionLabelItem[]) {
    return items.map((item) => {
      const single = labelSizePx(item.name, item.fontPx);
      let widthPx = single.widthPx;
      let heightPx = single.heightPx;
      if (item.lines !== undefined && item.lines.length > 0) {
        // Same estimate labels.ts `wrapCandidates` used: widest line, one line-height each.
        const charW = single.widthPx / Math.max(1, item.name.trim().length);
        widthPx = Math.ceil(Math.max(...item.lines.map((line) => line.length)) * charW);
        heightPx = single.heightPx * item.lines.length;
      }
      const foot = rotatedLabelFootprint(widthPx, heightPx, item.rotationDeg ?? 0);
      return {
        key: item.key,
        id: item.id,
        cx: item.x,
        cy: item.y,
        ex: foot.widthPx / 2,
        ey: foot.heightPx / 2,
        // F-48: deferred labels only share the screen at their min zoom.
        z: item.minZoom ?? 1,
      };
    });
  }

  /** Asserts no two accepted label rects overlap at the 1× reference (4 px gap, as the
   *  placer uses). F-37: wrapped labels reserve the multi-line box and tilted labels the
   *  rotated bounding box — the same footprints `computeRegionLabels` de-collides on. */
  function expectNoLabelOverlap(items: readonly RegionLabelItem[]): void {
    const rects = labelRects(items);
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i];
        const b = rects[j];
        // F-48: mirrors `rectsOverlap` — separation is only required once both
        // labels are visible, i.e. scaled by the larger min zoom.
        const z = Math.max(a.z, b.z);
        const overlap =
          Math.abs(a.cx - b.cx) * z < a.ex + b.ex + 4 && Math.abs(a.cy - b.cy) * z < a.ey + b.ey + 4;
        expect(overlap, `${a.id} overlaps ${b.id}`).toBe(false);
      }
    }
  }

  it("keeps Doomgard AND Higher Avalon labels at the 1× reference (real pack, F-43)", async () => {
    const { projection, occRings, unclRings, entries } = realPackInputs();
    const items = await computeRegionLabels({ projection, k: 1, entries, occRings, unclRings });
    const ids = new Set(items.map((item) => item.id));
    // F-40: wall-kind domains never get a label entry.
    expect(ids.has("the-shield")).toBe(false);
    expect(ids.has("doomgard")).toBe(true);
    expect(ids.has("higher-avalon")).toBe(true);
    expectNoLabelOverlap(items);
    // F-43: neither is whitelisted, so both render INSIDE their borders — no callout.
    for (const id of ["doomgard", "higher-avalon"]) {
      const item = items.find((i) => i.id === id)!;
      expect(item.inside, `${id} must render inside`).toBe(true);
      expect(item.lx).toBeNull();
    }
  }, 60000);

  it("renders every non-whitelisted region inside; only the 8 whitelisted domains call out (F-43, real pack)", async () => {
    const { projection, occRings, unclRings, entries } = realPackInputs();
    const items = await computeRegionLabels({ projection, k: 1, entries, occRings, unclRings });
    const byId = new Map<string, RegionLabelItem[]>();
    for (const item of items) {
      const list = byId.get(item.id) ?? [];
      list.push(item);
      byId.set(item.id, list);
    }
    // No item outside the whitelist may carry a callout leader.
    for (const item of items) {
      if (item.lx !== null) {
        expect(CALLOUT_WHITELIST.has(item.id), `${item.id} may not call out`).toBe(true);
      }
    }
    // Every placed non-whitelisted label is inside its borders at a ladder font.
    for (const entry of entries) {
      if (entry.prepared.feature.properties?.kind === "wall") continue;
      for (const item of byId.get(entry.id) ?? []) {
        if (CALLOUT_WHITELIST.has(entry.id)) continue;
        expect(item.inside, `${entry.id} must render inside`).toBe(true);
        expect(item.lx).toBeNull();
        expect(item.fontPx).toBeGreaterThanOrEqual(LABEL_FONT_MIN_PX);
        expect(item.fontPx).toBeLessThanOrEqual(LABEL_FONT_BASE_PX);
      }
    }
    // F-48: a region that fits nowhere inside at the 1× reference is not dropped —
    // the compute retries it at higher reference zooms and tags the item with the
    // zoom its inside-fit was validated at, so the name appears once there is room
    // (inside, never outside). F-52: Killville now fits at 1× even here.
    const unplaced = entries
      .filter((entry) => entry.prepared.feature.properties?.kind !== "wall")
      .filter((entry) => (byId.get(entry.id) ?? []).length === 0)
      .map((entry) => entry.id)
      .sort();
    expect(unplaced).toEqual([]);
    // F-52: the fine upright inside-search retry lets Killville fit at the 7 px
    // floor even at the smallest 960×540 reference, so it needs no zoom deferral;
    // Technopolis still only fits once zoomed (minZoom > 1), inside as required.
    const killville = items.find((i) => i.id === "killville");
    expect(killville, "killville must render inside at 960x540").toBeDefined();
    expect(killville!.inside).toBe(true);
    expect(killville!.lx).toBeNull();
    expect(killville!.minZoom).toBe(1);
    const technopolis = items.find((i) => i.id === "technopolis");
    expect(technopolis, "technopolis must render inside at some zoom").toBeDefined();
    expect(technopolis!.inside).toBe(true);
    expect(technopolis!.lx).toBeNull();
    expect(technopolis!.minZoom).toBeGreaterThan(1);
    expectNoLabelOverlap(items);
  }, 60000);

  it("keeps Technopolis and Killville inside-labelled at desktop reference sizes (F-48, real pack)", async () => {
    // 1366×768-class viewport: both must produce inside placements at the 1×
    // reference (no min-zoom deferral needed at desktop sizes).
    const projection = createMapProjection({ width: 1366, height: 768 }, 48);
    const { occRings, unclRings, entries } = realPackInputs(projection);
    const items = await computeRegionLabels({ projection, k: 1, entries, occRings, unclRings });
    for (const id of ["technopolis", "killville"]) {
      const item = items.find((i) => i.id === id);
      expect(item, `${id} must render inside at 1366x768`).toBeDefined();
      expect(item!.inside).toBe(true);
      expect(item!.lx).toBeNull();
      expect(item!.minZoom).toBe(1);
    }
    expectNoLabelOverlap(items);
  }, 60000);

  it("keeps New Quack City and Hala Field callouts on the nearest legal water (F-51, real pack)", async () => {
    // F-51 (user report #179): after F-49 the callouts STILL landed far from their
    // regions — Hala Field's name floated far north of the southern enclave and
    // New Quack City's sat cells west. This runs the REAL production path
    // (planar projected-ring `isFree`/`isWater`, `computeRegionLabels` de-collision)
    // at a desktop 1× reference and measures each callout's screen-px distance
    // from its region centre: the buggy build measured ~135 px for Hala Field,
    // the nearest legal water ~110 px.
    const projection = createMapProjection({ width: 1920, height: 1080 }, 48);
    const { occRings, unclRings, entries } = realPackInputs(projection);
    const items = await computeRegionLabels({ projection, k: 1, entries, occRings, unclRings });
    for (const id of ["new-quack-city", "hala-field"]) {
      const item = items.find((i) => i.id === id && !i.inside);
      expect(item, `${id} must have an outside callout`).toBeDefined();
      const domain = PLANET.byId.get(id)!;
      const c = projection([domain.center.lon, domain.center.lat]);
      expect(c).not.toBeNull();
      const distPx = Math.hypot(item!.x - c![0], item!.y - c![1]);
      expect(distPx, `${id} callout ${distPx.toFixed(0)}px from centre`).toBeLessThan(128);
      // The leader must still aim back at the region (F-32/F-35 contract).
      expect(item!.lx).not.toBeNull();
      expect(item!.ly).not.toBeNull();
    }
  }, 60000);

  it.each([[960, 540, 1.55], [1024, 576, 1.55], [375, 812, 4], [1920, 1080, 1]])("renders Hala Field in the adjoining water at %ix%i, zoom %i (F-53)", async (width, height, scale) => {
    const projection = createMapProjection({ width, height }, 48);
    const inputs = realPackInputs(projection);
    const items = await computeRegionLabels({ ...inputs, k: 1 });
    const host = document.createElement("div");
    const root = createRoot(host);
    try {
      act(() => root.render(<svg><RegionLabels items={items} /></svg>));
      // At this scale Hala is roughly 70px tall, as in the reported crop.
      const zoom = zoomIdentity.scale(scale);
      placeRegionLabels(host, zoom);
      const group = host.querySelector<SVGGElement>('g[data-rl="hala-field"]')!;
      expect(group.getAttribute("visibility")).toBe("visible");
      const item = items.find((entry) => entry.id === "hala-field")!;
      const text = group.querySelector("text")!;
      expect(text.textContent?.replace(/\s/g, "")).toBe("HalaField");
      const x = item.x;
      const y = item.y;
      const dx = zoom.k * (x - item.lx!);
      const dy = zoom.k * (y - item.ly!);
      // The pocket directly north of Hala is about two single-line text widths deep.
      // An ocean across the map is also free water, but outside this local scene.
      expect(dy).toBeLessThan(0);
      expect(Math.hypot(dx, dy)).toBeLessThan(150);
      const halfW = Number(group.dataset.rlFootw) / (2 * zoom.k);
      const halfH = Number(group.dataset.rlFooth) / (2 * zoom.k);
      for (const fx of [-1, 0, 1]) {
        for (const fy of [-1, 0, 1]) {
          const [lon, lat] = projection.invert!([x + fx * halfW, y + fy * halfH])!;
          expect(pickDomain({ lon, lat }, PLANET, 0)).toBeNull();
        }
      }
      const line = group.querySelector("[data-rl-line]")!;
      const dot = group.querySelector("[data-rl-dot]")!;
      expect(line.getAttribute("visibility")).not.toBe("hidden");
      expect(dot.getAttribute("visibility")).not.toBe("hidden");
      expect(leaderPoints(line).at(-1)![0]).toBeCloseTo(-dx);
      expect(leaderPoints(line).at(-1)![1]).toBeCloseTo(-dy);
    } finally {
      act(() => root.unmount());
    }
  }, 60000);

  it.each([[960, 540, 1.53], [1024, 576, 1.42], [1440, 900, 1], [375, 812, 3.93]])("connects both Doomgard-area callouts at %ix%i and zoom %s (F-54)", async (width, height, scale) => {
    const projection = createMapProjection({ width, height }, 48);
    const inputs = realPackInputs(projection);
    const items = await computeRegionLabels({ ...inputs, k: 1 });
    const host = document.createElement("div");
    const root = createRoot(host);
    try {
      act(() => root.render(<svg><RegionLabels items={items} /></svg>));
      // The reported crop shows the Eye and Manhattan marker centres about 74px apart.
      for (const zoom of [scale, scale * 1.25]) {
        placeRegionLabels(host, zoomIdentity.translate(-20, 10).scale(zoom));
        for (const id of ["manhattan", "the-eye-of-agamotto"]) {
          const group = host.querySelector<SVGGElement>(`g[data-rl="${id}"]`)!;
          const item = items.find((entry) => entry.id === id)!;
          expect(group.getAttribute("visibility"), id).toBe("visible");
          expect(group.querySelector("text")!.textContent?.replace(/\s/g, "")).toBe(item.name.replace(/\s/g, ""));
          // Even a small islet between sampled points must stay outside the title.
          const bounds = labelRects([item])[0];
          for (const rings of inputs.occRings) {
            const hit = rings.some((ring) => ring.some(([x, y], i) =>
              segmentNearRect(x, y, ...ring[(i + 1) % ring.length], item.x, item.y,
                bounds.ex / zoom, bounds.ey / zoom, 0)));
            expect(hit, `${id} covers a projected coastline`).toBe(false);
          }
          const line = group.querySelector("[data-rl-line]")!;
          const dot = group.querySelector("[data-rl-dot]")!;
          expect(line.getAttribute("visibility"), id).not.toBe("hidden");
          expect(dot.getAttribute("visibility"), id).not.toBe("hidden");
          expect(leaderPoints(line).at(-1)![0], id).toBeCloseTo(zoom * (item.lx! - item.x));
          expect(leaderPoints(line).at(-1)![1], id).toBeCloseTo(zoom * (item.ly! - item.y));
        }
      }
    } finally {
      act(() => root.unmount());
    }
  }, 60000);

  it("gates a min-zoom label out below its validated zoom and in at it (F-48)", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      const items: RegionLabelItem[] = [
        {
          key: "technopolis:0",
          id: "technopolis",
          name: "Technopolis",
          color: "#ffffff",
          x: 100,
          y: 100,
          lx: null,
          ly: null,
          inside: true,
          fontPx: 9,
          regionPx: 80,
          minZoom: 2,
        },
      ];
      act(() => root.render(<svg><RegionLabels items={items} /></svg>));
      const svg = container.querySelector("svg")!;
      const group = () => container.querySelector<SVGGElement>("g[data-rl]")!;
      // Below the validated zoom the name stays hidden even though regionPx passes.
      placeRegionLabels(svg, zoomIdentity);
      expect(group().getAttribute("visibility")).toBe("hidden");
      // At the validated zoom the inside label shows.
      placeRegionLabels(svg, zoomIdentity.scale(2));
      expect(group().getAttribute("visibility")).toBe("visible");
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });

  it("offsets two colliding outside callouts beside each other instead of dropping one (synthetic)", async () => {
    const projection = createMapProjection(FALLBACK_SIZE);
    const path = geoPath(projection).digits(2);
    const square = (x0: number, y0: number, x1: number, y1: number): Feature => ({
      type: "Feature",
      properties: { kind: "region" },
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [x0, y0],
            [x1, y0],
            [x1, y1],
            [x0, y1],
            [x0, y0],
          ],
        ],
      },
    });
    // Two adjacent ~10° regions whose long names cannot fit inside, so both get
    // outside callouts; their first-choice spots are ~27 px apart — far inside the
    // 128 px label width — so they genuinely collide before de-collision.
    const [fa, fb] = rewindForD3({
      type: "FeatureCollection",
      features: [square(-30, 0, -20, 10), square(-19, 0, -9, 10)],
    }).features;
    const mkEntry = (id: string, name: string, feature: Feature, center: { lon: number; lat: number }): PreparedLabelDomain => ({
      id,
      name,
      color: "#ffffff",
      area: 100,
      prepared: prepareDomain(feature, center),
    });
    const entries = [
      mkEntry("region-a", "Northreach Fields", fa, { lon: -25, lat: 5 }),
      mkEntry("region-b", "Southreach Fields", fb, { lon: -14, lat: 5 }),
    ];
    const occRings = [ringsOfPath(path(fa) ?? ""), ringsOfPath(path(fb) ?? "")];
    // F-43: synthetic ids are outside the real whitelist — pass `calloutIds` so both
    // still take the whitelisted outside-callout path this test exercises.
    const items = await computeRegionLabels({
      projection,
      k: 1,
      entries,
      occRings,
      unclRings: [],
      calloutIds: new Set(["region-a", "region-b"]),
    });
    // Pre-fix the second callout was dropped outright; now both render side by side.
    expect(items.map((item) => item.id).sort()).toEqual(["region-a", "region-b"]);
    for (const item of items) {
      expect(item.inside).toBe(false);
      expect(item.lx).not.toBeNull();
    }
    expectNoLabelOverlap(items);
  }, 30000);

  it.each([[960, 540, 2.18], [1024, 576, 2.03], [1440, 900, 1.44]])(
    "keeps every visible callout connected to its projected coast through pan and zoom at %ix%i (F-55)",
    async (width, height, sceneZoom) => {
      const projection = createMapProjection({ width, height }, 48);
      const path = geoPath(projection);
      const items = await computeRegionLabels({ ...realPackInputs(projection), k: 1 });
      const outlines = new Map(PLANET.features.features.map(f => [String(f.id), ringsOfPath(path(f) ?? "")]));
      const host = document.createElement("div");
      const root = createRoot(host);
      try {
        act(() => root.render(<svg><RegionLabels items={items} /></svg>));
        for (const k of [1, sceneZoom, sceneZoom * 1.25]) {
          const zoom = zoomIdentity.translate(60, -30).scale(k);
          placeRegionLabels(host, zoom);
          const groups = [...host.querySelectorAll<SVGGElement>("[data-rl]")];
          const active = groups.filter(g => Number(g.dataset.rlGate) * k >= DEFAULT_MIN_REGION_PX &&
            Number(g.dataset.rlMinzoom) <= k);
          if (k >= sceneZoom) {
            for (const id of ["marville", "new-quack-city", "the-far-east"]) {
              expect(active.some(g => g.dataset.rl === id && g.dataset.rlLx !== undefined), id).toBe(true);
            }
          }
          for (const group of active.filter(g => g.dataset.rlLx !== undefined)) {
            const id = group.dataset.rl!;
            expect(group.getAttribute("visibility"), id).toBe("visible");
            const dot = group.querySelector("[data-rl-dot]")!;
            const line = group.querySelector("[data-rl-line]")!;
            expect(dot.getAttribute("visibility"), id).not.toBe("hidden");
            const route = leaderPoints(line);
            const [x, y] = route.at(-1)!;
            expect([x, y], id).toEqual([Number(dot.getAttribute("cx")), Number(dot.getAttribute("cy"))]);
            const sx = Number(group.dataset.rlX), sy = Number(group.dataset.rlY);
            const underline = group.querySelector("[data-rl-underline]")!;
            expect(route[0][1], id).toBeCloseTo(Number(underline.getAttribute("y1")));
            expect(route[0][0], id).toBeGreaterThanOrEqual(Number(underline.getAttribute("x1")) - 0.001);
            expect(route[0][0], id).toBeLessThanOrEqual(Number(underline.getAttribute("x2")) + 0.001);
            // The painted endpoint is on its own SVG coastline within one pixel.
            const coast = outlines.get(id)!;
            expect(coast.some(ring => ring.some(([ax, ay], i) => segmentNearRect(ax, ay, ...ring[(i + 1) % ring.length],
              sx + x / k, sy + y / k, 1 / k, 1 / k, 0))), id).toBe(true);
            const others = active.filter(g => g !== group).map(g => ({
              cx: k * (Number(g.dataset.rlX) - sx), cy: k * (Number(g.dataset.rlY) - sy),
              ex: Number(g.dataset.rlTextw) / 2, ey: Number(g.dataset.rlTexth) / 2,
              cos: Number(g.dataset.rlCos ?? 1), sin: Number(g.dataset.rlSin ?? 0),
            }));
            for (let i = 1; i < route.length; i++) {
              const [ax, ay] = route[i - 1], [bx, by] = route[i];
              expect(clipLeaderEnd(ax, ay, bx, by, others, 1).t, id).toBe(1);
            }
          }
        }
      } finally {
        act(() => root.unmount());
      }
    }, 120000,
  );

  it("routes a blocked leader around foreign text and reaches its edge dot (F-55)", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      const items: RegionLabelItem[] = [
        // Inside label whose text the callout's leader would cross.
        { key: "alpha:0", id: "alpha", name: "Alpha", color: "#fff", x: 300, y: 100, lx: null, ly: null, inside: true, fontPx: 11, regionPx: 100 },
        // Callout whose leader runs straight through Alpha's text rect.
        {
          key: "beta:0",
          id: "beta",
          name: "Beta",
          color: "#fff",
          x: 100,
          y: 100,
          lx: 500,
          ly: 100,
          inside: false,
          fontPx: 11,
          regionPx: 100,
        },
        // A clear callout keeps its full leader and dot.
        {
          key: "gamma:0",
          id: "gamma",
          name: "Gamma",
          color: "#fff",
          x: 600,
          y: 300,
          lx: 800,
          ly: 300,
          inside: false,
          fontPx: 11,
          regionPx: 100,
        },
      ];
      act(() => root.render(<svg><RegionLabels items={items} /></svg>));
      const svg = container.querySelector("svg")!;
      placeRegionLabels(svg, zoomIdentity);
      const group = (id: string) =>
        [...container.querySelectorAll<SVGGElement>("g[data-rl]")].find((g) => g.dataset.rl === id)!;
      const betaLine = group("beta").querySelector<SVGPolylineElement>("polyline[data-rl-line]")!;
      const betaDot = group("beta").querySelector<SVGCircleElement>("circle[data-rl-dot]")!;
      const points = leaderPoints(betaLine);
      expect(points.length).toBeGreaterThan(2);
      expect(points.at(-1)).toEqual([400, 0]);
      const alpha = group("alpha");
      for (let i = 1; i < points.length; i++) {
        const [x1, y1] = points[i - 1], [x2, y2] = points[i];
        expect(segmentNearRect(x1, y1, x2, y2, 200, 0,
          Number(alpha.dataset.rlTextw) / 2, Number(alpha.dataset.rlTexth) / 2, leaderStrokePads(11).linePad)).toBe(false);
      }
      expect(betaDot.getAttribute("visibility")).not.toBe("hidden");
      const gammaLine = group("gamma").querySelector<SVGPolylineElement>("polyline[data-rl-line]")!;
      const gammaDot = group("gamma").querySelector<SVGCircleElement>("circle[data-rl-dot]")!;
      expect(leaderPoints(gammaLine).at(-1)![0]).toBeCloseTo(200, 5);
      expect(gammaDot.getAttribute("visibility")).toBeNull();
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });

  /*
   * F-37: `computeRegionLabels` opts into the F-34 wrapped/tilted layouts — the domain
   * name goes in as `options.text` with `allowRotated`, and the items carry `lines` /
   * `rotationDeg` through to the renderer, which de-collides on the rotated bounds.
   */
  it("places Valley of Doom inside with wrapped lines at 1440×900, and tilted regions carry rotationDeg (real pack)", async () => {
    // The 1440×900-class viewport from labels.test's real-pack F-34 regression.
    const projection = geoNaturalEarth1().fitExtent(
      [
        [12, 60],
        [1428, 888],
      ],
      { type: "Sphere" },
    );
    const { occRings, unclRings, entries } = realPackInputs(projection);
    const items = await computeRegionLabels({ projection, k: 1, entries, occRings, unclRings });

    const valley = items.filter((item) => item.id === "valley-of-doom");
    expect(valley.length).toBeGreaterThan(0);
    for (const item of valley) {
      expect(item.inside).toBe(true);
      expect(item.lx).toBeNull();
    }
    // The acceptance case: the name wraps onto multiple centred lines inside the region.
    expect(valley.some((item) => item.lines !== undefined && item.lines.length > 1)).toBe(true);
    // And regions that only fit tilted come back with a rotation (Doomgard/Arachnia here).
    expect(items.some((item) => (item.rotationDeg ?? 0) !== 0)).toBe(true);
    // De-collision used the wrapped/rotated footprints: nothing overlaps.
    expectNoLabelOverlap(items);
  }, 60000);

  it("renders wrapped lines as tspans and tilted labels with a rotate transform (F-37)", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      const items: RegionLabelItem[] = [
        {
          key: "valley-of-doom:0",
          id: "valley-of-doom",
          name: "Valley of Doom",
          color: "#ffffff",
          x: 100,
          y: 100,
          lx: null,
          ly: null,
          inside: true,
          fontPx: 11,
          regionPx: 100,
          lines: ["Valley", "of Doom"],
        },
        {
          key: "doomgard:0",
          id: "doomgard",
          name: "Doomgard",
          color: "#ffffff",
          x: 300,
          y: 300,
          lx: null,
          ly: null,
          inside: true,
          fontPx: 11,
          regionPx: 100,
          rotationDeg: 61.3,
        },
        {
          key: "plain:0",
          id: "plain",
          name: "Plain",
          color: "#ffffff",
          x: 500,
          y: 500,
          lx: null,
          ly: null,
          inside: true,
          fontPx: 11,
          regionPx: 100,
        },
      ];
      act(() => root.render(<svg><RegionLabels items={items} /></svg>));
      const group = (id: string) =>
        [...container.querySelectorAll<SVGGElement>("g[data-rl]")].find((g) => g.dataset.rl === id)!;

      const wrapped = group("valley-of-doom");
      const tspans = [...wrapped.querySelectorAll("tspan")];
      expect(tspans.map((t) => t.textContent)).toEqual(["Valley", "of Doom"]);
      // Centred block: first line sits half a pitch above centre, the rest step by 1.4 em.
      expect(tspans[0].getAttribute("dy")).toBe("-0.7em");
      expect(tspans[1].getAttribute("dy")).toBe("1.4em");
      expect(wrapped.querySelector("text")!.getAttribute("transform")).toBeNull();

      const tilted = group("doomgard");
      expect(tilted.querySelector("text")!.getAttribute("transform")).toBe("rotate(61.3)");

      const plain = group("plain");
      expect(plain.querySelector("text")!.textContent).toBe("Plain");
      expect(plain.querySelector("tspan")).toBeNull();
      expect(plain.querySelector("text")!.getAttribute("transform")).toBeNull();
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });
});

/*
 * F-46 (user report #169): on production every region label sat ~3 grid cells west
 * of its region. Root cause: the label compute is chunked over ~seconds and starts
 * at FALLBACK_SIZE while `useElementSize` waits for the ResizeObserver — the real
 * size always lands mid-pass. The superseded pass's `again` re-run used its stale
 * closure (old projection/geometry), so the kept items stayed in the fallback
 * projection's pixel space while the regions rendered in the real one. jsdom has
 * no layout (size never changes), so this test stubs the observer and element size
 * to reproduce the race, then asserts every inside label's anchor lies inside its
 * own region's rendered path — in the transform-invariant 1× map-px space.
 */
describe("map label viewport race (F-46)", () => {
  it("keeps label anchors inside their regions when the real size arrives mid-compute", async () => {
    // A ResizeObserver that reports once, right after observe — the real size lands
    // while the first (FALLBACK_SIZE) label pass is still running.
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private callback: ResizeObserverCallback) {}
        observe() {
          setTimeout(() => this.callback([], this as unknown as ResizeObserver), 0);
        }
        unobserve() {}
        disconnect() {}
      },
    );
    const widthSpy = vi
      .spyOn(HTMLElement.prototype, "clientWidth", "get")
      .mockReturnValue(1440);
    const heightSpy = vi
      .spyOn(HTMLElement.prototype, "clientHeight", "get")
      .mockReturnValue(900);
    stubReducedMotion();
    const store = createStore();
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      act(() => {
        root.render(
          <PlanetDataContext value={PLANET}>
            <MapView store={store} />
          </PlanetDataContext>,
        );
      });
      // Flush the ResizeObserver callback and the resulting re-render + label
      // effect while the first (FALLBACK_SIZE) compute is still running — the
      // production race this regression covers.
      for (let i = 0; i < 10; i++) {
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 50));
        });
      }
      // Two chunked placement passes run back to back (~4 s total at 1×).
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 12000));
      });
      const groups = [...container.querySelectorAll<SVGGElement>("g[data-rl]")];
      expect(groups.length).toBeGreaterThan(30);
      let checked = 0;
      for (const group of groups) {
        // Outside callouts anchor on water by design; their leader endpoint is
        // checked separately. Inside labels must sit inside their own region.
        if (group.dataset.rlLx !== undefined) continue;
        const d = container
          .querySelector<SVGPathElement>(`path[data-domain-id="${group.dataset.rl}"]`)
          ?.getAttribute("d");
        expect(d, `region path for ${group.dataset.rl}`).toBeTruthy();
        const [x, y] = [Number(group.dataset.rlX), Number(group.dataset.rlY)];
        expect(
          pathContains(ringsOf(d!), [x, y]),
          `${group.dataset.rl} label anchor (${x.toFixed(1)}, ${y.toFixed(1)}) inside its region`,
        ).toBe(true);
        checked++;
      }
      expect(checked).toBeGreaterThan(30);
    } finally {
      act(() => root.unmount());
      container.remove();
      widthSpy.mockRestore();
      heightSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  }, 30000);
});

/*
 * F-50: graticule labels — small gray lat/lon text along the 15° grid lines.
 * Labels sit at map edges, are gated below 1.5× zoom, and render under region labels.
 */
describe("graticule labels (F-50)", () => {
  it("computes labels at 15° intervals along the grid lines", () => {
    const projection = createMapProjection(FALLBACK_SIZE);
    const labels = computeGraticuleLabels(projection, FALLBACK_SIZE.width, FALLBACK_SIZE.height);

    // Should have latitude labels (-75° to 75°, 12 lines)
    const latLabels = labels.filter((l) => l.isLat);
    expect(latLabels.length).toBeGreaterThan(0);
    expect(latLabels.every((l) => l.text.includes("°N") || l.text.includes("°S") || l.text === "0°")).toBe(true);

    // Should have longitude labels (-165° to 165°, 24 lines)
    const lonLabels = labels.filter((l) => !l.isLat);
    expect(lonLabels.length).toBeGreaterThan(0);
    expect(lonLabels.every((l) => l.text.includes("°E") || l.text.includes("°W") || l.text === "0°")).toBe(true);

    // All labels should be within the viewport
    for (const label of labels) {
      expect(label.x).toBeGreaterThanOrEqual(0);
      expect(label.x).toBeLessThanOrEqual(FALLBACK_SIZE.width);
      expect(label.y).toBeGreaterThanOrEqual(0);
      expect(label.y).toBeLessThanOrEqual(FALLBACK_SIZE.height);
    }
  });

  it("formats coordinates with hemisphere letters (N/S/E/W)", () => {
    const projection = createMapProjection(FALLBACK_SIZE);
    const labels = computeGraticuleLabels(projection, FALLBACK_SIZE.width, FALLBACK_SIZE.height);

    const latLabel = labels.find((l) => l.isLat && l.text.includes("45°"));
    expect(latLabel).toBeDefined();
    expect(latLabel?.text).toMatch(/45°[NS]/);

    const lonLabel = labels.find((l) => !l.isLat && l.text.includes("90°"));
    expect(lonLabel).toBeDefined();
    expect(lonLabel?.text).toMatch(/90°[EW]/);
  });
});
