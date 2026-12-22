// Region-name label layer for the 2D map (F-32; PRD "Labels", AESTHETICS.md §2).
//
// `computeRegionLabels` turns F-31 `placeDomainLabels` placements (lon/lat) into screen-space
// items once per zoom settle; `RegionLabels` renders them as SVG `<text>` with leader lines,
// and `placeRegionLabels` re-positions them on every zoom frame so pan and zoom stay smooth
// without re-running the placement search.
//
// Performance note: `placeDomainLabels` asks `isFree(lon, lat)` for every candidate sample.
// Backing that with `pickDomain` costs ~0.7 ms per call (spherical `geoContains` over every
// feature) and ~8 s per full evaluation at 1×. The map already renders each region as a
// projected path, so containment is evaluated against those same projected rings in plain
// 2D — pixel-identical to the fill the user sees (and the parity test validates the same
// even-odd rule against real hit-testing). Spherical `pickDomain` can disagree with the
// render near edges; for on-screen labels the planar test is the correct one.
import type { GeoProjection } from "d3-geo";
import type { ZoomTransform } from "d3-zoom";
import type { LabelPlacement, PreparedDomain } from "../../geo/labels.ts";
import { placeDomainLabels } from "../../geo/labels.ts";

/** AESTHETICS §3: map labels are mono 12/400/1.4, rendered at 11 px at minimum zoom (1×)… */
export const LABEL_FONT_BASE_PX = 11;
/** …and scale with the zoom transform, clamped to a legible band. */
export const LABEL_FONT_MIN_PX = 11;
export const LABEL_FONT_MAX_PX = 18;
/** JetBrains Mono advance (~0.6 em) plus the 0.08 em label tracking, as a fraction of font size. */
const LABEL_CHAR_EM = 0.68;
/** Label line-height, matching the mono 1.4 role. */
const LABEL_LINE_EM = 1.4;
/** Extra air kept between two label rects when de-colliding, in px. */
const LABEL_COLLISION_GAP_PX = 4;
/** Macrotask yield cadence inside `computeRegionLabels` so the UI never blocks on one task. */
const YIELD_EVERY = 4;

/** One domain ready for placement: its F-31 precomputation plus display fields. */
export interface PreparedLabelDomain {
  id: string;
  name: string;
  prepared: PreparedDomain;
  /** Approximate region size for label-vs-label priority (larger regions keep their names). */
  area: number;
}

/** A rendered label: anchors in map px at 1× (the `placeAnchors` space). */
export interface RegionLabelItem {
  /** Unique React key; seam sides of one domain share `id` but differ in `key`. */
  key: string;
  id: string;
  name: string;
  /** Label centre, projected at 1×. */
  x: number;
  y: number;
  /** Region-edge anchor for the leader line, projected at 1× (`null` = inside label). */
  lx: number | null;
  ly: number | null;
  inside: boolean;
}

/** Screen-px label size for zoom scale `k`: 11 px at 1×, growing with zoom, clamped. */
export function labelFontPx(k: number): number {
  return Math.min(LABEL_FONT_MAX_PX, Math.max(LABEL_FONT_MIN_PX, LABEL_FONT_BASE_PX * k));
}

/** Estimated label box in px at font size `fontPx` (must match `placeRegionLabels`). */
export function labelSizePx(name: string, fontPx: number): { widthPx: number; heightPx: number } {
  return {
    widthPx: Math.ceil(name.length * fontPx * LABEL_CHAR_EM),
    heightPx: Math.ceil(fontPx * LABEL_LINE_EM),
  };
}

type ScreenRing = Array<[number, number]>;

/** Parses the absolute `M`/`L`/`Z` path data `geoPath` emits into rings (same as the parity test). */
export function ringsOfPath(d: string): ScreenRing[] {
  const rings: ScreenRing[] = [];
  for (const [, command, args] of d.matchAll(/([MLZ])([^MLZ]*)/g)) {
    const numbers = args.split(/[ ,]+/).filter((s) => s !== "").map(Number);
    if (command === "M") rings.push([]);
    for (let i = 0; i + 1 < numbers.length; i += 2) rings[rings.length - 1].push([numbers[i], numbers[i + 1]]);
  }
  return rings;
}

