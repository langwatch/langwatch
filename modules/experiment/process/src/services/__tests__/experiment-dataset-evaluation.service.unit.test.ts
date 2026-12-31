/** @see modules/experiment/specs/experiment-dataset-evaluation.feature */
import {
  type EvaluationApi,
  type EvaluationMonitorSummary,
  EvaluatorExecutionError,
} from "@langwatch/evaluation-contract";
import type { Experiment } from "@langwatch/experiment-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { ExperimentDatasetEvaluationService } from "../experiment-dataset-evaluation.service.ts";
import type { ExperimentService } from "../experiment.service.ts";

const PROJECT_ID = "project-1";

type Evaluations = Pick<
  EvaluationApi,
  | "findMonitorBySlug"
  | "listCustomEvaluators"
  | "findDatasetBySlug"
  | "runEvaluator"
  | "recordEvaluationCost"
  | "recordDatasetEvaluationRow"
>;

const NIGHTLY = { id: "experiment-1", slug: "nightly" } as Experiment;

/** A dataset evaluation over recording doubles; `overrides` replace evaluation's answers. */
function datasetEvaluation(overrides: Partial<Evaluations> = {}) {
  const calls: [string, unknown][] = [];
  const record =
    <T>(name: string, value: T) =>
    async (input: unknown): Promise<T> => {
      calls.push([name, input]);

      return value;
    };
  const service = ExperimentDatasetEvaluationService.create({
    experiments: createApiFixture<Pick<ExperimentService, "findBySlug">>({
      findBySlug: async (input) => {
        calls.push(["findBySlug", input]);

        return input.slug === "nightly" ? NIGHTLY : null;
      },
    }),
    evaluation: createApiFixture<Evaluations>({
      findMonitorBySlug: record<EvaluationMonitorSummary | null>("findMonitorBySlug", null),
      listCustomEvaluators: record("listCustomEvaluators", []),
      findDatasetBySlug: record("findDatasetBySlug", { id: "dataset-1" }),
      runEvaluator: record("runEvaluator", {
        status: "processed" as const,
        score: 0.5,
        passed: true,
        cost: { currency: "USD", amount: 0.01 },
      }),
      recordEvaluationCost: record("recordEvaluationCost", { id: "cost-1" }),
      recordDatasetEvaluationRow: record("recordDatasetEvaluationRow", undefined),
      ...overrides,
    }),
  });

  return { service, calls, names: () => calls.map(([name]) => name) };
}

const KEY_REJECTED = "Error code: 401 - Incorrect API key provided: sk-proj-abcd****wxyz.";

describe("given a dataset evaluation whose judge provider rejects its key", () => {
  /** @scenario "A batch evaluation error is stored with its hint and no key text" */
  it.each([
    [
      "answers",
      async () => ({
        status: "error" as const,
        error_type: "AuthError",
        details: KEY_REJECTED,
        traceback: [`openai.AuthenticationError: ${KEY_REJECTED}`],
      }),
    ],
    [
      "throws",
      async (): Promise<never> => {
        throw new Error(KEY_REJECTED);
      },
    ],
  ])("records and answers no key text when the evaluator %s it", async (_how, runEvaluator) => {
    const { service, calls } = datasetEvaluation({ runEvaluator });

    const outcome = await service.evaluate(INPUT);

    expect(JSON.stringify(outcome)).not.toMatch(/sk-proj|abcd\*/);
    expect(JSON.stringify(calls)).not.toMatch(/sk-proj|abcd\*/);
    const [, row] = calls.find(([name]) => name === "recordDatasetEvaluationRow")!;
    expect((row as { details: string }).details).toMatch(/Settings > Model Providers/);
  });
});

const INPUT = {
  projectId: PROJECT_ID,
  evaluation: "langevals/basic",
  datasetSlug: "golden-set",
  experimentSlug: "nightly",
  data: { input: "hi", output: "hello" },
};

