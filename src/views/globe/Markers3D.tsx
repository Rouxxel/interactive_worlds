import { useFrame, useThree } from "@react-three/fiber";
import type { CSSProperties, MouseEvent, PointerEvent, RefObject } from "react";
import { useMemo } from "react";
import { PerspectiveCamera, Vector3 } from "three";
import type { Camera } from "three";
import type { Feature, Position } from "geojson";
import { usePlanetData } from "../../App.tsx";
import type { Domain, PlanetData } from "../../data/schema.ts";
import { lonLatToVec3, vec3ToLonLat } from "../../geo/coords.ts";
import type { Vec3 } from "../../geo/coords.ts";
import { placeDomainLabels, prepareDomain } from "../../geo/labels.ts";
import type { LabelPoint, PreparedDomain } from "../../geo/labels.ts";
import { appStore, useAppState } from "../../state/store.ts";
import type { AppState, AppStore } from "../../state/store.ts";
import {
  CALLOUT_CORE_PX,
  CALLOUT_OUTLINE_PX,
  CALLOUT_UNDERLINE_WIDTH,
  CALLOUT_UNDERLINE_Y_EM,
  LABEL_FONT_BASE_PX,
  LABEL_LINE_EM,
  labelCollisionOffsets,
  labelSizePx,
  leaderHitsRect,
  leaderStrokePads,
  routeLeader,
} from "../map/RegionLabels.tsx";
import type { ClipRect, LeaderPoint, LeaderStroke, PreparedLabelDomain } from "../map/RegionLabels.tsx";

/** Minimum hit target of a marker, in CSS px (AESTHETICS.md §8 touch targets). */
export const MARKER_HIT_PX = 44;
/** Markers sit on the globe surface (radius 1). */
const MARKER_RADIUS = 1;

/**
 * `true` when a point on the sphere faces the camera: the dot product of the surface normal
 * (the point itself, for a sphere centred on the origin) and the direction from the point to
 * the camera is not negative. A marker whose point faces away is hidden.
 */
export function isFacingCamera(point: Vec3, cameraPosition: Vec3): boolean {
  const toCamera = {
    x: cameraPosition.x - point.x,
    y: cameraPosition.y - point.y,
    z: cameraPosition.z - point.z,
  };
  return point.x * toCamera.x + point.y * toCamera.y + point.z * toCamera.z >= 0;
}

/** The tiny domains (PRD §2) in legend order. */
export function tinyDomains(domains: readonly Domain[]): Domain[] {
  return domains.filter((domain) => domain.tiny === true).sort((a, b) => a.legendNumber - b.legendNumber);
}

/**
 * Marker buttons by domain id. The DOM layer registers its buttons here and the projector
 * inside the canvas moves them every frame, so a camera move never re-renders React.
 */
export class MarkerRegistry {
  private readonly elements = new Map<string, HTMLElement>();
  private label: { id: string; element: HTMLElement } | null = null;

  attach(id: string, element: HTMLElement): void {
    // The element starts hidden in the DOM. React can reattach a callback ref on
    // a later commit; hiding an already projected button here would blur it.
    this.elements.set(id, element);
  }

  detach(id: string, element: HTMLElement): void {
    if (this.elements.get(id) === element) this.elements.delete(id);
  }

  get(id: string): HTMLElement | undefined {
    return this.elements.get(id);
  }

  /** Registers the selected-region label, anchored at domain `id`'s centre (one at a time). */
  attachLabel(id: string, element: HTMLElement): void {
    this.label = { id, element };
    placeMarker(element, null);
  }

  detachLabel(element: HTMLElement): void {
    if (this.label?.element === element) this.label = null;
  }

  /** The selected-region label and the domain it is anchored to, if one is mounted. */
  selectedLabel(): { id: string; element: HTMLElement } | null {
    return this.label;
  }
}

/**
 * Moves a marker's centre to `screen` (CSS px from the overlay's top-left corner), or hides it
 * when `screen` is `null`. A hidden marker gets the `hidden` attribute, so it is neither
 * rendered, focusable, clickable nor in the accessibility tree.
 */
export function placeMarker(element: HTMLElement, screen: { x: number; y: number } | null): void {
  if (screen === null) {
    if (!element.hidden) element.hidden = true;
    return;
  }
  element.style.transform = `translate(${screen.x.toFixed(1)}px, ${screen.y.toFixed(1)}px) translate(-50%, -50%)`;
  if (element.hidden) element.hidden = false;
}

interface Anchor {
  id: string;
  point: Vector3;
}

const scratch = new Vector3();

interface ScreenSize {
  width: number;
  height: number;
}

/** Places `element` at `point`'s projection, or hides it when the point faces away or is off screen. */
function projectOne(element: HTMLElement, point: Vector3, camera: Camera, size: ScreenSize): void {
  if (!isFacingCamera(point, camera.position)) {
    placeMarker(element, null);
    return;
  }
  scratch.copy(point).project(camera);
  // Off-screen anchors (the globe overflows narrow viewports) hide too, so Tab never lands on them.
  const onScreen = Math.abs(scratch.x) <= 1 && Math.abs(scratch.y) <= 1;
  placeMarker(
    element,
    onScreen ? { x: ((scratch.x + 1) / 2) * size.width, y: ((1 - scratch.y) / 2) * size.height } : null,
  );
}

/**
 * Projects every marker anchor, and the selected-region label's anchor, through the camera and
 * places their elements (module-level: it mutates the camera's matrices).
 */
export function projectMarkers(
  registry: MarkerRegistry,
  anchors: readonly Anchor[],
  centers: ReadonlyMap<string, Vector3>,
  camera: Camera,
  size: ScreenSize,
): void {
  // OrbitControls and the camera focus moved the camera this frame; the matrices catch up only at render.
  camera.updateMatrixWorld();
  for (const anchor of anchors) {
    const element = registry.get(anchor.id);
    if (element !== undefined) projectOne(element, anchor.point, camera, size);
  }
  const label = registry.selectedLabel();
  if (label === null) return;
  const center = centers.get(label.id);
  if (center === undefined) placeMarker(label.element, null);
  else projectOne(label.element, center, camera, size);
}

/** Each domain's centre on the globe surface, by id. */
export function domainCenters(domains: readonly Domain[]): Map<string, Vector3> {
  return new Map(
    domains.map((domain) => {
      const p = lonLatToVec3(domain.center.lon, domain.center.lat, MARKER_RADIUS);
      return [domain.id, new Vector3(p.x, p.y, p.z)];
    }),
  );
}

