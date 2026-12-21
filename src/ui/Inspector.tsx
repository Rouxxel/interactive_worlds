import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { usePlanetData } from "../App.tsx";
import type { Domain } from "../data/schema.ts";
import { appStore, useAppState, type AppState, type AppStore } from "../state/store.ts";

/** At or above this width the inspector is a right drawer; below it, a bottom sheet (AESTHETICS §7). */
export const DRAWER_QUERY = "(min-width: 768px)";
const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";
/** Length of the close slide (AESTHETICS §6); the panel unmounts once it has played. */
export const SLIDE_MS = 200;

/** Bottom-sheet heights as fractions of the viewport height (AESTHETICS §7). */
export const SHEET_COLLAPSED = 0.6;
export const SHEET_EXPANDED = 0.9;
/** Releasing a drag below this fraction of the viewport closes the sheet. */
export const SHEET_CLOSE_BELOW = 0.3;
/** Pointer travel (px) after which a press on the handle counts as a drag, not a click. */
const DRAG_SLOP_PX = 4;

export type SheetSnap = "collapsed" | "expanded" | "closed";

/**
 * Where a released sheet drag lands: below 30 % it closes, otherwise it snaps to
 * whichever of 60 % and 90 % is nearer (the midpoint, 75 %, goes to 90 %).
 */
export function snapSheet(fraction: number): SheetSnap {
  if (fraction < SHEET_CLOSE_BELOW) return "closed";
  return fraction < (SHEET_COLLAPSED + SHEET_EXPANDED) / 2 ? "collapsed" : "expanded";
}

/** Sheet height as a viewport fraction while the finger is at `clientY`, clamped to [0, 1]. */
export function dragFraction(startFraction: number, startY: number, clientY: number, viewportHeight: number): number {
  if (viewportHeight <= 0) return startFraction;
  return Math.min(1, Math.max(0, startFraction + (startY - clientY) / viewportHeight));
}

interface SheetDrag {
  pointerId: number;
  startY: number;
  startFraction: number;
  moved: boolean;
}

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

/** Mid-grey grab bar of the sheet handle: 32 × 4 px inside a 44 px tall button (AESTHETICS §8). */
function GrabBar() {
  return <span aria-hidden="true" className="block h-1 w-8 bg-text-muted" />;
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
  /** Opens the selected domain's sub-map. App owns that state locally until S-06 wires the URL. */
  onOpenSubmap?: (domainId: string) => void;
}

/**
 * Fandom-style infobox for the selected domain: a 400 px right drawer at
 * ≥ 768 px, a 60 % bottom sheet below. Opens whenever `selectedId` is set and
 * closes through the button, Escape or `select(null)`. The sheet's handle
 * toggles 60 % ↔ 90 % (click, Enter, Space) and can be dragged: release snaps
 * to the nearer height, or closes the sheet below 30 %.
 */