describe("given a dataset evaluation names an experiment by slug", () => {
  /** @scenario "A dataset evaluation's experiment slug resolves through the experiment owner" */
  it("records its cost and its row against that experiment's id, after the run", async () => {
    const { service, calls, names } = datasetEvaluation();

    await expect(service.evaluate(INPUT)).resolves.toMatchObject({
      outcome: "evaluated",
      result: { status: "processed", score: 0.5 },
    });
    expect(names()).toEqual([
      "findMonitorBySlug",
      "listCustomEvaluators",
      "findDatasetBySlug",
      "runEvaluator",
      "findBySlug",
      "recordEvaluationCost",
      "recordDatasetEvaluationRow",
    ]);
    expect(Object.fromEntries(calls)).toMatchObject({
      findBySlug: { projectId: PROJECT_ID, slug: "nightly" },
      recordEvaluationCost: { referenceType: "BATCH", referenceId: "experiment-1", amount: 0.01 },
      recordDatasetEvaluationRow: {
        experimentId: "experiment-1",
        datasetId: "dataset-1",
        score: 0.5,
        passed: true,
        cost: 0.01,
        evaluation: "langevals/basic",
      },
    });
  });

  /** @scenario "A dataset evaluation's experiment slug resolves through the experiment owner" */
  it("refuses a slug the project does not hold as not_found after the run, writing nothing", async () => {
    const { service, names } = datasetEvaluation();

    await expect(service.evaluate({ ...INPUT, experimentSlug: "absent" })).rejects.toMatchObject({
      code: "not_found",
    });
    expect(names()).toContain("runEvaluator");
    expect(names()).not.toContain("recordDatasetEvaluationRow");
  });
});

describe("given a monitor with a saved evaluator", () => {
  /** @scenario "A dataset evaluation names the saved PII evaluator it runs, so its age is known" */
  it.each([
    ["presidio/pii_detection", { evaluatorId: "evaluator-1", piiDatedAt: 1 }],
    ["langevals/exact_match", { evaluatorId: undefined, piiDatedAt: undefined }],
  ])("runs %s with %o", async (checkType, named) => {
    const saved = { evaluatorId: "evaluator-1", piiDatedAt: 1 };
    const monitor = { id: "monitor-1", checkType, parameters: {}, ...saved };
    const { service, calls } = datasetEvaluation({
      findMonitorBySlug: async () => monitor as EvaluationMonitorSummary,
    });

    await service.evaluate({ ...INPUT, data: { ...INPUT.data, expected_output: "b" } });

    const { evaluatorId, piiDatedAt } = Object.fromEntries(calls).runEvaluator as Partial<
      typeof saved
    >;
    expect({ evaluatorId, piiDatedAt }).toEqual(named);
  });
});

describe("given an evaluator that gives no score or verdict", () => {
  /** @scenario "A dataset evaluation with no score or verdict stores both as empty" */
  it("stores the category result with no score and no verdict", async () => {
    const { service, calls } = datasetEvaluation({
      runEvaluator: async (input) => {
        calls.push(["runEvaluator", input]);

        return { status: "processed", score: null, passed: null, label: "billing" } as never;
      },
    });

    await service.evaluate(INPUT);

    expect(Object.fromEntries(calls).recordDatasetEvaluationRow).toMatchObject({
      status: "processed",
      score: null,
      passed: null,
      label: "billing",
    });
  });

  /** @scenario "A comparison over the API that failed halfway still records what it paid" */
  it("records what a failed evaluation had already paid", async () => {
    const error = new EvaluatorExecutionError("The judge model could not be reached");
    error.spentUsd = 0.002;
    const { service, calls } = datasetEvaluation({ runEvaluator: () => Promise.reject(error) });

    await service.evaluate(INPUT);

    expect(Object.fromEntries(calls)).toMatchObject({
      recordEvaluationCost: { amount: 0.002, currency: "USD" },
      recordDatasetEvaluationRow: { status: "error", cost: 0.002 },
    });
  });

  /** @scenario "A dataset evaluation with no score or verdict stores both as empty" */
  it("stores an errored evaluation with no score and no verdict", async () => {
    const { service, calls } = datasetEvaluation({
      runEvaluator: async () => {
        throw new Error("langevals unreachable");
      },
    });

    await service.evaluate(INPUT);

    expect(Object.fromEntries(calls).recordDatasetEvaluationRow).toMatchObject({
      status: "error",
      score: null,
      passed: null,
    });
  });
});

