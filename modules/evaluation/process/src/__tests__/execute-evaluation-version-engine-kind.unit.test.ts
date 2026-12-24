/**
 * @vitest-environment node
 * @see modules/evaluation/specs/evaluator-version-on-run.feature
 */
import type { EvaluationProcessingEvent } from "@langwatch/evaluation-contract";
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

function reportedOf(events: EvaluationProcessingEvent[]) {
  const event = events.find((candidate) => candidate.type === "lw.evaluation.reported");
  if (!event || event.type !== "lw.evaluation.reported") throw new Error("no reported event");
  return event.data;
}

async function runWith({
  checkType,
  evaluator,
  parameters = {},
}: {
  checkType: string;
  evaluator: Record<string, unknown>;
  parameters?: Record<string, unknown>;
}) {
  const deps = buildExecutionDeps({
    monitor: buildMonitor({
      id: "monitor_k",
      projectId: "project_k",
      checkType,
      parameters,
      evaluatorLabel: "production",
      evaluator: { id: "evaluator_k", projectId: "project_k", version: 3, ...evaluator },
    }),
  });
  const events = await EvaluationExecutionIntentService.create({
    ...deps,
    resultColumns: EvaluationResultColumnsService.create({
      flags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => true }),
      projects: createApiFixture<ProjectApi>({ findOrganizationId: async () => "organization-1" }),
    }),
  }).handle(
    buildExecuteCommand({
      tenantId: "project_k",
      evaluatorId: "monitor_k",
      evaluatorType: checkType,
      evaluationId: "eval_k",
      traceId: "trace_k",
    }),
  );
  const call = deps.evaluations.executeForTrace.mock.calls[0]?.[0];
  if (!call) throw new Error("executeForTrace was not called");
  return { call, reported: reportedOf(events) };
}

describe("Feature: An online evaluation runs the engine of the evaluator version it resolves", () => {
  describe("given the label points at an LLM judge version on a decision model", () => {
    describe("when an evaluation runs for a trace", () => {
      /** @scenario The run records the engine of the version it resolved */
      it("records the decision engine", async () => {
        const { call, reported } = await runWith({
          checkType: "langevals/llm_boolean",
          evaluator: {
            type: "evaluator",
            config: {
              evaluatorType: "langevals/llm_boolean",
              settings: { model: DECISION_MODEL, prompt: "Polite?" },
            },
            engine: { kind: "decision", resultType: "pass_fail" },
          },
        });

        expect(call.evaluatorType).toBe("langevals/llm_boolean");
        expect(reported.engine).toBe("decision");
      });
    });
  });

  describe("given an LLM judge version with empty settings on a monitor naming a decision model", () => {
    describe("when an evaluation runs for a trace", () => {
      /** @scenario The run records the judge engine of the settings it hands the judge */
      it("hands the judge the decision model and records the decision engine", async () => {
        const { call, reported } = await runWith({
          checkType: "langevals/llm_boolean",
          parameters: { model: DECISION_MODEL, prompt: "Polite?" },
          evaluator: {
            type: "evaluator",
            config: { evaluatorType: "langevals/llm_boolean", settings: {} },
          },
        });

        expect(call.settings).toEqual({ model: DECISION_MODEL, prompt: "Polite?" });
        expect(reported.engine).toBe("decision");
      });
    });
  });

  describe("given the version stores the agent engine and names no evaluator type", () => {
    describe("when an evaluation runs for a trace", () => {
      /** @scenario A version whose engine has no legacy type keeps the monitor's engine */
      it("calls the monitor's engine and records the agent engine", async () => {
        const { call, reported } = await runWith({
          checkType: "custom/test",
          evaluator: {
            type: "evaluator",
            config: {},
            engine: { kind: "agent", resultType: "pass_fail" },
          },
        });

        expect(call.evaluatorType).toBe("custom/test");
        expect(reported.engine).toBe("agent");
      });
    });
  });

  describe("given the label points at a workflow evaluator version on another workflow", () => {
    describe("when an evaluation runs for a trace", () => {
      /** @scenario A workflow version runs as the workflow it names */
      it("calls the workflow the version names", async () => {
        const { call, reported } = await runWith({
          checkType: "custom/workflow_1",
          evaluator: { type: "workflow", config: {}, workflowId: "workflow_2" },
        });

        expect(call.evaluatorType).toBe("custom/workflow_2");
        expect(call.workflowId).toBe("workflow_2");
        expect(reported.engine).toBeNull();
      });
    });
  });
});