/**
 * Inside the `<Canvas>`: projects each tiny domain's centre (and the selected region's, for
 * its label) to screen space every frame and writes the CSS transform straight onto the
 * marker button or label. Mount it after the controls and camera focus so it sees the
 * camera's final position for the frame.
 */
export function MarkerProjector({ registry }: { registry: MarkerRegistry }) {
  const data = usePlanetData();
  const camera = useThree((state) => state.camera);
  const size = useThree((state) => state.size);
  const centers = useMemo(() => domainCenters(data.domains), [data]);
  const anchors = useMemo<Anchor[]>(
    () =>
      tinyDomains(data.domains).flatMap((domain) => {
        const point = centers.get(domain.id);
        return point === undefined ? [] : [{ id: domain.id, point }];
      }),
    [data, centers],
  );

  useFrame(() => projectMarkers(registry, anchors, centers, camera, size));
  return null;
}

// ---------------------------------------------------------------------------
// Region-name labels (F-33; PRD "Labels", AESTHETICS.md §2)
//
// `computeGlobeLabels` runs the F-31 `placeDomainLabels` search ONCE per data load
// (and per viewport-height change) against a reference sphere-metric viewport, and
// returns lon/lat anchors. `projectGlobeLabels` then runs every frame inside the
// canvas: it projects each anchor through the camera, culls back-facing/off-screen
// labels, applies the zoom gate and a fit check from the region's apparent size,
// re-validates outside (water) placements against a precomputed free-space grid,
// and greedily de-collides screen rects — all O(domains), no React re-renders.
//
// Why not `placeDomainLabels` per frame (the F-32 warning): placements are lon/lat
// and rotation-invariant — only facing, apparent scale and screen overlap change
// per frame, and all three are cheap projections/gates. The expensive part of
// F-31 is the `isFree` search, so it runs once against a 1° lon/lat occupancy grid
// rasterized from the pack's polygon features (region/wall = occupied, unclaimed =
// free-but-not-water, everything else = water), the same render-truth trick F-32
// used with projected rings. Outside placements are re-checked against that grid
// per frame because their degree footprint grows as the camera pulls back.
// ---------------------------------------------------------------------------

/** Zoom gate: a region whose apparent extent drops below this hides its label (F-31 default). */
export const GLOBE_LABEL_MIN_REGION_PX = 24;
/** Extra air kept between two label rects when de-colliding, in px (same as the map). */
const LABEL_GAP_PX = 4;
/** Clearance F-31 pads around a label rect, in px (its `paddingPx` default). */
const LABEL_PAD_PX = 2;
/** Inside placements must keep this margin over the label size at the live scale. */
const INSIDE_FIT = 1.15;
/** Reference camera for the one-shot placement pass: the globe's default distance and fov. */
const LABEL_REF_DISTANCE = 2.8;
const LABEL_FOV_DEG = 45;
const DEG = Math.PI / 180;

/** One accepted label placement, ready for per-frame projection. */
export interface GlobeLabelItem {
  /** Unique React key; seam sides of one domain share `id` but differ in `key`. */
  key: string;
  id: string;
  name: string;
  /** The region's fill colour (`Domain.color`), used by the outside callout. */
  color: string;
  /** Label anchor in lon/lat (what gets projected) and its unit-sphere position. */
  center: LabelPoint;
  anchor: Vec3;
  /** Region-edge anchor for the leader line (`null` = inside placement). */
  leaderTo: LabelPoint | null;
  leaderAnchor: Vec3 | null;
  /** Nearest and distributed coast vertices, projected only when the preferred anchor is obstructed. */
  boundary?: readonly Vec3[];
  inside: boolean;
  widthPx: number;
  heightPx: number;
  /** Wrapped layout (F-37): the name split into centred lines; render instead of `name`. */
  lines?: string[];
  /** Tilted layout (F-37): screen-space rotation around the label centre, degrees. */
  rotationDeg?: number;
  /** Region extent in radians (lon span scaled by cos latitude, lat span) for the gates. */
  wRad: number;
  hRad: number;
  /** cos(latitude of the anchor): longitude degrees shrink by this on the sphere. */
  cosLat: number;
  /** Approximate region size for label-vs-label priority (larger regions keep names). */
  area: number;
}

/** The computed label set plus the free-space predicate the per-frame pass reuses. */
export interface GlobeLabels {
  /** Sorted by descending `area`: the per-frame de-collision keeps the earlier ones. */
  items: GlobeLabelItem[];
  /** True only on water and unclaimed land (never inside a region or on a wall). */
  isFree(lon: number, lat: number): boolean;
  /** True over open water only (the F-31 water preference). */
  isWater(lon: number, lat: number): boolean;
}

// --- Free-space grid -------------------------------------------------------

const GRID_LON_CELLS = 360;
const GRID_LAT_CELLS = 180;
const GRID_OCCUPIED = 1;
const GRID_UNCLAIMED = 2;

interface LabelPoly {
  /** Rings with longitudes unwrapped across the ±180 seam. */
  rings: [number, number][][];
  minLon: number;
  maxLon: number;
  minLat: number;
  maxLat: number;
}

/** Linear rings of a Polygon/MultiPolygon geometry (empty for anything else, e.g. wall lines). */
function ringsOfGeometry(geometry: Feature["geometry"]): Position[][] {
  if (geometry === null) return [];
  if (geometry.type === "Polygon") return geometry.coordinates;
  if (geometry.type === "MultiPolygon") return geometry.coordinates.flat();
  return [];
}

/** Unwraps a ring's longitudes so neighbours never jump more than 180° (seam safety). */
function unwrapRing(ring: readonly Position[]): [number, number][] {
  const out: [number, number][] = [];
  let prev = 0;
  for (const p of ring) {
    let lon = p[0];
    if (out.length > 0) lon += 360 * Math.round((prev - lon) / 360);
    out.push([lon, p[1]]);
    prev = lon;
  }
  return out;
}

