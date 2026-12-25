// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import domainsRaw from "../../../public/data/battleworld/domains.json?raw";
import mapRaw from "../../../public/data/battleworld/map.geojson?raw";
import { PlanetDataContext } from "../../App.tsx";
import { DomainsFileSchema } from "../../data/schema.ts";
import type { PlanetData } from "../../data/schema.ts";
import { lonLatToVec3 } from "../../geo/coords.ts";
import { rewindForD3 } from "../../geo/winding.ts";
import { createStore, type AppStore } from "../../state/store.ts";
import { PerspectiveCamera, Vector3 } from "three";
import {
  computeGlobeLabels,
  domainCenters,
  isFacingCamera,
  LabelRegistry,
  MARKER_HIT_PX,
  MarkerLayer,
  MarkerRegistry,
  placeMarker,
  projectGlobeLabels,
  projectMarkers,
} from "./Markers3D.tsx";
import type { GlobeLabelItem, GlobeLabels } from "./Markers3D.tsx";
import { LABEL_FONT_BASE_PX, segmentNearRect } from "../map/RegionLabels.tsx";

// React only enables act() warnings-free rendering when this flag is set.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** PRD §2 tiny domains, in legend order. */
const TINY = [
  { id: "spider-island", name: "Spider-Island" },
  { id: "marville", name: "Marville" },
  { id: "the-eye-of-agamotto", name: "The Eye of Agamotto" },
  { id: "manhattan", name: "Manhattan" },
  { id: "hala-field", name: "Hala Field" },
];

const domains = DomainsFileSchema.parse(JSON.parse(domainsRaw)).domains;
const PLANET: PlanetData = {
  domains,
  byId: new Map(domains.map((domain) => [domain.id, domain])),
  features: { type: "FeatureCollection", features: [] },
};
/** The real pack with its (d3-rewound) features, for the F-33 label computation. */
const REAL_PLANET: PlanetData = {
  ...PLANET,
  features: rewindForD3(JSON.parse(mapRaw)),
};

describe("isFacingCamera", () => {
  const front = lonLatToVec3(0, 0, 1);

  it("shows a point on the near side of the globe", () => {
    expect(isFacingCamera(front, { x: 2.8, y: 0, z: 0 })).toBe(true);
    expect(isFacingCamera({ x: 0, y: 0, z: 1 }, { x: 0, y: 0, z: 2.8 })).toBe(true);
  });

  it("hides a point on the far side of the globe", () => {
    expect(isFacingCamera(front, { x: -2.8, y: 0, z: 0 })).toBe(false);
    expect(isFacingCamera({ x: 0, y: 0, z: 1 }, { x: 0, y: 0, z: -2.8 })).toBe(false);
  });

  it("hides a point just past the horizon of a nearby camera", () => {
    // From (0, 0, 2.8) the horizon is at acos(1 / 2.8) ≈ 69° from the view axis; 90° is beyond it.
    expect(isFacingCamera({ x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 2.8 })).toBe(false);
  });
});

describe("placeMarker", () => {
  it("moves a marker's centre to the screen point and hides it when given null", () => {
    const element = document.createElement("button");
    placeMarker(element, { x: 120, y: 48.25 });
    expect(element.hidden).toBe(false);
    expect(element.style.transform).toBe("translate(120px, 48.3px) translate(-50%, -50%)");
    placeMarker(element, null);
    expect(element.hidden).toBe(true);
  });
});

describe("projectMarkers: selected-region label", () => {
  const SIZE = { width: 1440, height: 900 };
  const centers = domainCenters(domains);

  /** A camera 2.8 globe radii out along `direction`, looking at the origin. */
  function cameraAlong(direction: { x: number; y: number; z: number }, distance = 2.8): PerspectiveCamera {
    const camera = new PerspectiveCamera(45, SIZE.width / SIZE.height, 0.1, 100);
    camera.position.set(direction.x * distance, direction.y * distance, direction.z * distance);
    camera.lookAt(0, 0, 0);
    return camera;
  }

  it("places the label at its domain's projected centre, and hides it when that centre faces away", () => {
    const registry = new MarkerRegistry();
    const element = document.createElement("div");
    registry.attachLabel("doomstadt", element);
    const center = centers.get("doomstadt")!;

    projectMarkers(registry, [], centers, cameraAlong(center), SIZE);
    expect(element.hidden).toBe(false);
    expect(element.style.transform).toBe("translate(720px, 450px) translate(-50%, -50%)");

    projectMarkers(registry, [], centers, cameraAlong(center.clone().negate()), SIZE);
    expect(element.hidden).toBe(true);
  });

  it("hides the label when its centre is off screen, and for an unknown domain", () => {
    const registry = new MarkerRegistry();
    const element = document.createElement("div");
    registry.attachLabel("doomstadt", element);
    const center = centers.get("doomstadt")!;
    // Facing the camera, but the camera looks ~72° to the side of it: outside the 45° field of view.
    const camera = cameraAlong(center);
    const sideways = new Vector3().crossVectors(center, new Vector3(0, 1, 0)).normalize().multiplyScalar(3);
    camera.lookAt(camera.position.clone().sub(center).add(sideways));
    camera.updateMatrixWorld();
    expect(isFacingCamera(center, camera.position)).toBe(true);
    projectMarkers(registry, [], centers, camera, SIZE);
    expect(element.hidden).toBe(true);

    registry.attachLabel("no-such-domain", element);
    projectMarkers(registry, [], centers, cameraAlong(center), SIZE);
    expect(element.hidden).toBe(true);
  });
});

