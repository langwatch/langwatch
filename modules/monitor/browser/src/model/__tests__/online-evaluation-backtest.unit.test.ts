/** @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature */
import { describe, expect, it } from "vitest";

import {
  backtestVerdictToneOf,
  backtestVerdictWordsOf,
  backtestWaitingWordsOf,
  columnsForDataset,
  verdictTallyLineOf,
} from "../online-evaluation-backtest.ts";

describe("columnsForDataset", () => {
  it("reads only the variable's own pick, for a name every object already has", () => {
    const variables = ["constructor"];
    const columns = columnsForDataset({ variables, columns: ["question"], picked: {} });
    expect(columns).toEqual({});
    expect(backtestWaitingWordsOf({ datasetId: "dataset_1", variables, columns })).toBe(
      "Point {{constructor}} at a column.",
    );
  });
});

describe("backtestVerdictWordsOf", () => {
  /** @scenario "A backtest's verdict named true or false reads as its answer" */
  it("reads a category named true as true, and a pass or fail verdict as pass or fail", () => {
    const verdict = { status: "processed" as const, passed: null, score: null, label: null };
    expect(backtestVerdictWordsOf({ ...verdict, label: "true" })).toBe("true");
    expect(backtestVerdictWordsOf({ ...verdict, label: "true", passed: false, score: 0 })).toBe(
      "fail",
    );
    expect(backtestVerdictWordsOf(verdict)).toBe("no result");
  });
});

describe("backtestVerdictToneOf", () => {
  /** @scenario "A backtest's fail is red and its pass green, whether or not it agrees" */
  it("colours a pass or fail by the verdict, and another answer by its agreement", () => {
    const verdict = { status: "processed" as const, passed: null, agrees: null };
    expect(backtestVerdictToneOf({ ...verdict, passed: false, agrees: true })).toBe("red");
    expect(backtestVerdictToneOf({ ...verdict, passed: true, agrees: false })).toBe("green");
    expect(backtestVerdictToneOf({ ...verdict, agrees: true })).toBe("green");
    expect(backtestVerdictToneOf({ ...verdict, agrees: false })).toBe("red");
    expect(backtestVerdictToneOf(verdict)).toBe("gray");
    expect(backtestVerdictToneOf({ ...verdict, status: "skipped", agrees: true })).toBe("gray");
    expect(backtestVerdictToneOf({ ...verdict, status: "error" })).toBe("red");
  });
});

describe("verdictTallyLineOf", () => {
  const verdict = { status: "processed" as const, passed: null, score: null, label: null };

  /** @scenario "A backtest's verdicts are counted, and its scores read as their spread" */
  it("reads scores as their spread and counts the rows without one", () => {
    const skipped = { ...verdict, status: "skipped" as const };
    const failed = { ...verdict, status: "error" as const };
    const rows = [
      { ...verdict, score: 0.9 },
      { ...verdict, score: 0.2 },
      { ...verdict, score: 0.5 },
      failed,
      ...Array.from({ length: 4 }, () => skipped),
    ];
    expect(verdictTallyLineOf(rows)).toBe("scores 0.2 to 0.9, skipped 4, error 1");
  });

  /** @scenario "A backtest's verdicts are counted, and its scores read as their spread" */
  it("counts passes and fails, the most frequent first", () => {
    const rows = [false, true, true].map((passed) => ({ ...verdict, passed }));
    expect(verdictTallyLineOf(rows)).toBe("pass 2, fail 1");
  });
});
