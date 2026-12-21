import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runInSlices } from "./timeSlice.ts";

describe("runInSlices", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("runs every step in order across tasks, then calls onDone once", () => {
    const order: number[] = [];
    const onDone = vi.fn();
    // Each step "takes" 5 ms on a manual clock, so a 6 ms slice fits two steps per task.
    let clock = 0;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    const steps = [0, 1, 2, 3, 4].map((n) => () => {
      order.push(n);
      clock += 5;
    });
    runInSlices(steps, onDone, 6);
    expect(order).toEqual([]); // nothing runs synchronously
    vi.advanceTimersToNextTimer();
    expect(order).toEqual([0, 1]);
    vi.runAllTimers();
    expect(order).toEqual([0, 1, 2, 3, 4]);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("runs at least one step per task even with no time budget", () => {
    const order: number[] = [];
    runInSlices([() => order.push(0), () => order.push(1)], () => order.push(-1), 0);
    vi.advanceTimersToNextTimer();
    expect(order).toEqual([0]);
    vi.advanceTimersToNextTimer();
    expect(order).toEqual([0, 1, -1]);
  });

  it("stops when cancelled", () => {
    const step = vi.fn();
    const onDone = vi.fn();
    const cancel = runInSlices([step, step], onDone, 0);
    vi.advanceTimersToNextTimer();
    cancel();
    vi.runAllTimers();
    expect(step).toHaveBeenCalledTimes(1);
    expect(onDone).not.toHaveBeenCalled();
  });
});
