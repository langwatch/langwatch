/**
 * @vitest-environment jsdom
 * @see modules/experiment/specs/experiment-list-page.feature
 */
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { useRefreshWhileRunning } from "../use-experiment-list-runs.ts";

const MINUTE = 60_000;

describe("given a row that is running", () => {
  /** @scenario A running row asks for its runs again each minute */
  it("asks for its runs again when the minute changes", () => {
    const requeue = vi.fn();
    const { rerender } = renderHook(
      ({ minute }) => useRefreshWhileRunning({ running: true, minute, requeue }),
      { initialProps: { minute: MINUTE } },
    );
    expect(requeue).not.toHaveBeenCalled();
    rerender({ minute: 2 * MINUTE });
    expect(requeue).toHaveBeenCalledTimes(1);
    rerender({ minute: 2 * MINUTE });
    expect(requeue).toHaveBeenCalledTimes(1);
  });

  it("stays quiet once the row is not running", () => {
    const requeue = vi.fn();
    const { rerender } = renderHook(
      ({ minute, running }) => useRefreshWhileRunning({ running, minute, requeue }),
      { initialProps: { minute: MINUTE, running: false } },
    );
    rerender({ minute: 2 * MINUTE, running: false });
    expect(requeue).not.toHaveBeenCalled();
  });
});

describe("given a row that stops reading Running", () => {
  /** @scenario A running row asks once more as it turns Stopped */
  it("asks once more on the tick that turns it Stopped, then goes quiet", () => {
    const requeue = vi.fn();
    const { rerender } = renderHook(
      ({ minute, running }) => useRefreshWhileRunning({ running, minute, requeue }),
      { initialProps: { minute: MINUTE, running: true } },
    );
    rerender({ minute: 2 * MINUTE, running: false });
    expect(requeue).toHaveBeenCalledTimes(1);
    rerender({ minute: 3 * MINUTE, running: false });
    expect(requeue).toHaveBeenCalledTimes(1);
  });
});
