/**
 * @vitest-environment node
 * The trace fields an online run's command carries, and the metadata precondition they decide.
 * @see specs/monitors/online-evaluation-preconditions.feature
 */
import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import { describe, expect, it } from "vitest";

import { SUMMARY } from "../../__tests__/support/evaluation-query-match.fixtures.ts";
import { EvaluationPreconditionService } from "../../features/execution/services/evaluation-precondition.service.ts";
import { buildTraceEvaluationFields } from "../evaluation-trace-fields.rules.ts";

const PLAN_IS_PRO = [{ field: "metadata.value", key: "plan", rule: "is", value: "pro" }];
const TEAM_IS_CORE = [
  { field: "metadata.value", key: "langwatch.team", rule: "is", value: "core" },
];

function runsOn(
  attributes: Record<string, string>,
  preconditions: typeof PLAN_IS_PRO = PLAN_IS_PRO,
): boolean {
  const data: ExecuteEvaluationCommandData = {
    tenantId: "project-1",
    traceId: "trace-1",
    evaluationId: "evaluation-1",
    evaluatorId: "monitor-1",
    evaluatorType: "langevals/llm_boolean",
    occurredAt: 1,
    ...buildTraceEvaluationFields({ ...SUMMARY, attributes }),
  };
  return EvaluationPreconditionService.create().areMet({
    data,
    preconditions,
    spans: [],
    events: null,
  });
}

describe("buildTraceEvaluationFields", () => {
  describe("given a trace that sent plan as metadata", () => {
    /** @scenario "Evaluation trigger passes all trace attributes for precondition matching" */
    it("carries the key as custom metadata, without the reserved fields", () => {
      const fields = buildTraceEvaluationFields({
        ...SUMMARY,
        attributes: {
          "metadata.plan": "pro",
          "langwatch.user_id": "user-1",
          "langwatch.origin": "application",
          "sdk.name": "langwatch",
        },
      });

      expect(fields.customMetadata).toEqual({ plan: "pro" });
    });

    it("keeps keys sent as metadata that read like internal names", () => {
      const fields = buildTraceEvaluationFields({
        ...SUMMARY,
        attributes: {
          "metadata.prompt_version_ids": "v1",
          "metadata.langwatch.team": "core",
          "metadata.models": "gpt-5",
          "langwatch.team": "ignored",
          "scenario.run_id": "run-1",
        },
      });

      expect(fields.customMetadata).toEqual({
        prompt_version_ids: "v1",
        "langwatch.team": "core",
        models: "gpt-5",
      });
    });
  });

  describe("given a metadata.value precondition on plan", () => {
    /** @scenario "A metadata key decides the preview and the run the same way" */
    it("runs on a trace that sent plan as metadata", () => {
      expect(runsOn({ "metadata.plan": "pro" })).toBe(true);
    });

    /** @scenario "A metadata key decides the preview and the run the same way" */
    it("runs on a trace that sent plan as a resource attribute", () => {
      expect(runsOn({ plan: "pro" })).toBe(true);
    });

    /** @scenario "A metadata key decides the preview and the run the same way" */
    it("does not run on a trace whose plan is another value", () => {
      expect(runsOn({ "metadata.plan": "free" })).toBe(false);
    });
  });

  describe("given a metadata.value precondition on a key with an internal-looking name", () => {
    /** @scenario "The run reads a trace's custom metadata the way the trace's metadata shows it" */
    it("still runs on a trace that sent the key as metadata, as it did before", () => {
      expect(runsOn({ "metadata.langwatch.team": "core" }, TEAM_IS_CORE)).toBe(true);
    });

    /** @scenario "The run reads a trace's custom metadata the way the trace's metadata shows it" */
    it("does not run on the same key set by an SDK as a bare attribute", () => {
      expect(runsOn({ "langwatch.team": "core" }, TEAM_IS_CORE)).toBe(false);
    });
  });
});
