/**
 * Why a judge being edited does not use an example it holds.
 * @see modules/monitor/specs/evaluator-editor.feature
 */
import type { JudgeExample } from "@langwatch/evaluator-contract";
import { DEFAULT_JUDGE, type JudgeDraft } from "@langwatch/monitor-contract/draft";
import { describe, expect, it } from "vitest";

import { draftExampleRowsOf } from "../judge-examples.ts";

const example = (annotationId: string, expected: JudgeExample["expected"]): JudgeExample => ({
  annotationId,
  variables: { output: "Try looking harder." },
  expected,
  note: "",
});

const examples = [
  example("verdict", { passed: false }),
  example("label", { label: "angry" }),
  example("low", { score: 0.5 }),
  example("high", { score: 5 }),
];

const wordsOf = (change: Partial<JudgeDraft>) =>
  Object.fromEntries(
    draftExampleRowsOf({ ...DEFAULT_JUDGE, examples, ...change }).map((row) => [
      row.annotationId,
      row.notUsed,
    ]),
  );

const OTHER_TYPE = "Not used with this result type";

describe("given a judge being edited that holds examples of every result type", () => {
  /** @scenario "An example says why the judge does not use it" */
  it("names the range a score is outside of", () => {
    expect(wordsOf({ resultType: "score", scoreMin: 0, scoreMax: 1 })).toEqual({
      verdict: OTHER_TYPE,
      label: OTHER_TYPE,
      low: "",
      high: "Not used: the judge scores from 0 to 1",
    });
  });

  /** @scenario "An example says why the judge does not use it" */
  it("says a label is not in the list, until it is", () => {
    const withLabels = (...names: string[]) =>
      wordsOf({
        resultType: "category",
        categories: names.map((name) => ({ name, description: "" })),
      });

    expect(withLabels("calm")).toMatchObject({
      verdict: OTHER_TYPE,
      label: "Not used: its answer is not in the list",
    });
    expect(withLabels("calm", "angry")).toMatchObject({ label: "" });
  });
});
