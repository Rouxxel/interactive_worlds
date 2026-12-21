// DomainList (PRD §2 accessible domain list) against the real Battleworld pack, read with a
// Vite `?raw` import so the test stays inside the app tsconfig.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import domainsRaw from "../../public/data/battleworld/domains.json?raw";
import worldRaw from "../../public/data/battleworld/world.json?raw";
import { PlanetDataContext } from "../App.tsx";
import { DomainsFileSchema, WorldManifestSchema, type PlanetData, type WorldManifest } from "../data/schema.ts";
import { createStore, type AppStore } from "../state/store.ts";
import { WorldManifestContext } from "../worlds/WorldContext.ts";
import DomainList, { LIST_OPEN_QUERY, NO_MATCHES_TEXT, RUMOURED_HEADING } from "./DomainList.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const domains = DomainsFileSchema.parse(JSON.parse(domainsRaw)).domains;
const PLANET: PlanetData = {
  domains,
  byId: new Map(domains.map((domain) => [domain.id, domain])),
  features: { type: "FeatureCollection", features: [] },
};
const MANIFEST: WorldManifest = WorldManifestSchema.parse(JSON.parse(worldRaw));
const collator = new Intl.Collator("en", { sensitivity: "base", numeric: true });

function typeInto(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function press(target: Element, key: string) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

describe("DomainList", () => {
  let container: HTMLDivElement;
  let root: Root;
  let store: AppStore;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    store = createStore();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  const render = (defaultOpen?: boolean) =>
    act(() =>
      root.render(
        <PlanetDataContext value={PLANET}>
          <DomainList store={store} defaultOpen={defaultOpen} />
        </PlanetDataContext>,
      ),
    );
  const nav = () => container.querySelector<HTMLElement>('nav[aria-label="Domains"]')!;
  const toggle = () => container.querySelector<HTMLButtonElement>('button[aria-label="Domain list"]')!;
  const filter = () => container.querySelector<HTMLInputElement>('input[aria-label="Filter domains"]')!;
  const rows = () => [...container.querySelectorAll<HTMLButtonElement>("button[data-domain-id]")];
  const rowNames = () => rows().map((row) => row.querySelector("span:last-child")?.textContent);
  const row = (id: string) => rows().find((button) => button.dataset.domainId === id)!;

  it("is a Domains nav listing all 41 domains alphabetically, each with #<n> and its name", () => {
    render(true);
    expect(nav()).not.toBeNull();
    expect(rows()).toHaveLength(41);
    const expected = [...domains].map((domain) => domain.name).sort(collator.compare);
    expect(rowNames()).toEqual(expected);
    const doomstadt = domains.find((domain) => domain.id === "doomstadt")!;
    expect(row("doomstadt").querySelector("span")?.textContent).toBe(`#${doomstadt.legendNumber}`);
    expect(row("doomstadt").querySelector("span")?.className).toContain("font-mono");
  });

  it("narrows the rows as the filter is typed, diacritic- and case-insensitively, and restores them", () => {
    render(true);
    typeInto(filter(), "DOOM");
    const names = rowNames();
    expect(names.length).toBeGreaterThan(0);
    expect(names.length).toBeLessThan(41);
    expect(names).toContain("Doomstadt");
    expect(names.every((name) => name?.toLowerCase().includes("doom"))).toBe(true);

    typeInto(filter(), "zzzz");
    expect(rows()).toHaveLength(0);
    expect(container.textContent).toContain(NO_MATCHES_TEXT);

    press(filter(), "Escape");
    expect(filter().value).toBe("");
    expect(rows()).toHaveLength(41);
  });

  it("selects a row with Enter, Space and click", () => {
    render(true);
    const enter = press(row("doomstadt"), "Enter");
    expect(enter.defaultPrevented).toBe(true);
    expect(store.getSnapshot().selectedId).toBe("doomstadt");

    press(row("utopolis"), " ");
    expect(store.getSnapshot().selectedId).toBe("utopolis");

    act(() => row("greenland").click());
    expect(store.getSnapshot().selectedId).toBe("greenland");
  });

  it("moves aria-current and the accent bar with the selection, wherever it comes from", () => {
    render(true);
    expect(rows().some((button) => button.hasAttribute("aria-current"))).toBe(false);

    act(() => store.select("doomstadt"));
    expect(row("doomstadt").getAttribute("aria-current")).toBe("true");
    expect(row("doomstadt").className).toContain("border-accent");
    expect(rows().filter((button) => button.hasAttribute("aria-current"))).toHaveLength(1);

    press(row("utopolis"), "Enter");
    expect(row("utopolis").getAttribute("aria-current")).toBe("true");
    expect(row("doomstadt").hasAttribute("aria-current")).toBe(false);
    expect(row("doomstadt").className).toContain("border-transparent");

    act(() => store.select(null));
    expect(rows().some((button) => button.hasAttribute("aria-current"))).toBe(false);
  });

  it("collapses and expands through the toggle, which tracks aria-expanded and aria-controls", () => {
    render(true);
    const body = document.getElementById(toggle().getAttribute("aria-controls")!)!;
    expect(body).not.toBeNull();
    expect(body.contains(filter())).toBe(true);
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    expect(body.hidden).toBe(false);

    act(() => toggle().click());
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(body.hidden).toBe(true);
    expect(toggle().className).toContain("size-11"); // the collapsed panel is just a 44 px toggle

    act(() => toggle().click());
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    expect(body.hidden).toBe(false);
  });

  it("starts open at ≥ 1024 px and collapsed below", () => {
    const stubWidth = (wide: boolean) =>
      vi.stubGlobal(
        "matchMedia",
        (query: string) =>
          ({
            matches: wide && query === LIST_OPEN_QUERY,
            media: query,
            addEventListener: () => {},
            removeEventListener: () => {},
          }) as unknown as MediaQueryList,
      );
    stubWidth(false);
    render();
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(rows().every((button) => button.closest("[hidden]") !== null)).toBe(true);
    act(() => root.unmount());

    root = createRoot(container);
    stubWidth(true);
    render();
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
  });

  it("keeps no role=status element mounted", () => {
    render(true);
    typeInto(filter(), "doom");
    expect(container.querySelector('[role="status"]')).toBeNull();
  });

  describe("rumoured regions", () => {
    const renderWithManifest = (manifest: WorldManifest | null) =>
      act(() =>
        root.render(
          <WorldManifestContext value={manifest}>
            <PlanetDataContext value={PLANET}>
              <DomainList store={store} defaultOpen />
            </PlanetDataContext>
          </WorldManifestContext>,
        ),
      );
    const group = () => container.querySelector<HTMLElement>("[data-rumoured]");

    it("lists the manifest's rumoured regions after the domains, as plain text", () => {
      renderWithManifest(MANIFEST);
      const section = group();
      expect(section).not.toBeNull();
      const heading = section!.querySelector("h3");
      expect(heading?.textContent).toBe(RUMOURED_HEADING);
      const list = section!.querySelector("ul");
      expect(list?.getAttribute("aria-labelledby")).toBe(heading?.id);
      const names = [...section!.querySelectorAll("li")].map((li) => li.firstElementChild?.textContent);
      expect(names).toEqual(MANIFEST.rumouredRegions?.map((region) => region.name));
      expect(names).toHaveLength(6);

      // After the domain rows, and never focusable or selectable.
      const results = container.querySelector('ul[aria-label="Domain results"]')!;
      expect(results.compareDocumentPosition(section!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(section!.querySelector("button, a, input, [tabindex], [role=option]")).toBeNull();
      expect(section!.querySelector("[data-domain-id]")).toBeNull();
    });

    it("hides the group while a filter is typed", () => {
      renderWithManifest(MANIFEST);
      typeInto(filter(), "doom");
      expect(group()).toBeNull();
      typeInto(filter(), "");
      expect(group()).not.toBeNull();
    });

    it("renders no group without a manifest or without rumoured regions", () => {
      renderWithManifest(null);
      expect(group()).toBeNull();
      expect(container.textContent).not.toContain(RUMOURED_HEADING);
      renderWithManifest({ ...MANIFEST, rumouredRegions: undefined });
      expect(group()).toBeNull();
    });
  });
});
