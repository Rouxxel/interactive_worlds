// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { useRegionReveal } from "./useRegionReveal.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const domains = ["east", "west", "middle"].map((id, i) => ({ id, center: { lon: [30, -30, 0][i] } }));

function setup(reduced = false) {
  const frames = new Map<number, FrameRequestCallback>();
  let next = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++next, callback);
    return next;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  vi.stubGlobal("matchMedia", () => ({ matches: reduced, addEventListener() {}, removeEventListener() {} }));
  const container = document.createElement("div");
  const root = createRoot(container);
  function Probe({ active, selected, ready }: { active: boolean; selected: string | null; ready: boolean }) {
    const { visibleIds } = useRegionReveal(domains, active, selected, ready);
    return <output>{[...visibleIds].join(",")}</output>;
  }
  return {
    read: () => container.textContent,
    render: (active: boolean, selected: string | null = null, ready = true) =>
      act(() => root.render(<Probe active={active} selected={selected} ready={ready} />)),
    frame: () => act(() => {
      const callbacks = [...frames.values()];
      frames.clear();
      callbacks.forEach(callback => callback(0));
    }),
    stop: () => act(() => root.unmount()),
  };
}
afterEach(() => vi.unstubAllGlobals());

it("paints the empty view, reveals from the west, pauses and resumes with the selected region first", () => {
  const view = setup();
  view.render(true, null, false);
  view.frame();
  view.frame();
  expect(view.read()).toBe("");
  view.render(true);
  view.frame();
  expect(view.read()).toBe("");
  view.frame();
  expect(view.read()).toBe("west");
  view.render(false);
  view.frame();
  expect(view.read()).toBe("west");
  view.render(true, "east");
  view.frame();
  view.frame();
  expect(view.read()).toBe("west,east");
  view.frame();
  expect(view.read()).toBe("west,east,middle");
  view.render(false);
  view.render(true);
  expect(view.read()).toBe("west,east,middle");
  view.stop();
});

it("publishes the complete pack as soon as a reduced-motion renderer is ready", () => {
  const view = setup(true);
  view.render(true, null, false);
  expect(view.read()).toBe("");
  view.render(true);
  expect(view.read()).toBe("west,middle,east");
  view.stop();
});
