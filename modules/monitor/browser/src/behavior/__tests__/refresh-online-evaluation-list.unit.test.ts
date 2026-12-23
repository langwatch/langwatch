/** @see modules/monitor/specs/online-evaluation-results-screens.feature */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { refreshOnlineEvaluationList } from "../refresh-online-evaluation-list.ts";

describe("refreshOnlineEvaluationList", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  /** @scenario A list read that never answers does not hold a finished save */
  it("stops waiting for a read that never answers", async () => {
    const list = { invalidate: () => new Promise<void>(() => undefined) };
    let finished = false;
    const save = async () => {
      await refreshOnlineEvaluationList({ list, projectId: "proj-1" });
      finished = true;
    };
    const saving = save();

    await vi.advanceTimersByTimeAsync(4_000);
    expect(finished).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(finished).toBe(true);
    await saving;
  });

  /** @scenario "The list opens with the evaluation just saved" */
  it("goes on as soon as the read answers", async () => {
    const list = { invalidate: vi.fn(async () => undefined) };

    await refreshOnlineEvaluationList({ list, projectId: "proj-1" });

    expect(list.invalidate).toHaveBeenCalledWith({ projectId: "proj-1" }, { refetchType: "all" });
    expect(vi.getTimerCount()).toBe(0);
  });
});
