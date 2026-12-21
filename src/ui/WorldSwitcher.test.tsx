import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worldRaw from "../../public/data/battleworld/world.json?raw";
import { WorldManifestSchema, type WorldManifest } from "../data/schema.ts";
import { WORLDS } from "../worlds/registry.ts";
import { WorldManifestContext } from "../worlds/WorldContext.ts";
import Header from "./Header.tsx";
import WorldSwitcher, { REGISTERED_WORLDS, worldUrl, type WorldOption, type WorldSwitcherProps } from "./WorldSwitcher.tsx";

const BATTLEWORLD: WorldManifest = WorldManifestSchema.parse(JSON.parse(worldRaw));

/** The production world plus an injected fixture world: the two-world case the switcher exists for. */
const TWO_WORLDS: readonly WorldOption[] = [
  { slug: "battleworld", name: "BATTLEWORLD" },
  { slug: "sample", name: "SAMPLE WORLD" },
];

// React only enables act() warnings-free rendering when this flag is set.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function setUrl(url: string) {
  window.history.replaceState(null, "", url);
}

function press(target: Element, key: string) {
  act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

describe("WorldSwitcher", () => {
  let container: HTMLDivElement;
  let root: Root;
  let navigate: ReturnType<typeof vi.fn<(url: string) => void>>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    navigate = vi.fn<(url: string) => void>();
    setUrl("/");
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    setUrl("/");
  });

  function render(props: WorldSwitcherProps = {}, manifest: WorldManifest | null = BATTLEWORLD) {
    act(() =>
      root.render(
        <WorldManifestContext value={manifest}>
          <WorldSwitcher worlds={TWO_WORLDS} navigate={navigate} {...props} />
        </WorldManifestContext>,
      ),
    );
  }

  const button = () => container.querySelector<HTMLButtonElement>('[data-slot="world-switcher"] button');
  const menu = () => container.querySelector<HTMLUListElement>('[role="menu"]');
  const item = (slug: string) => container.querySelector<HTMLLIElement>(`[role="menuitemradio"][data-world="${slug}"]`);

  describe("with one registered world", () => {
    it("is the production registry today", () => {
      expect(WORLDS).toHaveLength(1);
      expect(REGISTERED_WORLDS).toEqual([{ slug: "battleworld", name: "Battleworld" }]);
    });

    it("renders nothing by default", () => {
      render({ worlds: undefined });
      expect(container.innerHTML).toBe("");
    });

    it("renders nothing for an explicit single-world list", () => {
      render({ worlds: [TWO_WORLDS[0]] });
      expect(container.innerHTML).toBe("");
    });

    it("adds nothing to the header", () => {
      act(() =>
        root.render(
          <WorldManifestContext value={BATTLEWORLD}>
            <Header />
          </WorldManifestContext>,
        ),
      );
      expect(container.querySelector('[data-slot="world-switcher"]')).toBeNull();
      expect(container.querySelector('[aria-haspopup="menu"]')).toBeNull();
    });
  });

  describe("with two worlds", () => {
    it("is a labelled menu button showing the current world's manifest name", () => {
      render();
      const trigger = button();
      expect(trigger).not.toBeNull();
      expect(trigger?.getAttribute("aria-haspopup")).toBe("menu");
      expect(trigger?.getAttribute("aria-expanded")).toBe("false");
      expect(trigger?.getAttribute("aria-label")).toBe(`World: ${BATTLEWORLD.name}`);
      expect(trigger?.textContent).toBe(BATTLEWORLD.name);
      expect(trigger?.getAttribute("aria-controls")).toBe(menu()?.id);
      expect(menu()?.getAttribute("aria-labelledby")).toBe(trigger?.id);
      expect(menu()?.hidden).toBe(true);
    });

    it("has 44 px targets and a visible focus ring", () => {
      render();
      expect(button()?.className).toContain("h-11");
      expect(button()?.className).toContain("min-w-11");
      expect(button()?.innerHTML).toContain("group-focus-visible:outline-ring");
      act(() => button()?.click());
      for (const world of TWO_WORLDS) expect(item(world.slug)?.className).toContain("min-h-11");
    });

    it("names the current world from ?world= and falls back to the option name without a manifest", () => {
      setUrl("/?world=sample");
      render({}, null);
      expect(button()?.textContent).toBe("SAMPLE WORLD");
      act(() => button()?.click());
      expect(item("sample")?.getAttribute("aria-checked")).toBe("true");
      expect(item("battleworld")?.getAttribute("aria-checked")).toBe("false");
    });

    it("treats an unknown ?world= as the default world", () => {
      setUrl("/?world=nowhere");
      render();
      expect(button()?.textContent).toBe(BATTLEWORLD.name);
    });

    it("opens on click and picking another world navigates to it, dropping domain and keeping a valid view", () => {
      setUrl("/?view=map&domain=latveria#x");
      render();
      act(() => button()?.click());
      expect(button()?.getAttribute("aria-expanded")).toBe("true");
      expect(menu()?.hidden).toBe(false);
      act(() => item("sample")?.click());
      expect(navigate).toHaveBeenCalledExactlyOnceWith("/?view=map&world=sample#x");
      expect(menu()?.hidden).toBe(true);
    });

    it("omits ?world= when switching back to the default world", () => {
      setUrl("/?world=sample&domain=a");
      render();
      act(() => button()?.click());
      act(() => item("battleworld")?.click());
      expect(navigate).toHaveBeenCalledExactlyOnceWith("/");
    });

    it("picking the current world only closes the menu", () => {
      render();
      act(() => button()?.click());
      act(() => item("battleworld")?.click());
      expect(navigate).not.toHaveBeenCalled();
      expect(menu()?.hidden).toBe(true);
    });

    it("is keyboard operable (menu-button pattern)", () => {
      render();
      const trigger = button() as HTMLButtonElement;
      act(() => trigger.focus());

      // ArrowDown opens on the current world.
      press(trigger, "ArrowDown");
      expect(trigger.getAttribute("aria-expanded")).toBe("true");
      expect(document.activeElement).toBe(item("battleworld"));

      // Arrows move and wrap; Home/End jump.
      press(document.activeElement as Element, "ArrowDown");
      expect(document.activeElement).toBe(item("sample"));
      press(document.activeElement as Element, "ArrowDown");
      expect(document.activeElement).toBe(item("battleworld"));
      press(document.activeElement as Element, "ArrowUp");
      expect(document.activeElement).toBe(item("sample"));
      press(document.activeElement as Element, "Home");
      expect(document.activeElement).toBe(item("battleworld"));
      press(document.activeElement as Element, "End");
      expect(document.activeElement).toBe(item("sample"));

      // Escape closes and returns focus to the button.
      press(document.activeElement as Element, "Escape");
      expect(trigger.getAttribute("aria-expanded")).toBe("false");
      expect(document.activeElement).toBe(trigger);
      expect(navigate).not.toHaveBeenCalled();

      // ArrowUp opens on the last world; Enter picks it.
      press(trigger, "ArrowUp");
      expect(document.activeElement).toBe(item("sample"));
      press(document.activeElement as Element, "Enter");
      expect(navigate).toHaveBeenCalledExactlyOnceWith("/?world=sample");
      expect(document.activeElement).toBe(trigger);
    });

    it("opens with Enter and Space and picks with Space", () => {
      render();
      const trigger = button() as HTMLButtonElement;
      act(() => trigger.focus());
      press(trigger, "Enter");
      expect(menu()?.hidden).toBe(false);
      press(document.activeElement as Element, "Escape");
      press(trigger, " ");
      expect(menu()?.hidden).toBe(false);
      press(document.activeElement as Element, "ArrowDown");
      press(document.activeElement as Element, " ");
      expect(navigate).toHaveBeenCalledExactlyOnceWith("/?world=sample");
    });

    it("closes when focus leaves the switcher", () => {
      const outside = document.createElement("button");
      document.body.appendChild(outside);
      render();
      act(() => button()?.click());
      expect(menu()?.hidden).toBe(false);
      act(() => outside.focus());
      expect(menu()?.hidden).toBe(true);
      outside.remove();
    });
  });
});

describe("worldUrl", () => {
  const base = "http://localhost/";

  it("sets ?world= for a non-default world and omits it for the default", () => {
    expect(worldUrl("sample", `${base}?world=battleworld`)).toBe("/?world=sample");
    expect(worldUrl("battleworld", `${base}?world=sample`)).toBe("/");
  });

  it("drops domain, drops an invalid view, keeps a valid view, unrelated params and the hash", () => {
    expect(worldUrl("sample", `${base}?domain=a&view=map&debug=1#h`)).toBe("/?view=map&debug=1&world=sample#h");
    expect(worldUrl("sample", `${base}?view=space`)).toBe("/?world=sample");
  });
});
