// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import domainsRaw from "../../../public/data/battleworld/domains.json?raw";
import { PlanetDataContext } from "../../App.tsx";
import { DomainsFileSchema } from "../../data/schema.ts";
import type { PlanetData } from "../../data/schema.ts";
import { lonLatToVec3 } from "../../geo/coords.ts";
import { createStore, type AppStore } from "../../state/store.ts";
import {
  isFacingCamera,
  MARKER_HIT_PX,
  MarkerLayer,
  markerLabel,
  MarkerRegistry,
  placeMarker,
} from "./Markers3D.tsx";

// React only enables act() warnings-free rendering when this flag is set.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** PRD §2 tiny domains, in legend order. */
const TINY = [
  { id: "spider-island", name: "Spider-Island" },
  { id: "marville", name: "Marville" },
  { id: "the-eye-of-agamotto", name: "The Eye of Agamotto" },
  { id: "manhattan", name: "Manhattan" },
  { id: "hala-field", name: "Hala Field" },
];

const domains = DomainsFileSchema.parse(JSON.parse(domainsRaw)).domains;
const PLANET: PlanetData = {
  domains,
  byId: new Map(domains.map((domain) => [domain.id, domain])),
  features: { type: "FeatureCollection", features: [] },
};

describe("isFacingCamera", () => {
  const front = lonLatToVec3(0, 0, 1);

  it("shows a point on the near side of the globe", () => {
    expect(isFacingCamera(front, { x: 2.8, y: 0, z: 0 })).toBe(true);
    expect(isFacingCamera({ x: 0, y: 0, z: 1 }, { x: 0, y: 0, z: 2.8 })).toBe(true);
  });

  it("hides a point on the far side of the globe", () => {
    expect(isFacingCamera(front, { x: -2.8, y: 0, z: 0 })).toBe(false);
    expect(isFacingCamera({ x: 0, y: 0, z: 1 }, { x: 0, y: 0, z: -2.8 })).toBe(false);
  });

  it("hides a point just past the horizon of a nearby camera", () => {
    // From (0, 0, 2.8) the horizon is at acos(1 / 2.8) ≈ 69° from the view axis; 90° is beyond it.
    expect(isFacingCamera({ x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 2.8 })).toBe(false);
  });
});

describe("placeMarker", () => {
  it("moves a marker's centre to the screen point and hides it when given null", () => {
    const element = document.createElement("button");
    placeMarker(element, { x: 120, y: 48.25 });
    expect(element.hidden).toBe(false);
    expect(element.style.transform).toBe("translate(120px, 48.3px) translate(-50%, -50%)");
    placeMarker(element, null);
    expect(element.hidden).toBe(true);
  });
});

describe("MarkerLayer", () => {
  let container: HTMLDivElement;
  let root: Root;
  let store: AppStore;
  let registry: MarkerRegistry;

  const buttons = () => [...container.querySelectorAll<HTMLButtonElement>("button[data-marker]")];

  function render(): void {
    act(() =>
      root.render(
        <PlanetDataContext value={PLANET}>
          <MarkerLayer registry={registry} store={store} />
        </PlanetDataContext>,
      ),
    );
  }

  beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    store = createStore();
    registry = new MarkerRegistry();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("renders one labelled button per tiny domain of the real pack", () => {
    render();
    expect(buttons().map((button) => button.getAttribute("aria-label"))).toEqual(TINY.map((tiny) => tiny.name));
    expect(buttons().map((button) => button.dataset.marker)).toEqual(TINY.map((tiny) => tiny.id));
    for (const button of buttons()) {
      const domain = PLANET.byId.get(button.dataset.marker ?? "");
      expect(domain).toBeDefined();
      expect(button.type).toBe("button");
      expect(button.textContent).toBe(markerLabel(domain!));
      expect(button.textContent).toMatch(/^#\d+ /);
    }
  });

  it("gives every marker a hit area of at least 44×44 CSS px", () => {
    render();
    expect(MARKER_HIT_PX).toBeGreaterThanOrEqual(44);
    for (const button of buttons()) {
      const style = getComputedStyle(button);
      expect(parseFloat(style.minWidth)).toBeGreaterThanOrEqual(44);
      expect(parseFloat(style.minHeight)).toBeGreaterThanOrEqual(44);
    }
  });

  it("registers each button, hidden until the projector places it", () => {
    render();
    for (const tiny of TINY) {
      const element = registry.get(tiny.id);
      expect(element).toBe(container.querySelector(`[data-marker="${tiny.id}"]`));
      expect(element?.hidden).toBe(true);
    }
  });

  it("selects the domain on click without the click reaching the canvas", () => {
    render();
    const outside = vi.fn();
    // React listens at the root container; anything above it (the canvas's ancestors) must not see the click.
    document.body.addEventListener("click", outside);
    const manhattan = buttons().find((button) => button.dataset.marker === "manhattan")!;
    act(() => manhattan.click());
    expect(store.getSnapshot().selectedId).toBe("manhattan");
    expect(outside).not.toHaveBeenCalled();
    document.body.removeEventListener("click", outside);
  });

  it("puts the selected marker's label on an accent plate", () => {
    store.select("marville");
    render();
    const label = (id: string) => container.querySelector(`[data-marker="${id}"] span`)!;
    expect(label("marville").className).toContain("bg-accent");
    expect(label("marville").className).toContain("text-text-on-accent");
    expect(container.querySelector('[data-marker="marville"]')?.getAttribute("data-selected")).toBe("true");
    expect(label("manhattan").className).not.toContain("bg-accent");
    expect(label("manhattan").className).toContain("text-text");
  });

  it("forgets its buttons on unmount", () => {
    render();
    act(() => root.render(null));
    expect(registry.get("manhattan")).toBeUndefined();
  });
});
