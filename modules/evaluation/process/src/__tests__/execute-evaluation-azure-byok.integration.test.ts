/**
 * @vitest-environment node
 * Integration tests for ExecuteEvaluationCommand — Azure Safety BYOK gate.
 * @see specs/evaluators/azure-safety-byok-gating.feature
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

import { EvaluationExecutionIntentService } from "../features/execution/services/evaluation-execution-intent.service.ts";
import {
  buildExecuteCommand,
  buildExecutionDeps,
  buildMonitor,
} from "./support/evaluation-execution.fixtures.ts";

const AZURE_EVALUATOR_TYPES = [
  "azure/content_safety",
  "azure/prompt_injection",
  "azure/jailbreak",
] as const;

function buildCommand(evaluatorType: string) {
  return buildExecuteCommand({
    tenantId: "proj-byok-1",
    evaluationId: "eval_abc",
    evaluatorId: "mon_1",
    evaluatorType,
    traceId: "trace_1",
  });
}

function buildCommandWithMocks({
  azureConfigured,
  checkType,
}: {
  azureConfigured: boolean;
  checkType: string;
}) {
  const deps = buildExecutionDeps({
    monitor: buildMonitor({
      id: "mon_1",
      projectId: "proj-byok-1",
      checkType,
      name: "Test Monitor",
    }),
    azureCredentials: azureConfigured
      ? {
          AZURE_CONTENT_SAFETY_ENDPOINT: "https://byok.cognitiveservices.azure.com/",
          AZURE_CONTENT_SAFETY_KEY: "byok-key",
        }
      : null,
  });
  const azureSafetyCredentials = vi.spyOn(deps.azureSafetyCredentials, "resolveForTenant");
  const command = EvaluationExecutionIntentService.create(deps);

  return { command, evaluations: deps.evaluations, azureSafetyCredentials };
}

describe("Feature: ExecuteEvaluationCommand — Azure Safety BYOK gate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe.each(AZURE_EVALUATOR_TYPES)("given a monitor for %s", (evaluatorType) => {
    describe("and the project has NO azure_safety provider configured", () => {
      describe("when the command handles the evaluation", () => {
        /** @scenario "An online evaluation by a former Azure id is skipped without the project's keys" */
        it("emits a skipped event with the configure message", async () => {
          const { command } = buildCommandWithMocks({
            azureConfigured: false,
            checkType: evaluatorType,
          });

          const events = await command.handle(buildCommand(evaluatorType));

          expect(events).toHaveLength(1);
          const event = events[0];
          if (!event || event.type !== "lw.evaluation.reported") {
            throw new Error("expected a reported evaluation event");
          }
          const eventData = event.data;
          expect(eventData.status).toBe("skipped");
          expect(eventData.details).toMatch(/not configured/i);
          expect(eventData.details).toMatch(/Model Providers/i);
        });

        it("does not call evaluations.executeForTrace", async () => {
          const { command, evaluations } = buildCommandWithMocks({
            azureConfigured: false,
            checkType: evaluatorType,
          });

          await command.handle(buildCommand(evaluatorType));

          expect(evaluations.executeForTrace).not.toHaveBeenCalled();
        });

        it("resolves azure safety env only once", async () => {
          const { command, azureSafetyCredentials } = buildCommandWithMocks({
            azureConfigured: false,
            checkType: evaluatorType,
          });

          await command.handle(buildCommand(evaluatorType));

          expect(azureSafetyCredentials).toHaveBeenCalledTimes(1);
          expect(azureSafetyCredentials).toHaveBeenCalledWith({ tenantId: "proj-byok-1" });
        });
      });
    });

    describe("and the project has azure_safety configured", () => {
      describe("when the command handles the evaluation", () => {
        /** @scenario "An online evaluation by a former Azure id runs with the project's keys" */
        it("calls evaluations.executeForTrace", async () => {
          const { command, evaluations } = buildCommandWithMocks({
            azureConfigured: true,
            checkType: evaluatorType,
          });

          await command.handle(buildCommand(evaluatorType));

          expect(evaluations.executeForTrace).toHaveBeenCalledTimes(1);
        });
      });
    });
  });

  describe("given a non-azure monitor", () => {
    describe("when the command handles the evaluation", () => {
      it("does not call the azure env resolver", async () => {
        const { command, azureSafetyCredentials } = buildCommandWithMocks({
          azureConfigured: false,
          checkType: "presidio/pii_detection",
        });

        await command.handle(buildCommand("presidio/pii_detection"));

        expect(azureSafetyCredentials).not.toHaveBeenCalled();
      });
    });
  });
});
