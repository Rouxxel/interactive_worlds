import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlanetLoadErrorKind } from "../data/loadPlanet.ts";
import ErrorState from "./ErrorState.tsx";

// React only enables act() warnings-free rendering when this flag is set.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("ErrorState", () => {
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

  it.each<[PlanetLoadErrorKind, string]>([
    ["network", "SIGNAL LOST"],
    ["parse", "CORRUPTED TRANSMISSION"],
    ["schema", "DATA CONTRACT VIOLATION"],
  ])("shows a distinct message for %s failures", (kind, title) => {
    act(() => root.render(<ErrorState kind={kind} onRetry={() => {}} />));
    const alert = container.querySelector('[role="alert"]');
    expect(alert?.querySelector("h2")?.textContent).toBe(title);
    expect(alert?.className).toContain("border-l-accent");
  });

  it("calls onRetry from the RETRY button", () => {
    const onRetry = vi.fn();
    act(() => root.render(<ErrorState kind="network" onRetry={onRetry} />));
    const button = container.querySelector("button");
    expect(button?.textContent).toBe("RETRY");
    expect(button?.getAttribute("type")).toBe("button");
    act(() => button?.click());
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
  it.each<PlanetLoadErrorKind>(["network", "parse", "schema"])("names no world in the %s message", (kind) => {
    act(() => root.render(<ErrorState kind={kind} onRetry={() => {}} />));
    expect(container.textContent).not.toMatch(/battleworld/i);
    expect(container.querySelector('[role="alert"] p')?.textContent).toMatch(/^The world data /);
  });
});
