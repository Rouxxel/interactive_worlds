import type { View } from "../state/store.ts";

/** Shares the initial HTML drawing until the destination renderer has produced a frame. */
export default function EmptyAtlas({ view }: { view: View }) {
  return (
    <div className="empty-atlas" aria-hidden="true">
      <svg data-shape={view}>
        <use href={`#atlas-${view}`} width="100%" height="100%" />
      </svg>
    </div>
  );
}
