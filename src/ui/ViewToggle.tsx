import { useRef } from "react";
import type { KeyboardEvent } from "react";
import { appStore, useAppState } from "../state/store.ts";
import type { AppState, AppStore, View } from "../state/store.ts";

/** The segments, in visual order. */
const OPTIONS: readonly { view: View; label: string }[] = [
  { view: "globe", label: "GLOBE" },
  { view: "map", label: "MAP" },
];

const selectView = (state: AppState) => state.view;

/** Arrow keys that move the selection one segment back or forward (ARIA radio group pattern). */
const STEP: Partial<Record<string, -1 | 1>> = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 };

export interface ViewToggleProps {
  /** Defaults to the app-wide store; tests pass their own. */
  store?: AppStore;
}

/**
 * The `[ GLOBE | MAP ]` view switch (AESTHETICS §5): a radio group with a roving tabindex.
 * Tab reaches the checked segment; ←/→ (and ↑/↓) move and select, wrapping around.
 * Each segment is a 44 px tall hit area around a 32 px outlined chip; the checked chip is
 * filled `accent` with `text-on-accent`.
 */
export default function ViewToggle({ store = appStore }: ViewToggleProps) {
  const view = useAppState(selectView, store);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = STEP[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const current = OPTIONS.findIndex((option) => option.view === view);
    const next = (current + step + OPTIONS.length) % OPTIONS.length;
    store.setView(OPTIONS[next].view);
    buttons.current[next]?.focus();
  };

  return (
    <div role="radiogroup" aria-label="View" className="flex shrink-0 items-center" onKeyDown={onKeyDown}>
      {OPTIONS.map((option, index) => {
        const checked = option.view === view;
        return (
          <button
            key={option.view}
            ref={(element) => {
              buttons.current[index] = element;
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            data-view={option.view}
            onClick={() => store.setView(option.view)}
            // The 2 px ring at 2 px offset is drawn around the visible chip instead of the larger hit area.
            className="group flex h-11 min-w-11 cursor-pointer items-center outline-none"
          >
            <span
              className={[
                "flex h-8 w-full items-center justify-center border border-border px-space-3 font-display text-display-sm uppercase",
                index === 0 ? "rounded-l-control" : "-ml-px rounded-r-control",
                checked ? "border-accent bg-accent text-text-on-accent" : "bg-surface text-text-muted group-hover:text-text",
                "group-focus-visible:relative group-focus-visible:outline-2 group-focus-visible:outline-offset-2 group-focus-visible:outline-ring group-focus-visible:outline-solid",
              ].join(" ")}
            >
              {option.label}
            </span>
          </button>
        );
      })}
    </div>
  );
}
