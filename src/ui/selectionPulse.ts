// The selection pulse shared by the globe and the map (AESTHETICS.md §6): one expanding
// `accent` ring from the selected domain's centre, 600 ms, once per selection, and never
// under `prefers-reduced-motion: reduce`. The ring itself is the `.selection-pulse` class in
// `index.css`; this hook only decides when it is mounted. No three or d3 here: both view
// chunks import it.
import { useEffect, useState } from "react";

/** AESTHETICS §6: the pulse plays for 600 ms, then unmounts. Matches `.selection-pulse` in index.css. */
export const SELECTION_PULSE_MS = 600;

export interface SelectionPulse {
  /** The domain the ring expands from. */
  id: string;
  /** Changes for every selection, so a React `key` restarts the CSS animation. */
  key: number;
}

function reducedMotion(): boolean {
  return typeof globalThis.matchMedia === "function" && globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

interface PulseState {
  seenId: string | null;
  count: number;
  pulse: SelectionPulse | null;
}

/**
 * The pulse to draw for `selectedId`, or `null`. A new non-null selection starts a pulse that
 * clears itself after `SELECTION_PULSE_MS`. The selection present at mount does not pulse: it
 * was made before this view existed (a deep link, or a view toggle), and the pulse plays once.
 */
export function useSelectionPulse(selectedId: string | null): SelectionPulse | null {
  const [state, setState] = useState<PulseState>(() => ({ seenId: selectedId, count: 0, pulse: null }));

  // Derived during render (no effect round trip), like the view crossfade in App.tsx.
  if (state.seenId !== selectedId) {
    const count = state.count + 1;
    const pulse = selectedId === null || reducedMotion() ? null : { id: selectedId, key: count };
    setState({ seenId: selectedId, count, pulse });
  }

  const { pulse } = state;
  useEffect(() => {
    if (pulse === null) return;
    const timer = setTimeout(() => {
      setState((current) => (current.pulse === pulse ? { ...current, pulse: null } : current));
    }, SELECTION_PULSE_MS);
    return () => clearTimeout(timer);
  }, [pulse]);

  return state.seenId === selectedId ? pulse : null;
}