describe("given a monitor whose saved judge was moved from an older check", () => {
  const monitorOf = (checkType: string) =>
    ({
      id: "monitor-1",
      checkType,
      parameters: {},
      evaluatorId: "evaluator-1",
      evaluatorVersion: 2,
    }) as EvaluationMonitorSummary;

  /** @scenario "Every run of a saved moved check keeps its required fields" */
  it("names the judge and its version to the run, and no other evaluator", async () => {
    const runOf = async (checkType: string) => {
      const { service, calls } = datasetEvaluation({
        findMonitorBySlug: async () => monitorOf(checkType),
      });
      await service.evaluate({ ...INPUT, data: { output: "a", expected_output: "b" } });
      return Object.fromEntries(calls)["runEvaluator"];
    };

    expect(await runOf("langevals/llm_boolean")).toMatchObject({
      evaluatorId: "evaluator-1",
      evaluatorVersion: 2,
    });
    expect(await runOf("langevals/exact_match")).not.toHaveProperty("evaluatorId");
  });
});

describe("given an entry with a field only the judge's prompt names", () => {
  /** @scenario "A dataset evaluation fills the judge's prompt as the evaluate API does" */
  it("hands the run that field beside the canonical ones", async () => {
    const { service, calls } = datasetEvaluation();

    await service.evaluate({
      ...INPUT,
      evaluation: "langevals/llm_boolean",
      data: { ...INPUT.data, policy: "Refunds take 5 days" },
    });

    expect(Object.fromEntries(calls).runEvaluator).toMatchObject({
      evaluatorType: "langevals/llm_boolean",
      data: {
        type: "default",
        data: { input: "hi", output: "hello" },
        placeholders: { policy: "Refunds take 5 days" },
      },
    });
  });
});

describe("given a dataset evaluation it cannot run", () => {
  /** @scenario "A dataset evaluation refuses what it cannot run with main's status and body" */
  it("names an evaluator neither built-in nor custom as not found", async () => {
    const { service } = datasetEvaluation();

    await expect(service.evaluate({ ...INPUT, evaluation: "nope/none" })).resolves.toEqual({
      outcome: "evaluator_not_found",
      checkType: "nope/none",
    });
  });

  /** @scenario "A dataset evaluation refuses what it cannot run with main's status and body" */
  it("names the fields the evaluator requires when the entry lacks one", async () => {
    const { service } = datasetEvaluation({
      listCustomEvaluators: async () => [
        {
          id: "workflow-1",
          name: "Asks a question",
          versions: [
            {
              dsl: {
                nodes: [],
                edges: [{ source: "entry", sourceHandle: "outputs.question", target: "llm" }],
              },
            },
          ],
        },
      ],
    });

    await expect(
      service.evaluate({ ...INPUT, evaluation: "custom/workflow-1", data: { output: "x" } }),
    ).resolves.toEqual({
      outcome: "missing_field",
      checkType: "custom/workflow-1",
      requiredFields: ["question"],
    });
  });

  /** @scenario "A dataset evaluation refuses what it cannot run with main's status and body" */
  it("answers data the evaluator input rule refuses with its sentence", async () => {
    const { service } = datasetEvaluation();

    await expect(
      service.evaluate({ ...INPUT, data: { conversation: "not a list" } }),
    ).resolves.toMatchObject({ outcome: "invalid_data", sentence: expect.any(String) });
  });

  /** @scenario "A dataset evaluation refuses what it cannot run with main's status and body" */
  it("answers a dataset slug the project does not hold before anything runs", async () => {
    const { service, names } = datasetEvaluation({ findDatasetBySlug: async () => null });

    await expect(service.evaluate(INPUT)).resolves.toEqual({ outcome: "dataset_not_found" });
    expect(names()).not.toContain("runEvaluator");
  });

  /** @scenario "A dataset evaluation refuses what it cannot run with main's status and body" */
  it("answers a run that throws as an errored result, not a refusal", async () => {
    const { service } = datasetEvaluation({
      runEvaluator: async () => {
        throw new Error("langevals unreachable");
      },
    });

    await expect(service.evaluate(INPUT)).resolves.toEqual({
      outcome: "evaluated",
      result: {
        status: "error",
        error_type: "INTERNAL_ERROR",
        details: "langevals unreachable",
        traceback: [],
      },
    });
  });
});
