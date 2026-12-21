import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlanetDataContext } from "../App.tsx";
import type { Domain, PlanetData } from "../data/schema.ts";
import { createStore, type AppStore } from "../state/store.ts";
import Inspector, {
  dragFraction,
  formatReadout,
  SHEET_CLOSE_BELOW,
  SHEET_COLLAPSED,
  SHEET_EXPANDED,
  SLIDE_MS,
  snapSheet,
} from "./Inspector.tsx";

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
  notableCharacters: ["God Emperor Doom", "Valeria Richards"],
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

describe("snapSheet", () => {
  it("closes below 30 %", () => {
    expect(snapSheet(0)).toBe("closed");
    expect(snapSheet(SHEET_CLOSE_BELOW - 0.001)).toBe("closed");
    expect(snapSheet(SHEET_CLOSE_BELOW)).toBe("collapsed");
  });

  it("snaps to the nearer of 60 % and 90 %, the 75 % midpoint going to 90 %", () => {
    expect(snapSheet(0.45)).toBe("collapsed");
    expect(snapSheet(SHEET_COLLAPSED)).toBe("collapsed");
    expect(snapSheet(0.749)).toBe("collapsed");
    expect(snapSheet(0.75)).toBe("expanded");
    expect(snapSheet(SHEET_EXPANDED)).toBe("expanded");
    expect(snapSheet(1)).toBe("expanded");
  });
});

describe("dragFraction", () => {
  it("grows when the finger moves up and shrinks when it moves down, clamped to [0, 1]", () => {
    expect(dragFraction(0.6, 500, 400, 1000)).toBeCloseTo(0.7);
    expect(dragFraction(0.6, 500, 700, 1000)).toBeCloseTo(0.4);
    expect(dragFraction(0.6, 500, -2000, 1000)).toBe(1);
    expect(dragFraction(0.6, 500, 3000, 1000)).toBe(0);
    expect(dragFraction(0.6, 500, 0, 0)).toBe(0.6);
  });
});

