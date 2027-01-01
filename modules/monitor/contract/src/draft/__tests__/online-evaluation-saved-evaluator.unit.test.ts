/**
 * What a picked evaluator still misses from the query.
 * @see modules/monitor/specs/online-evaluation-editor-saved-evaluator.feature
 */
import { describe, expect, it } from "vitest";

import { DEFAULT_JUDGE, judgeIssuesOf } from "../online-evaluation-judge.ts";
import type { SavedEvaluator } from "../online-evaluation-saved-evaluator.ts";

const picked: SavedEvaluator = {
  id: "evaluator_1",
  name: "Answer check",
  type: "evaluator",
  config: { evaluatorType: "ragas/faithfulness" },
};

describe("judgeIssuesOf a picked evaluator", () => {
  const issuesOf = (fields: SavedEvaluator["fields"], variables: string[]) =>
    judgeIssuesOf({
      judge: { ...DEFAULT_JUDGE, engine: "specialised", saved: { ...picked, fields } },
      variables,
    }).map((issue) => issue.message);

  /** @scenario "An evaluator that reads a field the query does not select cannot be saved" */
  it("names the missing field and where to add it", () => {
    const fields = [{ identifier: "output" }, { identifier: "contexts" }];
    expect(issuesOf(fields, ["input", "output"])).toEqual([
      "Answer check reads contexts, which the query does not select. Add it in What to evaluate.",
    ]);
  });

  /** @scenario "An evaluator that reads a field the query does not select cannot be saved" */
  it("lets an optional field be missing, but not every field", () => {
    const fields = [
      { identifier: "output", optional: true },
      { identifier: "contexts", optional: true },
    ];
    expect(issuesOf(fields, ["output"])).toEqual([]);
    expect(issuesOf(fields, ["question"])).toEqual([
      "Answer check reads output, contexts, and the query selects none. Add one in What to evaluate.",
    ]);
  });
});
