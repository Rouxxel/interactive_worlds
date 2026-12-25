import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";

interface RevealDomain {
  id: string;
  center: { lon: number };
}

const MOTION_QUERY = "(prefers-reduced-motion: reduce)";

function subscribeMotion(notify: () => void) {
  const media = window.matchMedia?.(MOTION_QUERY);
  media?.addEventListener("change", notify);
  return () => media?.removeEventListener("change", notify);
}

function prefersReducedMotion() {
  return window.matchMedia?.(MOTION_QUERY).matches ?? false;
}

/** A sequence belongs to one mounted view and one data pack. Only published IDs are pickable. */
class RegionSequence {
  readonly order: readonly string[];
  private readonly all: ReadonlySet<string>;
  private current: ReadonlySet<string> = new Set();
  private readonly listeners = new Set<() => void>();

  constructor(domains: readonly RevealDomain[]) {
    this.order = [...domains].sort((a, b) => a.center.lon - b.center.lon || a.id.localeCompare(b.id)).map(d => d.id);
    this.all = new Set(this.order);
  }

  snapshot = () => this.current;
  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => { this.listeners.delete(notify); };
  };

  run(selected: string | null, reduced: boolean, selectionChanged: boolean) {
    if (this.current.size === this.all.size) return;
    const publish = (ids: ReadonlySet<string>) => {
      this.current = ids;
      this.listeners.forEach(notify => notify());
    };
    if (reduced) {
      publish(this.all);
      return;
    }
    // A deliberate selection must draw its shape and pulse together on the next
    // paint. An initial deep link still follows the empty destination frame.
    if (selectionChanged && selected !== null && this.all.has(selected) && !this.current.has(selected)) {
      publish(new Set(this.current).add(selected));
    }
    // Resuming or selecting a new domain reorders only the remaining work.
    const pending = this.order.filter(id => !this.current.has(id) && id !== selected);
    if (selected !== null && this.all.has(selected) && !this.current.has(selected)) pending.unshift(selected);
    if (pending.length === 0) return;
    let next = 0;
    let frame = 0;
    const tick = () => {
      // Bound the sweep to roughly 41 frames for large packs. Slow renderers still
      // yield between groups rather than catching up in one expensive frame.
      const count = Math.max(1, Math.ceil(this.order.length / 45));
      const ids = new Set(this.current);
      const stop = Math.min(pending.length, next + count);
      while (next < stop) ids.add(pending[next++]);
      publish(ids);
      if (next < pending.length) frame = requestAnimationFrame(tick);
    };
    // An animation-frame callback runs before paint. Yield the first frame so the
    // empty surface is actually shown before starting projection and fills.
    frame = requestAnimationFrame(() => { frame = requestAnimationFrame(tick); });
    return () => cancelAnimationFrame(frame);
  }
}

/** Pass ready=false until a renderer can draw. Hidden views pause and keep their published IDs. */
export function useRegionReveal(domains: readonly RevealDomain[], active: boolean, selectedId: string | null, ready = true) {
  const sequence = useMemo(() => new RegionSequence(domains), [domains]);
  const reducedMotion = useSyncExternalStore(subscribeMotion, prefersReducedMotion, () => true);
  const visibleIds = useSyncExternalStore(sequence.subscribe, sequence.snapshot, sequence.snapshot);
  const priorSelection = useRef(selectedId);
  useEffect(() => {
    if (!active || !ready) return;
    const selectionChanged = priorSelection.current !== selectedId;
    priorSelection.current = selectedId;
    return sequence.run(selectedId, reducedMotion, selectionChanged);
  }, [sequence, active, ready, selectedId, reducedMotion]);
  return { visibleIds, complete: visibleIds.size === sequence.order.length, reducedMotion };
}