describe("Inspector", () => {
  let container: HTMLDivElement;
  let root: Root;
  let store: AppStore;

  const panel = () => container.querySelector<HTMLElement>('[role="complementary"]');
  const title = () => panel()?.querySelector("h2") ?? null;
  const handle = () => container.querySelector<HTMLButtonElement>('button[aria-label="Resize panel"]');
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

    expect(rowLabels()).toEqual(["Ruler", "Origin universe", "Notable characters", "Tags"]);
    expect(rowValue("Ruler")?.textContent).toBe("God Emperor Doom");
    expect(rowValue("Origin universe")?.textContent).toBe("Earth-616");
    const characters = rowValue("Notable characters")?.querySelector('ul[aria-label="Notable characters"]');
    expect([...(characters?.querySelectorAll("li") ?? [])].map((li) => li.textContent)).toEqual([
      "God Emperor Doom",
      "Valeria Richards",
    ]);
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
    expect(container.querySelector('ul[aria-label="Notable characters"]')).toBeNull();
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
  describe("sheet handle", () => {
    const VIEWPORT_HEIGHT = 1000;

    /** Opens doomstadt in a 375 × 1000 viewport whose sheet reports `fraction` of the viewport as its height. */
    function openSheet(fraction = SHEET_COLLAPSED): void {
      mockViewport(375, true);
      vi.stubGlobal("innerHeight", VIEWPORT_HEIGHT);
      render();
      act(() => store.select("doomstadt"));
      const aside = panel();
      if (aside === null) throw new Error("sheet did not open");
      aside.getBoundingClientRect = () => ({ height: fraction * VIEWPORT_HEIGHT }) as DOMRect;
    }

    /** jsdom has no PointerEvent constructor; React reads the same fields from a MouseEvent. */
    function pointer(type: string, clientY: number): void {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY, button: 0 });
      Object.defineProperty(event, "pointerId", { value: 1 });
      act(() => {
        handle()?.dispatchEvent(event);
      });
    }

    function drag(fromY: number, toY: number): void {
      pointer("pointerdown", fromY);
      pointer("pointermove", (fromY + toY) / 2);
      pointer("pointermove", toY);
      pointer("pointerup", toY);
      // Browsers fire a click after the pointerup; it must not toggle.
      act(() => handle()?.click());
    }

    function key(name: string): KeyboardEvent {
      const event = new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true });
      act(() => {
        handle()?.dispatchEvent(event);
      });
      return event;
    }

    it("is a 44 px tall full-width button, rendered only for the sheet", () => {
      openSheet();
      expect(handle()?.className).toContain("h-11");
      expect(handle()?.className).toContain("w-full");
      expect(handle()?.className).toContain("touch-none");
      expect(handle()?.getAttribute("aria-expanded")).toBe("false");

      act(() => root.unmount());
      root = createRoot(container);
      mockViewport(1024, true);
      render();
      act(() => store.select("doomstadt"));
      expect(handle()).toBeNull();
    });

    it("toggles 60 % and 90 % with Enter and Space, suppressing the browser click", () => {
      openSheet();
      expect(panel()?.className).toContain("h-[60dvh]");

      const enter = key("Enter");
      expect(enter.defaultPrevented).toBe(true);
      expect(panel()?.className).toContain("h-[90dvh]");
      expect(panel()?.getAttribute("data-size")).toBe("expanded");
      expect(handle()?.getAttribute("aria-expanded")).toBe("true");

      const space = key(" ");
      expect(space.defaultPrevented).toBe(true);
      expect(panel()?.className).toContain("h-[60dvh]");
      expect(handle()?.getAttribute("aria-expanded")).toBe("false");

      key("a");
      expect(panel()?.className).toContain("h-[60dvh]");
    });

    it("toggles on a plain click too (pointer tap, assistive tech)", () => {
      openSheet();
      act(() => handle()?.click());
      expect(panel()?.getAttribute("data-size")).toBe("expanded");
      act(() => handle()?.click());
      expect(panel()?.getAttribute("data-size")).toBe("collapsed");
    });

    it("follows the finger while dragging, without the height transition", () => {
      openSheet();
      pointer("pointerdown", 400);
      pointer("pointermove", 300);
      expect(panel()?.getAttribute("data-size")).toBe("dragging");
      expect(panel()?.style.height).toBe("70dvh");
      expect(panel()?.className).not.toContain("height");
      pointer("pointerup", 300);
      expect(panel()?.style.height).toBe("");
      expect(panel()?.className).toContain("transition-[translate,opacity,height]");
    });

    it("snaps a release at 80 % to 90 % and a release at 70 % back to 60 %", () => {
      openSheet();
      drag(400, 200);
      expect(panel()?.getAttribute("data-size")).toBe("expanded");
      expect(panel()?.className).toContain("h-[90dvh]");

      panel()!.getBoundingClientRect = () => ({ height: SHEET_EXPANDED * VIEWPORT_HEIGHT }) as DOMRect;
      drag(100, 300);
      expect(panel()?.getAttribute("data-size")).toBe("collapsed");
      expect(panel()?.className).toContain("h-[60dvh]");
      expect(store.getSnapshot().selectedId).toBe("doomstadt");
    });

    it("ignores presses that barely move", () => {
      openSheet();
      pointer("pointerdown", 400);
      pointer("pointermove", 402);
      expect(panel()?.getAttribute("data-size")).toBe("collapsed");
      pointer("pointerup", 402);
      act(() => handle()?.click());
      expect(panel()?.getAttribute("data-size")).toBe("expanded");
    });

    it("closes when released below 30 %, and the next open starts at 60 %", () => {
      openSheet();
      drag(400, 750);
      expect(store.getSnapshot().selectedId).toBeNull();
      act(() => vi.runAllTimers());
      expect(panel()).toBeNull();

      act(() => store.select("doomstadt"));
      expect(panel()?.getAttribute("data-size")).toBe("collapsed");
      expect(panel()?.style.height).toBe("");
    });

    it("stays open when released just above 30 %", () => {
      openSheet();
      drag(400, 690);
      expect(store.getSnapshot().selectedId).toBe("doomstadt");
      expect(panel()?.getAttribute("data-size")).toBe("collapsed");
    });

    it("drops the drag on pointercancel", () => {
      openSheet();
      pointer("pointerdown", 400);
      pointer("pointermove", 300);
      pointer("pointercancel", 300);
      expect(panel()?.getAttribute("data-size")).toBe("collapsed");
      expect(panel()?.style.height).toBe("");
    });
  });
});
