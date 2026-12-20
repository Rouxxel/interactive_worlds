import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlanetDataContext } from "../App.tsx";
import type { Domain, PlanetData } from "../data/schema.ts";
import { createStore, type AppStore } from "../state/store.ts";
import Inspector, { formatReadout, SLIDE_MS } from "./Inspector.tsx";

// React only enables act() warnings-free rendering when this flag is set.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const FULL: Domain = {
  id: "doomstadt",
  legendNumber: 19,
  name: "Doomstadt",
  kind: "region",
  ruler: "God Emperor Doom",
  sourceUniverse: "Earth-616",
  summary: "The capital of Battleworld.",
  tags: ["Capital", "Central"],
  color: "#555555",
  center: { lat: 9.57, lon: 3.68 },
  notableLocations: ["Castle Doom", "The Hall of Barons"],
  loreStatus: "unverified",
};

const BARE: Domain = {
  id: "the-shield",
  legendNumber: 41,
  name: "The Shield",
  kind: "wall",
  summary: "A wall.",
  tags: [],
  color: "#2e2e2e",
  center: { lat: -12.34, lon: -45.06 },
  loreStatus: "verified",
};

const PLANET: PlanetData = {
  domains: [FULL, BARE],
  byId: new Map([FULL, BARE].map((domain) => [domain.id, domain])),
  features: { type: "FeatureCollection", features: [] },
};

/** Stubs matchMedia as a viewport of `width` px, optionally preferring reduced motion. */
function mockViewport(width: number, reducedMotion = false): void {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => {
      const minWidth = /min-width:\s*(\d+)px/.exec(query);
      const matches = minWidth !== null ? width >= Number(minWidth[1]) : reducedMotion && query.includes("reduce");
      return { matches, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() };
    }),
  );
}

describe("formatReadout", () => {
  it("uses hemisphere letters and one decimal", () => {
    expect(formatReadout(FULL)).toBe("#19 · 9.6°N 3.7°E");
    expect(formatReadout(BARE)).toBe("#41 · 12.3°S 45.1°W");
  });
});

