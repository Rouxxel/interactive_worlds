// SVG districts of a sub-map (ARCHITECTURE.md §6.3/§6.6). Coordinates are planar, y down:
// geoIdentity().reflectY(false) is fitted once to every feature, so all layers align.
import { geoIdentity, geoPath } from "d3-geo";
import { memo } from "react";
import type { KeyboardEvent } from "react";
import type { District, SubmapData } from "../../data/schema.ts";

export interface SubmapSize {
  width: number;
  height: number;
}

/** One projected district path (at 1× zoom). */
export interface SubmapShape {
  id: string;
  d: string;
}

/** Screen-space anchor of a tiny district's 44×44 marker (at 1× zoom). */
export interface SubmapAnchor {
  id: string;
  name: string;
  x: number;
  y: number;
}

export interface SubmapGeometry {
  shapes: readonly SubmapShape[];
  shapesById: ReadonlyMap<string, SubmapShape>;
  /** Ghosted default-layer footprint: its outline feature, or its districts when none exists. */
  ghost: readonly string[];
  markers: readonly SubmapAnchor[];
}

const FIT_PADDING_PX = 12;

/** Builds the active layer's paths, tiny-district anchors and the ghost footprint for a non-default layer. */
export function buildSubmapGeometry(data: SubmapData, size: SubmapSize, activeLayer: string): SubmapGeometry {
  const x1 = Math.max(FIT_PADDING_PX + 1, size.width - FIT_PADDING_PX);
  const y1 = Math.max(FIT_PADDING_PX + 1, size.height - FIT_PADDING_PX);
  const projection = geoIdentity()
    .reflectY(false)
    .fitExtent(
      [
        [FIT_PADDING_PX, FIT_PADDING_PX],
        [x1, y1],
      ],
      data.features,
    );
  const path = geoPath(projection).digits(2);
  const defaultLayer = data.layers[0]?.id;
  const shapes: SubmapShape[] = [];
  const defaultPaths: string[] = [];
  const outlines: string[] = [];
  const markers: SubmapAnchor[] = [];

  for (const feature of data.features.features) {
    const properties = feature.properties as { kind?: unknown; layer?: unknown } | null;
    if (properties === null || feature.id === undefined) continue;
    const layer = typeof properties.layer === "string" ? properties.layer : null;
    if (layer === null) continue;
    const d = path(feature) ?? "";
    if (d === "") continue;
    if (properties.kind === "outline" && layer === defaultLayer) outlines.push(d);
    if (properties.kind !== "district") continue;
    if (layer === defaultLayer) defaultPaths.push(d);
    if (layer !== activeLayer) continue;
    const id = String(feature.id);
    shapes.push({ id, d });
    const district = data.byId.get(id);
    if (district?.tiny === true) {
      const [x, y] = path.centroid(feature);
      markers.push({ id, name: district.name, x, y });
    }
  }

  return {
    shapes,
    shapesById: new Map(shapes.map((shape) => [shape.id, shape])),
    ghost: activeLayer === defaultLayer ? [] : outlines.length > 0 ? outlines : defaultPaths,
    markers,
  };
}

const STROKE = { vectorEffect: "non-scaling-stroke", strokeLinejoin: "round" } as const;

export interface SubmapPathsProps {
  geometry: SubmapGeometry;
  byId: ReadonlyMap<string, District>;
  hoveredId: string | null;
  selectedId: string | null;
  onSelect: (id: string) => void;
}

/**
 * The active layer's districts. Clicks are delegated by the overlay through `data-district-id`;
 * paths are also keyboard-operable buttons, and a highlight copy draws hover/selection above neighbours.
 */
export const SubmapPaths = memo(function SubmapPaths({ geometry, byId, hoveredId, selectedId, onSelect }: SubmapPathsProps) {
  const onKeyDown = (event: KeyboardEvent<SVGPathElement>, id: string) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    onSelect(id);
  };
  const hovered = hoveredId === null ? undefined : geometry.shapesById.get(hoveredId);
  const selected = selectedId === null ? undefined : geometry.shapesById.get(selectedId);

  return (
    <>
      {geometry.ghost.length > 0 && (
        <g data-ghost-outline="" className="pointer-events-none" aria-hidden="true">
          {geometry.ghost.map((d, index) => (
            <path
              key={index}
              d={d}
              fill="none"
              className="stroke-text-muted opacity-40"
              strokeWidth={1}
              strokeDasharray="4 4"
              {...STROKE}
            />
          ))}
        </g>
      )}
      <g>
        {geometry.shapes.map((shape) => {
          const district = byId.get(shape.id);
          if (district === undefined) return null;
          return (
            <path
              key={shape.id}
              d={shape.d}
              data-district-id={shape.id}
              role="button"
              aria-label={district.name}
              aria-pressed={shape.id === selectedId}
              tabIndex={0}
              fill={district.color}
              className="cursor-pointer stroke-domain-border focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid"
              strokeWidth={1}
              onKeyDown={(event) => onKeyDown(event, shape.id)}
              {...STROKE}
            />
          );
        })}
      </g>
      <g className="pointer-events-none" aria-hidden="true">
        {selected !== undefined && (
          <path d={selected.d} data-highlight="selected" className="fill-accent-dim stroke-accent" strokeWidth={2} {...STROKE} />
        )}
        {hovered !== undefined && (
          <path
            d={hovered.d}
            data-highlight="hover"
            className={hovered === selected ? "fill-text/18 stroke-accent" : "fill-text/18 stroke-text"}
            strokeWidth={hovered === selected ? 2 : 1.5}
            {...STROKE}
          />
        )}
      </g>
    </>
  );
});
