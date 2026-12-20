// Tiny-domain markers for the 2D map (PRD §2 "Tiny domains", AESTHETICS.md §9): a labelled
// button per tiny domain with a 44×44 CSS px hit target at every zoom. They sit in an HTML
// overlay above the SVG and are positioned by `placeAnchors`, so they never scale.
import { memo } from "react";
import type { MapAnchor } from "./DomainPaths.tsx";

interface Markers2DProps {
  markers: readonly MapAnchor[];
  selectedId: string | null;
}

/**
 * Each marker carries `data-domain-id`, so MapView's delegated click and hover handlers treat
 * it exactly like the domain's path. Keyboard users reach it with Tab and press it with
 * Enter or Space, which fires the same click.
 */
export const Markers2D = memo(function Markers2D({ markers, selectedId }: Markers2DProps) {
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden">
      {markers.map((marker) => {
        const selected = marker.id === selectedId;
        return (
          <div
            key={marker.id}
            data-anchor-x={marker.x}
            data-anchor-y={marker.y}
            className="absolute top-0 left-0 h-0 w-0"
          >
            <button
              type="button"
              data-domain-id={marker.id}
              data-marker={marker.id}
              aria-label={marker.name}
              aria-pressed={selected}
              className="group pointer-events-auto absolute -top-5.5 -left-5.5 flex h-11 w-11 cursor-pointer items-center justify-center rounded-full"
            >
              <span
                aria-hidden="true"
                className={`h-2.5 w-2.5 rounded-full border-2 ${selected ? "border-accent bg-accent" : "border-text bg-bg group-hover:border-accent-hover"}`}
              />
              <span
                aria-hidden="true"
                className={`absolute top-1/2 left-full -ml-space-2 -translate-y-1/2 px-space-1 font-mono text-mono whitespace-nowrap uppercase ${
                  selected ? "bg-accent text-text-on-accent" : "text-text"
                }`}
                // AESTHETICS §2: map labels get a 3 px `bg` halo, painted under the glyphs.
                style={selected ? undefined : { WebkitTextStroke: "3px var(--color-bg)", paintOrder: "stroke fill" }}
              >
                {marker.name}
              </span>
            </button>
          </div>
        );
      })}
    </div>
  );
});
