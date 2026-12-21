import { useCallback, useSyncExternalStore } from "react";

/** Which renderer is active. `globe` is the default and is omitted from the URL. */
export type View = "globe" | "map";

export function isView(value: unknown): value is View {
  return value === "globe" || value === "map";
}

/**
 * The open sub-map's shareable state. `layerId: null` means the sub-map's default (first)
 * layer, which is omitted from the URL; district and layer ids are the values requested by the
 * user or URL, validated against the lazily loaded sub-map by `SubmapOverlay`.
 */
export interface SubmapState {
  readonly open: boolean;
  readonly districtId: string | null;
  readonly layerId: string | null;
}

export const CLOSED_SUBMAP: SubmapState = { open: false, districtId: null, layerId: null };

/** The whole app-level UI state. Domain ids are plain strings (Domain.id). */
export interface AppState {
  readonly view: View;
  readonly selectedId: string | null;
  readonly hoveredId: string | null;
  readonly submap: SubmapState;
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
  /** Opens the selected domain's sub-map, optionally with the URL-requested district/layer. */
  openSubmap(initial?: { districtId?: string | null; layerId?: string | null }): void;
  closeSubmap(): void;
  /** Selects a district; a non-null id implies an open sub-map, matching the URL rule. */
  selectDistrict(id: string | null): void;
  /** Changes the active layer and drops the current district, which belongs to the previous layer. */
  setSubmapLayer(layerId: string | null): void;
  /** Atomically replaces the sub-map state after the overlay has validated it against the data pack. */
  setSubmapState(submap: SubmapState): void;
}

export const INITIAL_STATE: AppState = { view: "globe", selectedId: null, hoveredId: null, submap: CLOSED_SUBMAP };

function normalize(state: AppState): AppState {
  if (state.selectedId === null || !state.submap.open) return { ...state, submap: CLOSED_SUBMAP };
  return state;
}

function sameSubmap(a: SubmapState, b: SubmapState): boolean {
  return a.open === b.open && a.districtId === b.districtId && a.layerId === b.layerId;
}

/**
 * Creates an isolated store. The app uses the `appStore` singleton; tests
 * create their own so they never share state.
 */
export function createStore(initial: Partial<AppState> = {}): AppStore {
  let state: AppState = normalize({ ...INITIAL_STATE, ...initial });
  const listeners = new Set<Listener>();

  const update = (patch: Partial<AppState>): void => {
    const next = normalize({ ...state, ...patch });
    if (
      next.view === state.view &&
      next.selectedId === state.selectedId &&
      next.hoveredId === state.hoveredId &&
      sameSubmap(next.submap, state.submap)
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
    select: (id) =>
      update({
        selectedId: id,
        // Another domain (or no domain) never keeps the previous domain's sub-map open.
        submap: id !== state.selectedId || id === null ? CLOSED_SUBMAP : state.submap,
      }),
    hover: (id) => update({ hoveredId: id }),
    setView: (view) => update({ view }),
    openSubmap: (initial = {}) => {
      if (state.selectedId === null) return;
      update({
        submap: {
          open: true,
          districtId: initial.districtId ?? null,
          layerId: initial.layerId ?? null,
        },
      });
    },
    closeSubmap: () => update({ submap: CLOSED_SUBMAP }),
    selectDistrict: (id) => {
      if (id !== null && state.selectedId === null) return;
      update({
        submap: {
          open: id !== null || state.submap.open,
          districtId: id,
          layerId: state.submap.layerId,
        },
      });
    },
    setSubmapLayer: (layerId) => {
      if (!state.submap.open) return;
      update({ submap: { open: true, districtId: null, layerId } });
    },
    setSubmapState: (submap) => update({ submap }),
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
