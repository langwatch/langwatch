/** @see modules/monitor/specs/online-evaluation-templates.feature */
import { describe, expect, it } from "vitest";

import type { SavedEvaluatorRow } from "../online-evaluation-evaluator-picker.ts";
import { savedEvaluatorEntriesOf } from "../online-evaluation-templates.ts";

function row({
  name,
  evaluatorType = "",
  type = "evaluator",
  config = { evaluatorType, settings: {} },
}: {
  name: string;
  evaluatorType?: string;
  type?: SavedEvaluatorRow["type"];
  config?: SavedEvaluatorRow["config"];
}): SavedEvaluatorRow {
  return { id: name, name, type, config, workflowId: null, fields: [] };
}

describe("savedEvaluatorEntriesOf", () => {
  /** @scenario "Every evaluator an online evaluation can run starts a new evaluation" */
  it("lists judges, code, exact checks, personal data and ready-made checks, and no workflow", () => {
    const evaluators = [
      row({ name: "Polite", evaluatorType: "langevals/llm_boolean" }),
      row({ name: "Length", type: "code", config: { code: "result = True" } }),
      row({ name: "Exact", evaluatorType: "langevals/exact_match" }),
      row({ name: "Matched", evaluatorType: "langwatch/query" }),
      row({ name: "Names", evaluatorType: "presidio/pii_detection" }),
      row({ name: "Refund flow", type: "workflow", config: {} }),
      row({ name: "Unsafe", evaluatorType: "azure/content_safety" }),
      row({ name: "Valid", evaluatorType: "langevals/valid_format" }),
      row({ name: "Better", evaluatorType: "langevals/select_best_compare" }),
      row({ name: "Moderated", evaluatorType: "openai/moderation" }),
    ];
    const notSetUp = ["openai/moderation"];
    const entries = savedEvaluatorEntriesOf({ evaluators, monitors: [], notSetUp });
    expect(entries.map(({ name, judge }) => [name, judge.engine])).toEqual([
      ["Exact", "exact_match"],
      ["Length", "code"],
      ["Matched", "query"],
      ["Names", "pii"],
      ["Polite", "llm_judge"],
      ["Unsafe", "specialised"],
      ["Valid", "specialised"],
    ]);
  });
});
