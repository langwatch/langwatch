/**
 * @vitest-environment node
 * @see modules/monitor/specs/online-evaluation-editor-background-backtest.feature
 */
import { describe, expect, it } from "vitest";

import {
  backgroundConfirmWordsOf,
  backgroundHeadingOf,
  backgroundProgressLineOf,
  backgroundTallyLineOf,
  backgroundUncomparedLineOf,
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
  it("asks for the rows it was sized for and never above 100, should the dataset have grown", () => {
    expect(paneLimitOf(backtestSizeOf({ limit: 500, rowCount: 60 }))).toBe(60);
    expect(paneLimitOf(500)).toBe(100);
  });

  /** @scenario "A long backtest of a judge without a price says its cost is not known" */
  it("says the cost is not known where a call has no price", () => {
    const words = backgroundConfirmWordsOf({
      size: 200,
      isAtMost: true,
      noun: "traces",
      estimate: {},
    });
    expect(words.title).toBe("Run the judge on up to 200 traces?");
    expect(words.description).toContain("The cost of this judge is not known.");
  });

  /** @scenario "A long backtest of a judge without a price says its cost is not known" */
  it("says a free judge costs nothing, and that a price still being read is counted", () => {
    const costOf = (estimate: { costPerCallUsd?: number; isCounting?: boolean }) =>
      backgroundConfirmWordsOf({ size: 500, isAtMost: false, noun: "rows", estimate }).description;
    expect(costOf({ costPerCallUsd: 0 })).toContain("This judge costs nothing.");
    expect(costOf({ isCounting: true })).toContain("Counting the cost.");
    expect(costOf({ costPerCallUsd: 0.002 })).toContain("Costs about $1.00.");
  });
});

describe("given the draft a background backtest judged with", () => {
  const draft = {
    level: "trace" as const,
    query: "SELECT TraceId FROM traces",
    evaluatorType: "langevals/llm_boolean",
    settings: { model: "openai/gpt-5-mini", prompt: "Was a refund given?" },
    engine: { kind: "llm_judge" as const, resultType: "pass_fail" as const, failOn: ["false"] },
  };
  const run = { startedAt: "2026-12-24T14:02:00Z", draft };
  const settings = { prompt: "Was a refund given?", model: "openai/gpt-5-mini" };

  /** @scenario "A background backtest of another draft says so" */
  it("knows the same draft whatever order its settings come back in", () => {
    expect(backgroundHeadingOf({ run, draft: { ...draft, settings } })).toMatch(
      /^Backtest started/,
    );
  });

  /** @scenario "A background backtest of another draft says so" */
  it("names a draft with another query, prompt or failing answer as another one", () => {
    const others = [
      { query: "SELECT TraceId FROM spans" },
      { settings: { ...settings, prompt: "Was the answer polite?" } },
      { engine: { ...draft.engine, failOn: ["true"] } },
    ];
    for (const other of others) {
      expect(backgroundHeadingOf({ run, draft: { ...draft, ...other } })).toMatch(
        /^Backtest of another draft, started/,
      );
    }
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

  /** @scenario "A background backtest counts how its verdicts fell" */
  it("words the tally as a short run's, and says when nothing could be compared", () => {
    const verdict = { status: "processed", passed: null, label: null } as const;
    const answers = [
      { ...verdict, passed: true, count: 1200 },
      { ...verdict, status: "error" as const, count: 3 },
    ];
    expect(backgroundTallyLineOf({ tally: { answers, scores: null } })).toBe("pass 1,200, error 3");
    expect(backgroundTallyLineOf({ tally: { answers: [], scores: { min: 0.2, max: 0.9 } } })).toBe(
      "scores 0.2 to 0.9",
    );

    const over = { ...run, status: "finished", expectedColumn: "label" } as const;
    const uncompared = { ...over, agreement: { matched: 0, compared: 0 } };
    expect(backgroundUncomparedLineOf(uncompared)).toBe("No verdict could be compared with label.");
    expect(backgroundUncomparedLineOf({ ...uncompared, status: "running" })).toBe("");
    expect(backgroundUncomparedLineOf({ ...uncompared, expectedColumn: null })).toBe("");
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
