import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { FeatureCollection } from "geojson";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlanetDataContext } from "../../App.tsx";
import { loadSubmap } from "../../data/loadSubmap.ts";
import type { District, Domain, SubmapData, WorldData, WorldManifest } from "../../data/schema.ts";
import { createStore, useAppState, type AppState, type AppStore } from "../../state/store.ts";
import Inspector from "../../ui/Inspector.tsx";
import SubmapOverlay from "./SubmapOverlay.tsx";

vi.mock("../../data/loadSubmap.ts", () => ({ loadSubmap: vi.fn() }));

// React only enables act() warnings-free rendering when this flag is set.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockedLoadSubmap = vi.mocked(loadSubmap);

const GLASSWATER: Domain = {
  id: "glasswater",
  legendNumber: 2,
  name: "Glasswater",
  kind: "region",
  summary: "A lake country.",
  tags: [],
  color: "#1890b4",
  center: { lat: 5, lon: 15 },
  loreStatus: "unverified",
  submap: true,
};

const EMBER_REACH: Domain = {
  id: "ember-reach",
  legendNumber: 1,
  name: "Ember Reach",
  kind: "region",
  summary: "A basalt plain.",
  tags: [],
  color: "#bd7a12",
  center: { lat: 10, lon: 175 },
  loreStatus: "unverified",
};

const MANIFEST: WorldManifest = {
  slug: "sample",
  name: "Sample World",
  title: "INTERACTIVE WORLDS // SAMPLE WORLD",
  bootLine: "ACQUIRING SAMPLE WORLD…",
  universe: "Test fixture",
  legendSize: 2,
  defaultView: "map",
  theme: "battleworld",
  credits: "Test fixture.",
};

const WORLD: WorldData = {
  manifest: MANIFEST,
  domains: [EMBER_REACH, GLASSWATER],
  byId: new Map([EMBER_REACH, GLASSWATER].map((domain) => [domain.id, domain])),
  features: { type: "FeatureCollection", features: [] },
};

const DISTRICTS: District[] = [
  {
    id: "stilt-market",
    name: "The Stilt Market",
    layer: "shore",
    universe: "Fixture Prime",
    summary: "A floating market summary.",
    tags: ["Fixture", "Market"],
    color: "#0e8f8f",
    loreStatus: "unverified",
  },
  {
    id: "reed-channels",
    name: "The Reed Channels",
    layer: "shore",
    summary: "A reed-channel summary.",
    tags: ["Fixture"],
    color: "#7f9119",
    loreStatus: "verified",
  },
  {
    id: "weir-islet",
    name: "Weir Islet",
    layer: "shore",
    summary: "A tiny islet summary.",
    color: "#b13bb3",
    loreStatus: "unverified",
    tiny: true,
  },
  {
    id: "drowned-archive",
    name: "The Drowned Archive",
    layer: "sunken",
    summary: "A flooded archive summary.",
    color: "#3f57d6",
    loreStatus: "unverified",
  },
];

const FEATURES: FeatureCollection = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      id: "stilt-market",
      properties: { kind: "district", layer: "shore" },
      geometry: { type: "Polygon", coordinates: [[[100, 100], [500, 100], [500, 900], [100, 900], [100, 100]]] },
    },
    {
      type: "Feature",
      id: "reed-channels",
      properties: { kind: "district", layer: "shore" },
      geometry: { type: "Polygon", coordinates: [[[500, 100], [900, 100], [900, 900], [500, 900], [500, 100]]] },
    },
    {
      type: "Feature",
      id: "weir-islet",
      properties: { kind: "district", layer: "shore" },
      geometry: { type: "Polygon", coordinates: [[[900, 480], [940, 480], [940, 520], [900, 520], [900, 480]]] },
    },
    {
      type: "Feature",
      id: "drowned-archive",
      properties: { kind: "district", layer: "sunken" },
      geometry: { type: "Polygon", coordinates: [[[300, 300], [700, 300], [700, 700], [300, 700], [300, 300]]] },
    },
    {
      type: "Feature",
      id: "outline-shore",
      properties: { kind: "outline", layer: "shore" },
      geometry: {
        type: "MultiPolygon",
        coordinates: [
          [[[100, 100], [900, 100], [900, 900], [100, 900], [100, 100]]],
          [[[900, 480], [940, 480], [940, 520], [900, 520], [900, 480]]],
        ],
      },
    },
  ],
};

const SUBMAP: SubmapData = {
  domainId: "glasswater",
  name: "Glasswater",
  layers: [
    { id: "shore", name: "SHORE" },
    { id: "sunken", name: "SUNKEN" },
  ],
  districts: DISTRICTS,
  byId: new Map(DISTRICTS.map((district) => [district.id, district])),
  features: FEATURES,
};

/** Stubs matchMedia as a viewport of `width` px, optionally preferring reduced motion. */
function mockViewport(width: number, reducedMotion = true): void {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => {
      const minWidth = /min-width:\s*(\d+)px/.exec(query);
      const matches = minWidth !== null ? width >= Number(minWidth[1]) : reducedMotion && query.includes("reduce");
      return { matches, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() };
    }),
  );
}

