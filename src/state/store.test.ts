// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { CLOSED_SUBMAP, createStore, INITIAL_STATE, isView, useAppState, type AppState } from "./store.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("createStore", () => {
  it("starts from the initial state", () => {
    expect(createStore().getSnapshot()).toEqual(INITIAL_STATE);
    expect(INITIAL_STATE).toEqual({ view: "globe", selectedId: null, hoveredId: null, submap: CLOSED_SUBMAP });
  });

  it("select, hover and setView update the snapshot", () => {
    const store = createStore();
    store.select("doomstadt");
    store.hover("limbo");
    store.setView("map");
    expect(store.getSnapshot()).toEqual({ view: "map", selectedId: "doomstadt", hoveredId: "limbo", submap: CLOSED_SUBMAP });
    store.select(null);
    store.hover(null);
    expect(store.getSnapshot()).toEqual({ view: "map", selectedId: null, hoveredId: null, submap: CLOSED_SUBMAP });
  });

  it("notifies subscribers on change and keeps the snapshot identity when nothing changes", () => {
    const store = createStore();
    const listener = vi.fn();
    store.subscribe(listener);
    const before = store.getSnapshot();
    store.setView("globe");
    store.select(null);
    expect(listener).not.toHaveBeenCalled();
    expect(store.getSnapshot()).toBe(before);
    store.select("doomstadt");
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot()).not.toBe(before);
  });

  it("opens, updates and closes the sub-map state", () => {
    const store = createStore();
    store.openSubmap();
    expect(store.getSnapshot().submap).toEqual(CLOSED_SUBMAP);

    store.select("manhattan");
    store.openSubmap({ districtId: "new-attilan", layerId: null });
    expect(store.getSnapshot().submap).toEqual({ open: true, districtId: "new-attilan", layerId: null });

    store.setSubmapLayer("below");
    expect(store.getSnapshot().submap).toEqual({ open: true, districtId: null, layerId: "below" });
    store.selectDistrict("monster-metropolis");
    expect(store.getSnapshot().submap).toEqual({ open: true, districtId: "monster-metropolis", layerId: "below" });
    store.setSubmapState({ open: true, districtId: "manhattan-616", layerId: null });
    expect(store.getSnapshot().submap).toEqual({ open: true, districtId: "manhattan-616", layerId: null });

    store.closeSubmap();
    expect(store.getSnapshot().submap).toEqual(CLOSED_SUBMAP);
    store.selectDistrict("new-attilan");
    expect(store.getSnapshot().submap).toEqual({ open: true, districtId: "new-attilan", layerId: null });
  });

  it("clears the sub-map when another domain or no domain is selected, but not on reselecting the same one", () => {
    const store = createStore();
    store.select("manhattan");
    store.openSubmap();
    store.select("manhattan");
    expect(store.getSnapshot().submap.open).toBe(true);

    store.select("doomstadt");
    expect(store.getSnapshot().submap).toEqual(CLOSED_SUBMAP);

    store.select("manhattan");
    store.openSubmap();
    store.select(null);
    expect(store.getSnapshot().submap).toEqual(CLOSED_SUBMAP);
  });

  it("normalizes an open sub-map with no selected domain away", () => {
    const store = createStore({
      selectedId: null,
      submap: { open: true, districtId: "new-attilan", layerId: "surface" },
    });
    expect(store.getSnapshot().submap).toEqual(CLOSED_SUBMAP);
  });

  it("unsubscribe stops notifications", () => {
    const store = createStore();
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    unsubscribe();
    store.select("doomstadt");
    expect(listener).not.toHaveBeenCalled();
  });

  it("stores are isolated from each other", () => {
    const a = createStore();
    const b = createStore();
    a.setView("map");
    expect(b.getSnapshot().view).toBe("globe");
  });
});

describe("isView", () => {
  it("accepts only globe and map", () => {
    expect(isView("globe")).toBe(true);
    expect(isView("map")).toBe(true);
    expect(isView("flat")).toBe(false);
    expect(isView(null)).toBe(false);
  });
});

describe("useAppState", () => {
  const selectView = (s: AppState) => s.view;

  it("renders the selected slice and re-renders on change", () => {
    const store = createStore();
    function Probe() {
      return createElement("span", null, useAppState(selectView, store));
    }
    const container = document.createElement("div");
    const root = createRoot(container);
    act(() => root.render(createElement(Probe)));
    expect(container.textContent).toBe("globe");
    act(() => store.setView("map"));
    expect(container.textContent).toBe("map");
    act(() => root.unmount());
  });
});
