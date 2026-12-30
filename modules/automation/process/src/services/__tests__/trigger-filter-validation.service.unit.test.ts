import { EVALUATION_RUN_STATES } from "@langwatch/automation-contract";
import { evaluationStatusSchema } from "@langwatch/evaluation-contract";
import type { Evaluator } from "@langwatch/evaluator-contract";
import { describe, expect, it, vi } from "vitest";

import { TriggerFilterValidationService } from "../trigger-filter-validation.service.ts";

function evaluator(id: string): Evaluator {
  return {
    id,
    projectId: "project_1",
    name: id,
    slug: null,
    type: "evaluator",
    config: null,
    workflowId: null,
    copiedFromEvaluatorId: null,
    archivedAt: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  };
}

function validation({
  evaluators = [],
  monitors = {},
}: {
  evaluators?: string[];
  monitors?: Record<string, string[]>;
}) {
  const findById = vi.fn(async ({ id }: { id: string; projectId: string }) =>
    evaluators.includes(id) ? evaluator(id) : undefined,
  );
  const findByEvaluator = vi.fn(
    async ({ evaluatorId }: { projectId: string; evaluatorId: string }) =>
      (monitors[evaluatorId] ?? []).map((monitorId) => ({ id: monitorId, name: monitorId })),
  );
  return {
    service: TriggerFilterValidationService.create({
      evaluators: { findById },
      monitors: { findByEvaluator },
    }),
    findById,
  };
}

describe("TriggerFilterValidationService.assertWritable()", () => {
  describe("when an evaluation state condition names a state evaluations never report", () => {
    /** @scenario "Saving an evaluation state that evaluations never report is refused" */
    it("refuses with trigger_filter_value_unmatchable and saves a canonical state", async () => {
      const { service } = validation({});
      await expect(
        service.assertWritable({
          projectId: "project_1",
          filters: { "evaluations.state": { "monitor-1": ["Error_Message"] } },
        }),
      ).rejects.toMatchObject({
        code: "trigger_filter_value_unmatchable",
        meta: { filterField: "evaluations.state", value: "Error_Message" },
      });
      await expect(
        service.assertWritable({
          projectId: "project_1",
          filters: { "evaluations.state": { "monitor-1": ["error"] } },
        }),
      ).resolves.toBeUndefined();
    });
  });

  describe("when a score condition is not a range", () => {
    /** @scenario "Saving a score condition that is not a range is refused" */
    it("refuses reversed bounds with trigger_filter_value_unmatchable", async () => {
      await expect(
        validation({}).service.assertWritable({
          projectId: "project_1",
          filters: { "evaluations.score": { "monitor-1": { score: ["0.8", "0.2"] } } },
        }),
      ).rejects.toMatchObject({ code: "trigger_filter_value_unmatchable" });
    });
  });

  /** @scenario "The evaluation states a condition may name are the ones evaluations report" */
  it("accepts exactly the states an evaluation run carries", () => {
    expect([...EVALUATION_RUN_STATES].toSorted()).toEqual(
      [...evaluationStatusSchema.options].toSorted(),
    );
  });

  describe("when a keyed field is a bare list", () => {
    /** @scenario "A keyed condition written without its key is refused" */
    it("refuses with trigger_filter_key_required", async () => {
      await expect(
        validation({}).service.assertWritable({
          projectId: "project_1",
          filters: { "evaluations.passed": ["false"] },
        }),
      ).rejects.toMatchObject({ code: "trigger_filter_key_required" });
    });
  });

  describe("when an evaluation condition is keyed by an evaluator id", () => {
    /** @scenario "An evaluation condition keyed by an evaluator names its monitors" */
    it("refuses with trigger_filter_monitor_required naming the monitors", async () => {
      await expect(
        validation({
          evaluators: ["evaluator_1"],
          monitors: { evaluator_1: ["monitor_1"] },
        }).service.assertWritable({
          projectId: "project_1",
          filters: { "evaluations.passed": { evaluator_1: ["true"] } },
        }),
      ).rejects.toMatchObject({ code: "trigger_filter_monitor_required" });
    });

    it("still refuses when no monitor runs that evaluator", async () => {
      await expect(
        validation({ evaluators: ["evaluator_1"] }).service.assertWritable({
          projectId: "project_1",
          filters: { "evaluations.passed": { evaluator_1: ["true"] } },
        }),
      ).rejects.toMatchObject({ code: "trigger_filter_monitor_required" });
    });
  });

  describe("when the ids are monitors or SDK evaluator ids", () => {
    it("accepts the conditions", async () => {
      await expect(
        validation({}).service.assertWritable({
          projectId: "project_1",
          filters: {
            "evaluations.passed": { monitor_1: ["true"] },
            "evaluations.evaluator_id": ["sdk-judge"],
          },
        }),
      ).resolves.toBeUndefined();
    });
  });

  describe("when no evaluation condition is stated", () => {
    it("does not query", async () => {
      const { service, findById } = validation({});
      await service.assertWritable({
        projectId: "project_1",
        filters: { "traces.error": ["true"] },
      });
      expect(findById).not.toHaveBeenCalled();
    });
  });
});