/** Lets the mocked sub-map promise and React effects settle. */
async function flush(): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function keydown(key: string, shiftKey = false): void {
  act(() => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true }));
  });
}

const selectSubmapOpen = (state: AppState) => state.submap.open;

describe("SubmapOverlay", () => {
  let container: HTMLDivElement;
  let root: Root;
  let store: AppStore;

  const dialog = () => container.querySelector<HTMLElement>('[role="dialog"]');
  const openButton = () => container.querySelector<HTMLButtonElement>("[data-open-submap]");

  function Harness() {
    const open = useAppState(selectSubmapOpen, store);
    return (
      <PlanetDataContext value={WORLD}>
        <Inspector store={store} />
        {open && <SubmapOverlay world={WORLD} domainId="glasswater" store={store} />}
      </PlanetDataContext>
    );
  }

  function render(harness = true): void {
    act(() =>
      root.render(
        harness ? (
          <Harness />
        ) : (
          <PlanetDataContext value={WORLD}>
            <Inspector store={store} />
          </PlanetDataContext>
        ),
      ),
    );
  }

  async function openOverlay(): Promise<HTMLButtonElement> {
    render();
    act(() => store.select("glasswater"));
    const button = openButton();
    expect(button).not.toBeNull();
    button!.focus();
    act(() => button!.click());
    expect(dialog()).not.toBeNull();
    await flush();
    return button!;
  }

  beforeEach(() => {
    mockViewport(1024, true);
    mockedLoadSubmap.mockReset();
    mockedLoadSubmap.mockResolvedValue(SUBMAP);
    store = createStore();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it("opens from the inspector, loads the sub-map and labels the modal by its breadcrumb", async () => {
    await openOverlay();

    expect(mockedLoadSubmap).toHaveBeenCalledWith(WORLD, "glasswater");
    const panel = dialog();
    expect(panel?.getAttribute("aria-modal")).toBe("true");
    const breadcrumb = panel?.querySelector("h2");
    expect(panel?.getAttribute("aria-labelledby")).toBe(breadcrumb?.id);
    expect(breadcrumb?.textContent).toBe("Sample World › Glasswater");
    expect(panel?.className).toContain("md:h-[80vh]");
    expect(panel?.className).toContain("md:w-[80vw]");
    expect(panel?.contains(document.activeElement)).toBe(true);
    expect(container.querySelector('[data-testid="submap-map"]')?.getAttribute("data-active-layer")).toBe("shore");
    expect(store.getSnapshot().submap).toEqual({ open: true, districtId: null, layerId: null });
  });

  it("hides OPEN DISTRICT MAP for a domain without a sub-map", () => {
    render(false);
    act(() => store.select("ember-reach"));
    expect(openButton()).toBeNull();

    act(() => store.select("glasswater"));
    expect(openButton()?.textContent).toBe("OPEN DISTRICT MAP");
    expect(openButton()?.className).toContain("before:-inset-y-1.5");
  });

  it("closes on Escape and restores focus to the inspector button without closing the inspector", async () => {
    const button = await openOverlay();
    keydown("Escape");

    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(button);
    expect(store.getSnapshot().selectedId).toBe("glasswater");
    expect(store.getSnapshot().submap.open).toBe(false);
  });

  it("closes from the close button and restores focus", async () => {
    const button = await openOverlay();
    const close = dialog()?.querySelector<HTMLButtonElement>('button[aria-label="Close district map"]');
    act(() => close?.click());

    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(button);
    expect(store.getSnapshot().submap.open).toBe(false);
  });

  it("shows a load failure inline and retries it", async () => {
    mockedLoadSubmap.mockReset();
    mockedLoadSubmap.mockRejectedValueOnce(new TypeError("offline")).mockResolvedValueOnce(SUBMAP);
    await openOverlay();

    expect(dialog()?.querySelector('[role="alert"]')?.getAttribute("data-error-kind")).toBe("network");
    const retryButton = [...(dialog()?.querySelectorAll("button") ?? [])].find((button) => button.textContent === "RETRY");
    act(() => retryButton?.click());
    await flush();

    expect(mockedLoadSubmap).toHaveBeenCalledTimes(2);
    expect(dialog()?.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelector("[data-district-row]")).not.toBeNull();
  });

  it("traps Tab and Shift+Tab inside the dialog", async () => {
    await openOverlay();
    const panel = dialog();
    expect(panel).not.toBeNull();
    const focusable = panel!.querySelectorAll('button:not([disabled]), [tabindex]:not([tabindex="-1"])');

    keydown("Tab");
    expect(document.activeElement).toBe(focusable[0]);
    keydown("Tab", true);
    expect(document.activeElement).toBe(focusable[focusable.length - 1]);
    keydown("Tab");
    expect(document.activeElement).toBe(focusable[0]);
  });

  it("switches layers, shows the ghosted default outline and lists only that layer's districts", async () => {
    await openOverlay();
    const sunken = dialog()?.querySelector<HTMLButtonElement>('[data-layer="sunken"]');
    expect(sunken?.getAttribute("aria-checked")).toBe("false");
    act(() => sunken?.click());

    expect(sunken?.getAttribute("aria-checked")).toBe("true");
    expect(container.querySelector('[data-testid="submap-map"]')?.getAttribute("data-active-layer")).toBe("sunken");
    expect(store.getSnapshot().submap).toEqual({ open: true, districtId: null, layerId: "sunken" });
    expect(dialog()?.querySelector("[data-ghost-outline]")).not.toBeNull();
    const rows = [...container.querySelectorAll("[data-district-row]")];
    expect(rows.map((row) => row.textContent)).toEqual(["The Drowned Archive"]);

    const shore = dialog()?.querySelector<HTMLButtonElement>('[data-layer="shore"]');
    act(() => {
      sunken?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }));
    });
    expect(shore?.getAttribute("aria-checked")).toBe("true");
    expect(document.activeElement).toBe(shore);
    expect(container.querySelector('[data-testid="submap-map"]')?.getAttribute("data-active-layer")).toBe("shore");
    expect(store.getSnapshot().submap).toEqual({ open: true, districtId: null, layerId: null });
  });

  it("selects districts through the list with click and keyboard, updating the pane and red outline", async () => {
    await openOverlay();
    const stiltRow = container.querySelector<HTMLButtonElement>('[data-district-row="stilt-market"]');
    act(() => stiltRow?.click());
    expect(stiltRow?.getAttribute("aria-current")).toBe("true");
    expect(store.getSnapshot().submap).toEqual({ open: true, districtId: "stilt-market", layerId: null });
    expect(dialog()?.querySelector("aside h3")?.textContent).toBe("The Stilt Market");
    expect(dialog()?.textContent).toContain("Origin universe");
    expect(dialog()?.textContent).toContain("Fixture Prime");
    expect(dialog()?.querySelector('[data-highlight="selected"]')).not.toBeNull();

    const reedRow = container.querySelector<HTMLButtonElement>('[data-district-row="reed-channels"]');
    act(() => {
      reedRow?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    expect(reedRow?.getAttribute("aria-current")).toBe("true");
    expect(dialog()?.querySelector("aside h3")?.textContent).toBe("The Reed Channels");

    const zoomIn = dialog()?.querySelector<HTMLButtonElement>('button[aria-label="Zoom in"]');
    act(() => zoomIn?.click());
    expect(reedRow?.getAttribute("aria-current")).toBe("true");
    expect(dialog()?.querySelector("aside h3")?.textContent).toBe("The Reed Channels");
  });

  it("drops unknown requested district and layer ids once the lazy pack has loaded", async () => {
    render();
    act(() => {
      store.select("glasswater");
      store.openSubmap({ districtId: "missing-district", layerId: "missing-layer" });
    });
    expect(dialog()).not.toBeNull();
    await flush();

    expect(store.getSnapshot().submap).toEqual({ open: true, districtId: null, layerId: null });
    expect(container.querySelector('[data-testid="submap-map"]')?.getAttribute("data-active-layer")).toBe("shore");
    expect(dialog()?.textContent).toContain("SELECT A DISTRICT");
  });

  it("makes a valid requested district imply its layer and canonicalizes the default layer away", async () => {
    render();
    act(() => {
      store.select("glasswater");
      store.openSubmap({ districtId: "drowned-archive", layerId: "shore" });
    });
    await flush();

    expect(store.getSnapshot().submap).toEqual({ open: true, districtId: "drowned-archive", layerId: "sunken" });
    expect(container.querySelector('[data-testid="submap-map"]')?.getAttribute("data-active-layer")).toBe("sunken");
    expect(dialog()?.querySelector("aside h3")?.textContent).toBe("The Drowned Archive");
  });

  it("canonicalizes an explicitly requested default layer to null", async () => {
    render();
    act(() => {
      store.select("glasswater");
      store.openSubmap({ districtId: "stilt-market", layerId: "shore" });
    });
    await flush();

    expect(store.getSnapshot().submap).toEqual({ open: true, districtId: "stilt-market", layerId: null });
    expect(container.querySelector('[data-testid="submap-map"]')?.getAttribute("data-active-layer")).toBe("shore");
  });

  it("returns focus to the inspector button when the overlay was opened by state rather than by that button", async () => {
    render();
    act(() => store.select("glasswater"));
    const button = openButton();
    expect(button).not.toBeNull();
    act(() => store.openSubmap());
    await flush();
    keydown("Escape");

    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it("makes a tiny district available as a 44×44 marker", async () => {
    await openOverlay();
    const marker = dialog()?.querySelector<HTMLButtonElement>('[data-marker="weir-islet"]');
    expect(marker).not.toBeNull();
    expect(marker?.className).toContain("h-11");
    expect(marker?.className).toContain("w-11");

    act(() => marker?.click());
    expect(dialog()?.querySelector("aside h3")?.textContent).toBe("Weir Islet");
    expect(store.getSnapshot().submap).toEqual({ open: true, districtId: "weir-islet", layerId: null });
  });
});