/** Even-odd point-in-polygon over unwrapped lon/lat rings (same rule as the map's `pointInRings`). */
function pointInPoly(rings: readonly [number, number][][], x: number, y: number): boolean {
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

/** Polygon features of the given `kind`s (`region`/`wall` occupied, `unclaimed` free land). */
function labelPolys(features: readonly Feature[], kinds: ReadonlySet<string>): LabelPoly[] {
  const polys: LabelPoly[] = [];
  for (const feature of features) {
    const kind = feature.properties?.kind;
    if (typeof kind !== "string" || !kinds.has(kind)) continue;
    const rings = ringsOfGeometry(feature.geometry).map(unwrapRing);
    if (rings.length === 0) continue;
    let minLon = Infinity;
    let maxLon = -Infinity;
    let minLat = Infinity;
    let maxLat = -Infinity;
    for (const ring of rings) {
      for (const [lon, lat] of ring) {
        if (lon < minLon) minLon = lon;
        if (lon > maxLon) maxLon = lon;
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
      }
    }
    polys.push({ rings, minLon, maxLon, minLat, maxLat });
  }
  return polys;
}

/**
 * Rasterizes one polygon into the 1° grid at cell centres (unwrapped longitude chosen
 * next to the polygon's mid-longitude, so seam-crossing rings classify correctly).
 */
function rasterizePoly(grid: Uint8Array, poly: LabelPoly, cls: number): void {
  const midLon = (poly.minLon + poly.maxLon) / 2;
  const ix0 = Math.floor(poly.minLon + 180) - 1;
  const ix1 = Math.ceil(poly.maxLon + 180) + 1;
  const iy0 = Math.max(0, Math.floor(poly.minLat + 90) - 1);
  const iy1 = Math.min(GRID_LAT_CELLS - 1, Math.ceil(poly.maxLat + 90) + 1);
  for (let iy = iy0; iy <= iy1; iy++) {
    const lat = -89.5 + iy;
    for (let ix = ix0; ix <= ix1; ix++) {
      const wrapped = ((ix % GRID_LON_CELLS) + GRID_LON_CELLS) % GRID_LON_CELLS;
      const base = -180 + wrapped + 0.5;
      const lon = base + 360 * Math.round((midLon - base) / 360);
      if (!pointInPoly(poly.rings, lon, lat)) continue;
      grid[iy * GRID_LON_CELLS + wrapped] = cls;
    }
  }
}

/** Grid index of the 1° cell containing `lon`/`lat` (longitude wraps, latitude clamps). */
function gridIndex(lon: number, lat: number): number {
  const l = ((((lon + 180) % 360) + 360) % 360) - 180;
  const ix = Math.min(GRID_LON_CELLS - 1, Math.max(0, Math.floor(l + 180)));
  const iy = Math.min(GRID_LAT_CELLS - 1, Math.max(0, Math.floor(lat + 90)));
  return iy * GRID_LON_CELLS + ix;
}

const OCCUPIED_KINDS: ReadonlySet<string> = new Set(["region", "wall"]);
const UNCLAIMED_KINDS: ReadonlySet<string> = new Set(["unclaimed"]);
const YIELD_EVERY = 8;

/**
 * Builds the 1° free-space grid once per data load: `unclaimed` cells first, then
 * `region`/`wall` cells overwrite them, so occupied always wins any overlap. Yields to
 * the event loop every `YIELD_EVERY` polygons so pack load never blocks.
 */
async function buildFreeGrid(features: readonly Feature[], next: () => Promise<void>): Promise<Uint8Array> {
  const grid = new Uint8Array(GRID_LON_CELLS * GRID_LAT_CELLS);
  let sinceYield = 0;
  const bump = async () => {
    sinceYield += 1;
    if (sinceYield >= YIELD_EVERY) {
      sinceYield = 0;
      await next();
    }
  };
  for (const poly of labelPolys(features, UNCLAIMED_KINDS)) {
    rasterizePoly(grid, poly, GRID_UNCLAIMED);
    await bump();
  }
  for (const poly of labelPolys(features, OCCUPIED_KINDS)) {
    rasterizePoly(grid, poly, GRID_OCCUPIED);
    await bump();
  }
  return grid;
}

// --- One-shot placement ------------------------------------------------------

type LabelSide = PreparedDomain["sides"][number];

/** The seam side a placement belongs to (its centre's longitude sign picks the side). */
function sideForPlacement(prepared: PreparedDomain, center: LabelPoint): LabelSide | undefined {
  const sign = center.lon > 0 ? 1 : center.lon < 0 ? -1 : 0;
  return (
    prepared.sides.find((side) => side.sign === sign) ??
    prepared.sides.find((side) => side.sign === 0) ??
    prepared.sides[0]
  );
}

/**
 * Runs the F-31 placement search for every domain at the reference scale (the globe's
 * default camera: `LABEL_REF_DISTANCE` out, `LABEL_FOV_DEG`, the current viewport
 * height) and returns the lon/lat anchors plus the free-space grid. Async and chunked:
 * each domain is one `placeDomainLabels` call, yielding every few domains.
 */
export async function computeGlobeLabels(data: PlanetData, viewportHeightPx: number,
  next: () => Promise<void> = () => new Promise(resolve => setTimeout(resolve, 0)),
): Promise<GlobeLabels> {
  const featureById = new Map<string, Feature>();
  for (const feature of data.features.features) {
    const kind = feature.properties?.kind;
    if (feature.id === undefined || (kind !== "region" && kind !== "wall" && kind !== "unclaimed")) continue;
    const type = feature.geometry?.type;
    if (type !== "Polygon" && type !== "MultiPolygon") continue;
    featureById.set(String(feature.id), feature);
  }
  const entries: PreparedLabelDomain[] = [];
  // Sign of each domain's declared centre longitude: on the globe a seam-crossing
  // domain is ONE contiguous region, so its ±180 side split (a flat-map artifact)
  // must collapse back to a single placement — F-38.
  const centerSign = new Map<string, -1 | 0 | 1>();
  for (const domain of data.domains) {
    const feature = featureById.get(domain.id);
    if (feature === undefined) continue;
    // F-40: wall-kind domains (The Shield — the only wall in the pack) are barriers,
    // not named regions: no interior label and no outside callout on the globe either.
    // They stay fully pickable; the inspector and the selected accent plate carry the name.
    if (feature.properties?.kind === "wall") continue;
    const prepared = prepareDomain(feature, { lon: domain.center.lon, lat: domain.center.lat });
    centerSign.set(domain.id, domain.center.lon > 0 ? 1 : domain.center.lon < 0 ? -1 : 0);
    // Larger regions win label-vs-label de-collision; sum each seam side's degree span.
    const area = prepared.sides.reduce(
      (sum, side) => sum + (side.bounds.maxLon - side.bounds.minLon) * (side.bounds.maxLat - side.bounds.minLat),
      0,
    );
    entries.push({ id: domain.id, name: domain.name, color: domain.color, prepared, area });
  }

  const grid = await buildFreeGrid(data.features.features, next);
  const isFree = (lon: number, lat: number) => grid[gridIndex(lon, lat)] !== GRID_OCCUPIED;
  const isWater = (lon: number, lat: number) => grid[gridIndex(lon, lat)] === 0;

  // Reference scale: px per degree of surface arc for a region facing the camera
  // at the default globe view (focal length / surface depth, degrees per radian).
  // The surface point under the camera axis is `LABEL_REF_DISTANCE - 1` from the
  // camera (the globe's radius is 1), NOT `LABEL_REF_DISTANCE` — dividing by the
  // centre distance shrank every region's apparent size by ~1.8/2.8, so interiors
  // that fit on the map fell back to arrow callouts on the globe (F-39).
  const height = viewportHeightPx > 0 ? viewportHeightPx : 800;
  const focalPx = height / 2 / Math.tan((LABEL_FOV_DEG * Math.PI) / 360);
  const pxPerDeg = (focalPx / (LABEL_REF_DISTANCE - 1)) * DEG;
  const viewport = {
    // Sphere metric seen face-on: longitude degrees shrink by cos(latitude)
    // (meridians converge toward the poles), latitude degrees are uniform arc.
    // This tangent-plane approximation of the globe view lets `pxPerDegAt`
    // derive the correct local scale per side/candidate — no `pxPerDeg`
    // override, which would force one uniform equirectangular scale.
    project: (lon: number, lat: number) => ({
      x: lon * pxPerDeg * Math.cos(lat * DEG),
      y: -lat * pxPerDeg,
    }),
    isFree,
    isWater,
  };

  const items: GlobeLabelItem[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const size = labelSizePx(entry.name, LABEL_FONT_BASE_PX);
    // F-37 opt-in: horizontal → wrapped → tilted inside layouts; `lines` and
    // `rotationDeg` come back on the placement and drive the DOM render below.
    const placements = placeDomainLabels(entry.prepared, size, viewport, {
      text: entry.name,
      allowRotated: true,
    });
    // F-38: `placeDomainLabels` returns one placement per ±180 seam side — correct
    // for the flat map, where the two sides are separate screen blobs. On the globe
    // both sides are simultaneously visible and project into the same territory, so
    // keep exactly one: prefer the side the domain's declared centre sits on, then
    // an inside placement over a callout.
    let kept = placements;
    if (placements.length > 1) {
      const sign = centerSign.get(entry.id) ?? 0;
      const onCenterSide = placements.filter(
        (p) => sideForPlacement(entry.prepared, p.center)?.sign === sign,
      );
      const pool = onCenterSide.length > 0 ? onCenterSide : placements;
      kept = [pool.find((p) => p.inside) ?? pool[0]];
    }
    for (const [index, placement] of kept.entries()) {
      const side = sideForPlacement(entry.prepared, placement.center);
      const spanLon = side === undefined ? 0 : side.bounds.maxLon - side.bounds.minLon;
      const spanLat = side === undefined ? 0 : side.bounds.maxLat - side.bounds.minLat;
      const midLat = side === undefined ? 0 : (side.bounds.minLat + side.bounds.maxLat) / 2;
      const anchor = lonLatToVec3(placement.center.lon, placement.center.lat, 1);
      const edge = placement.leaderTo && lonLatToVec3(placement.leaderTo.lon, placement.leaderTo.lat, 1);
      let boundary: Vec3[] | undefined;
      if (edge && side) {
        const vertices = side.vertices.map(p => lonLatToVec3(p.lon, p.lat, 1));
        const alignment = (p: Vec3) => p.x * edge.x + p.y * edge.y + p.z * edge.z;
        vertices.sort((a, b) => alignment(b) - alignment(a));
        // Keep nearby alternatives and sample the rest of the shore. Per-frame
        // routing then has a fixed budget regardless of polygon resolution.
        const nearCount = 16, coastSamples = 48;
        boundary = vertices.slice(0, nearCount);
        const remaining = vertices.length - nearCount;
        const samples = Math.min(remaining, coastSamples);
        for (let i = 0; i < samples; i++) {
          boundary.push(vertices[nearCount + Math.floor(i * remaining / samples)]);
        }
      }
      items.push({
        key: `${entry.id}:${index}`,
        id: entry.id,
        name: entry.name,
        color: entry.color,
        center: placement.center,
        anchor,
        leaderTo: placement.leaderTo,
        leaderAnchor: edge,
        ...(boundary && { boundary }),
        inside: placement.inside,
        widthPx: placement.widthPx,
        heightPx: placement.heightPx,
        ...(placement.lines !== undefined ? { lines: placement.lines } : {}),
        ...(placement.rotationDeg !== undefined && placement.rotationDeg !== 0
          ? { rotationDeg: placement.rotationDeg }
          : {}),
        wRad: spanLon * DEG * Math.cos(midLat * DEG),
        hRad: spanLat * DEG,
        cosLat: Math.cos(placement.center.lat * DEG),
        area: entry.area,
      });
    }
    if ((i + 1) % YIELD_EVERY === 0) await next();
  }
  // De-collision priority: larger regions keep their names (ties keep input order).
  items.sort((a, b) => b.area - a.area);
  return { items, isFree, isWater };
}

// --- Per-frame projection ----------------------------------------------------

/** Label elements by placement key (the DOM layer registers them; see `LabelRegistry`). */
export interface LabelParts {
  element: HTMLElement;
  /** Light casing under the domain-colour leader core (F-35). */
  halo: SVGPolylineElement | null;
  line: SVGPolylineElement | null;
  /** Short domain-colour underline under the name that the leader meets (F-35). */
  underline: SVGLineElement | null;
  dot: SVGCircleElement | null;
}

/**
 * DOM label elements by placement key — the label counterpart of `MarkerRegistry`.
 * `attach` grabs the leader parts once so the per-frame pass never queries the DOM.
 */
export class LabelRegistry {
  private readonly items = new Map<string, LabelParts>();

  attach(key: string, element: HTMLElement): void {
    this.items.set(key, {
      element,
      halo: element.querySelector("polyline[data-gl-halo]"),
      line: element.querySelector("polyline[data-gl-line]"),
      underline: element.querySelector("line[data-gl-underline]"),
      dot: element.querySelector("circle[data-gl-dot]"),
    });
    // Hidden until the first frame has placed it.
    placeMarker(element, null);
  }

  detach(key: string, element: HTMLElement): void {
    if (this.items.get(key)?.element === element) this.items.delete(key);
  }

  get(key: string): LabelParts | undefined {
    return this.items.get(key);
  }
}

const labelScratch = new Vector3();
/**
 * Accepted label rects (centre + rotated-footprint size) plus, for callouts, the
 * leader stroke they paint — F-42 makes both obstacles for later labels, exactly
 * like the map's `computeRegionLabels` pass.
 */
const acceptedLabels: { key: string; x: number; y: number; w: number; h: number; leader: LeaderStroke | null }[] = [];
/** The leader's label-side end sits this far below the label centre (F-35 underline point). */
const LEADER_UNDERLINE_OFFSET_PX = LABEL_FONT_BASE_PX * CALLOUT_UNDERLINE_Y_EM;
const LEADER_STROKE_PADS = leaderStrokePads(LABEL_FONT_BASE_PX);

/** Hides a label's leader, underline and edge dot (the text stays governed by `placeMarker`). */
function hideLabelLeader(parts: LabelParts): void {
  parts.halo?.setAttribute("visibility", "hidden");
  parts.line?.setAttribute("visibility", "hidden");
  parts.underline?.setAttribute("visibility", "hidden");
  parts.dot?.setAttribute("visibility", "hidden");
}

/**
 * The live degree footprint of an outside label still sits on free space: at the
 * current camera distance the fixed-px label covers `hwDeg`/`hhDeg` degrees, and all
 * nine rect samples must stay off regions and walls (the F-31 `rectFree` rule).
 */
function outsideStillFree(
  item: GlobeLabelItem,
  center: LabelPoint,
  isFree: (lon: number, lat: number) => boolean,
  pxPerRad: number,
  g: number,
): boolean {
  const pxPerDegLat = pxPerRad * DEG * g;
  const pxPerDegLon = pxPerDegLat * Math.cos(center.lat * DEG);
  if (pxPerDegLon < 1e-9 || pxPerDegLat < 1e-9) return false;
  const hwDeg = (item.widthPx / 2 + LABEL_PAD_PX) / pxPerDegLon;
  const hhDeg = (item.heightPx / 2 + LABEL_PAD_PX) / pxPerDegLat;
  for (const fx of [-1, 0, 1]) {
    for (const fy of [-1, 0, 1]) {
      if (!isFree(center.lon + fx * hwDeg, center.lat + fy * hhDeg)) return false;
    }
  }
  return true;
}

/**
 * Screen position of one label anchor, or `null` when it must stay hidden: selected
 * domain (its accent plate carries the name), back-facing, off screen, below the zoom
 * gate, or an inside label that no longer fits its (shrunken) region. For outside
 * callouts a rect that now covers a region does NOT hide the label here: `free` comes
 * back `false` and the de-collision pass fans the callout out to a legal offset
 * instead (F-41 — a crowded callout must offset like a colliding one, not always lose).
 */
function projectLabelAnchor(
  item: GlobeLabelItem,
  camera: Camera,
  size: { width: number; height: number },
  focalPx: number,
  labels: GlobeLabels,
  selectedId: string | null,
): { x: number; y: number; pxPerRad: number; g: number; free: boolean } | null {
  if (selectedId === item.id) return null;
  const a = item.anchor;
  if (!isFacingCamera(a, camera.position)) return null;
  labelScratch.set(a.x, a.y, a.z).project(camera);
  if (Math.abs(labelScratch.x) > 1 || Math.abs(labelScratch.y) > 1) return null;
  const x = ((labelScratch.x + 1) / 2) * size.width;
  const y = ((1 - labelScratch.y) / 2) * size.height;

  // Apparent scale at the anchor: focal length / distance to the surface point,
  // foreshortened by the incidence angle `g` (1 face-on, →0 at the limb).
  const tx = camera.position.x - a.x;
  const ty = camera.position.y - a.y;
  const tz = camera.position.z - a.z;
  const dist = Math.hypot(tx, ty, tz);
  if (!(dist > 1e-6) || focalPx <= 0) return null;
  const g = Math.min(1, Math.max(0.05, (a.x * tx + a.y * ty + a.z * tz) / dist));
  const pxPerRad = focalPx / dist;
  const appW = item.wRad * pxPerRad * g;
  const appH = item.hRad * pxPerRad * g;
  if (Math.min(appW, appH) < GLOBE_LABEL_MIN_REGION_PX) return null;
  if (item.inside) {
    // The degree-space rect was verified inside at compute time; as the camera pulls
    // back the same px label covers more degrees, so require the region to still
    // clear the label with a margin. F-37: the footprint is the rotated bounding
    // box — a tilted label needs the region to clear its full screen extent.
    // (Inline, allocation-free: this runs per item per frame.)
    const rot = item.rotationDeg ?? 0;
    const rad = (rot * Math.PI) / 180;
    const c = Math.abs(Math.cos(rad));
    const s = Math.abs(Math.sin(rad));
    const footW = item.widthPx * c + item.heightPx * s;
    const footH = item.widthPx * s + item.heightPx * c;
    if (appW < footW * INSIDE_FIT || appH < footH * INSIDE_FIT) return null;
  }
  // F-41: an outside callout whose live rect left free space is not dropped here —
  // it reports `free: false` and the de-collision pass tries legal offsets first.
  const free = item.inside || outsideStillFree(item, item.center, labels.isFree, pxPerRad, g);
  return { x, y, pxPerRad, g, free };
}

/** Screen position of the leader's region-edge anchor, or `null` when it must not draw. */
function leaderScreenPoint(
  leader: Vec3 | null,
  camera: Camera,
  size: { width: number; height: number },
): { x: number; y: number } | null {
  if (leader === null || !isFacingCamera(leader, camera.position)) return null;
  labelScratch.set(leader.x, leader.y, leader.z).project(camera);
  if (Math.abs(labelScratch.x) > 1 || Math.abs(labelScratch.y) > 1) return null;
  return { x: ((labelScratch.x + 1) / 2) * size.width, y: ((1 - labelScratch.y) / 2) * size.height };
}

/**
 * Approximate lon/lat under a screen-space offset from a label's anchor (F-36): the
 * local scale is `pxPerRad·g` px per radian of surface motion — the same
 * foreshortening the gates use — applied along the camera's right/up axes. Only used
 * to re-validate a de-collision offset against the free-space grid; the rendered
 * position stays the exact screen point.
 */
function offsetCenter(
  item: GlobeLabelItem,
  offset: { x: number; y: number },
  camera: Camera,
  pxPerRad: number,
  g: number,
): LabelPoint | null {
  if (pxPerRad * g < 1e-9) return null;
  const e = camera.matrixWorld.elements;
  // Screen y grows downward while the camera's up axis points up on screen.
  const s = 1 / (pxPerRad * g);
  const ox = offset.x * s;
  const oy = -offset.y * s;
  labelScratch.set(
    item.anchor.x + e[0] * ox + e[4] * oy,
    item.anchor.y + e[1] * ox + e[5] * oy,
    item.anchor.z + e[2] * ox + e[6] * oy,
  );
  if (labelScratch.lengthSq() < 1e-12) return null;
  labelScratch.normalize();
  return vec3ToLonLat(labelScratch);
}

/** Draw a complete route in the label SVG's local coordinates. */
function placeLabelLeader(parts: LabelParts, item: GlobeLabelItem, center: LeaderPoint, route: readonly LeaderPoint[]): void {
  const ox = item.widthPx / 2 - center.x;
  const oy = item.heightPx / 2 - center.y;
  const points = route.map(p => `${p.x + ox},${p.y + oy}`).join(" ");
  const edge = route[route.length - 1];
  for (const el of [parts.halo, parts.line]) {
    el?.removeAttribute("visibility");
    el?.setAttribute("points", points);
  }
  parts.underline?.removeAttribute("visibility");
  parts.dot?.removeAttribute("visibility");
  parts.dot?.setAttribute("cx", String(edge.x + ox));
  parts.dot?.setAttribute("cy", String(edge.y + oy));
}

/** Route in screen pixels, where the fixed-width lettering and its halo are painted. */
function globeLeaderRoute(
  item: GlobeLabelItem, center: LeaderPoint, camera: Camera, size: ScreenSize, edgeDots: readonly ClipRect[],
): LeaderPoint[] | null {
  const start = { x: center.x, y: center.y + LEADER_UNDERLINE_OFFSET_PX };
  const obstacles = [...edgeDots];
  const pad = LEADER_STROKE_PADS.linePad + 3;
  for (const other of acceptedLabels) {
    if (other.key !== item.key) {
      obstacles.push({ cx: other.x, cy: other.y, ex: other.w / 2 + pad, ey: other.h / 2 + pad });
    }
  }
  // Protect this title too: a leader going north must leave from below its
  // underline and pass around the letters. The lower edge allows attachment.
  const top = center.y - item.heightPx / 2 - pad;
  const bottom = start.y - 0.5;
  obstacles.push({ cx: center.x, cy: (top + bottom) / 2, ex: item.widthPx / 2 + pad, ey: (bottom - top) / 2 });
  const contains = (r: ClipRect, p: LeaderPoint) =>
    Math.abs(p.x - r.cx) <= r.ex && Math.abs(p.y - r.cy) <= r.ey;
  if (obstacles.some(r => contains(r, start))) return null;
  const tryEdge = (edge: Vec3 | null) => {
    const end = leaderScreenPoint(edge, camera, size);
    if (!end || obstacles.some(r => contains(r, end))) return null;
    return routeLeader(start, end, obstacles, 0);
  };
  const preferred = tryEdge(item.leaderAnchor);
  if (preferred) return preferred;
  for (const edge of item.boundary ?? []) {
    const route = tryEdge(edge);
    if (route) return route;
  }
  return null;
}

/**
 * Projects every computed label anchor through the camera and places its DOM element
 * (module-level: it mutates the camera's matrices). Runs inside `<Canvas>` after the
 * controls and camera focus so it sees the camera's final position for the frame.
 * `items` arrive area-sorted, so the greedy de-collision below keeps the largest
 * regions' names first — the same priority rule as the map's `computeRegionLabels`.
 */
export function projectGlobeLabels(
  registry: LabelRegistry,
  labels: GlobeLabels,
  camera: Camera,
  size: { width: number; height: number },
  selectedId: string | null,
): void {
  camera.updateMatrixWorld();
  const fov = camera instanceof PerspectiveCamera ? camera.fov : LABEL_FOV_DEG;
  const focalPx = size.height > 0 ? size.height / 2 / Math.tan((fov * Math.PI) / 360) : 0;
  acceptedLabels.length = 0;
  // F-42: leaders draw in a second pass, after every label's final rect is known.
  const drawList: { parts: LabelParts; item: GlobeLabelItem; placed: { x: number; y: number } }[] = [];
  for (const item of labels.items) {
    const parts = registry.get(item.key);
    if (parts === undefined) continue;
    const point = projectLabelAnchor(item, camera, size, focalPx, labels, selectedId);
    // F-37: de-collision runs on the rotated bounding box, so a tilted label
    // reserves the screen space it actually paints, not its unrotated rect.
    // (Inline, allocation-free: this runs per item per frame.)
    const rot = item.rotationDeg ?? 0;
    const rad = (rot * Math.PI) / 180;
    const c = Math.abs(Math.cos(rad));
    const s = Math.abs(Math.sin(rad));
    const w = item.widthPx * c + item.heightPx * s;
    const h = item.widthPx * s + item.heightPx * c;
    const overlaps = (x: number, y: number) =>
      acceptedLabels.some(
        (other) =>
          Math.abs(x - other.x) < (w + other.w) / 2 + LABEL_GAP_PX &&
          Math.abs(y - other.y) < (h + other.h) / 2 + LABEL_GAP_PX,
      );
    let placed: { x: number; y: number } | null = null;
    if (point !== null) {
      // F-42: the leader stroke this callout would paint from a candidate centre —
      // from the underline point under the name to the fixed region-edge anchor —
      // plus every accepted label's stroke, are obstacles alongside the text rects.
      const leaderEnd = leaderScreenPoint(item.leaderAnchor, camera, size);
      const coversEdge = (x: number, y: number) => leaderEnd !== null &&
        Math.abs(leaderEnd.x - x) < w / 2 + LEADER_STROKE_PADS.dotPad &&
        Math.abs(leaderEnd.y - y) < h / 2 + LEADER_STROKE_PADS.dotPad;
      const strokeAt = (x: number, y: number): LeaderStroke | null => {
        if (leaderEnd === null) return null;
        // `placeLabelLeader` hides the callout when the anchor sits under the name.
        if (Math.hypot(leaderEnd.x - x, leaderEnd.y - y) < 1) return null;
        return {
          x1: x,
          y1: y + LEADER_UNDERLINE_OFFSET_PX,
          x2: leaderEnd.x,
          y2: leaderEnd.y,
          ...LEADER_STROKE_PADS,
        };
      };
      const blockedAt = (x: number, y: number): boolean => {
        if (overlaps(x, y)) return true;
        const stroke = strokeAt(x, y);
        const ex = w / 2;
        const ey = h / 2;
        for (const other of acceptedLabels) {
          if (stroke !== null && leaderHitsRect(stroke, other.x, other.y, other.w / 2, other.h / 2)) {
            return true;
          }
          if (other.leader !== null && leaderHitsRect(other.leader, x, y, ex, ey)) return true;
        }
        return false;
      };
      // F-41: a callout whose rect left free space (`free === false`) takes the same
      // offset path as a colliding label — it fans out to the nearest legal spot
      // rather than always losing its name (the Eye of Agamotto sits in a free-space
      // channel between Doomgard and Doomstadt where the fixed anchor almost never
      // keeps its whole rect clear).
      // F-42: a free, non-overlapping spot is kept as-is — the exact pre-F-42 rule.
      // Leaders that still reach foreign text are handled twice over: offsets prefer
      // arrow-clean spots, and pass 2 routes around any remaining obstruction.
      if (point.free && !overlaps(point.x, point.y) && !coversEdge(point.x, point.y)) {
        placed = point;
      } else {
        // F-36: a colliding label slides BESIDE the placed ones (perpendicular to its
        // leader first — the callout fans out while the leader re-aims at the same
        // region-edge anchor) instead of being dropped. Every offset must clear the
        // placed rects AND stay legal: inside labels keep their centre on occupied
        // ground, outside callouts keep their rect on free space. Only when no offset
        // qualifies is the label gated out — the same rule the map's
        // `computeRegionLabels` applies, never winner-takes-all.
        const ldx = leaderEnd === null ? 0 : leaderEnd.x - point.x;
        const ldy = leaderEnd === null ? 0 : leaderEnd.y - point.y;
        const offsets = labelCollisionOffsets(ldx, ldy, w, h);
        const tryOffsets = (arrowAware: boolean): boolean => {
          for (const [ox, oy] of offsets) {
            const cx = point.x + ox;
            const cy = point.y + oy;
            if (coversEdge(cx, cy)) continue;
            if (arrowAware ? blockedAt(cx, cy) : overlaps(cx, cy)) continue;
            const center = offsetCenter(item, { x: ox, y: oy }, camera, point.pxPerRad, point.g);
            if (center === null) continue;
            const valid = item.inside
              ? !labels.isFree(center.lon, center.lat)
              : outsideStillFree(item, center, labels.isFree, point.pxPerRad, point.g);
            if (!valid) continue;
            placed = { x: cx, y: cy };
            return true;
          }
          return false;
        };
        // F-42: prefer an arrow-clean spot; when the cluster is too tight (a leader
        // anchor can sit inside foreign text, so no offset can ever clear it), take
        // the nearest rect-legal spot and route around the obstruction in pass 2.
        if (!tryOffsets(true)) {
          tryOffsets(false);
        }
      }
    }
    if (placed === null) {
      placeMarker(parts.element, null);
      hideLabelLeader(parts);
      continue;
    }
    // F-42: record the stroke this callout actually paints so later labels avoid it.
    const placedLeaderEnd = leaderScreenPoint(item.leaderAnchor, camera, size);
    const placedStroke: LeaderStroke | null =
      placedLeaderEnd === null ||
      Math.hypot(placedLeaderEnd.x - placed.x, placedLeaderEnd.y - placed.y) < 1
        ? null
        : {
            x1: placed.x,
            y1: placed.y + LEADER_UNDERLINE_OFFSET_PX,
            x2: placedLeaderEnd.x,
            y2: placedLeaderEnd.y,
            ...LEADER_STROKE_PADS,
          };
    acceptedLabels.push({ key: item.key, x: placed.x, y: placed.y, w, h, leader: placedStroke });
    drawList.push({ parts, item, placed });
  }
  // Route after placement so each leader can avoid every visible title.
  const edgeDots: ClipRect[] = [];
  for (const { parts, item, placed } of drawList) {
    if (item.leaderAnchor !== null) {
      const route = globeLeaderRoute(item, placed, camera, size, edgeDots);
      if (!route) {
        placeMarker(parts.element, null);
        hideLabelLeader(parts);
        continue;
      }
      placeLabelLeader(parts, item, placed, route);
      // Touching domains may prefer the same coast corner. Keep both dots
      // distinguishable and prevent subsequent leaders crossing an earlier dot.
      const edge = route[route.length - 1];
      const clearance = 2 * LEADER_STROKE_PADS.dotPad;
      edgeDots.push({ cx: edge.x, cy: edge.y, ex: clearance, ey: clearance });
    } else {
      hideLabelLeader(parts);
    }
    placeMarker(parts.element, placed);
  }
}

/**
 * Inside the `<Canvas>`: projects the computed region labels every frame (see
 * `projectGlobeLabels`). Mount it after `MarkerProjector` so it sees the final camera.
 */
export function LabelProjector({
  registry,
  labels,
}: {
  registry: LabelRegistry;
  /** Ref to the latest `GlobeLabels`; a ref so compute finishing never re-creates the canvas. */
  labels: RefObject<GlobeLabels>;
}) {
  const camera = useThree((state) => state.camera);
  const size = useThree((state) => state.size);
  const selectedId = useAppState(selectSelectedId);
  useFrame(() => projectGlobeLabels(registry, labels.current, camera, size, selectedId));
  return null;
}

const HIT_STYLE: CSSProperties = { minWidth: MARKER_HIT_PX, minHeight: MARKER_HIT_PX };

/**
 * The F-35 outside-placement callout (same language as the map's `RegionLabels`): a
 * domain-colour leader core with a light casing, a short domain-colour underline under
 * the name that the leader meets, and a domain-colour edge dot with a light ring.
 * Globe labels keep the 11 px base font, so every size is a constant — `placeLabelLeader`
 * only writes the line/dot coordinates and visibility each frame.
 */
function GlobeLabelCallout({ item }: { item: GlobeLabelItem }) {
  const halfW = item.widthPx / 2;
  const halfH = item.heightPx / 2;
  const underlineY = halfH + LABEL_FONT_BASE_PX * CALLOUT_UNDERLINE_Y_EM;
  const halfUnderline = (item.widthPx * CALLOUT_UNDERLINE_WIDTH) / 2;
  const coreW = CALLOUT_CORE_PX;
  const haloW = coreW + 2 * CALLOUT_OUTLINE_PX;
  return (
    <>
      <polyline
        data-gl-halo
        fill="none"
        strokeLinejoin="round"
        visibility="hidden"
        className="stroke-text"
        strokeWidth={haloW}
      />
      <polyline
        data-gl-line
        fill="none"
        strokeLinejoin="round"
        visibility="hidden"
        stroke={item.color}
        strokeWidth={coreW}
      />
      <line
        data-gl-underline
        x1={halfW - halfUnderline}
        y1={underlineY}
        x2={halfW + halfUnderline}
        y2={underlineY}
        visibility="hidden"
        stroke={item.color}
        strokeWidth={coreW}
      />
      <circle
        data-gl-dot
        cx={0}
        cy={0}
        r={LABEL_FONT_BASE_PX * 0.22}
        visibility="hidden"
        fill={item.color}
        className="stroke-text"
        strokeWidth={LABEL_FONT_BASE_PX * 0.13}
      />
    </>
  );
}

const selectSelectedId = (state: AppState) => state.selectedId;

/** Clicks on a marker must not reach the canvas, whose missed-click handler clears the selection. */
function stop(event: MouseEvent | PointerEvent): void {
  event.stopPropagation();
}

interface MarkerLayerProps {
  registry: MarkerRegistry;
  /** Computed region-name labels (F-33); empty until `computeGlobeLabels` finishes. */
  labels?: readonly GlobeLabelItem[];
  visibleIds?: ReadonlySet<string>;
  /** Registry the projector uses to find each label's element and leader parts. */
  labelRegistry?: LabelRegistry;
  /** Store to read and update; defaults to the app singleton (tests pass their own). */
  store?: AppStore;
}

/**
 * DOM overlay above the globe canvas: the F-33 region-name labels (one per accepted
 * placement, styled like the map's `RegionLabels`: mono uppercase, 3 px `bg` halo via
 * SVG `paint-order: stroke`, and for water placements the F-35 callout — a
 * domain-colour leader with a light casing meeting a domain-colour underline under the
 * name, ending in a domain-colour edge dot), one dot button per tiny domain (PRD §2 — the name moved to the label
 * layer, same as the map's F-32 `Markers2D`), and the selected region's accent plate.
 *
 * The selected label shows for ANY selected domain (F-12): `LabelProjector` suppresses
 * that domain's layer labels while it is selected, so the plate never duplicates them.
 * Labels are decorative (`aria-hidden`, `pointer-events-none`, never focusable): the
 * inspector carries the name.
 */
export function MarkerLayer({
  registry,
  labels = [],
  visibleIds,
  labelRegistry,
  store = appStore,
}: MarkerLayerProps) {
  const data = usePlanetData();
  const selectedId = useAppState(selectSelectedId, store);
  const markers = useMemo(() => tinyDomains(data.domains), [data]);
  const selected = selectedId === null || (visibleIds && !visibleIds.has(selectedId)) ? undefined : data.byId.get(selectedId);

  return (
    <div data-slot="globe-markers" className="pointer-events-none absolute inset-0 overflow-hidden">
      {labelRegistry !== undefined &&
        labels.filter(item => !visibleIds || visibleIds.has(item.id)).map((item) => (
          <div
            key={item.key}
            aria-hidden="true"
            data-globe-label={item.key}
            ref={(element) => {
              if (element === null) return;
              labelRegistry.attach(item.key, element);
              return () => labelRegistry.detach(item.key, element);
            }}
            className="pointer-events-none absolute top-0 left-0"
          >
            {/* overflow visible: the leader line reaches outside the label's box. */}
            <svg
              width={item.widthPx}
              height={item.heightPx}
              style={{ display: "block", overflow: "visible" }}
              aria-hidden="true"
            >
              {item.leaderTo !== null && (
                <GlobeLabelCallout item={item} />
              )}
              <text
                x={item.widthPx / 2}
                y={item.heightPx / 2}
                textAnchor="middle"
                dominantBaseline="central"
                letterSpacing="0.08em"
                strokeWidth={3}
                paintOrder="stroke"
                fontSize={LABEL_FONT_BASE_PX}
                // F-37: a tilted placement rotates around the label centre (the
                // svg box centre the projector anchors). em tspan offsets track the
                // fixed 11 px font, so wrapped lines stay centred on the anchor.
                transform={
                  item.rotationDeg !== undefined && item.rotationDeg !== 0
                    ? `rotate(${item.rotationDeg} ${item.widthPx / 2} ${item.heightPx / 2})`
                    : undefined
                }
                className="fill-text stroke-bg font-mono uppercase"
              >
                {item.lines === undefined
                  ? item.name
                  : item.lines.map((line, i) => (
                      <tspan
                        key={i}
                        x={item.widthPx / 2}
                        dy={
                          i === 0
                            ? `${-((item.lines!.length - 1) * LABEL_LINE_EM) / 2}em`
                            : `${LABEL_LINE_EM}em`
                        }
                      >
                        {line}
                      </tspan>
                    ))}
              </text>
            </svg>
          </div>
        ))}
      {markers.filter(domain => !visibleIds || visibleIds.has(domain.id)).map((domain) => {
        const isSelected = domain.id === selectedId;
        return (
          <button
            key={domain.id}
            type="button"
            aria-label={domain.name}
            hidden
            data-marker={domain.id}
            data-selected={isSelected ? "true" : undefined}
            ref={(element) => {
              if (element === null) return;
              registry.attach(domain.id, element);
              return () => registry.detach(domain.id, element);
            }}
            onPointerDown={stop}
            onClick={(event) => {
              stop(event);
              store.select(domain.id);
            }}
            className="group pointer-events-auto absolute top-0 left-0 flex h-11 w-11 cursor-pointer items-center justify-center rounded-full"
            style={HIT_STYLE}
          >
            {/* Dot-only hit target (F-32 parity): the name lives in the label layer. */}
            <span
              aria-hidden="true"
              className={
                isSelected
                  ? "h-2.5 w-2.5 rounded-full border-2 border-accent bg-accent"
                  : "h-2.5 w-2.5 rounded-full border-2 border-text bg-bg group-hover:border-accent-hover"
              }
            />
          </button>
        );
      })}
      {selected !== undefined && (
        <div
          key={selected.id}
          aria-hidden="true"
          data-selected-label={selected.id}
          ref={(element) => {
            if (element === null) return;
            registry.attachLabel(selected.id, element);
            return () => registry.detachLabel(element);
          }}
          className="pointer-events-none absolute top-0 left-0 bg-accent px-space-1 font-mono text-mono whitespace-nowrap text-text-on-accent uppercase select-none"
        >
          {selected.name}
        </div>
      )}
    </div>
  );
}
