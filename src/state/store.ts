import { useCallback, useSyncExternalStore } from "react";

/** Which renderer is active. `globe` is the default and is omitted from the URL. */
export type View = "globe" | "map";

export function isView(value: unknown): value is View {
  return value === "globe" || value === "map";
}

/** The whole app-level UI state. Domain ids are plain strings (Domain.id). */
export interface AppState {
  readonly view: View;
  readonly selectedId: string | null;
  readonly hoveredId: string | null;
}

export type Listener = () => void;

export interface AppStore {
  /** Current immutable snapshot; the same object until something changes. */
  getSnapshot(): AppState;
  /** Registers a change listener and returns its unsubscribe function. */
  subscribe(listener: Listener): () => void;
  select(id: string | null): void;
  hover(id: string | null): void;
  setView(view: View): void;
}

export const INITIAL_STATE: AppState = { view: "globe", selectedId: null, hoveredId: null };

/**
 * Creates an isolated store. The app uses the `appStore` singleton; tests
 * create their own so they never share state.
 */
export function createStore(initial: Partial<AppState> = {}): AppStore {
  let state: AppState = { ...INITIAL_STATE, ...initial };
  const listeners = new Set<Listener>();

  const update = (patch: Partial<AppState>): void => {
    const next: AppState = { ...state, ...patch };
    if (
      next.view === state.view &&
      next.selectedId === state.selectedId &&
      next.hoveredId === state.hoveredId
    ) {
      return;
    }
    state = next;
    // Copy so a listener that unsubscribes during notification does not skip others.
    for (const listener of [...listeners]) listener();
  };

  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    select: (id) => update({ selectedId: id }),
    hover: (id) => update({ hoveredId: id }),
    setView: (view) => update({ view }),
  };
}

/** The single app-wide store. */
export const appStore: AppStore = createStore();

/**
 * Subscribes a component to a slice of the store. Return primitives or
 * stable references from `selector` so React can bail out of re-renders.
 */
export function useAppState<T>(selector: (state: AppState) => T, store: AppStore = appStore): T {
  const getSelected = useCallback(() => selector(store.getSnapshot()), [selector, store]);
  return useSyncExternalStore(store.subscribe, getSelected, getSelected);
}
