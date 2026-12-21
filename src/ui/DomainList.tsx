import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { usePlanetData } from "../App.tsx";
import { appStore, useAppState, type AppState, type AppStore } from "../state/store.ts";
import { useWorldManifest } from "../worlds/WorldContext.ts";
import { searchDomains } from "./search.ts";

/** At or above this width the list starts open; below it, collapsed to its toggle (AESTHETICS §7). */
export const LIST_OPEN_QUERY = "(min-width: 1024px)";
export const FILTER_PLACEHOLDER = "> FILTER_";
export const NO_MATCHES_TEXT = "NO MATCHING DOMAINS";
export const RUMOURED_HEADING = "Rumoured regions";

const byName = new Intl.Collator("en", { sensitivity: "base", numeric: true });
const selectSelectedId = (state: AppState) => state.selectedId;

/** jsdom and old browsers lack `matchMedia`: treat the query as not matching there. */
function isWideViewport(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia(LIST_OPEN_QUERY).matches;
}

/** Lucide-style "list": 16 px, 1.5 px stroke (AESTHETICS §5). */
function ListIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="size-4"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" />
    </svg>
  );
}

/** Lucide-style "chevron-left": 16 px, 1.5 px stroke. */
function ChevronLeftIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="size-4"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="m15 18-6-6 6-6" />
    </svg>
  );
}

export interface DomainListProps {
  /** Store to read and write the selection; tests pass their own. */
  store?: AppStore;
  /** Initial open state; defaults to open at ≥ 1024 px and closed below (AESTHETICS §7). */
  defaultOpen?: boolean;
}

/**
 * Accessible domain list (PRD §2): every domain is selectable from the keyboard without the
 * canvas or the SVG. A 280 px collapsible left panel under the header: a filter field (the
 * header search's matcher; empty shows every domain alphabetically) above one button per
 * domain (`#<n>` + name). Activating a row calls `store.select(id)`; the selected row carries
 * `aria-current="true"` and an `accent` left bar. Collapsed, only the 44 px toggle remains.
 * When the manifest lists `rumouredRegions` (lore without geometry), a final text-only
 * "Rumoured regions" group follows the domains while no filter is typed: a heading and a plain
 * list, read by screen readers but holding no buttons, so nothing in it is focusable.
 */
