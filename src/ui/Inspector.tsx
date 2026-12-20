import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { usePlanetData } from "../App.tsx";
import type { Domain } from "../data/schema.ts";
import { appStore, useAppState, type AppState, type AppStore } from "../state/store.ts";

/** At or above this width the inspector is a right drawer; below it, a bottom sheet (AESTHETICS §7). */
export const DRAWER_QUERY = "(min-width: 768px)";
const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";
/** Length of the close slide (AESTHETICS §6); the panel unmounts once it has played. */
export const SLIDE_MS = 200;

/** jsdom and old browsers lack `matchMedia`: treat every query as not matching there. */
function matches(query: string): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia(query).matches;
}

function subscribeDrawerQuery(onChange: () => void): () => void {
  if (typeof window.matchMedia !== "function") return () => {};
  const list = window.matchMedia(DRAWER_QUERY);
  list.addEventListener("change", onChange);
  return () => list.removeEventListener("change", onChange);
}

const isDrawerWidth = () => matches(DRAWER_QUERY);
const selectSelectedId = (state: AppState) => state.selectedId;

/** `#19 · 9.6°N 3.7°E`: legend number and centre, one decimal, hemisphere letters instead of signs. */
export function formatReadout(domain: Pick<Domain, "legendNumber" | "center">): string {
  const { lat, lon } = domain.center;
  const latText = `${Math.abs(lat).toFixed(1)}°${lat < 0 ? "S" : "N"}`;
  const lonText = `${Math.abs(lon).toFixed(1)}°${lon < 0 ? "W" : "E"}`;
  return `#${domain.legendNumber} · ${latText} ${lonText}`;
}

/** Lucide-style "x": 16 px, 1.5 px stroke (AESTHETICS §5). */
function CloseIcon() {
  return (
    <svg
      aria-hidden="true"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M18 6 6 18M6 6l12 12" />
    </svg>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[7.5rem_1fr] gap-space-3 border-b border-border px-space-4 py-space-2">
      <dt className="font-display text-label tracking-[0.08em] text-text-muted uppercase">{label}</dt>
      <dd className="min-w-0 text-body text-text">{children}</dd>
    </div>
  );
}

function SectionHeading({ children }: { children: ReactNode }) {
  return (
    <h3 className="mb-space-2 border-b border-border pb-space-1 font-display text-display-sm text-text uppercase">
      {children}
    </h3>
  );
}

export interface InspectorProps {
  /** Store to read the selection from; tests pass their own. */
  store?: AppStore;
}

/**
 * Fandom-style infobox for the selected domain: a 400 px right drawer at
 * ≥ 768 px, a 60 % bottom sheet below. Opens whenever `selectedId` is set and
 * closes through the button, Escape or `select(null)`.
 */
export default function Inspector({ store = appStore }: InspectorProps) {
  const data = usePlanetData();
  const selectedId = useAppState(selectSelectedId, store);
  const domain = selectedId === null ? undefined : data.byId.get(selectedId);
  const open = domain !== undefined;

  // The last shown domain stays rendered while the close slide plays.
  const [retained, setRetained] = useState(domain);
  if (domain !== undefined && domain !== retained) setRetained(domain);
  const shown = domain ?? retained;

  const isDrawer = useSyncExternalStore(subscribeDrawerQuery, isDrawerWidth, isDrawerWidth);
  const titleId = useId();
  const panelRef = useRef<HTMLElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (open || retained === undefined) return;
    const timer = setTimeout(() => setRetained(undefined), matches(REDUCED_MOTION_QUERY) ? 0 : SLIDE_MS);
    return () => clearTimeout(timer);
  }, [open, retained]);

  // Remember what had focus before opening and hand it back on close, unless the
  // user has already moved focus somewhere else. Declared before the title focus.
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const panel = panelRef.current;
    return () => {
      const active = document.activeElement;
      const focusLeftBehind = active === null || active === document.body || panel?.contains(active) === true;
      if (previous?.isConnected && focusLeftBehind) previous.focus();
    };
  }, [open]);

  const openId = domain?.id ?? null;
  useEffect(() => {
    if (openId !== null) titleRef.current?.focus();
  }, [openId]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) store.select(null);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, store]);

  if (shown === undefined) return null;

  // Enter slides from off-screen via @starting-style; exit slides back before unmounting.
  const placement = isDrawer
    ? `top-header right-0 bottom-0 w-[400px] max-w-full border-l starting:translate-x-full ${open ? "" : "translate-x-full"}`
    : `inset-x-0 bottom-0 h-[60dvh] border-t starting:translate-y-full ${open ? "" : "translate-y-full"}`;
  const fade = open ? "opacity-100 starting:opacity-0" : "opacity-0";
  const tags = shown.tags;
  const locations = shown.notableLocations ?? [];

  return (
    <aside
      ref={panelRef}
      role="complementary"
      aria-labelledby={titleId}
      data-variant={isDrawer ? "drawer" : "sheet"}
      data-state={open ? "open" : "closing"}
      inert={!open}
      className={`fixed z-20 flex flex-col border-border bg-surface text-text transition-[translate,opacity] duration-200 ease-out motion-reduce:transition-none ${placement} ${fade}`}
    >
      <div className="flex shrink-0 items-start bg-accent text-text-on-accent">
        <h2
          id={titleId}
          ref={titleRef}
          tabIndex={-1}
          className="min-w-0 flex-1 px-space-4 py-space-3 font-display text-display-lg break-words uppercase focus-visible:outline-text-on-accent focus-visible:-outline-offset-4"
        >
          {shown.name}
        </h2>
        <button
          type="button"
          aria-label="Close inspector"
          onClick={() => store.select(null)}
          className="flex size-11 shrink-0 cursor-pointer items-center justify-center hover:bg-accent-hover focus-visible:outline-text-on-accent focus-visible:-outline-offset-4"
        >
          <CloseIcon />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <dl>
          {shown.ruler !== undefined && <Row label="Ruler">{shown.ruler}</Row>}
          {shown.sourceUniverse !== undefined && <Row label="Source universe">{shown.sourceUniverse}</Row>}
          {tags.length > 0 && (
            <Row label="Tags">
              <ul className="flex flex-wrap gap-space-1" aria-label="Tags">
                {tags.map((tag) => (
                  <li
                    key={tag}
                    data-tag={tag}
                    className={`rounded-control border px-space-1 font-mono text-mono text-text-muted ${tag === "Capital" ? "border-accent" : "border-border"}`}
                  >
                    {tag}
                  </li>
                ))}
              </ul>
            </Row>
          )}
        </dl>
        <div className="flex flex-wrap items-center gap-space-2 border-b border-border px-space-4 py-space-2">
          <p data-readout className="font-mono text-mono text-text-muted tabular-nums">
            {formatReadout(shown)}
          </p>
          {shown.loreStatus === "unverified" && (
            <span
              data-badge="unverified"
              className="rounded-control border border-dashed border-text-muted px-space-1 font-mono text-mono text-text-muted"
            >
              UNVERIFIED INTEL
            </span>
          )}
        </div>

        <div className="flex max-w-[65ch] flex-col gap-space-5 px-space-4 py-space-4">
          <section>
            <SectionHeading>Overview</SectionHeading>
            <p className="text-body text-text">{shown.summary}</p>
          </section>
          {locations.length > 0 && (
            <section>
              <SectionHeading>Notable locations</SectionHeading>
              <ul className="list-disc pl-space-5 text-body text-text marker:text-text-muted">
                {locations.map((location) => (
                  <li key={location}>{location}</li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>
    </aside>
  );
}
