// Zoom in/out buttons at the bottom-right of the 2D map (F-07, AESTHETICS.md §5, §6, §8).
// The floating placement (corner / beside the drawer / above the sheet) is shared with the
// compass rose and lives in `src/ui/CompassRose.tsx`.
import { FLOATING_PLACEMENT_CLASS, useCompassRosePlacement } from "../../ui/CompassRose.tsx";
import type { CompassRosePlacement } from "../../ui/CompassRose.tsx";

export type ZoomControlsPlacement = CompassRosePlacement;

/** Kept for callers of the old name; same hook the compass rose uses. */
export function useZoomControlsPlacement(inspectorOpen: boolean): ZoomControlsPlacement {
  return useCompassRosePlacement(inspectorOpen);
}

const PLACEMENT_CLASS = FLOATING_PLACEMENT_CLASS;

/** Lucide-style "plus" / "minus": 16 px, 1.5 px stroke (AESTHETICS §5). */
function ZoomIcon({ plus }: { plus: boolean }) {
  return (
    <svg
      aria-hidden="true"
      width={16}
      height={16}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={plus ? "M5 12h14M12 5v14" : "M5 12h14"} />
    </svg>
  );
}

const BUTTON_CLASS =
  "flex size-11 cursor-pointer items-center justify-center bg-surface text-text transition-colors duration-120 ease-out " +
  "enabled:hover:text-accent enabled:hover:bg-elevated disabled:cursor-default disabled:opacity-40 " +
  "focus-visible:relative focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid";

export interface ZoomControlsProps {
  /** Whether the inspector (drawer or sheet) is open over the map. */
  inspectorOpen: boolean;
  /** False at the 8× limit. */
  canZoomIn: boolean;
  /** False at the 1× limit. */
  canZoomOut: boolean;
  onZoomIn: () => void;
  onZoomOut: () => void;
}

/**
 * A vertical pair of square, outlined buttons (+ over −). Rendered beside the map's zoom target,
 * not inside it, so presses never reach d3-zoom or the map's click-to-deselect.
 */
export default function ZoomControls({ inspectorOpen, canZoomIn, canZoomOut, onZoomIn, onZoomOut }: ZoomControlsProps) {
  const placement = useZoomControlsPlacement(inspectorOpen);
  return (
    <div
      role="group"
      aria-label="Zoom"
      data-placement={placement}
      className={`absolute z-[1] flex flex-col divide-y divide-border rounded-control border border-border bg-surface transition-[right,bottom] duration-200 ease-out motion-reduce:transition-none ${PLACEMENT_CLASS[placement]}`}
    >
      <button type="button" aria-label="Zoom in" disabled={!canZoomIn} onClick={onZoomIn} className={BUTTON_CLASS}>
        <ZoomIcon plus />
      </button>
      <button type="button" aria-label="Zoom out" disabled={!canZoomOut} onClick={onZoomOut} className={BUTTON_CLASS}>
        <ZoomIcon plus={false} />
      </button>
    </div>
  );
}