export default function DomainList({ store = appStore, defaultOpen }: DomainListProps) {
  const { domains } = usePlanetData();
  const rumoured = useWorldManifest()?.rumouredRegions ?? [];
  const rumouredHeadingId = useId();
  const selectedId = useAppState(selectSelectedId, store);
  const bodyId = useId();
  const [open, setOpen] = useState(() => defaultOpen ?? isWideViewport());
  const [query, setQuery] = useState("");
  const listRef = useRef<HTMLUListElement>(null);

  // Crossing the 1024 px breakpoint re-applies the default for the new width.
  useEffect(() => {
    if (defaultOpen !== undefined || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia(LIST_OPEN_QUERY);
    const onChange = () => setOpen(media.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, [defaultOpen]);

  const alphabetical = useMemo(() => [...domains].sort((a, b) => byName.compare(a.name, b.name)), [domains]);
  const hasQuery = query.trim() !== "";
  const rows = useMemo(
    () => (hasQuery ? searchDomains(query, domains) : alphabetical),
    [hasQuery, query, domains, alphabetical],
  );

  // Keep the selected row in view when the selection comes from the globe, the map or the search.
  useEffect(() => {
    if (!open || selectedId === null) return;
    const rowButtons = listRef.current?.querySelectorAll<HTMLElement>("[data-domain-id]") ?? [];
    const row = [...rowButtons].find((button) => button.dataset.domainId === selectedId);
    if (row !== undefined && typeof row.scrollIntoView === "function") {
      row.scrollIntoView({ block: "nearest" });
    }
  }, [open, selectedId]);

  // Native buttons already turn Enter/Space into a click; handling the keys here too keeps the
  // activation explicit (select is idempotent, so a following click changes nothing).
  const onRowKeyDown = (event: KeyboardEvent<HTMLButtonElement>, id: string) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    store.select(id);
  };

  return (
    <nav
      aria-label="Domains"
      className={`flex max-h-[min(40rem,calc(100dvh-var(--spacing-header)-var(--spacing-space-8)))] flex-col border-border bg-surface text-text ${
        open ? "w-[280px] max-w-[calc(100vw-var(--spacing-space-4))] border-r border-b" : "w-11 border-r border-b"
      }`}
    >
      <div className="flex shrink-0 items-center justify-between">
        {open && (
          <span className="truncate pl-space-4 font-display text-display-sm text-text uppercase">
            DOMAINS <span className="font-mono text-mono text-text-muted">[{domains.length}]</span>
          </span>
        )}
        <button
          type="button"
          aria-label="Domain list"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setOpen((value) => !value)}
          className="flex size-11 shrink-0 cursor-pointer items-center justify-center text-text-muted outline-none transition-colors duration-120 ease-out hover:text-text focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-ring focus-visible:outline-solid"
        >
          {open ? <ChevronLeftIcon /> : <ListIcon />}
        </button>
      </div>
      <div id={bodyId} hidden={!open} className="flex min-h-0 flex-1 flex-col border-t border-border">
        <div className="shrink-0 p-space-2">
          <input
            type="text"
            aria-label="Filter domains"
            autoComplete="off"
            spellCheck={false}
            placeholder={FILTER_PLACEHOLDER}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && query !== "") {
                event.preventDefault();
                setQuery("");
              }
            }}
            className="h-9 w-full min-w-0 rounded-panel border border-border bg-elevated px-space-3 font-mono text-mono text-text outline-none transition-colors duration-120 ease-out placeholder:text-text-muted focus:border-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid"
          />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <ul ref={listRef} aria-label="Domain results">
            {rows.map((domain) => {
              const selected = domain.id === selectedId;
              return (
                <li key={domain.id}>
                  <button
                    type="button"
                    data-domain-id={domain.id}
                    aria-current={selected ? "true" : undefined}
                    onClick={() => store.select(domain.id)}
                    onKeyDown={(event) => onRowKeyDown(event, domain.id)}
                    className={`flex min-h-11 w-full cursor-pointer items-center gap-space-3 border-l-2 px-space-3 text-left transition-colors duration-120 ease-out hover:bg-elevated focus-visible:-outline-offset-2 ${
                      selected ? "border-accent bg-accent-dim text-text" : "border-transparent text-text-muted hover:text-text"
                    }`}
                  >
                    <span className="w-8 shrink-0 font-mono text-mono text-text-muted tabular-nums">#{domain.legendNumber}</span>
                    <span className="min-w-0 truncate text-label">{domain.name}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          {!hasQuery && rumoured.length > 0 && (
            <section data-rumoured aria-labelledby={rumouredHeadingId} className="border-t border-border px-space-3 py-space-2">
              <h3 id={rumouredHeadingId} className="font-display text-display-sm text-text-muted uppercase">
                {RUMOURED_HEADING}
              </h3>
              <ul aria-labelledby={rumouredHeadingId} className="flex flex-col gap-space-2 py-space-2">
                {rumoured.map((region) => (
                  <li key={region.name} className="flex flex-col">
                    <span className="text-label text-text-muted">{region.name}</span>
                    <span className="text-mono font-mono text-text-muted">{region.summary}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
        {/* A bare aria-live (not role="status") keeps the boot overlay the page's only status landmark. */}
        <p
          aria-live="polite"
          aria-atomic="true"
          className={
            hasQuery && rows.length === 0
              ? "shrink-0 px-space-3 py-space-2 font-mono text-mono text-text-muted"
              : "sr-only"
          }
        >
          {hasQuery ? (rows.length === 0 ? NO_MATCHES_TEXT : `${rows.length} matching domains`) : ""}
        </p>
      </div>
    </nav>
  );
}
