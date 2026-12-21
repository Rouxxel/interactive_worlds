import { DEFAULT_WORLD, isWorldSlug, type WorldSlug } from "../worlds/registry.ts";
import { isView, type AppState, type AppStore, type View } from "./store.ts";

const DOMAIN_PARAM = "domain";
const VIEW_PARAM = "view";
const WORLD_PARAM = "world";

/** The loaded world and its landing view; both are omitted from the URL when they are the default. */
export interface UrlSyncOptions {
  /** The loaded world; written as `?world=` unless it is `DEFAULT_WORLD`. Defaults to `DEFAULT_WORLD`. */
  world?: WorldSlug;
  /** The world's `manifest.defaultView`: applied when the URL has no valid `view`, and never written. Defaults to `globe`. */
  defaultView?: View;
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
function urlFor(state: Pick<AppState, "view" | "selectedId">, world: WorldSlug, defaultView: View): string {
  const url = new URL(window.location.href);
  const params = url.searchParams;
  if (world === DEFAULT_WORLD) params.delete(WORLD_PARAM);
  else params.set(WORLD_PARAM, world);
  if (state.selectedId === null) params.delete(DOMAIN_PARAM);
  else params.set(DOMAIN_PARAM, state.selectedId);
  // The world's default view is never written.
  if (state.view === defaultView) params.delete(VIEW_PARAM);
  else params.set(VIEW_PARAM, state.view);
  return `${url.pathname}${url.search}${url.hash}`;
}

/**
 * Two-way binds `?domain=` and `?view=` to the store, and keeps `?world=` in step with the
 * loaded world.
 *
 * - Reads the URL once at startup: a valid `domain` is selected, a known `view`
 *   is applied; anything else falls back to no selection / the world's `defaultView`.
 * - Normalizes the URL immediately (unknown `domain` and invalid `view` are removed; the
 *   default world and the default view are omitted).
 * - Afterwards, writes every `selectedId` / `view` change with
 *   `history.replaceState` (never `pushState`), so no history entries are added.
 *
 * Returns a function that stops syncing.
 */
export function startUrlSync(store: AppStore, validIds: ReadonlySet<string>, options: UrlSyncOptions = {}): () => void {
  const world = options.world ?? DEFAULT_WORLD;
  const defaultView = options.defaultView ?? "globe";
  const params = new URLSearchParams(window.location.search);
  const domain = params.get(DOMAIN_PARAM);
  const view = params.get(VIEW_PARAM);

  // The URL is authoritative at startup.
  store.select(domain !== null && validIds.has(domain) ? domain : null);
  store.setView(isView(view) ? view : defaultView);

  let last = store.getSnapshot();
  replaceUrl(urlFor(last, world, defaultView));

  const unsubscribe = store.subscribe(() => {
    const next = store.getSnapshot();
    if (next.view === last.view && next.selectedId === last.selectedId) return; // e.g. hover
    last = next;
    replaceUrl(urlFor(next, world, defaultView));
  });

  return unsubscribe;
}
