import { isView, type AppState, type AppStore } from "./store.ts";

const DOMAIN_PARAM = "domain";
const VIEW_PARAM = "view";

/** Builds the URL (path + query + hash) for `state`, keeping unrelated params. */
function urlFor(state: Pick<AppState, "view" | "selectedId">): string {
  const url = new URL(window.location.href);
  const params = url.searchParams;
  if (state.selectedId === null) params.delete(DOMAIN_PARAM);
  else params.set(DOMAIN_PARAM, state.selectedId);
  // `globe` is the default view and is never written.
  if (state.view === "globe") params.delete(VIEW_PARAM);
  else params.set(VIEW_PARAM, state.view);
  return `${url.pathname}${url.search}${url.hash}`;
}

function currentUrl(): string {
  const { pathname, search, hash } = window.location;
  return `${pathname}${search}${hash}`;
}

function writeUrl(state: Pick<AppState, "view" | "selectedId">): void {
  const next = urlFor(state);
  if (next !== currentUrl()) window.history.replaceState(window.history.state, "", next);
}

/**
 * Two-way binds `?domain=` and `?view=` to the store.
 *
 * - Reads the URL once at startup: a valid `domain` is selected, a known `view`
 *   is applied; anything else falls back to no selection / `globe`.
 * - Normalizes the URL immediately (unknown `domain` and invalid `view` are removed).
 * - Afterwards, writes every `selectedId` / `view` change with
 *   `history.replaceState` (never `pushState`), so no history entries are added.
 *
 * Returns a function that stops syncing.
 */
export function startUrlSync(store: AppStore, validIds: ReadonlySet<string>): () => void {
  const params = new URLSearchParams(window.location.search);
  const domain = params.get(DOMAIN_PARAM);
  const view = params.get(VIEW_PARAM);

  // The URL is authoritative at startup.
  store.select(domain !== null && validIds.has(domain) ? domain : null);
  store.setView(isView(view) ? view : "globe");

  let last = store.getSnapshot();
  writeUrl(last);

  const unsubscribe = store.subscribe(() => {
    const next = store.getSnapshot();
    if (next.view === last.view && next.selectedId === last.selectedId) return; // e.g. hover
    last = next;
    writeUrl(next);
  });

  return unsubscribe;
}
