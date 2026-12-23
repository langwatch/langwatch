/** @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature */
import { describe, expect, it } from "vitest";

import {
  backtestVerdictWordsOf,
  backtestWaitingWordsOf,
  columnsForDataset,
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
