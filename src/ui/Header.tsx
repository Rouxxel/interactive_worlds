import { useContext } from "react";
import type { ReactNode } from "react";
import { PlanetDataContext } from "../App.tsx";
import SearchBox from "./SearchBox.tsx";
import ViewToggle from "./ViewToggle.tsx";

/** 8 px L-shaped corner strokes framing a panel (AESTHETICS §4). Decorative only. */
function CornerBrackets() {
  const corner = "pointer-events-none absolute size-bracket border-text-muted";
  return (
    <>
      <span aria-hidden="true" className={`${corner} top-0 left-0 border-t border-l`} />
      <span aria-hidden="true" className={`${corner} top-0 right-0 border-t border-r`} />
      <span aria-hidden="true" className={`${corner} bottom-0 left-0 border-b border-l`} />
      <span aria-hidden="true" className={`${corner} right-0 bottom-0 border-r border-b`} />
    </>
  );
}

/**
 * Header title classes. display-lg (28 px) from md up; below md the size steps down fluidly
 * (about 16 px at 320 px, 22 px at 360 px, 24 px at 375 px, 28 px from about 400 px) so
 * BATTLEWORLD fits beside the 44 px search button and the GLOBE/MAP toggle. The 0.08em
 * tracking scales with it. `truncate` is only a last-resort safety net (AESTHETICS §3).
 */
export const TITLE_CLASS =
  "min-w-0 truncate font-display text-display-lg text-text uppercase max-md:text-[length:clamp(16px,calc(14.5vw_-_30px),28px)]";

export interface HeaderProps {
  /** Extra right-hand controls (e.g. the search box), rendered before the view toggle. */
  actions?: ReactNode;
}

/**
 * Top bar: 48 px on `surface` with a `border` bottom edge, title left; actions, the search box
 * and the view toggle right. The search box mounts once the planet is loaded: it reads the
 * domains from `PlanetDataContext` and renders nothing while that is still null.
 */
export default function Header({ actions }: HeaderProps) {
  const data = useContext(PlanetDataContext);
  return (
    <header className="relative flex h-header w-full items-center justify-between gap-space-2 border-b border-border bg-surface px-space-3 md:gap-space-4 md:px-space-4">
      <CornerBrackets />
      {/* Below md only BATTLEWORLD shows; the full title stays in textContent and the accessible name. */}
      <h1 className={TITLE_CLASS}>
        <span className="hidden md:inline">INTERACTIVE WORLDS // </span>BATTLEWORLD
      </h1>
      <div data-slot="header-actions" className="flex shrink-0 items-center gap-space-2">
        {actions}
        {data !== null && <SearchBox domains={data.domains} />}
        <ViewToggle />
      </div>
    </header>
  );
}
