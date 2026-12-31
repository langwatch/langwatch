/**
 * What an agent judge reads while its evaluation's query selects no variable.
 * @see modules/monitor/specs/online-evaluation-editor-moved.feature
 */
import { DEFAULT_JUDGE, type JudgeDraft, judgeWriteOf } from "@langwatch/monitor-contract/draft";
import { describe, expect, it } from "vitest";

import { editReadingOf, type SavedMonitor } from "../online-evaluation-edit.ts";
import { ownInputsOf } from "../online-evaluation-own-inputs.ts";

const AGENT: JudgeDraft = {
  ...DEFAULT_JUDGE,
  engine: "agent",
  llmModel: "openai/gpt-6-luna",
  prompt: "Did the agent tell the truth in {{output}}?",
};

/** A saved agent judge without a query of its own, whose mappings name a field it cannot read. */
function savedAgentOrigin() {
  const { type, config } = judgeWriteOf({ judge: AGENT, variables: [] });
  const fromTrace = (source: string) => ({ source, key: "", subkey: "" });
  const monitor: SavedMonitor = {
    id: "monitor_1",
    name: "Truth",
    checkType: "langwatch/agent_judge",
    query: null,
    matchPlan: null,
    endRule: null,
    level: "trace",
    executionMode: "ON_MESSAGE",
    evaluatorId: "evaluator_1",
    evaluator: { id: "evaluator_1", name: "Truth", type, config },
    preconditions: [],
    preconditionsAfterQuery: false,
    enabled: true,
    sample: 0.02,
    dailyCapUsd: null,
    evaluatorLabel: null,
    schedule: null,
    threadIdleTimeout: null,
    mappings: {
      mapping: { output: fromTrace("output"), weather: fromTrace("input") },
      expansions: [],
    },
    parameters: {},
    updatedAt: "2026-12-18T00:00:00.000Z",
  };
  const reading = editReadingOf(monitor);
  if (reading.kind !== "editable") throw new Error(reading.reason);
  return reading.edit.origin;
}

describe("given a saved agent judge whose query selects no variable", () => {
  it("reads the fields its evaluator takes, and none it does not know", () => {
    const own = ownInputsOf({
      origin: savedAgentOrigin(),
      judge: AGENT,
      hasQueryVariables: false,
      level: "trace",
      isBatch: false,
      codeInputs: [],
    });

    expect(own?.evaluatorType).toBe("langwatch/agent_judge");
    expect(own?.variables).toContain("output");
    expect(own?.variables).not.toContain("weather");
  });
});
