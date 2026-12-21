import { useEffect, useState } from "react";
import { useWorldManifest } from "../worlds/WorldContext.ts";

/** Per-character typing delay: both lines (≈ 33 chars) finish in about 1 s, under the 1.2 s cap. */
export const BOOT_CHAR_MS = 30;

/** The first boot line while the world's manifest (and its `bootLine`) is still unknown. */
export const BOOT_LINE_ACQUIRING = "ACQUIRING WORLD…";

export function bootLineDomains(count: number): string {
  return `DOMAINS: ${count}`;
}

/** True when the user asked for reduced motion. jsdom and old browsers lack `matchMedia`. */
function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export interface LoadingStateProps {
  /** Number of domains once the data pack is in; `null` while it is still loading. */
  domainCount: number | null;
}

/**
 * The boot sequence (AESTHETICS §6): mono status lines typed in, the world's `manifest.bootLine`
 * (the generic `ACQUIRING WORLD…` until the manifest is in) then `DOMAINS: <n>` once the count
 * is known. The manifest and the count arrive together, so the first line swaps while typing. The parent unmounts it as soon as the view
 * is ready, so it never holds the user back. Under reduced motion the lines appear instantly.
 */
export default function LoadingState({ domainCount }: LoadingStateProps) {
  const [reducedMotion] = useState(prefersReducedMotion);
  const [typed, setTyped] = useState(0);
  const acquiring = useWorldManifest()?.bootLine ?? BOOT_LINE_ACQUIRING;

  const lines = domainCount === null ? [acquiring] : [acquiring, bootLineDomains(domainCount)];
  const total = lines.reduce((sum, line) => sum + line.length, 0);
  const shown = reducedMotion ? total : Math.min(typed, total);

  // One interval per target length (it grows when the domain count arrives); it stops itself when done.
  useEffect(() => {
    if (reducedMotion) return;
    const id = window.setInterval(() => {
      setTyped((count) => {
        if (count >= total) {
          window.clearInterval(id);
          return count;
        }
        return count + 1;
      });
    }, BOOT_CHAR_MS);
    return () => window.clearInterval(id);
  }, [reducedMotion, total]);

  // Split the shown character budget across the lines, in order.
  let budget = shown;
  const visible = lines.map((line) => {
    const part = line.slice(0, Math.max(0, budget));
    budget -= line.length;
    return part;
  });

  return (
    <div
      role="status"
      data-typing={reducedMotion ? "false" : "true"}
      className="absolute inset-0 flex items-center justify-center bg-bg"
    >
      {/* Screen readers get the whole status at once, not one announcement per typed character. */}
      <span className="sr-only">{lines.join(". ")}</span>
      <div aria-hidden="true" className="min-w-64 font-mono text-mono text-text-muted">
        {visible.map((text, index) => (
          <p key={index} data-boot-line={index} className="min-h-[1.4em] whitespace-pre">
            {text}
          </p>
        ))}
      </div>
    </div>
  );
}
