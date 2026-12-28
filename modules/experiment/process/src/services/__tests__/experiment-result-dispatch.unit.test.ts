import type { TypedAgent } from "@langwatch/agent-contract";
import { evaluatorFailureHintOf } from "@langwatch/evaluation-contract";
import {
  recordEvaluatorResultCommandDataSchema,
  type EvaluationsV3State,
} from "@langwatch/experiment-contract";
import type { VersionedPrompt } from "@langwatch/prompt-contract";
/**
 * Unit tests for the result-dispatch helpers: the judge model recorded for an evaluator target
 * (pinned from run, not read live), and what non-processed evaluations carry into storage.
 * @see specs/experiments/comparison.feature
 */
import { describe, expect, it } from "vitest";

import { mapEvaluatorResult } from "../../eventing/experiment-result-mapping.process.ts";
import { ExperimentResultDispatchService } from "../experiment-result-dispatch.service.ts";

const dispatches = ExperimentResultDispatchService.create();
const buildTargetMetadata = dispatches.buildTargetMetadata.bind(dispatches);
const buildEvaluatorResultDispatch = dispatches.buildEvaluatorResultDispatch.bind(dispatches);

const emptyAgents = new Map<string, TypedAgent>();

describe("buildTargetMetadata given an evaluator target", () => {
  const evaluatorTarget = (): EvaluationsV3State["targets"] => [
    {
      id: "target-judge",
      type: "evaluator",
      targetEvaluatorId: "evaluator-1",
      inputs: [],
      outputs: [],
      mappings: {},
    },
  ];

  // The leaderboard's self-preference check asks whether the judge shares
  // a model family with a candidate. Reading the evaluator's live config
  // at render time would answer that question about today's config rather
  // than the run's, so the judge model is pinned onto the run here.
  /** @scenario "The judge model is the one that actually ran" */
  it("records the judging model from the evaluator's settings", () => {
    const [target] = buildTargetMetadata({
      targets: evaluatorTarget(),
      loadedPrompts: new Map<string, VersionedPrompt>(),
      loadedAgents: emptyAgents,
      loadedEvaluators: new Map([
        [
          "evaluator-1",
          {
            id: "evaluator-1",
            name: "Comparison",
            config: { settings: { model: "anthropic/claude-sonnet-5" } },
          },
        ],
      ]),
    });

    expect(target?.model).toBe("anthropic/claude-sonnet-5");
    expect(target?.name).toBe("Comparison");
    expect(target?.evaluatorId).toBe("evaluator-1");
  });
});

describe("buildEvaluatorResultDispatch", () => {
  const base = {
    tenantId: "project-1",
    runId: "run-1",
    experimentId: "experiment-1",
    evaluatorName: "Comparison",
    occurredAt: 1234,
    event: {
      rowIndex: 4,
      targetId: "",
      evaluatorId: "langevals/select_best_compare",
      duration: 8200,
    },
  };

  describe("given a judge that spent money and then declined to score", () => {
    /** @scenario "An inconclusive row still reports what it cost" */
    it("records what the row cost, with no score to go with it", () => {
      const dispatch = buildEvaluatorResultDispatch({
        ...base,
        result: {
          status: "skipped",
          details: "Order-sensitive verdict: the two passes disagreed.",
          cost: { currency: "USD", amount: 0.0021 },
        },
      } as never);

      expect(dispatch.cost).toBe(0.0021);
      expect(dispatch.status).toBe("skipped");
      expect(dispatch.score).toBeNull();
      expect(dispatch.label).toBeNull();
      expect(dispatch.passed).toBeNull();
    });
  });

  describe("given a judge that declined without spending anything", () => {
    it("records no cost rather than a zero", () => {
      const dispatch = buildEvaluatorResultDispatch({
        ...base,
        result: {
          status: "skipped",
          details: "N-way compare needs at least 2 candidates with output",
        },
      } as never);

      expect(dispatch.cost).toBeNull();
    });
  });

  /** @scenario "The stored row keeps the reason a row was skipped" */
  it("records why the row was skipped", () => {
    const dispatch = buildEvaluatorResultDispatch({
      ...base,
      result: {
        status: "skipped",
        details: "Total tokens exceed the maximum of 64000: 70000",
      },
    } as never);

    expect(dispatch.status).toBe("skipped");
    expect(dispatch.details).toBe("Total tokens exceed the maximum of 64000: 70000");
  });
});

const LEAKED_KEY_TEXT = `Incorrect API key provided: sk-proj-${"abcd1234wxyz"}`;

describe("given a code evaluator that raises an error naming order 401", () => {
  const ORDER_ERROR = "ValueError: order 401 has no items";
  const mapped = mapEvaluatorResult({
    nodeId: "target-1.code",
    rowIndex: 0,
    executionState: {
      status: "success",
      outputs: {
        status: "error",
        details: ORDER_ERROR,
        hint: evaluatorFailureHintOf("evaluator_error"),
      },
    },
  });

  /** @scenario "A customer's own error message never decides its cause" */
  /** @scenario "An experiment files an evaluator's failure under the cause its answer names" */
  it("records and stores the code's own message, as the experiment mapper reads its answer", () => {
    if (mapped.type !== "evaluator_result") throw new Error("expected an evaluator result");
    const dispatch = buildEvaluatorResultDispatch({
      tenantId: "project-1",
      runId: "run-1",
      experimentId: "experiment-1",
      evaluatorName: "Order check",
      occurredAt: 1234,
      event: mapped,
      result: mapped.result,
    });

    expect(dispatch).toMatchObject({ details: ORDER_ERROR, reason: "evaluator_error" });
    expect(recordEvaluatorResultCommandDataSchema.parse(dispatch).reason).toBe("evaluator_error");
  });
});

describe("given a judge or target whose provider rejected its key", () => {
  /** @scenario "A batch evaluation error is stored with its hint and no key text" */
  it("records the judge's traceback with no key text", () => {
    const dispatch = buildEvaluatorResultDispatch({
      tenantId: "project-1",
      runId: "run-1",
      experimentId: "experiment-1",
      evaluatorName: "Judge",
      occurredAt: 1234,
      event: { rowIndex: 0, targetId: "target-1", evaluatorId: "judge" },
      result: {
        status: "error",
        error_type: "AuthenticationError",
        details: LEAKED_KEY_TEXT,
        traceback: [`openai.AuthenticationError: ${LEAKED_KEY_TEXT}`],
      },
    } as never);

    expect(JSON.stringify(dispatch)).not.toMatch(/sk-proj|abcd1234/);
  });

  /** @scenario "A batch evaluation error is stored with its hint and no key text" */
  it("records the target's error with no key text", () => {
    const dispatch = dispatches.findTargetResultDispatch({
      tenantId: "project-1",
      runId: "run-1",
      experimentId: "experiment-1",
      datasetEntry: {},
      occurredAt: 1234,
      event: { type: "target_result", rowIndex: 0, targetId: "target-1", error: LEAKED_KEY_TEXT },
    } as never);

    expect(JSON.stringify(dispatch)).not.toMatch(/sk-proj|abcd1234/);
  });
});
