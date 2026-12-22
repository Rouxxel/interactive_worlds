// Paints the planet's equirectangular fill texture (ARCHITECTURE.md §2): water, region
// fills in their domain colour and hatched unclaimed land. The target is any
// `CanvasRenderingContext2D`-compatible object passed in by the caller, so this module
// creates no DOM nodes itself. Every colour comes from `data` (domain colours) or the
// `palette` argument (design tokens read at runtime); none is hard-coded here.
import { geoEquirectangular, geoPath } from "d3-geo";
import type { GeoContext, GeoPath } from "d3-geo";
import type { Feature } from "geojson";
import type { Domain, PlanetData } from "../data/schema";

/**
 * The part of `PlanetData` the painter reads: the features and each domain's colour. A
 * structured-clonable subset, so the texture worker can paint from a posted copy.
 */
export interface FillData {
  features: PlanetData["features"];
  byId: ReadonlyMap<string, Pick<Domain, "color">>;
}

/** Design-token colours used by the texture (AESTHETICS.md §2). */
export interface FillPalette {
  /** `water`: the background behind all land. */
  water: string;
  /** `unclaimed`: fill of land without a legend number. */
  unclaimed: string;
  /** `unclaimed-hatch`: the 45° hatch lines drawn over `unclaimed`. */
  unclaimedHatch: string;
}

export interface FillTextureOptions {
  /** Canvas width in pixels; must be twice `height` (equirectangular 2:1). */
  width: number;
  /** Canvas height in pixels. */
  height: number;
  palette: FillPalette;
  /** Distance between hatch lines, in pixels, measured along the x axis. */
  hatchSpacingPx?: number;
  /** Stroke width of the hatch lines, in pixels. */
  hatchLineWidthPx?: number;
}

/** The subset of `CanvasRenderingContext2D` the painter uses. */
export interface FillTarget extends GeoContext {
  fillStyle: string | CanvasGradient | CanvasPattern;
  strokeStyle: string | CanvasGradient | CanvasPattern;
  lineWidth: number;
  beginPath(): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  fill(): void;
  stroke(): void;
  clip(): void;
  save(): void;
  restore(): void;
}

const DEFAULT_HATCH_SPACING_PX = 8;
const DEFAULT_HATCH_LINE_WIDTH_PX = 1.5;

/**
 * Equirectangular projection fitted to a 2:1 canvas: lon -180..180 maps to x 0..width and
 * lat 90..-90 to y 0..height. This is the layout `uvToLonLat` assumes (u = x / width,
 * v = 1 - y / height), so the texture wraps three's `SphereGeometry` without offset.
 */
export function textureProjection(width: number, height: number) {
  return geoEquirectangular()
    .scale(width / (2 * Math.PI))
    .translate([width / 2, height / 2]);
}

function featureId(feature: Feature): string | null {
  return feature.id === undefined ? null : String(feature.id);
}

function hatch(ctx: FillTarget, path: GeoPath, feature: Feature, spacing: number): void {
  const [[x0, y0], [x1, y1]] = path.bounds(feature);
  if (![x0, y0, x1, y1].every(Number.isFinite)) return;
  ctx.save();
  ctx.beginPath();
  path(feature);
  ctx.clip();
  ctx.beginPath();
  // Lines x + y = c rise at 45° on screen; c is snapped to a global grid so neighbouring
  // unclaimed areas share one continuous pattern.
  const first = Math.floor((x0 + y0) / spacing) * spacing;
  for (let c = first; c <= x1 + y1; c += spacing) {
    ctx.moveTo(c - y0, y0);
    ctx.lineTo(c - y1, y1);
  }
  ctx.stroke();
  ctx.restore();
}

/**
 * Paints the fill texture of `data` into `ctx`: water first, then every region in its
 * `Domain.color`, then unclaimed land in `palette.unclaimed` with a 45° hatch in
 * `palette.unclaimedHatch`. Walls are not painted (the globe draws The Shield itself).
 * Regions without a matching domain are skipped. `data.features` must be in d3 winding.
 * d3 cuts polygons at the antimeridian, so features crossing ±180 paint on both edges.
 */
export function paintFillTexture(ctx: FillTarget, data: FillData, options: FillTextureOptions): void {
  for (const step of fillTextureSteps(ctx, data, options)) step();
}

/**
 * The same painting as `paintFillTexture`, split into small steps (the water, then one per
 * feature) that must run in order. A caller can spread them over several tasks, so painting
 * a large texture never blocks the main thread for long.
 */
export function fillTextureSteps(ctx: FillTarget, data: FillData, options: FillTextureOptions): (() => void)[] {
  const { width, height, palette } = options;
  const spacing = options.hatchSpacingPx ?? DEFAULT_HATCH_SPACING_PX;
  const lineWidth = options.hatchLineWidthPx ?? DEFAULT_HATCH_LINE_WIDTH_PX;
  const path = geoPath(textureProjection(width, height), ctx);
  const steps: (() => void)[] = [
    () => {
      ctx.fillStyle = palette.water;
      ctx.fillRect(0, 0, width, height);
    },
  ];

  const features = data.features.features;
  for (const feature of features) {
    if ((feature.properties?.kind !== "region" && feature.properties?.kind !== "wall") || feature.geometry === null) continue;
    if (feature.geometry.type !== "Polygon" && feature.geometry.type !== "MultiPolygon") continue;
    const id = featureId(feature);
    const domain = id === null ? undefined : data.byId.get(id);
    if (domain === undefined) continue;
    steps.push(() => {
      ctx.fillStyle = domain.color;
      ctx.beginPath();
      path(feature);
      ctx.fill();
    });
  }

  for (const feature of features) {
    if (feature.properties?.kind !== "unclaimed" || feature.geometry === null) continue;
    steps.push(() => {
      ctx.fillStyle = palette.unclaimed;
      ctx.beginPath();
      path(feature);
      ctx.fill();
      ctx.strokeStyle = palette.unclaimedHatch;
      ctx.lineWidth = lineWidth;
      hatch(ctx, path, feature, spacing);
    });
  }
  return steps;
}
