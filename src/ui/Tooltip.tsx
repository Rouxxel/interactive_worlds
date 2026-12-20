/** Gap between the cursor and the tooltip, in CSS px. */
const CURSOR_OFFSET_PX = 14;
/** Past this distance from the right or bottom edge, the tooltip flips to the other side of the cursor. */
const FLIP_MARGIN_PX = 220;
const FLIP_MARGIN_Y_PX = 48;

export interface TooltipProps {
  /** Text to show; nothing renders while it is `null`. */
  label: string | null;
  /** Cursor position in viewport (client) coordinates; nothing renders while it is `null`. */
  position: { x: number; y: number } | null;
}

/**
 * Hover tooltip shared by the globe and the map (PRD §2, AESTHETICS §2): the hovered
 * domain's name in mono next to the cursor, on `elevated` with a 1 px `border`. It never
 * takes pointer events, so it cannot steal hover from the view underneath. Purely visual:
 * screen readers get the name from the selection and the inspector instead.
 */
export default function Tooltip({ label, position }: TooltipProps) {
  if (label === null || position === null) return null;
  const flipX = typeof window !== "undefined" && position.x > window.innerWidth - FLIP_MARGIN_PX;
  const flipY = typeof window !== "undefined" && position.y > window.innerHeight - FLIP_MARGIN_Y_PX;
  const left = flipX ? position.x - CURSOR_OFFSET_PX : position.x + CURSOR_OFFSET_PX;
  const top = flipY ? position.y - CURSOR_OFFSET_PX : position.y + CURSOR_OFFSET_PX;

  return (
    <div
      aria-hidden="true"
      data-testid="tooltip"
      className="pointer-events-none fixed z-20 border border-border bg-elevated px-space-2 py-space-1 font-mono text-mono whitespace-nowrap text-text uppercase"
      style={{
        left,
        top,
        transform: `translate(${flipX ? "-100%" : "0"}, ${flipY ? "-100%" : "0"})`,
      }}
    >
      {label}
    </div>
  );
}
