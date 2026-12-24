import { DEFAULT_WORLD, isWorldSlug, type WorldSlug } from "../worlds/registry.ts";
import { isView, type AppState, type AppStore, type View } from "./store.ts";

const DOMAIN_PARAM = "domain";
const VIEW_PARAM = "view";
const WORLD_PARAM = "world";
const SUBMAP_PARAM = "submap";
const DISTRICT_PARAM = "district";
const LAYER_PARAM = "layer";

/** The loaded world and its landing view; both are omitted from the URL when they are the default. */
export interface UrlSyncOptions {
  /** The loaded world; written as `?world=` unless it is `DEFAULT_WORLD`. Defaults to `DEFAULT_WORLD`. */
  world?: WorldSlug;
  /** The world's `manifest.defaultView`: applied when the URL has no valid `view`, and never written. Defaults to `globe`. */
  defaultView?: View;
  /** Most recent user choice if they switched modes while the world pack was downloading. */
  initialView?: View | undefined;
  /** Domains carrying `submap: true`; `submap` on any other domain is dropped immediately. */
  submapIds?: ReadonlySet<string>;
}

function currentUrl(): string {
  const { pathname, search, hash } = window.location;
  return `${pathname}${search}${hash}`;
}

function replaceUrl(next: string): void {
  if (next !== currentUrl()) window.history.replaceState(window.history.state, "", next);
}

/**
 * Resolves the world to load from `?world=` (ARCHITECTURE.md §5.4) and normalizes the URL with
 * `history.replaceState`: a registered slug is kept, except `DEFAULT_WORLD`, which is omitted;
 * an unknown slug is dropped and `DEFAULT_WORLD` is returned. Unrelated params and the hash stay.
 */
export function resolveWorld(): WorldSlug {
  const url = new URL(window.location.href);
  const requested = url.searchParams.get(WORLD_PARAM);
  const world = requested !== null && isWorldSlug(requested) ? requested : DEFAULT_WORLD;
  if (requested !== null && world === DEFAULT_WORLD) {
    url.searchParams.delete(WORLD_PARAM);
    replaceUrl(`${url.pathname}${url.search}${url.hash}`);
  }
  return world;
}

/** Builds the URL (path + query + hash) for `state`, keeping unrelated params. */
function urlFor(state: Pick<AppState, "view" | "selectedId" | "submap">, world: WorldSlug, defaultView: View): string {
  const url = new URL(window.location.href);
  const params = url.searchParams;
  if (world === DEFAULT_WORLD) params.delete(WORLD_PARAM);
  else params.set(WORLD_PARAM, world);
  if (state.selectedId === null) params.delete(DOMAIN_PARAM);
  else params.set(DOMAIN_PARAM, state.selectedId);
  // The world's default view is never written.
  if (state.view === defaultView) params.delete(VIEW_PARAM);
  else params.set(VIEW_PARAM, state.view);

  if (state.selectedId !== null && state.submap.open) {
    params.set(SUBMAP_PARAM, "1");
    if (state.submap.districtId === null) params.delete(DISTRICT_PARAM);
    else params.set(DISTRICT_PARAM, state.submap.districtId);
    // The sub-map's first layer is its default and is represented as null in the store.
    if (state.submap.layerId === null) params.delete(LAYER_PARAM);
    else params.set(LAYER_PARAM, state.submap.layerId);
  } else {
    params.delete(SUBMAP_PARAM);
    params.delete(DISTRICT_PARAM);
    params.delete(LAYER_PARAM);
  }
  return `${url.pathname}${url.search}${url.hash}`;
}

function nonEmptyParam(value: string | null): string | null {
  return value === null || value === "" ? null : value;
}

function sameSubmapState(a: AppState["submap"], b: AppState["submap"]): boolean {
  return a.open === b.open && a.districtId === b.districtId && a.layerId === b.layerId;
}

/**
 * Two-way binds `?domain=`, `?view=` and the sub-map params to the store, and keeps `?world=`
 * in step with the loaded world.
 *
 * - Reads the URL once at startup: a valid `domain` is selected, a known `view` is applied;
 *   anything else falls back to no selection / the world's `defaultView`.
 * - `submap=1` opens the sub-map of a selected domain flagged with `submap: true`; a non-empty
 *   `district` implies it. `layer` is meaningful only while the sub-map is open.
 * - Normalizes the URL immediately for everything known at this point (unknown `domain`, invalid
 *   `view`, unflagged or absent sub-map domain, default world/view). District and layer ids are
 *   validated later, once `SubmapOverlay` has loaded their data pack.
 * - Afterwards, writes every `selectedId` / `view` / sub-map change with
 *   `history.replaceState` (never `pushState`), so no history entries are added.
 *
 * Returns a function that stops syncing.
 */
export function startUrlSync(store: AppStore, validIds: ReadonlySet<string>, options: UrlSyncOptions = {}): () => void {
  const world = options.world ?? DEFAULT_WORLD;
  const defaultView = options.defaultView ?? "globe";
  const submapIds = options.submapIds ?? new Set<string>();
  const params = new URLSearchParams(window.location.search);
  const domain = params.get(DOMAIN_PARAM);
  const view = params.get(VIEW_PARAM);
  const district = nonEmptyParam(params.get(DISTRICT_PARAM));
  const layer = nonEmptyParam(params.get(LAYER_PARAM));

  // The URL is authoritative at startup, including when the store already carries state in a test.
  store.closeSubmap();
  const selectedId = domain !== null && validIds.has(domain) ? domain : null;
  store.select(selectedId);
  store.setView(options.initialView ?? (isView(view) ? view : defaultView));
  if (selectedId !== null && submapIds.has(selectedId) && (params.get(SUBMAP_PARAM) === "1" || district !== null)) {
    store.openSubmap({ districtId: district, layerId: layer });
  }

  let last = store.getSnapshot();
  replaceUrl(urlFor(last, world, defaultView));

  const unsubscribe = store.subscribe(() => {
    const next = store.getSnapshot();
    if (next.view === last.view && next.selectedId === last.selectedId && sameSubmapState(next.submap, last.submap)) {
      return; // e.g. hover
    }
    last = next;
    replaceUrl(urlFor(next, world, defaultView));
  });

  return unsubscribe;
}