/** Even-odd point-in-path over a feature's rings: what the browser's fill hit-test does here. */
function pointInRings(rings: ScreenRing[], point: readonly [number, number]): boolean {
  const [x, y] = point;
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

function pointInAny(ringSets: readonly ScreenRing[][], point: readonly [number, number]): boolean {
  return ringSets.some((rings) => pointInRings(rings, point));
}

export interface RegionLabelComputation {
  /** The 1× map projection (`createMapProjection`); `k` scales it into screen px. */
  projection: GeoProjection;
  /** Current zoom scale. */
  k: number;
  entries: readonly PreparedLabelDomain[];
  /** Projected rings (map px at 1×) of every region and polygon wall — the occupied set. */
  occRings: readonly ScreenRing[][];
  /** Projected rings of unclaimed land: free for labels, but not "water" for the preference. */
  unclRings: readonly ScreenRing[][];
}

interface Candidate {
  entry: PreparedLabelDomain;
  placement: LabelPlacement;
  /** Screen-space rect centre at the compute `k` (translate-invariant, so overlap is exact). */
  cx: number;
  cy: number;
}

/**
 * Evaluates every domain at zoom `k` and returns the de-collided label items. Async and
 * chunked: each domain is one `placeDomainLabels` call (~2–15 ms with the planar `isFree`),
 * yielding to the event loop every `YIELD_EVERY` domains so zoom/pan never blocks.
 */
export async function computeRegionLabels(input: RegionLabelComputation): Promise<RegionLabelItem[]> {
  const { projection, k, entries, occRings, unclRings } = input;
  const fontPx = labelFontPx(k);
  // Screen px = k × the 1× projection, without the pan translate: placements are
  // translate-invariant, so panning never invalidates them.
  const project = (lon: number, lat: number) => {
    const p = projection([lon, lat]);
    return p === null ? { x: 0, y: 0 } : { x: p[0] * k, y: p[1] * k };
  };
  const project1x = (lon: number, lat: number) => projection([lon, lat]);
  const fastFree = (lon: number, lat: number) => {
    const p = project1x(lon, lat);
    if (p === null) return false;
    return !pointInAny(occRings, p);
  };
  const fastWater = (lon: number, lat: number) => {
    if (!fastFree(lon, lat)) return false;
    const p = project1x(lon, lat);
    return p === null ? false : !pointInAny(unclRings, p);
  };
  const viewport = { project, isFree: fastFree, isWater: fastWater };

  const candidates: Candidate[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const size = labelSizePx(entry.name, fontPx);
    const placements = placeDomainLabels(entry.prepared, size, viewport);
    for (const placement of placements) {
      const c = project(placement.center.lon, placement.center.lat);
      candidates.push({ entry, placement, cx: c.x, cy: c.y });
    }
    if ((i + 1) % YIELD_EVERY === 0) await new Promise((resolve) => setTimeout(resolve, 0));
  }

  // Label-vs-label de-collision (AESTHETICS §2: the lower-priority one yields): larger
  // regions keep their names; ties keep input order. Rects use the placement's own px size.
  candidates.sort((a, b) => b.entry.area - a.entry.area);
  const accepted: Candidate[] = [];
  for (const candidate of candidates) {
    const { placement } = candidate;
    const overlaps = accepted.some((other) => {
      const o = other.placement;
      return (
        Math.abs(candidate.cx - other.cx) < (placement.widthPx + o.widthPx) / 2 + LABEL_COLLISION_GAP_PX &&
        Math.abs(candidate.cy - other.cy) < (placement.heightPx + o.heightPx) / 2 + LABEL_COLLISION_GAP_PX
      );
    });
    if (!overlaps) accepted.push(candidate);
  }

  const items: RegionLabelItem[] = [];
  for (const [index, candidate] of accepted.entries()) {
    const { entry, placement } = candidate;
    const c = project1x(placement.center.lon, placement.center.lat);
    if (c === null) continue;
    let lx: number | null = null;
    let ly: number | null = null;
    if (placement.leaderTo !== null) {
      const l = project1x(placement.leaderTo.lon, placement.leaderTo.lat);
      if (l !== null) {
        lx = l[0];
        ly = l[1];
      }
    }
    items.push({
      key: `${entry.id}:${index}`,
      id: entry.id,
      name: entry.name,
      x: c[0],
      y: c[1],
      lx,
      ly,
      inside: placement.inside,
    });
  }
  return items;
}

/**
 * Re-positions every rendered label for transform `t`: the `<g data-rl>` translate, the
 * live font size (smooth zoom scaling, independent of placement recomputes) and the
 * leader line/dot geometry in screen px. Called on every zoom frame from MapView.
 */
export function placeRegionLabels(root: Element | null, t: ZoomTransform): void {
  if (root === null) return;
  const fontPx = labelFontPx(t.k);
  for (const group of root.querySelectorAll<SVGGElement>("g[data-rl]")) {
    const cx = t.x + t.k * Number(group.dataset.rlX);
    const cy = t.y + t.k * Number(group.dataset.rlY);
    group.setAttribute("transform", `translate(${cx} ${cy})`);
    const text = group.querySelector<SVGTextElement>("[data-rl-text]");
    text?.setAttribute("font-size", String(fontPx));

    const lxRaw = group.dataset.rlLx;
    if (lxRaw === undefined) continue;
    const lx = t.x + t.k * Number(lxRaw);
    const ly = t.y + t.k * Number(group.dataset.rlLy);
    const dx = lx - cx;
    const dy = ly - cy;
    const length = Math.hypot(dx, dy);
    const line = group.querySelector<SVGLineElement>("[data-rl-line]");
    const dot = group.querySelector<SVGCircleElement>("[data-rl-dot]");
    if (line === null || dot === null || length < 1) {
      line?.setAttribute("visibility", "hidden");
      dot?.setAttribute("visibility", "hidden");
      continue;
    }
    line.removeAttribute("visibility");
    dot.removeAttribute("visibility");
    // The line starts at the label rect's edge along the leader direction, not under the text.
    const ux = dx / length;
    const uy = dy / length;
    const chars = Number(group.dataset.rlChars);
    const halfW = (chars * fontPx * LABEL_CHAR_EM) / 2;
    const halfH = (fontPx * LABEL_LINE_EM) / 2;
    const edge = Math.abs(ux) * halfW + Math.abs(uy) * halfH;
    line.setAttribute("x1", String(ux * edge));
    line.setAttribute("y1", String(uy * edge));
    line.setAttribute("x2", String(dx));
    line.setAttribute("y2", String(dy));
    dot.setAttribute("cx", String(dx));
    dot.setAttribute("cy", String(dy));
  }
}

interface RegionLabelsProps {
  items: readonly RegionLabelItem[];
}

/**
 * The label layer itself: one `<g data-rl>` per accepted placement inside the map `<svg>`.
 * Positions are written imperatively by `placeRegionLabels` (screen px); React only
 * re-renders when the placement set changes (zoom settle, data load, resize).
 * `pointer-events-none` + `aria-hidden`: labels never intercept clicks and the inspector
 * carries the name for assistive tech (AESTHETICS §2).
 */
export function RegionLabels({ items }: RegionLabelsProps) {
  return (
    <g className="pointer-events-none font-mono text-mono uppercase" aria-hidden="true">
      {items.map((item) => (
        <g
          key={item.key}
          data-rl={item.id}
          data-rl-x={item.x}
          data-rl-y={item.y}
          data-rl-lx={item.lx ?? undefined}
          data-rl-ly={item.ly ?? undefined}
          data-rl-chars={item.name.length}
        >
          {item.lx !== null && item.ly !== null && (
            <>
              {/* 1 px text-muted leader line ending in a 3 px text dot on the region edge. */}
              <line data-rl-line x1={0} y1={0} x2={0} y2={0} className="stroke-text-muted" strokeWidth={1} />
              <circle data-rl-dot cx={0} cy={0} r={1.5} className="fill-text" />
            </>
          )}
          <text
            data-rl-text
            textAnchor="middle"
            dominantBaseline="central"
            letterSpacing="0.08em"
            strokeWidth={3}
            paintOrder="stroke"
            fontSize={labelFontPx(1)}
            className="fill-text stroke-bg"
          >
            {item.name}
          </text>
        </g>
      ))}
    </g>
  );
}
