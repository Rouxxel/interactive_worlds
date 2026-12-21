import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import worldRaw from "../../public/data/battleworld/world.json?raw";
import { WorldManifestSchema, type WorldManifest } from "../data/schema.ts";
import { WorldManifestContext } from "../worlds/WorldContext.ts";
import Header, { type HeaderProps, splitTitle } from "./Header.tsx";

/** The shipped Battleworld manifest: with it the header must render exactly as before F-15. */
const BATTLEWORLD: WorldManifest = WorldManifestSchema.parse(JSON.parse(worldRaw));

function WithWorld({ manifest = BATTLEWORLD, ...props }: HeaderProps & { manifest?: WorldManifest | null }) {
  return (
    <WorldManifestContext value={manifest}>
      <Header {...props} />
    </WorldManifestContext>
  );
}

// React only enables act() warnings-free rendering when this flag is set.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("Header", () => {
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

  it("renders the banner landmark", () => {
    act(() => root.render(<WithWorld />));
    const header = container.querySelector("header");
    expect(header).not.toBeNull();
    // A <header> is only the implicit `banner` landmark outside sectioning content.
    expect(header?.closest("main, article, aside, nav, section")).toBeNull();
    expect(header?.getAttribute("role") ?? "banner").toBe("banner");
  });

  it("renders the manifest title as the page heading", () => {
    act(() => root.render(<WithWorld />));
    const heading = container.querySelector("header h1");
    expect(heading?.textContent).toBe("INTERACTIVE WORLDS // BATTLEWORLD");
  });

  it("renders the provided actions in the right-hand slot", () => {
    act(() => root.render(<WithWorld actions={<button type="button">GLOBE</button>} />));
    const slot = container.querySelector('[data-slot="header-actions"]');
    expect(slot?.querySelector("button")?.textContent).toBe("GLOBE");
  });

  it("keeps the corner brackets out of the accessibility tree", () => {
    act(() => root.render(<WithWorld />));
    const brackets = container.querySelectorAll('header > span[aria-hidden="true"]');
    expect(brackets).toHaveLength(4);
  });

  // F-10 regression: jsdom has no layout, so the real-browser fit (no truncation at 320-767 px)
  // is pinned through the responsive classes that produce it.
  it("steps the title size down below md so the world name is not truncated on phones", () => {
    act(() => root.render(<WithWorld />));
    const heading = container.querySelector("header h1");
    const classes = heading?.className.split(" ") ?? [];
    // 28 px display-lg (with its tracking) stays the base and the md+ size.
    expect(classes).toContain("text-display-lg");
    // Below md the size is fluid: 16 px floor at 320 px, capped at display-lg 28 px.
    expect(classes).toContain("max-md:text-[length:clamp(16px,calc(14.5vw_-_30px),28px)]");
    expect(classes.filter((c) => c.startsWith("md:text-"))).toEqual([]);
    // truncate stays only as a safety net.
    expect(classes).toContain("truncate");
    expect(classes).toContain("min-w-0");
    // The phone-only word is outside the md-only span.
    const mdOnly = heading?.querySelector("span");
    expect(mdOnly?.classList.contains("hidden")).toBe(true);
    expect(mdOnly?.classList.contains("md:inline")).toBe(true);
    expect(mdOnly?.textContent).toBe("INTERACTIVE WORLDS // ");
    expect(heading?.lastChild?.textContent).toBe("BATTLEWORLD");
  });

  it("tightens the header padding and gap below md and keeps the 48 px height", () => {
    act(() => root.render(<WithWorld />));
    const classes = container.querySelector("header")?.className.split(" ") ?? [];
    expect(classes).toEqual(
      expect.arrayContaining(["h-header", "px-space-3", "gap-space-2", "md:px-space-4", "md:gap-space-4"]),
    );
  });
  it("renders a generic title, with no world name, before the manifest has loaded", () => {
    act(() => root.render(<WithWorld manifest={null} />));
    const heading = container.querySelector("header h1");
    expect(heading?.textContent).toBe("INTERACTIVE WORLDS");
    expect(heading?.querySelector("span")).toBeNull();
  });

  it("takes the title from whichever manifest is provided", () => {
    act(() => root.render(<WithWorld manifest={{ ...BATTLEWORLD, title: "INTERACTIVE WORLDS // SAMPLE" }} />));
    const heading = container.querySelector("header h1");
    expect(heading?.querySelector("span")?.textContent).toBe("INTERACTIVE WORLDS // ");
    expect(heading?.lastChild?.textContent).toBe("SAMPLE");
  });

  it("splitTitle cuts at the last // and keeps a title without one whole", () => {
    expect(splitTitle("A // B // C")).toEqual({ prefix: "A // B // ", short: "C" });
    expect(splitTitle("PLAIN")).toEqual({ prefix: "", short: "PLAIN" });
  });
});
