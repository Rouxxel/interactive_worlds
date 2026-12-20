import type { ReactNode } from "react";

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

export interface HeaderProps {
  /** Right-hand slot for the search box and view toggle (filled by later issues). */
  actions?: ReactNode;
}

/** Top bar: 48 px on `surface` with a `border` bottom edge, title left, actions right. */
export default function Header({ actions }: HeaderProps) {
  return (
    <header className="relative flex h-header w-full items-center justify-between gap-space-4 border-b border-border bg-surface px-space-4">
      <CornerBrackets />
      <h1 className="font-display text-display-lg whitespace-nowrap text-text uppercase">
        INTERACTIVE WORLDS // BATTLEWORLD
      </h1>
      <div data-slot="header-actions" className="flex items-center gap-space-2">
        {actions}
      </div>
    </header>
  );
}
