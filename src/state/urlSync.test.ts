// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { createStore } from "./store.ts";
import type { WorldSlug } from "../worlds/registry.ts";
import { resolveWorld, startUrlSync } from "./urlSync.ts";

const VALID = new Set(["doomstadt", "limbo", "the-shield"]);

let replaceSpy: MockInstance<History["replaceState"]>;
let pushSpy: MockInstance<History["pushState"]>;

/** Sets the test URL; the call is cleared from the spy so only startUrlSync's writes count. */
function setUrl(search: string): void {
  window.history.replaceState(null, "", `/${search}`);
  replaceSpy?.mockClear();
}

describe("startUrlSync", () => {
  let stop: (() => void) | undefined;

  beforeEach(() => {
    window.history.replaceState(null, "", "/");
    replaceSpy = vi.spyOn(window.history, "replaceState");
    pushSpy = vi.spyOn(window.history, "pushState");
  });

  afterEach(() => {
    stop?.();
    stop = undefined;
    vi.restoreAllMocks();
  });

  it("applies ?view=map&domain=<valid> at startup and keeps the URL", () => {
    setUrl("?view=map&domain=doomstadt");
    const store = createStore();
    stop = startUrlSync(store, VALID);
    expect(store.getSnapshot()).toMatchObject({ view: "map", selectedId: "doomstadt" });
    const params = new URLSearchParams(window.location.search);
    expect(params.get("view")).toBe("map");
    expect(params.get("domain")).toBe("doomstadt");
  });

  it("removes an unknown domain from the URL without selecting it", () => {
    setUrl("?domain=not-a-domain&view=map");
    const store = createStore();
    stop = startUrlSync(store, VALID);
    expect(store.getSnapshot().selectedId).toBeNull();
    expect(window.location.search).toBe("?view=map");
    expect(replaceSpy).toHaveBeenCalled();
  });

  it("treats an unknown view as globe and drops it from the URL", () => {
    setUrl("?view=flat&domain=limbo");
    const store = createStore({ view: "map" });
    stop = startUrlSync(store, VALID);
    expect(store.getSnapshot()).toMatchObject({ view: "globe", selectedId: "limbo" });
    expect(window.location.search).toBe("?domain=limbo");
  });

  it("does not write the URL at startup when it is already canonical", () => {
    setUrl("?domain=limbo");
    stop = startUrlSync(createStore(), VALID);
    expect(replaceSpy).not.toHaveBeenCalled();
  });

  it("select and setView update the URL via replaceState", () => {
    const store = createStore();
    stop = startUrlSync(store, VALID);
    const historyLength = window.history.length;

    store.select("the-shield");
    expect(window.location.search).toBe("?domain=the-shield");
    store.setView("map");
    expect(new URLSearchParams(window.location.search).get("view")).toBe("map");
    expect(new URLSearchParams(window.location.search).get("domain")).toBe("the-shield");
    store.select(null);
    expect(window.location.search).toBe("?view=map");

    expect(replaceSpy).toHaveBeenCalledTimes(3);
    expect(pushSpy).not.toHaveBeenCalled();
    expect(window.history.length).toBe(historyLength);
  });

  it("choosing globe produces no view parameter", () => {
    setUrl("?view=map&domain=doomstadt");
    const store = createStore();
    stop = startUrlSync(store, VALID);
    store.setView("globe");
    expect(new URLSearchParams(window.location.search).has("view")).toBe(false);
    expect(window.location.search).toBe("?domain=doomstadt");
  });

  it("ignores hover changes", () => {
    const store = createStore();
    stop = startUrlSync(store, VALID);
    store.hover("limbo");
    expect(replaceSpy).not.toHaveBeenCalled();
    expect(window.location.search).toBe("");
  });

  it("preserves unrelated query params and the hash", () => {
    setUrl("?debug=1&domain=zzz#info");
    const store = createStore();
    stop = startUrlSync(store, VALID);
    expect(window.location.search).toBe("?debug=1");
    store.select("limbo");
    expect(window.location.search).toBe("?debug=1&domain=limbo");
    expect(window.location.hash).toBe("#info");
  });

  it("the stop function unsubscribes", () => {
    const store = createStore();
    const stopSync = startUrlSync(store, VALID);
    stopSync();
    store.select("doomstadt");
    store.setView("map");
    expect(window.location.search).toBe("");
    expect(replaceSpy).not.toHaveBeenCalled();
  });

  it("never calls pushState", () => {
    setUrl("?domain=bogus&view=bogus");
    const store = createStore();
    stop = startUrlSync(store, VALID);
    store.select("doomstadt");
    store.setView("map");
    store.setView("globe");
    expect(pushSpy).not.toHaveBeenCalled();
    expect(replaceSpy.mock.calls.length).toBeGreaterThan(0);
  });
  it("applies the world's defaultView when the URL has none, and never writes it", () => {
    setUrl("?domain=limbo");
    const store = createStore();
    stop = startUrlSync(store, VALID, { defaultView: "map" });
    expect(store.getSnapshot().view).toBe("map");
    expect(replaceSpy).not.toHaveBeenCalled();
    store.setView("globe");
    expect(window.location.search).toBe("?domain=limbo&view=globe");
    store.setView("map");
    expect(window.location.search).toBe("?domain=limbo");
  });

  it("omits the default world and writes a non-default one", () => {
    setUrl("?world=battleworld&domain=limbo");
    stop = startUrlSync(createStore(), VALID, { world: "battleworld" });
    expect(window.location.search).toBe("?domain=limbo");
    stop();
    // A second registered world is simulated: the registry lists real worlds only.
    stop = startUrlSync(createStore(), VALID, { world: "sample" as WorldSlug });
    expect(window.location.search).toBe("?domain=limbo&world=sample");
  });
});

describe("resolveWorld", () => {
  let replaceSpy: MockInstance<History["replaceState"]>;

  beforeEach(() => {
    window.history.replaceState(null, "", "/");
    replaceSpy = vi.spyOn(window.history, "replaceState");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function at(url: string): void {
    window.history.replaceState(null, "", url);
    replaceSpy.mockClear();
  }

  it("returns the default world without touching a URL that has no ?world=", () => {
    at("/?domain=limbo");
    expect(resolveWorld()).toBe("battleworld");
    expect(replaceSpy).not.toHaveBeenCalled();
  });

  it("selects ?world=battleworld and omits the default from the URL", () => {
    at("/?world=battleworld&view=map#info");
    expect(resolveWorld()).toBe("battleworld");
    expect(window.location.search).toBe("?view=map");
    expect(window.location.hash).toBe("#info");
  });

  it("drops an unknown slug with replaceState and falls back to the default", () => {
    at("/?debug=1&world=nope&domain=limbo#x");
    const pushSpy = vi.spyOn(window.history, "pushState");
    expect(resolveWorld()).toBe("battleworld");
    expect(window.location.search).toBe("?debug=1&domain=limbo");
    expect(window.location.hash).toBe("#x");
    expect(replaceSpy).toHaveBeenCalledTimes(1);
    expect(pushSpy).not.toHaveBeenCalled();
  });
});