describe("MarkerLayer", () => {
  let container: HTMLDivElement;
  let root: Root;
  let store: AppStore;
  let registry: MarkerRegistry;

  const buttons = () => [...container.querySelectorAll<HTMLButtonElement>("button[data-marker]")];

  function render(props: { visibleIds?: ReadonlySet<string>; labels?: readonly GlobeLabelItem[]; labelRegistry?: LabelRegistry } = {}): void {
    act(() =>
      root.render(
        <PlanetDataContext value={PLANET}>
          <MarkerLayer registry={registry} store={store} {...props} />
        </PlanetDataContext>,
      ),
    );
  }

  beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    store = createStore();
    registry = new MarkerRegistry();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("renders one dot-only button per tiny domain of the real pack (F-32 parity: names live in the label layer)", () => {
    render();
    expect(buttons().map((button) => button.getAttribute("aria-label"))).toEqual(TINY.map((tiny) => tiny.name));
    expect(buttons().map((button) => button.dataset.marker)).toEqual(TINY.map((tiny) => tiny.id));
    for (const button of buttons()) {
      expect(button.type).toBe("button");
      // No always-on name text: the dot is the only marker chrome.
      expect(button.textContent?.trim()).toBe("");
      const dot = button.querySelector("span[aria-hidden='true']");
      expect(dot?.className).toContain("rounded-full");
      expect(dot?.className).toContain("border-text");
    }
  });

  it("gives every marker a hit area of at least 44×44 CSS px", () => {
    render();
    expect(MARKER_HIT_PX).toBeGreaterThanOrEqual(44);
    for (const button of buttons()) {
      const style = getComputedStyle(button);
      expect(parseFloat(style.minWidth)).toBeGreaterThanOrEqual(44);
      expect(parseFloat(style.minHeight)).toBeGreaterThanOrEqual(44);
    }
  });

  it("registers each button, hidden until the projector places it", () => {
    render();
    for (const tiny of TINY) {
      const element = registry.get(tiny.id);
      expect(element).toBe(container.querySelector(`[data-marker="${tiny.id}"]`));
      expect(element?.hidden).toBe(true);
    }
  });

  it("keeps keyboard focus on a projected marker as the next region is published", () => {
    render({ visibleIds: new Set(["manhattan"]) });
    const marker = registry.get("manhattan")!;
    placeMarker(marker, { x: 240, y: 180 });
    marker.focus();

    render({ visibleIds: new Set(["manhattan", "marville"]) });
    expect(registry.get("manhattan")).toBe(marker);
    expect(marker.hidden).toBe(false);
    expect(document.activeElement).toBe(marker);
    expect(registry.get("marville")?.hidden).toBe(true);
  });

  it("selects the domain on click without the click reaching the canvas", () => {
    render();
    const outside = vi.fn();
    // React listens at the root container; anything above it (the canvas's ancestors) must not see the click.
    document.body.addEventListener("click", outside);
    const manhattan = buttons().find((button) => button.dataset.marker === "manhattan")!;
    act(() => manhattan.click());
    expect(store.getSnapshot().selectedId).toBe("manhattan");
    expect(outside).not.toHaveBeenCalled();
    document.body.removeEventListener("click", outside);
  });

  it("puts the selected marker's dot on an accent plate", () => {
    store.select("marville");
    render();
    const dot = (id: string) => container.querySelector(`[data-marker="${id}"] span`)!;
    expect(dot("marville").className).toContain("border-accent");
    expect(dot("marville").className).toContain("bg-accent");
    expect(container.querySelector('[data-marker="marville"]')?.getAttribute("data-selected")).toBe("true");
    expect(dot("manhattan").className).not.toContain("bg-accent");
    expect(dot("manhattan").className).toContain("bg-bg");
  });

  describe("selected-region label (F-12)", () => {
    const labels = () => [...container.querySelectorAll<HTMLElement>("[data-selected-label]")];

    it("renders none without a selection", () => {
      render();
      expect(labels()).toHaveLength(0);
      expect(registry.selectedLabel()).toBeNull();
    });

    it("renders exactly one decorative label on an accent plate for a non-tiny selection", () => {
      store.select("doomstadt");
      render();
      expect(labels()).toHaveLength(1);
      const label = labels()[0];
      expect(label.dataset.selectedLabel).toBe("doomstadt");
      expect(label.textContent).toBe("Doomstadt");
      expect(label.className).toContain("bg-accent");
      expect(label.className).toContain("text-text-on-accent");
      expect(label.className).toContain("pointer-events-none");
      expect(label.getAttribute("aria-hidden")).toBe("true");
      expect(label.tabIndex).toBe(-1);
      expect(label.hasAttribute("tabindex")).toBe(false);
      expect(label.className).not.toMatch(/#[0-9a-f]{3,8}/i);
      // The markers are unchanged, and none of them is on the plate.
      expect(buttons()).toHaveLength(TINY.length);
      expect(container.querySelectorAll('[data-marker] span[class*="bg-accent"]')).toHaveLength(0);
    });

    it("registers the label for the projector, hidden until it is placed, and follows the selection", () => {
      store.select("doomstadt");
      render();
      expect(registry.selectedLabel()).toEqual({ id: "doomstadt", element: labels()[0] });
      expect(labels()[0].hidden).toBe(true);

      act(() => store.select("the-wastelands"));
      expect(labels().map((label) => label.dataset.selectedLabel)).toEqual(["the-wastelands"]);
      expect(registry.selectedLabel()).toEqual({ id: "the-wastelands", element: labels()[0] });

      act(() => store.select(null));
      expect(labels()).toHaveLength(0);
      expect(registry.selectedLabel()).toBeNull();
    });

    it("renders the accent plate for a tiny selection too: its marker is a dot now", () => {
      store.select("manhattan");
      render();
      expect(labels()).toHaveLength(1);
      expect(labels()[0].dataset.selectedLabel).toBe("manhattan");
      expect(registry.selectedLabel()).toEqual({ id: "manhattan", element: labels()[0] });
      expect(container.querySelector('[data-marker="manhattan"] span')?.className).toContain("bg-accent");
    });
  });

  it("forgets its buttons on unmount", () => {
    render();
    act(() => root.render(null));
    expect(registry.get("manhattan")).toBeUndefined();
  });
});

// --- F-33 region-name labels --------------------------------------------------

const LABEL_SIZE = { width: 1440, height: 900 };

/** A camera `distance` globe radii out along `direction`, looking at the origin. */
function labelCamera(direction: { x: number; y: number; z: number }, distance = 2.8): PerspectiveCamera {
  const camera = new PerspectiveCamera(45, LABEL_SIZE.width / LABEL_SIZE.height, 0.1, 100);
  camera.position.set(direction.x * distance, direction.y * distance, direction.z * distance);
  camera.lookAt(0, 0, 0);
  return camera;
}

function makeLabelItem(overrides: Partial<GlobeLabelItem> = {}): GlobeLabelItem {
  return {
    key: "test:0",
    id: "test",
    name: "Test",
    color: "#3a5f8c",
    center: { lon: 0, lat: 0 },
    anchor: lonLatToVec3(0, 0, 1),
    leaderTo: null,
    leaderAnchor: null,
    inside: true,
    widthPx: 60,
    heightPx: 15,
    wRad: 0.5,
    hRad: 0.3,
    cosLat: 1,
    area: 1,
    ...overrides,
  };
}

function makeLabelElement(withLeader = true): HTMLElement {
  const element = document.createElement("div");
  element.innerHTML = `<svg width="60" height="15">${
    withLeader
      ? '<polyline data-gl-halo visibility="hidden" class="stroke-text" stroke-width="5.5"/><polyline data-gl-line visibility="hidden" stroke="#3a5f8c" stroke-width="2.5"/><line data-gl-underline x1="0" y1="0" x2="0" y2="0" visibility="hidden" stroke="#3a5f8c" stroke-width="2.5"/><circle data-gl-dot cx="0" cy="0" r="2.42" visibility="hidden" fill="#3a5f8c" class="stroke-text" stroke-width="1.43"/>'
      : ""
  }<text>Test</text></svg>`;
  return element;
}

function labelSet(items: GlobeLabelItem[], isFree: (lon: number, lat: number) => boolean = () => true): GlobeLabels {
  return { items, isFree, isWater: () => false };
}

// --- F-42 leader-vs-text readback --------------------------------------------

/** Rotated-footprint half extents of a label item (the same math `projectGlobeLabels` uses). */
function labelHalfExtents(item: GlobeLabelItem): { ex: number; ey: number } {
  const rot = item.rotationDeg ?? 0;
  const rad = (rot * Math.PI) / 180;
  const c = Math.abs(Math.cos(rad));
  const s = Math.abs(Math.sin(rad));
  return {
    ex: (item.widthPx * c + item.heightPx * s) / 2,
    ey: (item.widthPx * s + item.heightPx * c) / 2,
  };
}

/** Screen centre of a placed label element, or `null` while hidden/unplaced. */
function placedCenter(element: HTMLElement): { x: number; y: number } | null {
  if (element.hidden) return null;
  const m = /translate\(([-\d.]+)px, ([-\d.]+)px\)/.exec(element.style.transform);
  return m === null ? null : { x: Number(m[1]), y: Number(m[2]) };
}

/** Read the actual painted route back into screen coordinates. */
function placedLeader(item: GlobeLabelItem, element: HTMLElement): { x: number; y: number }[] {
  const centre = placedCenter(element);
  const line = element.querySelector("[data-gl-line]");
  const points = line?.getAttribute("points");
  if (!centre || !points || line?.getAttribute("visibility") === "hidden") return [];
  return points.split(" ").map(pair => {
    const [x, y] = pair.split(",").map(Number);
    return { x: x + centre.x - item.widthPx / 2, y: y + centre.y - item.heightPx / 2 };
  });
}

/**
 * F-42: asserts that no visible label's leader segment or edge dot touches another
 * label's text rect — read back from the DOM the projector actually wrote.
 */
function expectNoLeaderTextOverlap(registry: LabelRegistry, items: readonly GlobeLabelItem[]): void {
  const visible = items.flatMap((item) => {
    const parts = registry.get(item.key);
    if (parts === undefined) return [];
    const centre = placedCenter(parts.element);
    if (centre === null) return [];
    const { ex, ey } = labelHalfExtents(item);
    return [{ item, centre, ex, ey, seg: placedLeader(item, parts.element) }];
  });
  // Edge-dot reach: radius 11*0.22 + stroke 11*0.13/2 + the text's own 3 px halo.
  const dotPad = LABEL_FONT_BASE_PX * 0.285 + 1.5;
  for (const a of visible) {
    const end = a.seg.at(-1);
    if (!end) continue;
    for (const b of visible) {
      if (a.item.key === b.item.key) continue;
      for (let i = 1; i < a.seg.length; i++) {
        const p = a.seg[i - 1], q = a.seg[i];
        expect(segmentNearRect(p.x, p.y, q.x, q.y, b.centre.x, b.centre.y, b.ex, b.ey, 0),
          `${a.item.id} leader crosses ${b.item.id} text`).toBe(false);
      }
      const dotHit =
        Math.abs(end.x - b.centre.x) <= b.ex + dotPad && Math.abs(end.y - b.centre.y) <= b.ey + dotPad;
      expect(dotHit, `${a.item.id} dot lands on ${b.item.id} text`).toBe(false);
    }
  }
}

describe("projectGlobeLabels", () => {
  const front = { x: 1, y: 0, z: 0 };

  it("places a facing label at its projected anchor and hides it on the far side", () => {
    const registry = new LabelRegistry();
    const element = makeLabelElement();
    registry.attach("test:0", element);
    const labels = labelSet([makeLabelItem()]);

    projectGlobeLabels(registry, labels, labelCamera(front), LABEL_SIZE, null);
    expect(element.hidden).toBe(false);
    expect(element.style.transform).toBe("translate(720px, 450px) translate(-50%, -50%)");

    projectGlobeLabels(registry, labels, labelCamera({ x: -1, y: 0, z: 0 }), LABEL_SIZE, null);
    expect(element.hidden).toBe(true);
  });

  it("hides labels below the zoom gate and inside labels that no longer fit", () => {
    const registry = new LabelRegistry();
    const element = makeLabelElement();
    registry.attach("test:0", element);
    const labels = labelSet([makeLabelItem()]);

    // Camera pulled far out: the region's apparent extent drops under 24 px.
    projectGlobeLabels(registry, labels, labelCamera(front, 40), LABEL_SIZE, null);
    expect(element.hidden).toBe(true);

    // A region that passes the gate but is too small for the label rect stays hidden.
    const tight = labelSet([makeLabelItem({ wRad: 0.1, hRad: 0.05 })]);
    projectGlobeLabels(registry, tight, labelCamera(front), LABEL_SIZE, null);
    expect(element.hidden).toBe(true);

    // Same region with enough extent shows again.
    const fits = labelSet([makeLabelItem({ wRad: 0.2, hRad: 0.1 })]);
    projectGlobeLabels(registry, fits, labelCamera(front), LABEL_SIZE, null);
    expect(element.hidden).toBe(false);
  });

  it("de-collides overlapping labels, keeping the higher-priority (earlier) one", () => {
    const registry = new LabelRegistry();
    const big = makeLabelElement();
    const small = makeLabelElement();
    registry.attach("big:0", big);
    registry.attach("small:0", small);
    const labels = labelSet([
      makeLabelItem({ key: "big:0", id: "big", name: "Big", area: 2 }),
      makeLabelItem({ key: "small:0", id: "small", name: "Small", area: 1 }),
    ]);

    projectGlobeLabels(registry, labels, labelCamera(front), LABEL_SIZE, null);
    expect(big.hidden).toBe(false);
    expect(small.hidden).toBe(true);
  });

  it("slides colliding callout labels beside each other instead of dropping one (F-36)", () => {
    const registry = new LabelRegistry();
    const a = makeLabelElement();
    const b = makeLabelElement();
    registry.attach("callout-a:0", a);
    registry.attach("callout-b:0", b);
    // Two outside callouts whose anchors project ~27 px apart — well inside the
    // 60 px label width — so they genuinely collide. `isFree` is always true, so
    // every offset stays legal and the loser must be repositioned, not hidden.
    const callout = (key: string, id: string, lon: number): GlobeLabelItem =>
      makeLabelItem({
        key,
        id,
        name: id,
        inside: false,
        center: { lon, lat: 0 },
        anchor: lonLatToVec3(lon, 0, 1),
        leaderTo: { lon: lon + 3, lat: 0 },
        leaderAnchor: lonLatToVec3(lon + 3, 0, 1),
      });
    const labels = labelSet([callout("callout-a:0", "Callout A", 0), callout("callout-b:0", "Callout B", 4)]);

    projectGlobeLabels(registry, labels, labelCamera(front), LABEL_SIZE, null);
    expect(a.hidden).toBe(false);
    expect(b.hidden).toBe(false);
    // The whole callout group moved together: the leader still draws for the offset label.
    for (const element of [a, b]) {
      expect(element.querySelector("polyline[data-gl-line]")?.getAttribute("visibility")).toBeNull();
    }
    const center = (element: HTMLElement) => {
      const match = /translate\(([-\d.]+)px, ([-\d.]+)px\)/.exec(element.style.transform);
      expect(match).not.toBeNull();
      return { x: Number(match![1]), y: Number(match![2]) };
    };
    const pa = center(a);
    const pb = center(b);
    // Non-overlapping: separated by at least the sum of the half-sizes plus the gap
    // on one axis (60×15 px labels, 4 px gap).
    const separated =
      Math.abs(pa.x - pb.x) >= (60 + 60) / 2 + 4 || Math.abs(pa.y - pb.y) >= (15 + 15) / 2 + 4;
    expect(separated).toBe(true);
  });

  it("fans a callout out to a legal offset when its rect leaves free space instead of hiding (F-41)", () => {
    const registry = new LabelRegistry();
    const element = makeLabelElement();
    registry.attach("test:0", element);
    // Outside callout anchored at lon/lat 0,0. `isFree` reports a small "region"
    // around the anchor: the anchor's own 9-sample rect clips it (not free), but
    // free space exists a short screen distance away, so the F-36 offset fan-out
    // must relocate the callout rather than drop it (the Eye of Agamotto case).
    const isFree = (lon: number, lat: number) => !(Math.abs(lon) < 1 && Math.abs(lat) < 1);
    const item = makeLabelItem({
      inside: false,
      leaderTo: { lon: 5, lat: 0 },
      leaderAnchor: lonLatToVec3(5, 0, 1),
    });

    projectGlobeLabels(registry, labelSet([item], isFree), labelCamera(front), LABEL_SIZE, null);
    expect(element.hidden).toBe(false);
    // It moved off the anchor: the legal spot is not the dead-centre projection.
    expect(element.style.transform).not.toBe("translate(720px, 450px) translate(-50%, -50%)");
    // The leader still draws: the callout kept pointing at its region-edge anchor.
    expect(element.querySelector("polyline[data-gl-line]")?.getAttribute("visibility")).toBeNull();
  });

  it("never lets a callout leader or dot cross another label's text (F-42)", () => {
    const registry = new LabelRegistry();
    const a = makeLabelElement();
    const b = makeLabelElement();
    registry.attach("callout-a:0", a);
    registry.attach("callout-b:0", b);
    // A's leader runs +x across the screen; B sits on that line but clear of A's
    // rect, so before F-42 the arrow painted over B's name. B has no leader of its
    // own — the collision is purely A's stroke vs B's text.
    const itemA = makeLabelItem({
      key: "callout-a:0",
      id: "callout-a",
      name: "Alpha",
      inside: false,
      area: 2,
      leaderTo: { lon: 12, lat: 0 },
      leaderAnchor: lonLatToVec3(12, 0, 1),
    });
    const itemB = makeLabelItem({
      key: "callout-b:0",
      id: "callout-b",
      name: "Beta",
      inside: false,
      area: 1,
      center: { lon: 8, lat: 0 },
      anchor: lonLatToVec3(8, 0, 1),
      leaderTo: null,
      leaderAnchor: null,
    });
    const labels = labelSet([itemA, itemB]);

    projectGlobeLabels(registry, labels, labelCamera(front), LABEL_SIZE, null);
    expect(a.hidden).toBe(false);
    expect(b.hidden).toBe(false);
    // The de-collision moved B off A's arrow line — and nothing else overlaps.
    expectNoLeaderTextOverlap(registry, [itemA, itemB]);
  });

  it("de-collides on the rotated bounding box, not the unrotated rect (F-37)", () => {
    const registry = new LabelRegistry();
    const tilted = makeLabelElement();
    const upright = makeLabelElement();
    registry.attach("tilted:0", tilted);
    registry.attach("upright:0", upright);
    // A 100×10 label tilted 45° paints a ~78×78 px footprint; the upright label sits
    // ~42 px "above" it on screen — the unrotated 10 px boxes would never collide,
    // the rotated bounds do, so the upright label must be repositioned, not overlap.
    const tiltedItem = makeLabelItem({
      key: "tilted:0",
      id: "tilted",
      name: "Tilted",
      widthPx: 100,
      heightPx: 10,
      rotationDeg: 45,
      wRad: 0.5,
      hRad: 0.3,
    });
    const uprightItem = makeLabelItem({
      key: "upright:0",
      id: "upright",
      name: "Upright",
      widthPx: 100,
      heightPx: 10,
      center: { lon: 0, lat: 4 },
      anchor: lonLatToVec3(0, 4, 1),
      wRad: 0.5,
      hRad: 0.3,
    });
    // isFree = false everywhere: inside-label offsets stay legal at any centre.
    const labels = labelSet([tiltedItem, uprightItem], () => false);

    projectGlobeLabels(registry, labels, labelCamera(front), LABEL_SIZE, null);
    expect(tilted.hidden).toBe(false);
    expect(upright.hidden).toBe(false);
    const center = (element: HTMLElement) => {
      const match = /translate\(([-\d.]+)px, ([-\d.]+)px\)/.exec(element.style.transform);
      expect(match).not.toBeNull();
      return { x: Number(match![1]), y: Number(match![2]) };
    };
    const pt = center(tilted);
    const pu = center(upright);
    // Final separation must clear the ROTATED bounds plus the 4 px gap: the tilted
    // footprint is ~78 px tall, so the y gap must exceed ~38.9 + 5 + 4 ≈ 48 px —
    // far more than the ~14 px the unrotated boxes would have required.
    const tiltedFoot = 100 * Math.SQRT1_2 + 10 * Math.SQRT1_2; // ≈ 77.8 px per axis
    const needed = tiltedFoot / 2 + 10 / 2 + 4;
    const separated =
      Math.abs(pt.x - pu.x) >= needed || Math.abs(pt.y - pu.y) >= needed;
    expect(separated).toBe(true);
    expect(Math.abs(pt.y - pu.y)).toBeGreaterThan(20);
  });

  it("suppresses the selected domain's layer label (its accent plate carries the name)", () => {
    const registry = new LabelRegistry();
    const element = makeLabelElement();
    registry.attach("test:0", element);
    const labels = labelSet([makeLabelItem()]);

    projectGlobeLabels(registry, labels, labelCamera(front), LABEL_SIZE, "test");
    expect(element.hidden).toBe(true);
  });

  it("draws the leader line for a water placement and hides it when the rect leaves free space", () => {
    const registry = new LabelRegistry();
    const element = makeLabelElement();
    registry.attach("test:0", element);
    const leaderAnchor = lonLatToVec3(5, 0, 1);
    const item = makeLabelItem({
      inside: false,
      leaderTo: { lon: 5, lat: 0 },
      leaderAnchor,
    });

    projectGlobeLabels(registry, labelSet([item], () => true), labelCamera(front), LABEL_SIZE, null);
    expect(element.hidden).toBe(false);
    const line = element.querySelector("polyline[data-gl-line]")!;
    const halo = element.querySelector("polyline[data-gl-halo]")!;
    const underline = element.querySelector("line[data-gl-underline]")!;
    const dot = element.querySelector("circle[data-gl-dot]")!;
    expect(line.getAttribute("visibility")).toBeNull();
    expect(halo.getAttribute("visibility")).toBeNull();
    expect(underline.getAttribute("visibility")).toBeNull();
    expect(dot.getAttribute("visibility")).toBeNull();
    const points = line.getAttribute("points")!.split(" ").map(pair => pair.split(",").map(Number));
    expect(points.at(-1)![0]).toBeCloseTo(Number(dot.getAttribute("cx")));
    expect(Number(dot.getAttribute("cx"))).toBeGreaterThan(0);
    // F-35: the leader's label-side end sits at the underline's centre (halfW, halfH + 0.72 em).
    expect(points[0][0]).toBeCloseTo(item.widthPx / 2, 5);
    expect(points[0][1]).toBeCloseTo(item.heightPx / 2 + 11 * 0.72, 5);

    // The same anchor now sits on a region: the whole label hides.
    projectGlobeLabels(registry, labelSet([item], () => false), labelCamera(front), LABEL_SIZE, null);
    expect(element.hidden).toBe(true);
    expect(line.getAttribute("visibility")).toBe("hidden");
    expect(underline.getAttribute("visibility")).toBe("hidden");
  });
});

describe("computeGlobeLabels", () => {
  it("places labels for the real pack's fitting regions", async () => {
    const result = await computeGlobeLabels(REAL_PLANET, 800);
    expect(result.items.length).toBeGreaterThan(0);
    const ids = new Set(REAL_PLANET.domains.map((domain) => domain.id));
    const keys = new Set<string>();
    let previousArea = Number.POSITIVE_INFINITY;
    for (const item of result.items) {
      expect(ids.has(item.id)).toBe(true);
      expect(keys.has(item.key)).toBe(false);
      keys.add(item.key);
      expect(item.name.length).toBeGreaterThan(0);
      expect(item.widthPx).toBeGreaterThan(0);
      expect(item.heightPx).toBeGreaterThan(0);
      // Sorted by descending area: the de-collision priority order.
      expect(item.area).toBeLessThanOrEqual(previousArea);
      previousArea = item.area;
    }
    expect(typeof result.isFree).toBe("function");
    expect(typeof result.isWater).toBe("function");
    // F-37: the opt-in wrapped/tilted layouts show up on the real pack.
    expect(result.items.some((item) => item.lines !== undefined || (item.rotationDeg ?? 0) !== 0)).toBe(true);
  }, 30000);

  it("keeps Technopolis, Killville and King James' England inside at short viewports (F-39)", async () => {
    // User report (#154): these interiors fit but the globe sent them to arrow
    // callouts. The reference scale divided by the camera's distance to the
    // sphere CENTRE instead of the surface, shrinking every region ~1.8/2.8 —
    // at a 500 px viewport all three fell back to callouts. They must place
    // inside (King James' may wrap or tilt) at every realistic height.
    for (const height of [500, 800]) {
      const result = await computeGlobeLabels(REAL_PLANET, height);
      for (const id of ["technopolis", "killville", "king-james-england"]) {
        const item = result.items.find((entry) => entry.id === id);
        expect(item, `${id} at height ${height}`).toBeDefined();
        expect(item!.inside, `${id} should place inside at height ${height}`).toBe(true);
        expect(item!.leaderTo, `${id} inside placement has no leader`).toBeNull();
      }
    }
  }, 60000);

  it("never places a label for The Shield — walls carry no name on the globe (F-40)", async () => {
    const result = await computeGlobeLabels(REAL_PLANET, 800);
    expect(result.items.some((item) => item.id === "the-shield")).toBe(false);
    expect(result.items.some((item) => item.name === "The Shield")).toBe(false);
    // Region labels are unaffected: the pack's regions still place names.
    expect(result.items.some((item) => item.id === "doomgard")).toBe(true);
  }, 30000);

  it("emits at most one placement per domain — seam sides collapse on the globe (F-38)", async () => {
    const result = await computeGlobeLabels(REAL_PLANET, 800);
    const countById = new Map<string, number>();
    for (const item of result.items) countById.set(item.id, (countById.get(item.id) ?? 0) + 1);
    const dupes = [...countById.entries()].filter(([, n]) => n > 1);
    expect(dupes).toEqual([]);
    // The reported seam domains each keep exactly one name.
    for (const id of ["domain-of-apocalypse", "limbo", "greenland"]) {
      expect(countById.get(id) ?? 0).toBe(1);
    }
  }, 30000);

  it("renders The Eye of Agamotto's name whenever its region is visible and legible (F-41)", async () => {
    const result = await computeGlobeLabels(REAL_PLANET, 800);
    const item = result.items.find((entry) => entry.id === "the-eye-of-agamotto");
    expect(item, "the Eye of Agamotto gets a label placement").toBeDefined();
    // The Eye sits in a narrow free-space channel between Doomgard and Doomstadt:
    // its callout anchor's live rect almost never stays fully on free space, so
    // before F-41 the label hid at nearly every angle (user report #156). Register
    // the full label set — de-collision included — and check the frames where the
    // callout anchor faces the camera above the legibility gate.
    const registry = new LabelRegistry();
    const elements = new Map<string, HTMLElement>();
    for (const entry of result.items) {
      const element = makeLabelElement(entry.leaderTo !== null);
      registry.attach(entry.key, element);
      elements.set(entry.key, element);
    }
    const element = elements.get(item!.key)!;
    for (const dist of [2.0, 2.4, 2.8, 3.2]) {
      const camera = labelCamera(item!.anchor, dist);
      projectGlobeLabels(registry, result, camera, LABEL_SIZE, null);
      // Sanity: this frame really is one where the region is on screen, facing and
      // above the 24 px legibility gate — only then is a hidden label a bug.
      expect(isFacingCamera(item!.anchor, camera.position)).toBe(true);
      expect(element.hidden, `Eye of Agamotto label at camera distance ${dist}`).toBe(false);
    }
  }, 30000);

  it("connects the globe cluster to its visible coast as the camera rotates (F-56)", async () => {
    const size = { width: 720, height: 450 };
    const result = await computeGlobeLabels(REAL_PLANET, size.height);
    const registry = new LabelRegistry();
    for (const item of result.items) registry.attach(item.key, makeLabelElement(item.leaderTo !== null));
    const cluster = ["marville", "new-quack-city", "the-far-east"];
    for (const lon of [-47, -42, -47]) {
      const camera = labelCamera(lonLatToVec3(lon, -42, 1), 1.6);
      projectGlobeLabels(registry, result, camera, size, null);
      expectNoLeaderTextOverlap(registry, result.items);
      for (const id of cluster) {
        const item = result.items.find(entry => entry.id === id)!;
        expect(registry.get(item.key)!.element.hidden, id + " title").toBe(false);
      }
      const ends: { x: number; y: number }[] = [];
      for (const item of result.items) {
        const parts = registry.get(item.key)!;
        const center = placedCenter(parts.element);
        if (!center || !item.leaderAnchor) continue;
        const route = placedLeader(item, parts.element);
        expect(route.length, item.id).toBeGreaterThanOrEqual(2);
        expect(route[0].x).toBeCloseTo(center.x, 1);
        expect(route[0].y).toBeCloseTo(center.y + 11 * 0.72, 1);
        expect(parts.dot?.getAttribute("visibility"), item.id + " boundary endpoint").toBeNull();
        const end = route[route.length - 1];
        for (const other of ends) expect(Math.hypot(other.x - end.x, other.y - end.y)).toBeGreaterThan(6);
        ends.push(end);
        expect(Number(parts.dot?.getAttribute("cx")) + center.x - item.widthPx / 2).toBeCloseTo(end.x);
        expect(Number(parts.dot?.getAttribute("cy")) + center.y - item.heightPx / 2).toBeCloseTo(end.y);
        for (let i = 1; i < route.length; i++) {
          const a = route[i - 1], b = route[i];
          expect(segmentNearRect(a.x, a.y, b.x, b.y, center.x, center.y,
            item.widthPx / 2, item.heightPx / 2 - 1, 0), item.id + " own lettering").toBe(false);
        }
        // Project the source coastline independently of the chosen routing anchor.
        const geometry = REAL_PLANET.features.features.find(f => f.id === item.id)!.geometry;
        const rings = geometry.type === "Polygon" ? geometry.coordinates :
          geometry.type === "MultiPolygon" ? geometry.coordinates.flat() : [];
        let closest = Infinity;
        for (const ring of rings) {
          let prev: { x: number; y: number } | null = null;
          for (const [lon, lat] of ring) {
            const v = lonLatToVec3(lon, lat, 1);
            if (!isFacingCamera(v, camera.position)) { prev = null; continue; }
            const ndc = new Vector3(v.x, v.y, v.z).project(camera);
            const cur = { x: (1 + ndc.x) * size.width / 2, y: (1 - ndc.y) * size.height / 2 };
            if (prev) {
              const dx = cur.x - prev.x, dy = cur.y - prev.y;
              const t = Math.max(0, Math.min(1, ((end.x - prev.x) * dx + (end.y - prev.y) * dy) / (dx*dx + dy*dy || 1)));
              closest = Math.min(closest, Math.hypot(prev.x + t*dx - end.x, prev.y + t*dy - end.y));
            }
            prev = cur;
          }
        }
        expect(closest, item.id + " distance from visible coast").toBeLessThan(1);
      }
    }
    const farCamera = labelCamera(lonLatToVec3(133, 42, 1), 1.6);
    projectGlobeLabels(registry, result, farCamera, size, null);
    for (const item of result.items.filter(i => cluster.includes(i.id))) expect(registry.get(item.key)!.element.hidden).toBe(true);
  });

  it("never lets a callout leader or dot cross another label's text at any camera angle (F-42, real pack)", async () => {
    const result = await computeGlobeLabels(REAL_PLANET, 800);
    const registry = new LabelRegistry();
    for (const entry of result.items) {
      registry.attach(entry.key, makeLabelElement(entry.leaderTo !== null));
    }
    // Sweep the facing hemisphere: pre-fix the Eye of Agamotto's arrow painted
    // across Manhattan's name over a wide range of angles (user report #157).
    for (let lon = -170; lon <= 170; lon += 20) {
      for (let lat = -60; lat <= 60; lat += 30) {
        const camera = labelCamera(lonLatToVec3(lon, lat, 1));
        projectGlobeLabels(registry, result, camera, LABEL_SIZE, null);
        expectNoLeaderTextOverlap(registry, result.items);
      }
    }
  }, 120000);

  it("agrees with pickDomain-based isFree on the vast majority of samples", async () => {
    const { pickDomain } = await import("../../geo/pick.ts");
    const result = await computeGlobeLabels(REAL_PLANET, 800);
    // Deterministic lattice samples; the 1° grid may disagree within ~a cell of a border.
    let agree = 0;
    let total = 0;
    for (let lon = -175; lon <= 175; lon += 25) {
      for (let lat = -75; lat <= 75; lat += 25) {
        total += 1;
        const truth = pickDomain({ lon, lat }, REAL_PLANET, 0.5) === null;
        if (result.isFree(lon, lat) === truth) agree += 1;
      }
    }
    expect(agree / total).toBeGreaterThan(0.8);
  }, 30000);
});

describe("MarkerLayer region labels (F-33)", () => {
  let container: HTMLDivElement;
  let root: Root;
  let store: AppStore;
  let registry: MarkerRegistry;
  let labelRegistry: LabelRegistry;

  const labelElements = () => [...container.querySelectorAll<HTMLElement>("[data-globe-label]")];

  function renderLabels(items: readonly GlobeLabelItem[]): void {
    act(() =>
      root.render(
        <PlanetDataContext value={PLANET}>
          <MarkerLayer registry={registry} labelRegistry={labelRegistry} labels={items} store={store} />
        </PlanetDataContext>,
      ),
    );
  }

  beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    store = createStore();
    registry = new MarkerRegistry();
    labelRegistry = new LabelRegistry();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("renders each label as decorative, non-focusable svg text registered for the projector", () => {
    renderLabels([makeLabelItem({ key: "doomstadt:0", id: "doomstadt", name: "Doomstadt" })]);
    expect(labelElements()).toHaveLength(1);
    const label = labelElements()[0];
    expect(label.dataset.globeLabel).toBe("doomstadt:0");
    expect(label.getAttribute("aria-hidden")).toBe("true");
    expect(label.className).toContain("pointer-events-none");
    expect(label.tabIndex).toBe(-1);
    expect(label.textContent).toBe("Doomstadt");
    const text = label.querySelector("text")!;
    expect(text.getAttribute("paint-order")).toBe("stroke");
    expect(text.getAttribute("letter-spacing")).toBe("0.08em");
    expect(text.getAttribute("font-size")).toBe("11");
    // Registered hidden until the projector places it.
    const parts = labelRegistry.get("doomstadt:0");
    expect(parts?.element).toBe(label);
    expect(label.hidden).toBe(true);
  });

  it("renders the leader line and dot only for water placements", () => {
    renderLabels([
      makeLabelItem({ key: "inside:0", id: "inside", name: "Inside" }),
      makeLabelItem({
        key: "outside:0",
        id: "outside",
        name: "Outside",
        inside: false,
        leaderTo: { lon: 5, lat: 0 },
        leaderAnchor: lonLatToVec3(5, 0, 1),
      }),
    ]);
    const inside = container.querySelector('[data-globe-label="inside:0"]')!;
    const outside = container.querySelector('[data-globe-label="outside:0"]')!;
    expect(inside.querySelector("polyline[data-gl-line]")).toBeNull();
    expect(inside.querySelector("line[data-gl-underline]")).toBeNull();
    expect(outside.querySelector("polyline[data-gl-line]")).not.toBeNull();
    expect(outside.querySelector("polyline[data-gl-halo]")).not.toBeNull();
    expect(outside.querySelector("line[data-gl-underline]")).not.toBeNull();
    expect(outside.querySelector("circle[data-gl-dot]")?.getAttribute("visibility")).toBe("hidden");
    // F-35: the callout core, underline and dot take the pointing region's colour.
    const core = outside.querySelector<SVGPolylineElement>("polyline[data-gl-line]")!;
    expect(core.getAttribute("stroke")).toBe("#3a5f8c");
    const renderedUnderline = outside.querySelector<SVGLineElement>("line[data-gl-underline]")!;
    expect(renderedUnderline.getAttribute("stroke")).toBe("#3a5f8c");
    // The underline sits centred under the name at the same point the leader ends.
    expect(Number(renderedUnderline.getAttribute("y1"))).toBeCloseTo(15 / 2 + 11 * 0.72, 5);
    expect(Number(renderedUnderline.getAttribute("x1")) + Number(renderedUnderline.getAttribute("x2"))).toBeCloseTo(
      2 * (60 / 2),
      5,
    );
    expect(outside.querySelector<SVGCircleElement>("circle[data-gl-dot]")?.getAttribute("fill")).toBe("#3a5f8c");
  });

  it("renders wrapped lines as tspans and a rotate transform for tilted labels (F-37)", () => {
    renderLabels([
      makeLabelItem({
        key: "wrapped:0",
        id: "wrapped",
        name: "Valley of Doom",
        lines: ["Valley", "of Doom"],
      }),
      makeLabelItem({
        key: "tilted:0",
        id: "tilted",
        name: "Tilted",
        widthPx: 100,
        heightPx: 10,
        rotationDeg: 30,
      }),
    ]);
    const wrapped = container.querySelector('[data-globe-label="wrapped:0"] text')!;
    expect(wrapped.getAttribute("transform")).toBeNull();
    const tspans = [...wrapped.querySelectorAll("tspan")];
    expect(tspans.map((t) => t.textContent)).toEqual(["Valley", "of Doom"]);
    expect(tspans[0].getAttribute("dy")).toBe("-0.7em");
    expect(tspans[1].getAttribute("dy")).toBe("1.4em");

    const tilted = container.querySelector('[data-globe-label="tilted:0"] text')!;
    // Rotates around the label centre: the svg box centre (50, 5) for a 100×10 label.
    expect(tilted.getAttribute("transform")).toBe("rotate(30 50 5)");
    expect(tilted.querySelectorAll("tspan")).toHaveLength(0);
  });
});