export default function Inspector({ store = appStore, onOpenSubmap }: InspectorProps) {
  const data = usePlanetData();
  const selectedId = useAppState(selectSelectedId, store);
  const domain = selectedId === null ? undefined : data.byId.get(selectedId);
  const open = domain !== undefined;

  // The last shown domain stays rendered while the close slide plays.
  const [retained, setRetained] = useState(domain);
  if (domain !== undefined && domain !== retained) setRetained(domain);
  const shown = domain ?? retained;

  const isDrawer = useSyncExternalStore(subscribeDrawerQuery, isDrawerWidth, isDrawerWidth);

  // Sheet size: 60 % or 90 %, or the live height while the handle is dragged.
  // Every fresh open starts collapsed.
  const [expanded, setExpanded] = useState(false);
  const [liveFraction, setLiveFraction] = useState<number | null>(null);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setExpanded(false);
      setLiveFraction(null);
    }
  }
  const dragRef = useRef<SheetDrag | null>(null);
  const suppressClickRef = useRef(false);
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

  const restingFraction = expanded ? SHEET_EXPANDED : SHEET_COLLAPSED;

  const onHandlePointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    const height = panelRef.current?.getBoundingClientRect().height ?? 0;
    const startFraction = window.innerHeight > 0 && height > 0 ? height / window.innerHeight : restingFraction;
    dragRef.current = { pointerId: event.pointerId, startY: event.clientY, startFraction, moved: false };
    suppressClickRef.current = false;
    // jsdom has no pointer capture; real browsers keep the drag on the handle.
    if (typeof event.currentTarget.setPointerCapture === "function") {
      event.currentTarget.setPointerCapture(event.pointerId);
    }
  };

  const onHandlePointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (drag === null || drag.pointerId !== event.pointerId) return;
    if (!drag.moved && Math.abs(event.clientY - drag.startY) < DRAG_SLOP_PX) return;
    drag.moved = true;
    setLiveFraction(dragFraction(drag.startFraction, drag.startY, event.clientY, window.innerHeight));
  };

  const onHandlePointerUp = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (drag === null || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (!drag.moved) return;
    // The click that follows this pointerup belongs to the drag, not to a toggle.
    suppressClickRef.current = true;
    const snap = snapSheet(dragFraction(drag.startFraction, drag.startY, event.clientY, window.innerHeight));
    if (snap === "closed") {
      // Keep the released height so the sheet slides out from under the finger.
      store.select(null);
      return;
    }
    setExpanded(snap === "expanded");
    setLiveFraction(null);
  };

  const onHandlePointerCancel = () => {
    dragRef.current = null;
    setLiveFraction(null);
  };

  const onHandleClick = () => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    setExpanded((value) => !value);
  };

  // Enter and Space toggle on keydown; preventDefault stops the browser's own click.
  const onHandleKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    if (event.repeat) return;
    setExpanded((value) => !value);
  };

  const dragging = liveFraction !== null;

  // Enter slides from off-screen via @starting-style; exit slides back before unmounting.
  const placement = isDrawer
    ? `top-header right-0 bottom-0 w-[400px] max-w-full border-l starting:translate-x-full ${open ? "" : "translate-x-full"}`
    : `inset-x-0 bottom-0 ${expanded ? "h-[90dvh]" : "h-[60dvh]"} border-t starting:translate-y-full ${open ? "" : "translate-y-full"}`;
  // The height follows the finger without easing while dragging; snaps ease like the slide.
  const transition = dragging || isDrawer ? "transition-[translate,opacity]" : "transition-[translate,opacity,height]";
  const fade = open ? "opacity-100 starting:opacity-0" : "opacity-0";
  const tags = shown.tags;
  const locations = shown.notableLocations ?? [];
  const characters = shown.notableCharacters ?? [];

  return (
    <aside
      ref={panelRef}
      role="complementary"
      aria-labelledby={titleId}
      data-variant={isDrawer ? "drawer" : "sheet"}
      data-state={open ? "open" : "closing"}
      data-size={isDrawer ? undefined : dragging ? "dragging" : expanded ? "expanded" : "collapsed"}
      inert={!open}
      style={!isDrawer && liveFraction !== null ? { height: `${liveFraction * 100}dvh` } : undefined}
      className={`fixed z-20 flex flex-col border-border bg-surface text-text ${transition} duration-200 ease-out motion-reduce:transition-none ${placement} ${fade}`}
    >
      {!isDrawer && (
        <button
          type="button"
          aria-label="Resize panel"
          aria-expanded={expanded}
          onPointerDown={onHandlePointerDown}
          onPointerMove={onHandlePointerMove}
          onPointerUp={onHandlePointerUp}
          onPointerCancel={onHandlePointerCancel}
          onClick={onHandleClick}
          onKeyDown={onHandleKeyDown}
          className="flex h-11 w-full shrink-0 cursor-grab touch-none items-center justify-center hover:bg-elevated focus-visible:-outline-offset-4 active:cursor-grabbing"
        >
          <GrabBar />
        </button>
      )}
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

      {shown.submap === true && (
        <div className="shrink-0 border-b border-border px-space-4 py-space-2">
          <button
            type="button"
            data-open-submap={shown.id}
            onClick={() => onOpenSubmap?.(shown.id)}
            className="relative h-8 rounded-control border border-accent px-space-4 font-display text-display-sm text-text uppercase transition-colors duration-120 ease-out before:absolute before:inset-x-0 before:-inset-y-1.5 before:content-[''] hover:bg-accent hover:text-text-on-accent"
          >
            OPEN DISTRICT MAP
          </button>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <dl>
          {shown.ruler !== undefined && <Row label="Ruler">{shown.ruler}</Row>}
          {shown.sourceUniverse !== undefined && <Row label="Origin universe">{shown.sourceUniverse}</Row>}
          {characters.length > 0 && (
            <Row label="Notable characters">
              <ul aria-label="Notable characters">
                {characters.map((character) => (
                  <li key={character}>{character}</li>
                ))}
              </ul>
            </Row>
          )}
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
