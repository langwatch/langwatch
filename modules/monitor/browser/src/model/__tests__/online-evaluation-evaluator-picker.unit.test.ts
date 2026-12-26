/**
 * Which of the project's evaluators an online evaluation can run as they are.
 * @see modules/monitor/specs/online-evaluation-editor-saved-evaluator.feature
 */
import { describe, expect, it } from "vitest";

import {
  offeredEvaluatorsOf,
  type SavedEvaluatorRow,
} from "../online-evaluation-evaluator-picker.ts";
import { savedKindOf } from "../online-evaluation-saved-evaluator.ts";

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
