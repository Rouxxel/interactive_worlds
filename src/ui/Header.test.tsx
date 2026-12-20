import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Header from "./Header.tsx";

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
    act(() => root.render(<Header />));
    const header = container.querySelector("header");
    expect(header).not.toBeNull();
    // A <header> is only the implicit `banner` landmark outside sectioning content.
    expect(header?.closest("main, article, aside, nav, section")).toBeNull();
    expect(header?.getAttribute("role") ?? "banner").toBe("banner");
  });

  it("renders the title as the page heading", () => {
    act(() => root.render(<Header />));
    const heading = container.querySelector("header h1");
    expect(heading?.textContent).toBe("INTERACTIVE WORLDS // BATTLEWORLD");
  });

  it("renders the provided actions in the right-hand slot", () => {
    act(() => root.render(<Header actions={<button type="button">GLOBE</button>} />));
    const slot = container.querySelector('[data-slot="header-actions"]');
    expect(slot?.querySelector("button")?.textContent).toBe("GLOBE");
  });

  it("keeps the corner brackets out of the accessibility tree", () => {
    act(() => root.render(<Header />));
    const brackets = container.querySelectorAll('header > span[aria-hidden="true"]');
    expect(brackets).toHaveLength(4);
  });
});
