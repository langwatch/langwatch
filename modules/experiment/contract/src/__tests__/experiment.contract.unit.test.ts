import { describe, expect, it } from "vitest";

import {
  experimentsTrpc,
  experimentSchema,
  experimentRunWithItemsSchema,
  experimentDspyStepSchema,
  experimentTypeSchema,
  saveExperimentInputSchema,
} from "../index.ts";

describe("Experiment contract", () => {
  it("accepts only the stable experiment type vocabulary", () => {
    expect(experimentTypeSchema.validate("EVALUATIONS_V3")).toBe(true);
    expect(experimentTypeSchema.validate("OTHER")).toBe(false);
  });

  it("rejects non-JSON workbench state", () => {
    const result = experimentSchema.safeParse({
      id: "experiment_1",
      name: "Run",
      type: "EVALUATIONS_V3",
      slug: "run",
      projectId: "project_1",
      workflowId: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      archivedAt: null,
      workbenchState: new Map(),
    });
    expect(result.success).toBe(false);
  });

  it("requires the caller to state the slug policy", () => {
    expect(
      saveExperimentInputSchema.validate({
        id: "experiment_1",
        projectId: "project_1",
        name: "Run",
        type: "EVALUATIONS_V3",
        requestedSlug: "run",
        workflowId: null,
        workbenchState: null,
      }),
    ).toBe(false);
  });

  it("keeps run-history values portable JSON", () => {
    const result = experimentRunWithItemsSchema.safeParse({
      experimentId: "experiment_1",
      runId: "run_1",
      projectId: "project_1",
      targets: [],
      dataset: [{ index: 0, entry: { input: "hello" } }],
      evaluations: [],
      timestamps: { createdAt: 1, updatedAt: 1 },
      completeness: {
        complete: false,
        dataset: { received: 1, expected: null },
        evaluations: { received: 0, expected: 12 },
      },
    });
    expect(result.success).toBe(true);
  });

  it("validates DSPy steps at the Experiment boundary", () => {
    expect(
      experimentDspyStepSchema.validate({
        tenantId: "project_1",
        experimentId: "experiment_1",
        runId: "run_1",
        stepIndex: "0",
        score: 0.5,
        label: "score",
        optimizerName: "MIPROv2",
        optimizerParameters: {},
        predictors: [],
        examples: [],
        llmCalls: [],
        createdAt: 1,
        insertedAt: 1,
        updatedAt: 1,
      }),
    ).toBe(true);
  });
});

describe("the evaluations list read", () => {
  /** @scenario The list follows runs that start or finish through read hints */
  it("goes stale when a run starts or completes, not on every result", () => {
    expect(experimentsTrpc.members.getAllForEvaluationsList.invalidatedBy).toEqual([
      "lw.experiment_run.started",
      "lw.experiment_run.completed",
    ]);
  });
});
