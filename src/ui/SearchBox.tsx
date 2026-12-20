import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { FocusEvent, KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import { appStore } from "../state/store.ts";
import type { AppStore } from "../state/store.ts";
import { searchDomains } from "./search.ts";

/** The fields the search box shows; any `Domain` fits. */
export interface SearchBoxDomain {
  readonly id: string;
  readonly name: string;
  readonly legendNumber: number;
}

export interface SearchBoxProps {
  domains: readonly SearchBoxDomain[];
  /** Defaults to the app-wide store; tests pass their own. */
  store?: AppStore;
}

export const SEARCH_PLACEHOLDER = "> SEARCH DOMAIN_";
export const NO_RESULTS_TEXT = "NO MATCHING DOMAINS";

/** True when a key press belongs to a text field, so the global `/` shortcut must not steal it. */
function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target.closest('[contenteditable]:not([contenteditable="false"])') !== null) return true;
  return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement;
}

/** Below md (768 px) the field collapses behind an icon button. */
function isNarrowViewport(): boolean {
  return typeof window.matchMedia === "function" && !window.matchMedia("(min-width: 768px)").matches;
}

/** Lucide-style magnifier: 16 px, 1.5 px stroke (AESTHETICS §5). */
function SearchIcon() {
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
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-4-4" />
    </svg>
  );
}

/**
 * Domain search (PRD §2, AESTHETICS §5): an ARIA 1.2 combobox with list autocomplete.
 * Typing filters the domains; ↑/↓ move the active option, Enter selects it (or the first match)
 * and closes the list, Escape closes the list (a second Escape clears the field), `/` focuses
 * the field from anywhere outside a text field. Selecting calls `store.select(id)`, which the
 * views answer by moving the camera / map to the domain.
 *
 * ≥ md the 36 px field sits inline in the header. Below md a 44 px icon button stands in for it
 * and expands the field over the full header bar; the results drop down under the header.
 */
export default function SearchBox({ domains, store = appStore }: SearchBoxProps) {
  const baseId = useId();
  const inputId = `${baseId}-input`;
  const listboxId = `${baseId}-listbox`;
  const optionId = (index: number) => `${baseId}-option-${index}`;

  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  // Only matters below md, where the field is hidden behind the icon button until expanded.
  const [expanded, setExpanded] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const results = useMemo(() => searchDomains(query, domains), [query, domains]);
  const hasQuery = query.trim() !== "";
  const listVisible = open && results.length > 0;
  const showEmpty = open && hasQuery && results.length === 0;

  const focusInput = () => {
    flushSync(() => setExpanded(true));
    inputRef.current?.focus();
    inputRef.current?.select();
  };

  // `/` focuses the search from anywhere, unless the user is typing into a field.
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return;
      if (isTypingTarget(event.target)) return;
      event.preventDefault();
      flushSync(() => setExpanded(true));
      inputRef.current?.focus();
      inputRef.current?.select();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  const close = () => {
    setOpen(false);
    setActiveIndex(-1);
  };

  const collapse = (returnFocus: boolean) => {
    close();
    if (!isNarrowViewport()) return;
    flushSync(() => setExpanded(false));
    if (returnFocus) triggerRef.current?.focus();
  };

  const choose = (index: number) => {
    const domain = results[index];
    if (domain === undefined) return;
    store.select(domain.id);
    setQuery(domain.name);
    collapse(true);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const count = results.length;
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        setOpen(true);
        if (count > 0) setActiveIndex((index) => (open ? (index + 1) % count : 0));
        break;
      case "ArrowUp":
        event.preventDefault();
        setOpen(true);
        if (count > 0) setActiveIndex((index) => (open && index > 0 ? index - 1 : count - 1));
        break;
      case "Enter":
        if (!hasQuery || count === 0) return;
        event.preventDefault();
        choose(open && activeIndex >= 0 ? activeIndex : 0);
        break;
      case "Escape":
        event.preventDefault();
        if (open && hasQuery) {
          close();
        } else {
          setQuery("");
          collapse(true);
        }
        break;
      default:
        break;
    }
  };

  // Leaving the whole widget closes the list (and, below md, collapses the field).
  const onBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
    close();
    setExpanded(false);
  };

  const activeDescendant = listVisible && activeIndex >= 0 ? optionId(activeIndex) : undefined;

  return (
    <div data-slot="search" className="flex items-center md:relative" onBlur={onBlur}>
      <button
        ref={triggerRef}
        type="button"
        aria-label="Search domains"
        aria-controls={inputId}
        aria-expanded={expanded}
        onClick={focusInput}
        className={`${expanded ? "hidden" : "flex"} size-11 cursor-pointer items-center justify-center rounded-control text-text-muted outline-none transition-colors duration-120 ease-out hover:text-text focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-ring focus-visible:outline-solid md:hidden`}
      >
        <SearchIcon />
      </button>
      <div
        className={`${
          expanded ? "absolute inset-x-0 top-0 z-20 flex h-header items-center bg-surface px-space-4" : "hidden"
        } md:static md:z-auto md:flex md:h-auto md:bg-transparent md:p-0`}
      >
        <input
          ref={inputRef}
          id={inputId}
          type="text"
          role="combobox"
          aria-label="Search domains"
          aria-autocomplete="list"
          aria-expanded={listVisible}
          aria-controls={listboxId}
          aria-activedescendant={activeDescendant}
          autoComplete="off"
          spellCheck={false}
          placeholder={SEARCH_PLACEHOLDER}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setOpen(true);
            setActiveIndex(-1);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={onKeyDown}
          className="h-9 w-full min-w-0 rounded-panel border border-border bg-elevated px-space-3 font-mono text-mono text-text outline-none transition-colors duration-120 ease-out placeholder:text-text-muted focus:border-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid md:w-64"
        />
        <ul
          id={listboxId}
          role="listbox"
          aria-label="Matching domains"
          hidden={!listVisible}
          className="absolute inset-x-0 top-full max-h-80 overflow-y-auto border border-border bg-surface md:right-0 md:left-auto md:mt-space-1 md:w-80"
        >
          {results.map((domain, index) => {
            const active = index === activeIndex;
            return (
              <li
                key={domain.id}
                id={optionId(index)}
                role="option"
                aria-selected={active}
                data-domain-id={domain.id}
                // Keep focus in the input so the combobox stays open while the click lands.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(index)}
                onMouseMove={() => setActiveIndex(index)}
                className={`flex min-h-11 cursor-pointer items-center justify-between gap-space-3 border-l-2 px-space-3 font-body text-body transition-colors duration-120 ease-out ${
                  active ? "border-accent bg-accent-dim text-text" : "border-transparent text-text-muted hover:text-text"
                }`}
              >
                <span className="truncate">{domain.name}</span>
                <span className="shrink-0 font-mono text-mono text-text-muted">#{domain.legendNumber}</span>
              </li>
            );
          })}
        </ul>
        {/* Polite live region: the empty state is visible; a result count is announced to screen readers only.
            A bare aria-live (not role="status") keeps the boot overlay the page's only status landmark. */}
        <div
          data-slot="search-status"
          aria-live="polite"
          aria-atomic="true"
          className={
            showEmpty
              ? "absolute inset-x-0 top-full border border-border bg-surface px-space-3 py-space-2 font-mono text-mono text-text-muted md:right-0 md:left-auto md:mt-space-1 md:w-80"
              : "sr-only"
          }
        >
          {showEmpty ? NO_RESULTS_TEXT : listVisible ? `${results.length} matching domains` : ""}
        </div>
      </div>
    </div>
  );
}
