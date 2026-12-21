// Spreads ordered chunks of start-up work over several tasks, so none of them blocks the main
// thread for long (Lighthouse counts every task over 50 ms at a 4× CPU slowdown as blocking).

/**
 * Longest stretch of work per task, in ms. Lighthouse's mobile run slows the CPU 4×, so this
 * stays under its 50 ms long-task line even when one step overruns it a little.
 */
export const SLICE_MS = 6;

/**
 * Runs `steps` in order, as many per task as fit in `sliceMs` (at least one), yielding to the
 * browser between tasks; calls `onDone` in the task of the last step. Returns a function that
 * cancels the remaining steps.
 */
export function runInSlices(steps: readonly (() => void)[], onDone: () => void, sliceMs = SLICE_MS): () => void {
  let index = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const run = () => {
    const deadline = performance.now() + sliceMs;
    do {
      const step = steps[index];
      if (step === undefined) break;
      step();
      index += 1;
    } while (performance.now() < deadline);
    if (index < steps.length) timer = setTimeout(run, 0);
    else onDone();
  };
  timer = setTimeout(run, 0);
  return () => clearTimeout(timer);
}
