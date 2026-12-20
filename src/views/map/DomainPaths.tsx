// SVG layers of the 2D map (AESTHETICS.md §2 map states). The base layer never re-renders for
// hover or selection: those draw as copies of the affected path in a highlight layer on top,
// so a highlighted border is never hidden under a neighbour. Strokes use
// `vector-effect: non-scaling-stroke`, so their widths stay in CSS px at every zoom.
import { memo } from "react";
import type { Domain, FeatureKind } from "../../data/schema.ts";

/** PRD §2: The Shield is selectable within 12 CSS px of its line, so its invisible hit stroke is 24 px wide. */
export const SHIELD_TOLERANCE_PX = 12;

/** One feature of the pack as a projected SVG path (at 1×). */
export interface MapShape {
  id: string;
  kind: FeatureKind;
  d: string;
}

/** A label or marker position: a domain's `center`, projected (at 1×). */
export interface MapAnchor {
  id: string;
  name: string;
  x: number;
  y: number;
}

const STROKE = { vectorEffect: "non-scaling-stroke", strokeLinejoin: "round" } as const;

interface DomainPathsProps {
  shapes: readonly MapShape[];
  byId: ReadonlyMap<string, Domain>;
  /** Id of the `<pattern>` that hatches unclaimed land. */
  hatchId: string;
}

/**
 * One `<path data-domain-id>` per region, filled with its tone, plus the hatched unclaimed land.
 * Unclaimed paths carry `data-unclaimed-id` instead: clicks on them neither select nor clear.
 */
export const DomainPaths = memo(function DomainPaths({ shapes, byId, hatchId }: DomainPathsProps) {
  return (
    <g>
      {shapes.map((shape) => {
        if (shape.kind === "region") {
          return (
            <path
              key={shape.id}
              d={shape.d}
              data-domain-id={shape.id}
              fill={byId.get(shape.id)?.color}
              className="cursor-pointer stroke-domain-border"
              strokeWidth={1}
              {...STROKE}
            />
          );
        }
        if (shape.kind === "unclaimed") {
          return (
            <path
              key={shape.id}
              d={shape.d}
              data-unclaimed-id={shape.id}
              fill={`url(#${hatchId})`}
              className="stroke-border"
              strokeWidth={1}
              {...STROKE}
            />
          );
        }
        return null;
      })}
    </g>
  );
});

interface HighlightProps {
  shapes: ReadonlyMap<string, MapShape>;
  hoveredId: string | null;
  selectedId: string | null;
}

/** Hover: one tone lighter (a 6 % `text` wash) with a `text` border. Selected: `accent-dim` over the tone, 2 px `accent` border. */
export function DomainHighlights({ shapes, hoveredId, selectedId }: HighlightProps) {
  const hovered = hoveredId === null ? undefined : shapes.get(hoveredId);
  const selected = selectedId === null ? undefined : shapes.get(selectedId);
  return (
    <g className="pointer-events-none" aria-hidden="true">
      {selected?.kind === "region" && (
        <path d={selected.d} data-highlight="selected" className="fill-accent-dim stroke-accent" strokeWidth={2} {...STROKE} />
      )}
      {hovered?.kind === "region" && (
        <path
          d={hovered.d}
          data-highlight="hover"
          className={hovered === selected ? "fill-text/6 stroke-accent" : "fill-text/6 stroke-text"}
          strokeWidth={hovered === selected ? 2 : 1.5}
          {...STROKE}
        />
      )}
    </g>
  );
}

/**
 * The Shield: always a 2 px `accent` line (thicker while hovered or selected), with an
 * invisible hit stroke on top that takes clicks within `SHIELD_TOLERANCE_PX` of the line,
 * so near the wall it wins over the region underneath.
 */
export function WallPaths({ shapes, hoveredId, selectedId }: HighlightProps) {
  const walls = [...shapes.values()].filter((shape) => shape.kind === "wall");
  return (
    <g>
      {walls.map((wall) => (
        <g key={wall.id}>
          <path
            d={wall.d}
            data-wall-line={wall.id}
            fill="none"
            className="pointer-events-none stroke-accent"
            strokeWidth={wall.id === selectedId ? 4 : wall.id === hoveredId ? 3 : 2}
            strokeLinecap="round"
            {...STROKE}
          />
          <path
            d={wall.d}
            data-domain-id={wall.id}
            fill="none"
            stroke="transparent"
            strokeWidth={SHIELD_TOLERANCE_PX * 2}
            pointerEvents="stroke"
            className="cursor-pointer"
            strokeLinecap="round"
            {...STROKE}
          />
        </g>
      ))}
    </g>
  );
}

/** Approximate advance of one 12 px JetBrains Mono glyph, for sizing the selected label's plate. */
const MONO_GLYPH_PX = 7.3;
const PLATE_PAD_X_PX = 6;
const PLATE_HEIGHT_PX = 18;

interface LabelsProps {
  anchors: readonly MapAnchor[];
  selectedId: string | null;
  /** Unselected labels show only while this is true (they would crowd the map at low zoom). */
  showAll: boolean;
}

/**
 * Domain names in screen space (positioned by `placeAnchors`): `text` with a 3 px `bg` halo
 * via `paint-order: stroke`; the selected one on an `accent` plate in `text-on-accent`.
 */
export const DomainLabels = memo(function DomainLabels({ anchors, selectedId, showAll }: LabelsProps) {
  return (
    <g className="pointer-events-none font-mono text-mono uppercase" aria-hidden="true">
      {anchors.map((anchor) => {
        if (anchor.id === selectedId) {
          const width = anchor.name.length * MONO_GLYPH_PX + 2 * PLATE_PAD_X_PX;
          return (
            <g key={anchor.id} data-label={anchor.id} data-anchor-x={anchor.x} data-anchor-y={anchor.y}>
              <rect x={-width / 2} y={-PLATE_HEIGHT_PX / 2} width={width} height={PLATE_HEIGHT_PX} className="fill-accent" />
              <text textAnchor="middle" dominantBaseline="central" className="fill-text-on-accent">
                {anchor.name}
              </text>
            </g>
          );
        }
        if (!showAll) return null;
        return (
          <text
            key={anchor.id}
            data-label={anchor.id}
            data-anchor-x={anchor.x}
            data-anchor-y={anchor.y}
            textAnchor="middle"
            dominantBaseline="central"
            className="fill-text stroke-bg"
            strokeWidth={3}
            strokeLinejoin="round"
            paintOrder="stroke"
          >
            {anchor.name}
          </text>
        );
      })}
    </g>
  );
});
