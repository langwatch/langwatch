/**
 * A scenario run's error and its judges' errors stored with no key-shaped text.
 *
 * @see modules/scenario/specs/scenario-error-redaction.feature
 */
import { createTenantId } from "@langwatch/eventing";
import type { FoldProjectionStore } from "@langwatch/eventing";
import {
  SIMULATION_EVENT_VERSIONS,
  SIMULATION_RUN_EVENT_TYPES,
  type ScenarioEvaluationResult,
  type SimulationRunEvaluatedEvent,
  type SimulationRunFinishedEvent,
  type SimulationRunMetricsComputedEvent,
} from "@langwatch/scenario-contract";
import { describe, expect, it } from "vitest";

import {
  type SimulationRunStateData,
  SimulationRunStateFoldProjection,
} from "../simulation-run-state.projection.ts";

const noopStore: FoldProjectionStore<SimulationRunStateData> = {
  store: async () => {},
  get: async () => ({ kind: "empty" as const }),
};
const foldProjection = SimulationRunStateFoldProjection.create({ store: noopStore });

const RUN_ID = "scenario-run-1";
const LEAKED = `Error code: 401 - Incorrect API key provided: sk-proj-${"abcd1234wxyz"}.`;
const base = {
  aggregateId: RUN_ID,
  aggregateType: "simulation_run" as const,
  tenantId: createTenantId("tenant-1"),
};

const judgeError: ScenarioEvaluationResult = {
  evaluatorId: "evaluator_1",
  name: "judge",
  status: "error",
  required: true,
  details: LEAKED,
};
const judgePassed: ScenarioEvaluationResult = {
  evaluatorId: "evaluator_2",
  name: "tone",
  status: "passed",
  required: false,
  passed: true,
  details: "token count: 1234, all fine",
};

const finished: SimulationRunFinishedEvent = {
  ...base,
  id: "event-finished",
  createdAt: 3000,
  occurredAt: 3000,
  type: SIMULATION_RUN_EVENT_TYPES.FINISHED,
  version: SIMULATION_EVENT_VERSIONS.FINISHED,
  data: {
    scenarioRunId: RUN_ID,
    status: "ERROR",
    results: {
      verdict: "failure",
      reasoning: LEAKED,
      metCriteria: [],
      unmetCriteria: [],
      error: LEAKED,
      evaluations: [judgeError, judgePassed],
    },
  },
};

const evaluated: SimulationRunEvaluatedEvent = {
  ...base,
  id: "event-evaluated",
  createdAt: 4000,
  occurredAt: 4000,
  type: SIMULATION_RUN_EVENT_TYPES.EVALUATED,
  version: SIMULATION_EVENT_VERSIONS.EVALUATED,
  data: { scenarioRunId: RUN_ID, evaluations: [judgeError, judgePassed] },
};

describe("simulationRunStateFoldProjection error redaction", () => {
  /** @scenario "A scenario run's judge error is stored with its hint and no key text" */
  it.each([
    ["finished", [finished]],
    ["evaluated", [finished, evaluated]],
  ] as const)("stores the run when its %s event quotes a key", (_name, events) => {
    let state = foldProjection.init();
    for (const event of events) state = foldProjection.apply(state, event);

    expect(JSON.stringify(state)).not.toMatch(/sk-proj|abcd1234/);
    expect(state.Error).toBe("Error code: 401 - Incorrect API key provided: [redacted]");
    expect(state.Evaluations[0]!.details).toMatch(/^The evaluator's model provider rejected/);
    expect(state.Evaluations[1]!.details).toBe("token count: 1234, all fine");
  });

  /** @scenario "A scenario run files an evaluator's failure under the cause it was set" */
  it("shows a code evaluator's own message when its cause was set, and stores no cause", () => {
    const details = "ValueError: order 401 has no items";
    const errored = { ...judgeError, details, reason: "evaluator_error" };
    const event = { ...evaluated, data: { ...evaluated.data, evaluations: [errored] } };

    const state = foldProjection.apply(
      foldProjection.apply(foldProjection.init(), finished),
      event,
    );

    expect(state.Evaluations).toEqual([{ ...judgeError, details }]);
  });

  /** @scenario "A scenario run's judge error is stored with its hint and no key text" */
  it("keeps a judged run's reasoning as the judge wrote it", () => {
    const reasoning = "token count: 1234, max_token: 1024. Secret sauce: tomato.";
    const judged: SimulationRunFinishedEvent = {
      ...finished,
      data: {
        scenarioRunId: RUN_ID,
        status: "FAILED",
        results: { verdict: "failure", reasoning, metCriteria: [], unmetCriteria: [] },
      },
    };

    const state = foldProjection.apply(foldProjection.init(), judged);

    expect(state.Reasoning).toBe(reasoning);
  });

  /** @scenario "A run folded from a state read before the cleanup stores no key text" */
  it("redacts an error a cached state carries on when a later event folds onto it", () => {
    const cached: SimulationRunStateData = {
      ...foldProjection.init(),
      ScenarioRunId: RUN_ID,
      Status: "ERROR",
      Error: LEAKED,
      Reasoning: LEAKED,
    };
    const metrics: SimulationRunMetricsComputedEvent = {
      ...base,
      id: "event-metrics",
      createdAt: 4000,
      occurredAt: 4000,
      type: SIMULATION_RUN_EVENT_TYPES.METRICS_COMPUTED,
      version: SIMULATION_EVENT_VERSIONS.METRICS_COMPUTED,
      data: {
        scenarioRunId: RUN_ID,
        traceId: "trace-1",
        totalCost: 0.01,
        roleCosts: { agent: 0.01 },
        roleLatencies: { agent: 120 },
      },
    };

    const state = foldProjection.apply(cached, metrics);

    expect(JSON.stringify(state)).not.toMatch(/sk-proj|abcd1234/);
    expect(state.TotalCost).toBe(0.01);
  });
});
