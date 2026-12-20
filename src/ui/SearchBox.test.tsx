import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PlanetDataContext } from "../App.tsx";
import type { PlanetData } from "../data/schema.ts";
import { createStore, type AppStore } from "../state/store.ts";
import Header from "./Header.tsx";
import SearchBox, { NO_RESULTS_TEXT, SEARCH_PLACEHOLDER, type SearchBoxDomain } from "./SearchBox.tsx";

// React only enables act() warnings-free rendering when this flag is set.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DOMAINS: SearchBoxDomain[] = [
  { id: "valley-of-doom", name: "Valley of Doom", legendNumber: 6 },
  { id: "kun-lun", name: "K'un Lun", legendNumber: 11 },
  { id: "doomgard", name: "Doomgard", legendNumber: 14 },
  { id: "doomstadt", name: "Doomstadt", legendNumber: 19 },
  { id: "latveria", name: "Latvéria", legendNumber: 40 },
];

/** Sets a controlled input's value the way a user edit does, so React's onChange fires. */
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

describe("SearchBox", () => {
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
  });

  const render = () => act(() => root.render(<SearchBox domains={DOMAINS} store={store} />));
  const input = () => container.querySelector<HTMLInputElement>('input[role="combobox"]')!;
  const listbox = () => container.querySelector<HTMLUListElement>('[role="listbox"]')!;
  const options = () => [...container.querySelectorAll<HTMLLIElement>('[role="option"]')];
  const optionNames = () => options().map((option) => option.querySelector("span")?.textContent);

  it("renders an ARIA 1.2 combobox wired to its listbox", () => {
    render();
    const field = input();
    expect(field.getAttribute("placeholder")).toBe(SEARCH_PLACEHOLDER);
    expect(field.getAttribute("aria-autocomplete")).toBe("list");
    expect(field.getAttribute("aria-controls")).toBe(listbox().id);
    expect(field.getAttribute("aria-expanded")).toBe("false");
    expect(field.hasAttribute("aria-activedescendant")).toBe(false);
    expect(listbox().hidden).toBe(true);
    expect(field.className).toContain("h-9"); // 36 px (AESTHETICS §5)
  });

  it("lists matches in search order and sets aria-expanded", () => {
    render();
    typeInto(input(), "doom");
    expect(input().getAttribute("aria-expanded")).toBe("true");
    expect(listbox().hidden).toBe(false);
    expect(optionNames()).toEqual(["Doomgard", "Doomstadt", "Valley of Doom"]);
    expect(options().every((option) => option.getAttribute("aria-selected") === "false")).toBe(true);
  });

  it("moves the active option with ArrowDown/ArrowUp, wrapping, via aria-activedescendant", () => {
    render();
    typeInto(input(), "doom");
    const field = input();
    const active = () => field.getAttribute("aria-activedescendant");

    expect(press(field, "ArrowDown").defaultPrevented).toBe(true);
    expect(active()).toBe(options()[0].id);
    expect(options()[0].getAttribute("aria-selected")).toBe("true");

    press(field, "ArrowDown");
    press(field, "ArrowDown");
    expect(active()).toBe(options()[2].id);
    press(field, "ArrowDown");
    expect(active()).toBe(options()[0].id);
    press(field, "ArrowUp");
    expect(active()).toBe(options()[2].id);
    expect(options()[2].getAttribute("aria-selected")).toBe("true");
    expect(options()[0].getAttribute("aria-selected")).toBe("false");
  });

  it("Enter selects the active option, fills the field and closes the list", () => {
    render();
    typeInto(input(), "doom");
    press(input(), "ArrowDown");
    press(input(), "ArrowDown");
    press(input(), "Enter");
    expect(store.getSnapshot().selectedId).toBe("doomstadt");
    expect(input().value).toBe("Doomstadt");
    expect(input().getAttribute("aria-expanded")).toBe("false");
    expect(input().hasAttribute("aria-activedescendant")).toBe(false);
    expect(listbox().hidden).toBe(true);
  });

  it("Enter with no active option selects the first match", () => {
    render();
    typeInto(input(), "KUN");
    press(input(), "Enter");
    expect(store.getSnapshot().selectedId).toBe("kun-lun");
  });

  it("matches ignoring diacritics", () => {
    render();
    typeInto(input(), "latveria");
    expect(optionNames()).toEqual(["Latvéria"]);
  });

  it("clicking an option selects it", () => {
    render();
    typeInto(input(), "doom");
    act(() => options()[2].click());
    expect(store.getSnapshot().selectedId).toBe("valley-of-doom");
    expect(listbox().hidden).toBe(true);
  });

  it("Escape closes the list, and a second Escape clears the field", () => {
    render();
    typeInto(input(), "doom");
    press(input(), "ArrowDown");
    press(input(), "Escape");
    expect(input().getAttribute("aria-expanded")).toBe("false");
    expect(input().hasAttribute("aria-activedescendant")).toBe(false);
    expect(input().value).toBe("doom");
    expect(store.getSnapshot().selectedId).toBeNull();
    press(input(), "Escape");
    expect(input().value).toBe("");
  });

  it("shows NO MATCHING DOMAINS for a query without results", () => {
    render();
    typeInto(input(), "wakanda");
    expect(options()).toHaveLength(0);
    expect(input().getAttribute("aria-expanded")).toBe("false");
    const status = container.querySelector('[data-slot="search-status"]');
    expect(status?.getAttribute("aria-live")).toBe("polite");
    expect(status?.textContent).toBe(NO_RESULTS_TEXT);
    press(input(), "Enter");
    expect(store.getSnapshot().selectedId).toBeNull();
  });

  it("returns no list for an empty query", () => {
    render();
    typeInto(input(), "doom");
    typeInto(input(), "");
    expect(options()).toHaveLength(0);
    expect(input().getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector('[data-slot="search-status"]')?.textContent).toBe("");
  });

  it("focuses the field on / from the page, but not while typing in another field", () => {
    render();
    const other = document.createElement("textarea");
    document.body.appendChild(other);
    try {
      other.focus();
      expect(press(other, "/").defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(other);

      const editable = document.createElement("div");
      editable.setAttribute("contenteditable", "true");
      const inner = document.createElement("span");
      editable.appendChild(inner);
      document.body.appendChild(editable);
      expect(press(inner, "/").defaultPrevented).toBe(false);
      editable.remove();

      other.blur();
      expect(press(document.body, "/").defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(input());
    } finally {
      other.remove();
    }
  });

  it("offers a 44 px trigger button that reveals and focuses the field below md", () => {
    render();
    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="Search domains"]')!;
    expect(trigger.className).toContain("size-11");
    expect(trigger.className).toContain("md:hidden");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    act(() => trigger.click());
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(input());
  });
});

describe("Header search mount", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("renders no search box until the planet data is provided", () => {
    act(() => root.render(<Header />));
    expect(container.querySelector('[role="combobox"]')).toBeNull();
  });

  it("mounts the search box before the view toggle once data is available", () => {
    const data = { domains: DOMAINS, byId: new Map(), features: { type: "FeatureCollection", features: [] } };
    act(() =>
      root.render(
        <PlanetDataContext value={data as unknown as PlanetData}>
          <Header />
        </PlanetDataContext>,
      ),
    );
    const slot = container.querySelector('[data-slot="header-actions"]');
    const search = slot?.querySelector('[data-slot="search"]');
    expect(search?.querySelector('[role="combobox"]')).not.toBeNull();
    expect(search?.nextElementSibling?.getAttribute("role")).toBe("radiogroup");
  });
});
