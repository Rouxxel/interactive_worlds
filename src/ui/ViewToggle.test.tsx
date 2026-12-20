import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createStore, type AppStore } from "../state/store.ts";
import ViewToggle from "./ViewToggle.tsx";

// React only enables act() warnings-free rendering when this flag is set.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("ViewToggle", () => {
  let container: HTMLDivElement;
  let root: Root;
  let store: AppStore;

  const group = () => container.querySelector<HTMLElement>('[role="radiogroup"]');
  const radio = (view: "globe" | "map") =>
    container.querySelector<HTMLButtonElement>(`[role="radio"][data-view="${view}"]`);
  const press = (key: string) =>
    act(() => {
      document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    });

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    store = createStore();
    act(() => root.render(<ViewToggle store={store} />));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("is a labelled radio group with GLOBE and MAP, globe checked by default", () => {
    expect(group()?.getAttribute("aria-label")).toBe("View");
    const radios = [...container.querySelectorAll('[role="radio"]')];
    expect(radios.map((element) => element.textContent)).toEqual(["GLOBE", "MAP"]);
    expect(radio("globe")?.getAttribute("aria-checked")).toBe("true");
    expect(radio("map")?.getAttribute("aria-checked")).toBe("false");
  });

  it("uses a roving tabindex: only the checked segment is in the tab order", () => {
    expect(radio("globe")?.tabIndex).toBe(0);
    expect(radio("map")?.tabIndex).toBe(-1);
    act(() => store.setView("map"));
    expect(radio("globe")?.tabIndex).toBe(-1);
    expect(radio("map")?.tabIndex).toBe(0);
  });

  it("switches views with the arrow keys alone, moving focus with the selection and wrapping", () => {
    act(() => radio("globe")?.focus());

    press("ArrowRight");
    expect(store.getSnapshot().view).toBe("map");
    expect(document.activeElement).toBe(radio("map"));
    expect(radio("map")?.getAttribute("aria-checked")).toBe("true");
    expect(radio("globe")?.getAttribute("aria-checked")).toBe("false");

    press("ArrowLeft");
    expect(store.getSnapshot().view).toBe("globe");
    expect(document.activeElement).toBe(radio("globe"));

    // Wraps around in both directions; ↑/↓ behave like ←/→.
    press("ArrowLeft");
    expect(store.getSnapshot().view).toBe("map");
    press("ArrowDown");
    expect(store.getSnapshot().view).toBe("globe");
    press("ArrowUp");
    expect(store.getSnapshot().view).toBe("map");
  });

  it("ignores other keys", () => {
    act(() => radio("globe")?.focus());
    press("a");
    press("Tab");
    expect(store.getSnapshot().view).toBe("globe");
  });

  it("selects a segment on click (and on Enter/Space, which buttons turn into clicks)", () => {
    act(() => radio("map")?.click());
    expect(store.getSnapshot().view).toBe("map");
    act(() => radio("globe")?.click());
    expect(store.getSnapshot().view).toBe("globe");
  });

  it("fills only the checked segment with accent and text-on-accent", () => {
    const chip = (view: "globe" | "map") => radio(view)?.querySelector("span");
    expect(chip("globe")?.className).toContain("bg-accent");
    expect(chip("globe")?.className).toContain("text-text-on-accent");
    expect(chip("map")?.className).not.toContain("bg-accent");
  });
});