describe("Inspector", () => {
  let container: HTMLDivElement;
  let root: Root;
  let store: AppStore;

  const panel = () => container.querySelector<HTMLElement>('[role="complementary"]');
  const title = () => panel()?.querySelector("h2") ?? null;
  const closeButton = () => container.querySelector<HTMLButtonElement>('button[aria-label="Close inspector"]');
  const rowLabels = () => [...container.querySelectorAll("dt")].map((dt) => dt.textContent);
  const rowValue = (label: string) =>
    [...container.querySelectorAll("dt")].find((dt) => dt.textContent === label)?.nextElementSibling ?? null;

  function render(): void {
    act(() =>
      root.render(
        <PlanetDataContext value={PLANET}>
          <Inspector store={store} />
        </PlanetDataContext>,
      ),
    );
  }

  beforeEach(() => {
    vi.useFakeTimers();
    mockViewport(1024, true);
    store = createStore();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("renders nothing while no domain is selected", () => {
    render();
    expect(panel()).toBeNull();
  });

  it("renders every field for a fully described domain", () => {
    render();
    act(() => store.select("doomstadt"));

    const aside = panel();
    expect(aside).not.toBeNull();
    expect(aside?.getAttribute("aria-labelledby")).toBe(title()?.id);
    expect(title()?.textContent).toBe("Doomstadt");
    expect(title()?.className).toContain("uppercase");
    expect(title()?.parentElement?.className).toContain("bg-accent");
    expect(title()?.parentElement?.className).toContain("text-text-on-accent");

    expect(rowLabels()).toEqual(["Ruler", "Source universe", "Tags"]);
    expect(rowValue("Ruler")?.textContent).toBe("God Emperor Doom");
    expect(rowValue("Source universe")?.textContent).toBe("Earth-616");
    const chips = [...container.querySelectorAll("[data-tag]")];
    expect(chips.map((chip) => chip.textContent)).toEqual(["Capital", "Central"]);
    expect(chips[0]?.className).toContain("border-accent");
    expect(chips[1]?.className).not.toContain("border-accent");

    expect(container.querySelector("[data-readout]")?.textContent).toBe("#19 · 9.6°N 3.7°E");
    expect(container.querySelector('[data-badge="unverified"]')?.textContent).toBe("UNVERIFIED INTEL");

    const headings = [...container.querySelectorAll("h3")].map((h3) => h3.textContent);
    expect(headings).toEqual(["Overview", "Notable locations"]);
    expect(container.textContent).toContain("The capital of Battleworld.");
    expect([...container.querySelectorAll("section li")].map((li) => li.textContent)).toEqual([
      "Castle Doom",
      "The Hall of Barons",
    ]);
  });

  it("omits rows and sections for absent optional fields, and the badge for verified lore", () => {
    render();
    act(() => store.select("the-shield"));

    expect(title()?.textContent).toBe("The Shield");
    expect(rowLabels()).toEqual([]);
    expect(container.querySelector("[data-tag]")).toBeNull();
    expect(container.querySelector('[data-badge="unverified"]')).toBeNull();
    expect(container.textContent).not.toContain("UNVERIFIED INTEL");
    expect([...container.querySelectorAll("h3")].map((h3) => h3.textContent)).toEqual(["Overview"]);
    expect(container.querySelector("[data-readout]")?.textContent).toBe("#41 · 12.3°S 45.1°W");
  });

  it("closes from the close button", () => {
    render();
    act(() => store.select("doomstadt"));
    act(() => closeButton()?.click());
    expect(store.getSnapshot().selectedId).toBeNull();
    act(() => vi.runAllTimers());
    expect(panel()).toBeNull();
  });

  it("closes on Escape", () => {
    render();
    act(() => store.select("doomstadt"));
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(store.getSnapshot().selectedId).toBeNull();
    act(() => vi.runAllTimers());
    expect(panel()).toBeNull();
  });

  it("closes when the selection is cleared elsewhere, after the slide when motion is allowed", () => {
    mockViewport(1024, false);
    render();
    act(() => store.select("doomstadt"));
    act(() => store.select(null));
    expect(panel()?.getAttribute("data-state")).toBe("closing");
    expect(panel()?.hasAttribute("inert")).toBe(true);
    act(() => vi.advanceTimersByTime(SLIDE_MS - 1));
    expect(panel()).not.toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(panel()).toBeNull();
  });

  it("moves focus to the title on open and returns it on close", () => {
    const trigger = document.createElement("button");
    document.body.appendChild(trigger);
    try {
      trigger.focus();
      render();
      act(() => store.select("doomstadt"));
      expect(document.activeElement).toBe(title());
      expect(title()?.getAttribute("tabindex")).toBe("-1");

      act(() => store.select("the-shield"));
      expect(document.activeElement).toBe(title());

      act(() => closeButton()?.click());
      expect(document.activeElement).toBe(trigger);
    } finally {
      trigger.remove();
    }
  });

  it("does not steal focus back if the user moved it elsewhere before closing", () => {
    const trigger = document.createElement("button");
    const other = document.createElement("button");
    document.body.append(trigger, other);
    try {
      trigger.focus();
      render();
      act(() => store.select("doomstadt"));
      other.focus();
      act(() => store.select(null));
      expect(document.activeElement).toBe(other);
    } finally {
      trigger.remove();
      other.remove();
    }
  });

  it("renders as a 400 px right drawer at 1024 px", () => {
    mockViewport(1024);
    render();
    act(() => store.select("doomstadt"));
    expect(panel()?.getAttribute("data-variant")).toBe("drawer");
    expect(panel()?.className).toContain("w-[400px]");
    expect(panel()?.className).toContain("top-header");
  });

  it("renders as a 60 % bottom sheet at 375 px", () => {
    mockViewport(375);
    render();
    act(() => store.select("doomstadt"));
    expect(panel()?.getAttribute("data-variant")).toBe("sheet");
    expect(panel()?.className).toContain("h-[60dvh]");
    expect(panel()?.className).toContain("bottom-0");
  });

  it("falls back to the sheet when matchMedia is unavailable", () => {
    vi.stubGlobal("matchMedia", undefined);
    render();
    act(() => store.select("doomstadt"));
    expect(panel()?.getAttribute("data-variant")).toBe("sheet");
    act(() => store.select(null));
    act(() => vi.runAllTimers());
    expect(panel()).toBeNull();
  });
});
