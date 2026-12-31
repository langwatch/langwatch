/** @vitest-environment jsdom */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { framesNow } from "../fast-forward-clock.ts";

const WAIT_MS = 9_000;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("a suite whose clock is fast-forward", () => {
  /** @scenario "A wait on a timer is skipped" */
  it("passes nine seconds without waiting for them", async () => {
    const [clock, real] = [Date.now(), performance.now()];
    await wait(WAIT_MS);

    expect(Date.now() - clock).toBeGreaterThanOrEqual(WAIT_MS);
    expect(performance.now() - real).toBeLessThan(3_000);
  });

  /** @scenario "Timers keep their order and their gaps" */
  it("runs a debounce only once its time has passed", async () => {
    const save = vi.fn();
    let pending = setTimeout(save, 400);
    await wait(399);
    expect(save).not.toHaveBeenCalled();

    clearTimeout(pending);
    pending = setTimeout(save, 400);
    await wait(399);
    expect(save).not.toHaveBeenCalled();
    await wait(1);
    expect(save).toHaveBeenCalledOnce();
  });

  /** @scenario "Timers keep their order and their gaps" */
  it("counts an interval from the present, as a timeout, after work that took a while", async () => {
    const order: string[] = [];
    const began = performance.now();
    while (performance.now() - began < 40);

    const every = setInterval(() => order.push("interval"), 20);
    setTimeout(() => order.push("timeout"), 10);
    await wait(45);
    clearInterval(every);

    expect(order).toEqual(["timeout", "interval", "interval"]);
  });

  /** @scenario "What a timer resolved goes on before the next timer" */
  it.each([
    { clock: "only waits", workMs: 0 },
    { clock: "catches up with work that took a while", workMs: 40 },
  ])("lets a timer cancel the next one after a promise when it $clock", async ({ workMs }) => {
    const second = vi.fn();
    let pending: ReturnType<typeof setTimeout> | undefined;
    setTimeout(() => void Promise.resolve().then(() => clearTimeout(pending)), 1);
    pending = setTimeout(second, 1);
    const began = performance.now();
    while (performance.now() - began < workMs);

    await wait(20);
    expect(second).not.toHaveBeenCalled();
  });

  /** @scenario "The callbacks of a frame run in a row" */
  it("lets only promises run between two callbacks of a frame, and keeps a cancelled one out", async () => {
    const { requestAnimationFrame, cancelAnimationFrame } = framesNow();
    const order: string[] = [];
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => order.push("message");
    let cancelled = 0;
    requestAnimationFrame(() => {
      order.push("first");
      cancelAnimationFrame(cancelled);
      port2.postMessage(undefined);
      setTimeout(() => order.push("timer"), 0);
      requestAnimationFrame(() => order.push("next frame"));
      void Promise.resolve()
        .then(() => undefined)
        .then(() => order.push("promise"));
    });
    cancelled = requestAnimationFrame(() => order.push("cancelled"));
    requestAnimationFrame(() => order.push("second"));
    await wait(60);
    port1.close();

    expect(order.slice(0, 3)).toEqual(["first", "promise", "second"]);
    expect(order.slice(3).toSorted()).toEqual(["message", "next frame", "timer"]);
  });

  /** @scenario "A wait for something on the screen gives up in real time" */
  it("times Testing Library's limit in real time, and lets it be cleared", async () => {
    const real = performance.now();
    let cleared = false;
    clearTimeout(
      setTimeout(function handleTimeout() {
        cleared = true;
      }, 10),
    );
    await new Promise<void>((resolve) => {
      setTimeout(function handleTimeout() {
        resolve();
      }, 60);
    });

    expect(performance.now() - real).toBeGreaterThanOrEqual(55);
    expect(cleared).toBe(false);
  });

  describe("given a test with fake timers of its own", () => {
    beforeAll(() => void vi.useFakeTimers());
    afterAll(() => void vi.useRealTimers());

    /** @scenario "A test that sets its own timers keeps them" */
    it("leaves the clock where the test puts it", () => {
      const save = vi.fn();
      setTimeout(save, 10);
      vi.advanceTimersByTime(9);
      expect(save).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(save).toHaveBeenCalledOnce();
    });
  });
});
