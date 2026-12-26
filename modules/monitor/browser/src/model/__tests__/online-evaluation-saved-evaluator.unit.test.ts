/**
 * Which evaluators an online evaluation can run as they are, and what each still misses.
 * @see modules/monitor/specs/online-evaluation-editor-saved-evaluator.feature
 */
import { describe, expect, it } from "vitest";

import { DEFAULT_JUDGE, judgeIssuesOf } from "../online-evaluation-judge.ts";
import {
  offeredEvaluatorsOf,
  savedKindOf,
  type SavedEvaluator,
  type SavedEvaluatorRow,
} from "../online-evaluation-saved-evaluator.ts";

const row = (overrides: Partial<SavedEvaluatorRow>): SavedEvaluatorRow => ({
  id: "evaluator_1",
  name: "Answer check",
  type: "evaluator",
  config: { evaluatorType: "ragas/faithfulness" },
  engine: null,
  workflowId: null,
  version: 1,
  fields: [],
  ...overrides,
});

describe("offeredEvaluatorsOf", () => {
  /** @scenario "The list holds the evaluators that can judge one trace" */
  it("names each kind, leaves out one that compares two outputs, and searches name and kind", () => {
    const code = row({ id: "code", name: "Has a link", type: "code", config: { code: "x" } });
    const workflow = row({ id: "workflow", name: "Refund policy", type: "workflow", config: {} });
    const compares = row({
      id: "compares",
      config: { evaluatorType: "langevals/pairwise_compare" },
    });
    const rows = [row({}), code, workflow, compares];

    const idsFor = (search: string) =>
      offeredEvaluatorsOf({ rows, search }).map((offered) => offered.id);
    expect(idsFor("")).toEqual(["evaluator_1", "code", "workflow"]);
    expect(idsFor("refund")).toEqual(["workflow"]);
    expect(idsFor("code")).toEqual(["code"]);
    expect(savedKindOf(code)).toBe("Code");
    expect(savedKindOf(row({}))).toBe("Ragas Faithfulness");
  });
});

describe("judgeIssuesOf a picked evaluator", () => {
  const issuesOf = (fields: SavedEvaluator["fields"], variables: string[]) =>
    judgeIssuesOf({
      judge: { ...DEFAULT_JUDGE, engine: "specialised", saved: { ...row({}), fields } },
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
