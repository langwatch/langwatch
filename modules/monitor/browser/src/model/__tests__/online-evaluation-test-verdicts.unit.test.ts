/** @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature */
import { describe, expect, it } from "vitest";

import {
  changedFromWordsOf,
  verdictTallyLineOf,
  versionAgreementLineOf,
} from "../online-evaluation-test-verdicts.ts";

const reading = { failOn: [], isCategory: false };
const verdict = { status: "processed" as const, passed: null, score: null, label: null };

describe("verdictTallyLineOf", () => {
  /** @scenario "A run's verdicts are counted, and its scores read as their spread" */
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
    expect(verdictTallyLineOf({ traces: rows, reading })).toBe(
      "scores 0.2 to 0.9, skipped 4, error 1",
    );
  });

  /** @scenario "A run's verdicts are counted, and its scores read as their spread" */
  it("counts passes and fails, the most frequent first", () => {
    const rows = [false, true, true].map((passed) => ({ ...verdict, passed }));
    expect(verdictTallyLineOf({ traces: rows, reading })).toBe("pass 2, fail 1");
  });
});

describe("versionAgreementLineOf", () => {
  /** @scenario "A test of a saved evaluation counts how many verdicts agree with the current version" */
  it("counts the compared verdicts alone, and says nothing when none was", () => {
    const traces = [true, false, true, null].map((agrees) => ({ ...verdict, agrees }));
    expect(versionAgreementLineOf(traces)).toBe("2 of 3 agree with the current version");
    expect(versionAgreementLineOf([verdict])).toBe("");
  });
});

describe("changedFromWordsOf", () => {
  /** @scenario "A test of a saved evaluation counts how many verdicts agree with the current version" */
  it("names the stored verdict of a trace whose verdict changed", () => {
    const previous = { ...verdict, passed: false };
    const changed = { ...verdict, passed: true, previous, agrees: false };
    expect(changedFromWordsOf({ trace: changed, reading })).toBe("was fail");
    expect(changedFromWordsOf({ trace: { ...changed, agrees: true }, reading })).toBeUndefined();
  });
});
