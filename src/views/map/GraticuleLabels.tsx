// Graticule labels for the 2D map (F-50): small gray lat/lon text along the 15° grid lines.
// Labels sit just inside map edges at regular intervals, screen-space like other overlays,
// and are gated out at low zoom to avoid clutter. They render under the region label layer
// and are clearly subordinate (text-muted, small font, pointer-events-none, aria-hidden).
import type { GeoProjection } from "d3-geo";
import type { ZoomTransform } from "d3-zoom";

/** AESTHETICS §9: the graticule is a static 15° grid. */
const GRATICULE_STEP_DEG = 15;
/** Low-zoom gate: hide graticule labels below this scale to avoid clutter. */
const GRATICULE_LABEL_MIN_ZOOM = 1.5;
/** Font size for graticule labels: very small, subordinate to region labels. */
const GRATICULE_LABEL_FONT_PX = 9;
/** Inset from map edges where labels appear, in screen px at 1×. */
const EDGE_INSET_PX = 20;

/** A single graticule label: its coordinate, screen position, and whether it's latitude or longitude. */
interface GraticuleLabel {
  key: string;
  text: string;
  x: number;
  y: number;
  isLat: boolean;
}

/**
 * Formats a latitude as a degree string with hemisphere (e.g., "45°N", "30°S").
 * The equator is "0°".
 */
function formatLat(lat: number): string {
  const abs = Math.abs(lat);
  const hem = lat > 0 ? "N" : lat < 0 ? "S" : "";
  return `${abs}°${hem}`;
}

/**
 * Formats a longitude as a degree string with hemisphere (e.g., "90°W", "120°E").
 * The prime meridian is "0°".
 */
function formatLon(lon: number): string {
  const abs = Math.abs(lon);
  const hem = lon > 0 ? "E" : lon < 0 ? "W" : "";
  return `${abs}°${hem}`;
}

/**
 * Computes graticule labels for the 15° lat/lon grid.
 * Returns labels at regular intervals along grid lines, clipped to the viewport.
 */
export function computeGraticuleLabels(
  projection: GeoProjection,
  width: number,
  height: number,
): GraticuleLabel[] {
  const labels: GraticuleLabel[] = [];
  const step = GRATICULE_STEP_DEG;

  // Latitude lines (horizontal): label at the left edge
  for (let lat = -90 + step; lat < 90; lat += step) {
    const point = projection([-180, lat]);
    if (point === null) continue;
    const x = EDGE_INSET_PX;
    const y = point[1];
    // Only include if the line passes through the viewport
    if (y >= 0 && y <= height) {
      labels.push({
        key: `lat-${lat}`,
        text: formatLat(lat),
        x,
        y,
        isLat: true,
      });
    }
  }

  // Longitude lines (vertical): label at the top edge
  for (let lon = -180 + step; lon < 180; lon += step) {
    const point = projection([lon, 90]);
    if (point === null) continue;
    const x = point[0];
    const y = EDGE_INSET_PX;
    // Only include if the line passes through the viewport
    if (x >= 0 && x <= width) {
      labels.push({
        key: `lon-${lon}`,
        text: formatLon(lon),
        x,
        y,
        isLat: false,
      });
    }
  }

  return labels;
}

export interface GraticuleLabelsProps {
  /** The computed label items. */
  items: readonly GraticuleLabel[];
  /** The current zoom transform (for the low-zoom gate). */
  transform: ZoomTransform;
}

/**
 * Renders graticule labels as small gray text along the grid lines.
 * Labels are hidden below the min-zoom gate to avoid clutter.
 */
export default function GraticuleLabels({ items, transform }: GraticuleLabelsProps) {
  const visible = transform.k >= GRATICULE_LABEL_MIN_ZOOM;

  if (!visible || items.length === 0) return null;

  return (
    <g aria-hidden="true" className="pointer-events-none">
      {items.map((item) => (
        <text
          key={item.key}
          x={item.x}
          y={item.y}
          fontSize={GRATICULE_LABEL_FONT_PX}
          className="fill-text-muted font-mono"
          dominantBaseline="middle"
          textAnchor={item.isLat ? "start" : "middle"}
        >
          {item.text}
        </text>
      ))}
    </g>
  );
}
