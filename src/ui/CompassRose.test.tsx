// @vitest-environment jsdom
// The shared 8-point compass rose (F-47): labels, placement and the globe heading math.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import CompassRose, { compassRotationDeg } from "./CompassRose.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Stubs matchMedia: `wide` matches `min-width` queries (the 768 px drawer breakpoint). */
function stubMedia(wide: boolean): void {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: wide && query.includes("min-width"),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
}

const POINT_LABELS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];

describe("CompassRose", () => {
  let container: HTMLDivElement;
  let root: Root;

  function mount(props: { inspectorOpen?: boolean; aboveZoomControls?: boolean } = {}): void {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root.render(
        <CompassRose inspectorOpen={props.inspectorOpen ?? false} aboveZoomControls={props.aboveZoomControls ?? false} />,
      );
    });
  }

  const rose = () => container.querySelector<HTMLElement>("[data-compass-rose]")!;
  const labels = () => [...container.querySelectorAll("text")].map((node) => node.textContent);

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it("renders all 8 cardinal and intercardinal points, decorative and click-through", () => {
    stubMedia(true);
    mount();
    expect(labels().sort()).toEqual([...POINT_LABELS].sort());
    expect(rose().getAttribute("aria-hidden")).toBe("true");
    expect(rose().className).toContain("pointer-events-none");
    expect(rose().className).not.toMatch(/#[0-9a-f]{3,8}/i);
  });

  it("forwards the ring ref to the rotating marker group", () => {
    stubMedia(true);
    let ring: SVGGElement | null = null;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root.render(
        <CompassRose
          inspectorOpen={false}
          ringRef={(element) => {
            ring = element;
          }}
        />,
      );
    });
    expect(ring).not.toBeNull();
    expect(ring!.tagName.toLowerCase()).toBe("g");
    expect(ring!.parentElement?.tagName.toLowerCase()).toBe("svg");
  });

  it("floats at the bottom-right corner while the inspector is closed", () => {
    stubMedia(true);
    mount();
    expect(rose().dataset.placement).toBe("corner");
    expect(rose().className).toContain("right-space-4");
    expect(rose().className).toContain("bottom-space-4");
  });

  it("moves left of the 400 px drawer when the inspector is open at ≥ 768 px", () => {
    stubMedia(true);
    mount({ inspectorOpen: true });
    expect(rose().dataset.placement).toBe("beside-drawer");
    expect(rose().className).toContain("right-[calc(400px+var(--spacing-space-4))]");
    expect(rose().className).toContain("bottom-space-4");
  });

  it("rises above the 60 % sheet when the inspector is open below 768 px", () => {
    stubMedia(false);
    mount({ inspectorOpen: true });
    expect(rose().dataset.placement).toBe("above-sheet");
    expect(rose().className).toContain("bottom-[calc(60dvh+var(--spacing-space-4))]");
    expect(rose().className).toContain("right-space-4");
  });

  it("stacks above the zoom pair on the map instead of sharing its corner slot", () => {
    stubMedia(true);
    mount({ aboveZoomControls: true });
    expect(rose().className).toContain("bottom-[calc(91px+var(--spacing-space-3)+var(--spacing-space-4))]");
    expect(rose().className).not.toContain("bottom-space-4");
  });
});

describe("compassRotationDeg", () => {
  it("counter-rotates the marker ring by the negative azimuth, normalised to [0, 360)", () => {
    expect(compassRotationDeg(0)).toBe(0);
    expect(compassRotationDeg(Math.PI / 2)).toBe(270);
    expect(compassRotationDeg(Math.PI)).toBe(180);
    expect(compassRotationDeg(-Math.PI / 2)).toBe(90);
    expect(compassRotationDeg((3 * Math.PI) / 2)).toBe(90);
    expect(compassRotationDeg(Math.PI / 4)).toBeCloseTo(315, 10);
    expect(compassRotationDeg((7 * Math.PI) / 4)).toBeCloseTo(45, 10);
  });
});
