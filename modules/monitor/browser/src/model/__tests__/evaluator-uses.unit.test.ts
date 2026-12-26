/**
 * Where an evaluator runs, as its page reads the project's online evaluations and guardrails.
 * @see modules/monitor/specs/evaluator-editor.feature
 */
import { deriveMonitorMatchPlan } from "@langwatch/monitor-contract";
import { describe, expect, it } from "vitest";

import { sharedQueriesOf } from "../evaluator-uses.ts";
import type { SavedMonitor } from "../online-evaluation-edit.ts";

function planOf(...selections: { text: string; alias: string | null }[]) {
  return deriveMonitorMatchPlan({
    level: "trace",
    conditions: [],
    selections: [{ text: "TraceId", alias: null }, ...selections].map((selection) => ({
      ...selection,
      appFunction: null,
    })),
    endRule: null,
    endConditions: [],
  });
}

function monitorOf(overrides: Partial<SavedMonitor>): SavedMonitor {
  return {
    id: "monitor_1",
    name: "Polite answers",
    checkType: "langevals/llm_boolean",
    query: "SELECT TraceId, CapturedOutput AS output FROM traces",
    level: "trace",
    executionMode: "ON_MESSAGE",
    evaluatorId: "evaluator_1",
    evaluator: {
      id: "evaluator_1",
      type: "evaluator",
      config: {
        evaluatorType: "langevals/llm_boolean",
        settings: { model: "openai/gpt-5", prompt: "Is {{output}} polite?" },
      },
    },
    preconditions: [],
    mappings: null,
    matchPlan: planOf({ text: "CapturedOutput AS output", alias: "output" }),
    sample: 1,
    dailyCapUsd: null,
    evaluatorLabel: null,
    ...overrides,
  } as SavedMonitor;
}

const offered = (...monitors: SavedMonitor[]) =>
  sharedQueriesOf({ monitors, evaluatorId: "evaluator_1" }).map(({ monitor }) => monitor.id);

describe("given online evaluations and guardrails that run the evaluator", () => {
  /** @scenario "Only a query that gives the judge its variables is offered" */
  it("offers the query of an online evaluation that selects variables", () => {
    expect(offered(monitorOf({}))).toEqual(["monitor_1"]);
  });

  /** @scenario "Only a query that gives the judge its variables is offered" */
  it("offers no guardrail, none without a query or a variable, and none of another evaluator", () => {
    expect(
      offered(
        monitorOf({ executionMode: "AS_GUARDRAIL" }),
        monitorOf({ query: null, matchPlan: null }),
        monitorOf({ query: "SELECT TraceId FROM traces", matchPlan: planOf() }),
        monitorOf({ evaluatorId: "evaluator_2" }),
      ),
    ).toEqual([]);
  });
});
