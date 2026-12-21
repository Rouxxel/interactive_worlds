import type { PlanetLoadErrorKind } from "../data/loadPlanet.ts";

// No world name here: a failed load has no manifest to name the world from (ARCHITECTURE.md §5.4).
const MESSAGES: Record<PlanetLoadErrorKind, { title: string; body: string }> = {
  network: {
    title: "SIGNAL LOST",
    body: "The world data could not be downloaded. Check your connection and try again.",
  },
  parse: {
    title: "CORRUPTED TRANSMISSION",
    body: "The world data arrived but could not be read.",
  },
  schema: {
    title: "DATA CONTRACT VIOLATION",
    body: "The world data does not match the expected format.",
  },
};

export interface ErrorStateProps {
  kind: PlanetLoadErrorKind;
  /** Re-runs the load. */
  onRetry: () => void;
}

/** Inline error panel (AESTHETICS §6): `accent` left bar, a message per failure kind and RETRY. */
export default function ErrorState({ kind, onRetry }: ErrorStateProps) {
  const { title, body } = MESSAGES[kind];
  return (
    <div className="absolute inset-0 flex items-center justify-center bg-bg p-space-4">
      <div
        role="alert"
        data-error-kind={kind}
        className="flex max-w-md flex-col gap-space-3 rounded-panel border border-l-4 border-border border-l-accent bg-surface p-space-5"
      >
        <h2 className="font-display text-display-sm text-text uppercase">{title}</h2>
        <p className="text-body text-text-muted">{body}</p>
        {/* Outlined primary button: 32 px visual height, the ::before extends the hit area to 44 px (§8).
            Label stays `text`, since red text this small fails contrast (§8). */}
        <button
          type="button"
          onClick={onRetry}
          className="relative h-8 self-start rounded-control border border-accent px-space-4 font-display text-display-sm text-text uppercase transition-colors duration-[120ms] ease-out before:absolute before:inset-x-0 before:-inset-y-1.5 before:content-[''] hover:bg-accent hover:text-text-on-accent"
        >
          RETRY
        </button>
      </div>
    </div>
  );
}
