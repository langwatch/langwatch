/**
 * @vitest-environment jsdom
 * @see modules/experiment/specs/experiment-list-page.feature
 */
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { RunStatus } from "../../../model/experiments/experiment-list-run-status.ts";
import { useRefreshWhenStopped } from "../use-refresh-when-stopped.ts";

const render = (status: RunStatus) => {
  const requeue = vi.fn();
  const view = renderHook(({ status }) => useRefreshWhenStopped({ status, requeue }), {
    initialProps: { status },
  });
  return { requeue, ...view };
};

describe("given a row that reads Running", () => {
  /** @scenario A running row asks once when the clock turns it Stopped */
  it("asks nothing while it stays Running", () => {
    const { requeue, rerender } = render("running");
    rerender({ status: "running" });
    expect(requeue).not.toHaveBeenCalled();
  });

  /** @scenario A running row asks once when the clock turns it Stopped */
  it("asks for its runs once when it turns Stopped, and not again", () => {
    const { requeue, rerender } = render("running");
    rerender({ status: "stopped" });
    expect(requeue).toHaveBeenCalledTimes(1);
    rerender({ status: "stopped" });
    expect(requeue).toHaveBeenCalledTimes(1);
  });

  /** @scenario A running row asks once when the clock turns it Stopped */
  it("asks nothing when the run finished instead", () => {
    const { requeue, rerender } = render("running");
    rerender({ status: "completed" });
    expect(requeue).not.toHaveBeenCalled();
  });

  /** @scenario A running row asks once when the clock turns it Stopped */
  it("asks nothing for a row that already read Stopped", () => {
    const { requeue, rerender } = render("stopped");
    rerender({ status: "stopped" });
    expect(requeue).not.toHaveBeenCalled();
  });
});
