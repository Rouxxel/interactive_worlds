import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorldManifest } from "../data/schema.ts";
import { WorldManifestContext } from "../worlds/WorldContext.ts";
import LoadingState, { BOOT_CHAR_MS, BOOT_LINE_ACQUIRING, bootLineDomains } from "./LoadingState.tsx";

// React only enables act() warnings-free rendering when this flag is set.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function mockReducedMotion(reduce: boolean): void {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({ matches: reduce && query === "(prefers-reduced-motion: reduce)", media: query })),
  );
}

describe("LoadingState", () => {
  let container: HTMLDivElement;
  let root: Root;
  const line = (index: number) => container.querySelector(`[data-boot-line="${index}"]`)?.textContent;

  beforeEach(() => {
    vi.useFakeTimers();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("types both lines within 1.2 s", () => {
    mockReducedMotion(false);
    act(() => root.render(<LoadingState domainCount={null} />));
    expect(line(0)).toBe("");
    act(() => vi.advanceTimersByTime(BOOT_CHAR_MS * 5));
    expect(line(0)).toBe(BOOT_LINE_ACQUIRING.slice(0, 5));

    act(() => root.render(<LoadingState domainCount={41} />));
    act(() => vi.advanceTimersByTime(1200 - BOOT_CHAR_MS * 5));
    expect(line(0)).toBe(BOOT_LINE_ACQUIRING);
    expect(line(1)).toBe("DOMAINS: 41");
  });

  it("finishes the whole sequence in at most 1.2 s", () => {
    const chars = BOOT_LINE_ACQUIRING.length + bootLineDomains(41).length;
    expect(chars * BOOT_CHAR_MS).toBeLessThanOrEqual(1200);
  });

  it("shows the lines instantly under reduced motion", () => {
    mockReducedMotion(true);
    act(() => root.render(<LoadingState domainCount={41} />));
    expect(container.querySelector('[role="status"]')?.getAttribute("data-typing")).toBe("false");
    expect(line(0)).toBe(BOOT_LINE_ACQUIRING);
    expect(line(1)).toBe("DOMAINS: 41");
  });

  it("exposes the full status text to screen readers and hides the typed copy", () => {
    act(() => root.render(<LoadingState domainCount={41} />));
    const status = container.querySelector('[role="status"]');
    expect(status?.querySelector(".sr-only")?.textContent).toBe(`${BOOT_LINE_ACQUIRING}. DOMAINS: 41`);
    expect(status?.querySelector('[aria-hidden="true"]')).not.toBeNull();
  });
  it("falls back to a generic boot line, with no world name, while the manifest is unknown", () => {
    mockReducedMotion(true);
    act(() => root.render(<LoadingState domainCount={null} />));
    expect(BOOT_LINE_ACQUIRING).toBe("ACQUIRING WORLD…");
    expect(line(0)).toBe("ACQUIRING WORLD…");
  });

  it("types the manifest's bootLine once the manifest is in", () => {
    mockReducedMotion(true);
    const manifest = { bootLine: "ACQUIRING SAMPLE…" } as WorldManifest;
    act(() =>
      root.render(
        <WorldManifestContext value={manifest}>
          <LoadingState domainCount={4} />
        </WorldManifestContext>,
      ),
    );
    expect(line(0)).toBe("ACQUIRING SAMPLE…");
    expect(line(1)).toBe("DOMAINS: 4");
  });
});
