/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-decision-questions.feature
 */
import type {
  EvaluationExecutionResult,
  EvaluationProcessingEvent,
} from "@langwatch/evaluation-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { EvaluationExecutionIntentService } from "../features/execution/services/evaluation-execution-intent.service.ts";
import { EvaluationResultColumnsService } from "../features/execution/services/evaluation-result-columns.service.ts";
import {
  buildExecuteCommand,
  buildExecutionDeps,
  buildMonitor,
} from "./support/evaluation-execution.fixtures.ts";

const DECISION_MODEL = "openai/decisions:gpt-6-luna";
const REASONS = {
  options: [
    { name: "wrong_order", description: "" },
    { name: "stalled", description: "" },
  ],
  askWhen: "fail",
};

function reportedOf(events: EvaluationProcessingEvent[]) {
  const event = events.find((candidate) => candidate.type === "lw.evaluation.reported");
  if (!event || event.type !== "lw.evaluation.reported") throw new Error("no reported event");
  return event.data;
}

async function reportedRun({
  evaluatorType,
  settings,
  engine,
  executionResult,
}: {
  evaluatorType: string;
  settings: Record<string, unknown>;
  engine: Record<string, unknown>;
  executionResult: EvaluationExecutionResult;
}) {
  const deps = buildExecutionDeps({
    monitor: buildMonitor({
      id: "monitor_r",
      projectId: "project_r",
      checkType: evaluatorType,
      evaluatorLabel: "production",
      evaluator: {
        id: "evaluator_r",
        projectId: "project_r",
        version: 2,
        type: "evaluator",
        config: { evaluatorType, settings: { model: DECISION_MODEL, ...settings } },
        engine,
      },
    }),
    executionResult,
  });
  const events = await EvaluationExecutionIntentService.create({
    ...deps,
    resultColumns: EvaluationResultColumnsService.create({
      flags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => true }),
      projects: createApiFixture<ProjectApi>({ findOrganizationId: async () => "organization-1" }),
    }),
  }).handle(
    buildExecuteCommand({
      tenantId: "project_r",
      evaluatorId: "monitor_r",
      evaluatorType,
      evaluationId: "eval_r",
      traceId: "trace_r",
    }),
  );
  return reportedOf(events);
}

const passFail = (executionResult: EvaluationExecutionResult) =>
  reportedRun({
    evaluatorType: "langevals/llm_boolean",
    settings: { prompt: "Handled right?" },
    engine: { kind: "decision", resultType: "pass_fail", reasons: REASONS },
    executionResult,
  });

const category = (executionResult: EvaluationExecutionResult) =>
  reportedRun({
    evaluatorType: "langevals/llm_category",
    settings: {
      prompt: "Was it solved?",
      categories: [
        { name: "solved", description: "" },
        { name: "unsolved", description: "" },
      ],
    },
    engine: { kind: "decision", resultType: "category", failOn: ["unsolved"], reasons: REASONS },
    executionResult,
  });

describe("Feature: A decision model judge records a reason code on a fail", () => {
  describe("given a project recording result columns and a pass/fail decision judge with reasons", () => {
    describe("when the verdict question failed and the reason question answered wrong_order", () => {
      /** @scenario A failed run records the reason the judge picked */
      it("records wrong_order in the Reason column", async () => {
        const reported = await passFail({
          status: "processed",
          passed: false,
          score: 0,
          reason: "wrong_order",
        });

        expect(reported).toMatchObject({ passed: false, reason: "wrong_order" });
      });
    });

    describe("when the verdict question passed and the reason question answered wrong_order", () => {
      /** @scenario A passed run records no reason, whatever the reason question answered */
      it("records no reason", async () => {
        const reported = await passFail({
          status: "processed",
          passed: true,
          score: 1,
          reason: "wrong_order",
        });

        expect(reported).toMatchObject({ passed: true, reason: null });
      });
    });
  });

  describe("given a category decision judge marking unsolved as failing, with reasons", () => {
    /** @scenario The failing answers decide the fail the reason is read on */
    it("records the reason when it answers unsolved, and none when it answers solved", async () => {
      const unsolved = await category({
        status: "processed",
        label: "unsolved",
        reason: "stalled",
      });
      const solved = await category({ status: "processed", label: "solved", reason: "stalled" });

      expect(unsolved).toMatchObject({ passed: false, reason: "stalled" });
      expect(solved).toMatchObject({ passed: true, reason: null });
    });
  });

  describe("given a run the judge did not answer", () => {
    /** @scenario A run the judge did not answer records its cause, no judge reason code and no extra lines */
    it("records no reason for an error whose cause nothing names", async () => {
      const reported = await passFail({ status: "error", error: "Instant Evals refused" });

      expect(reported).toMatchObject({ status: "error", reason: null });
    });
  });
});
