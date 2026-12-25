/**
 * @vitest-environment node
 * @see modules/monitor/specs/online-evaluation-editor-background-backtest.feature
 */
import { describe, expect, it } from "vitest";

import {
  backgroundConfirmWordsOf,
  backgroundProgressLineOf,
  backtestSizeOf,
  isBackgroundSize,
  paneLimitOf,
} from "../online-evaluation-background-backtest.ts";

const isBackground = (run: { limit: number; rowCount?: number }) =>
  isBackgroundSize(backtestSizeOf(run));

describe("given a backtest's size", () => {
  /** @scenario "Only a backtest above 100 rows runs in the background" */
  it("runs above 100 rows in the background, counting the rows there are", () => {
    expect(isBackground({ limit: 100 })).toBe(false);
    expect(isBackground({ limit: 500, rowCount: 60 })).toBe(false);
    expect(isBackground({ limit: 200, rowCount: 101 })).toBe(true);
    expect(isBackground({ limit: 200 })).toBe(true);
  });

  /** @scenario "Only a backtest above 100 rows runs in the background" */
  it("asks for 100 rows at most from the pane, should the dataset have grown meanwhile", () => {
    expect(paneLimitOf({ limit: 500, size: 60 })).toBe(100);
    expect(paneLimitOf({ limit: 20, size: 20 })).toBe(20);
    expect(paneLimitOf({ limit: 500, size: 500 })).toBe(500);
  });

  /** @scenario "A long backtest of a judge without a price says its cost is not known" */
  it("says the cost is not known where a call has no price", () => {
    const words = backgroundConfirmWordsOf({
      source: "traces",
      size: 200,
      noun: "traces",
      cost: "",
    });
    expect(words.title).toBe("Run the judge on up to 200 traces?");
    expect(words.description).toContain("The cost of this judge is not known.");
  });
});

describe("given a background backtest's progress", () => {
  const run = { judged: 1000, total: 1000, errors: 3, spentBudget: null } as const;

  /** @scenario "A background backtest shows its progress while it runs" */
  it("counts the rows judged and the ones that failed", () => {
    expect(backgroundProgressLineOf({ run: { ...run, status: "finished" }, noun: "rows" })).toBe(
      "1,000 of 1,000 rows judged. 3 failed.",
    );
  });

  /** @scenario "A member stops a background backtest" */
  it("says a run is stopping, then that it stopped", () => {
    const line = (status: "stopping" | "stopped") =>
      backgroundProgressLineOf({
        run: { ...run, judged: 30, errors: 0, status },
        noun: "rows",
      });
    expect(line("stopping")).toBe("30 of 1,000 rows judged. Stopping after the ones under way.");
    expect(line("stopped")).toBe("Stopped. 30 of 1,000 rows judged.");
  });
});
