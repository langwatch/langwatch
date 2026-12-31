/**
 * Which of the project's evaluators the editor lists, and the tile a picked one shows as.
 * @see modules/monitor/specs/online-evaluation-editor-saved-evaluator.feature
 */
import { DEFAULT_JUDGE, type SavedEvaluator } from "@langwatch/monitor-contract/draft";
import { describe, expect, it } from "vitest";

import {
  savedTileShownOf,
  shownTileOf,
  workflowEvaluatorsOf,
} from "../online-evaluation-evaluator-picker.ts";

const evaluator = (overrides: Partial<SavedEvaluator>): SavedEvaluator => ({
  id: "evaluator_1",
  name: "Answer check",
  type: "evaluator",
  config: { evaluatorType: "ragas/faithfulness" },
  ...overrides,
});
const judgeOn = (model: string) =>
  evaluator({ config: { evaluatorType: "langevals/llm_boolean", settings: { model } } });

const READY_MADE = evaluator({});
const WORKFLOW = evaluator({ type: "workflow", config: {}, workflowId: "workflow_7" });
const CODE = evaluator({ type: "code", config: { code: "x" } });
const PII = evaluator({ config: { evaluatorType: "presidio/pii_detection" } });

const running = (saved: SavedEvaluator) => ({
  ...DEFAULT_JUDGE,
  engine: "specialised" as const,
  saved,
});

describe("an evaluator an evaluation runs as it is", () => {
  /** @scenario "An evaluator shows as the engine it runs" */
  it.each([
    { name: "an LLM judge", saved: judgeOn("openai/gpt-5"), tile: "llm_judge" },
    { name: "LangWatch Evals", saved: judgeOn("langwatch/evals-preview"), tile: "llm_judge" },
    { name: "a decision model", saved: judgeOn("langwatch/instant-preview"), tile: "decision" },
    { name: "code", saved: CODE, tile: "code" },
    { name: "PII detection", saved: PII, tile: "pii" },
    { name: "a workflow", saved: WORKFLOW, tile: "specialised", label: "Workflow" },
    { name: "another", saved: READY_MADE, tile: "specialised", label: "Ready-made check" },
  ])("shows $name on its own tile", ({ saved, tile, label }) => {
    const judge = running(saved);
    expect(shownTileOf(judge)).toBe(tile);
    expect(savedTileShownOf({ judge, hasWorkflows: false })?.label).toBe(label);
  });
});

describe("the last tile", () => {
  /** @scenario "Workflow is offered only where the project has a workflow evaluator" */
  it("shows only where the project has a workflow evaluator", () => {
    expect(workflowEvaluatorsOf([READY_MADE, CODE, WORKFLOW])).toEqual([WORKFLOW]);
    expect(savedTileShownOf({ judge: DEFAULT_JUDGE, hasWorkflows: false })).toBeUndefined();
    expect(savedTileShownOf({ judge: DEFAULT_JUDGE, hasWorkflows: true })?.label).toBe("Workflow");
  });
});
