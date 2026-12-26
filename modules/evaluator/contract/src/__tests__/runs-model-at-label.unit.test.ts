import { describe, expect, it } from "vitest";

import { runsModelAtLabel } from "../index.ts";

const saved = { isLatest: true, labels: ["production"], otherLabels: ["staging"] };

describe("which version of an evaluator runs a model", () => {
  it.each([
    { label: null, isLatest: true, runs: true },
    { label: null, isLatest: false, runs: false },
    { label: "production", isLatest: false, runs: true },
    { label: "staging", isLatest: true, runs: false },
    { label: "unknown", isLatest: true, runs: true },
    { label: "unknown", isLatest: false, runs: false },
  ])("answers $runs at $label when latest is $isLatest", ({ label, isLatest, runs }) => {
    expect(runsModelAtLabel({ use: { ...saved, isLatest }, label })).toBe(runs);
  });
});
