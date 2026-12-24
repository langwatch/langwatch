/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-backtest-run.feature
 */
import type { JsonValue, ProcessIntent } from "@langwatch/eventing";
import { intentAccessorOf } from "@langwatch/eventing/testing";
import { describe, expect, it } from "vitest";

import {
  BACKTEST_STALL_MS,
  BACKTEST_STALLED_CODE,
} from "../../rules/evaluation-backtest-run.rules.ts";
import {
  BACKTEST_PROCESS_INITIAL_STATE,
  type BacktestProcessState,
  backtestWake,
  onBacktestStarted,
} from "../evaluation-backtest.process.ts";

const RUN_ID = "backtest-1";
const NOW = Date.UTC(2026, 11, 24, 12);
const running: BacktestProcessState = {
  phase: "running",
  page: 2,
  pages: 30,
  lastActivityAtMs: NOW,
};

function contextAt(now: number, at = now) {
  const intentOf =
    (type: string) =>
    (messageKey: string, payload: JsonValue): ProcessIntent => ({
      messageKey,
      intentType: type,
      payload,
    });
  return {
    at,
    now,
    projectId: "proj-1",
    key: RUN_ID,
    intent: intentAccessorOf({ judgePage: intentOf("judgePage"), finish: intentOf("finish") }),
  };
}

describe("given a background backtest judging a page", () => {
  describe("when the page has not answered for 15 minutes", () => {
    /** @scenario "A run that stops making progress ends as failed" */
    it("ends the run as failed with the stalled code", () => {
      const { state, intents, nextWakeAt } = backtestWake(
        running,
        contextAt(NOW + BACKTEST_STALL_MS),
      );
      expect(state.phase).toBe("terminal");
      expect(nextWakeAt).toBeNull();
      expect(intents).toMatchObject([
        {
          intentType: "finish",
          payload: { backtestId: RUN_ID, outcome: "failed", errorCode: BACKTEST_STALLED_CODE },
        },
      ]);
    });

    /** @scenario "A run that stops making progress ends as failed" */
    it("ends a run the member asked to stop as stopped", () => {
      const { intents } = backtestWake(
        { ...running, phase: "stopping" },
        contextAt(NOW + BACKTEST_STALL_MS),
      );
      expect(intents).toMatchObject([{ payload: { outcome: "stopped", errorCode: null } }]);
    });
  });

  describe("when the wake comes before that", () => {
    it("waits on for the rest of the 15 minutes", () => {
      expect(backtestWake(running, contextAt(NOW + 60_000))).toEqual({
        state: running,
        nextWakeAt: NOW + BACKTEST_STALL_MS,
      });
    });
  });
});

describe("given a start that reached the worker 15 minutes late", () => {
  it("ends the run without judging anything", () => {
    const { intents } = onBacktestStarted(
      BACKTEST_PROCESS_INITIAL_STATE,
      { backtestId: RUN_ID, pages: 3 },
      contextAt(NOW + BACKTEST_STALL_MS, NOW),
    );
    expect(intents).toMatchObject([
      { intentType: "finish", payload: { errorCode: BACKTEST_STALLED_CODE } },
    ]);
  });
});
