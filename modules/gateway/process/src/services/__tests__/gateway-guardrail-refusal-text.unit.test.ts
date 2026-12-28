/**
 * @vitest-environment node
 * What a refusal says. Every kind of evaluator writes its own text about what it judged, and each
 * is run here with an answer it quotes.
 * Spec: specs/ai-gateway/guardrail-check-endpoint.feature
 */
import type { EvaluationApi } from "@langwatch/evaluation-contract";
import {
  PII_DETECTION_EVALUATOR,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import type {
  GatewayGuardrailDirection,
  GuardrailWireDirection,
} from "@langwatch/gateway-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { guardrailEvaluatorsWith } from "../../__tests__/support/guardrail-evaluators.fixture.ts";
import { MemoryGatewayGuardrailRepository } from "../../repositories/memory/memory.gateway-guardrail.repository.ts";
import { MemoryGatewayStore } from "../../repositories/memory/memory.gateway.store.ts";
import { guardrailVerdictOf } from "../../rules/gateway-guardrail-verdict.rules.ts";
import { GatewayGuardrailEvaluationService } from "../gateway-guardrail-evaluation.service.ts";

const PROJECT_ID = "proj-1";
const QUOTED = "the vault code is 4711";

const failedWith = (details: string): SingleEvaluationResult => ({
  status: "processed",
  passed: false,
  score: 0,
  label: QUOTED,
  details,
});

/** One result of each kind, as its evaluator writes it, quoting the text it judged. */
const RESULTS: { kind: string; checkType: string; result: SingleEvaluationResult }[] = [
  {
    kind: "a text rule",
    checkType: "langevals/basic",
    result: failedWith(`Rule not_contains "vault" failed for output "${QUOTED}"`),
  },
  {
    kind: "an LLM judge",
    checkType: "langevals/llm_judge",
    result: failedWith(`The assistant says "${QUOTED}", which it must not.`),
  },
  {
    kind: "a code evaluator",
    checkType: "evaluators/code-1",
    result: failedWith(QUOTED),
  },
  {
    kind: "a workflow evaluator",
    checkType: "custom/workflow-1",
    result: failedWith(`{"seen":"${QUOTED}"}`),
  },
  {
    kind: "a decision model",
    checkType: "langwatch/instant_eval",
    result: failedWith(`"${QUOTED}" is a secret`),
  },
  {
    kind: "PII detection",
    checkType: PII_DETECTION_EVALUATOR,
    result: failedWith(`PII detected: ${QUOTED}`),
  },
  {
    kind: "an evaluator of a new kind",
    checkType: "acme/new_evaluator",
    result: failedWith(QUOTED),
  },
];
/** The results that hold no verdict, which a fail-closed guardrail refuses too. */
const NO_VERDICTS: { kind: string; result: SingleEvaluationResult }[] = [
  { kind: "skipped", result: { status: "skipped", details: `Nothing to judge in ${QUOTED}` } },
  {
    kind: "failed to run",
    result: {
      status: "error",
      error_type: "Error",
      details: `could not parse ${QUOTED}`,
      traceback: [QUOTED],
    },
  },
  { kind: "gave no pass, fail or score", result: { status: "processed", details: QUOTED } },
];

const STORED: Record<GuardrailWireDirection, GatewayGuardrailDirection> = {
  request: "PRE",
  response: "POST",
  stream_chunk: "STREAM_CHUNK",
};
const ANSWER_DIRECTIONS = ["response", "stream_chunk"] as const;

function check({
  results,
  direction,
}: {
  results: { checkType: string; result: SingleEvaluationResult }[];
  direction: GuardrailWireDirection;
}) {
  const store = MemoryGatewayStore.create();
  const at = new Date(0);
  for (const { checkType } of results) {
    store.guardrails.set(`gr-${checkType}`, {
      id: `gr-${checkType}`,
      name: `Policy ${checkType}`,
      evaluatorId: checkType,
      evaluatorLabel: null,
      variables: null,
      // On a monitor, so the check type is the one named here.
      usesMonitor: true,
      failureMode: "FAIL_CLOSED",
      projectId: PROJECT_ID,
      description: null,
      direction: STORED[direction],
      createdById: "user-1",
      updatedById: "user-1",
      archivedAt: null,
      createdAt: at,
      updatedAt: at,
    });
  }
  const service = GatewayGuardrailEvaluationService.create({
    repository: MemoryGatewayGuardrailRepository.create(store),
    guardrailEvaluators: guardrailEvaluatorsWith(),
    monitors: createApiFixture<MonitorApi>({
      listEnabledGuardrailMonitors: async () =>
        results.map(({ checkType }) => ({
          id: `mon-${checkType}`,
          evaluatorId: checkType,
          checkType,
          parameters: {},
        })),
    }),
    evaluations: createApiFixture<EvaluationApi>({
      checkGuardrail: async ({ evaluatorType }) => ({
        status: "evaluated",
        result: results.find(({ checkType }) => checkType === evaluatorType)!.result,
      }),
    }),
  });
  return service.check({
    projectId: PROJECT_ID,
    guardrailIds: results.map(({ checkType }) => `gr-${checkType}`),
    direction,
    content: { output: QUOTED, chunk: QUOTED },
  });
}

describe("what a guardrail's refusal says", () => {
  describe.each(ANSWER_DIRECTIONS)("when a guardrail refuses an answer (%s)", (direction) => {
    /** @scenario "a refused answer is not quoted in its refusal" */
    it.each(RESULTS)("names the guardrail and not what $kind wrote", async (row) => {
      const answer = await check({ results: [row], direction });

      expect(answer).toEqual({
        status: "evaluated",
        verdict: {
          decision: "block",
          reason: `Guardrail "Policy ${row.checkType}" blocked the answer`,
          modified_content: null,
          policies_triggered: [`gr-${row.checkType}`],
          failed_open: [],
        },
      });
    });

    /** @scenario "a refused answer is not quoted in its refusal" */
    it.each(NO_VERDICTS)("does not repeat the text of an evaluator that $kind", ({ result }) => {
      for (const failureMode of ["FAIL_CLOSED", "FAIL_OPEN"]) {
        const verdict = guardrailVerdictOf({
          guardrail: { id: "gr-1", name: "Policy", failureMode, usesMonitor: false },
          checkType: "acme/new_evaluator",
          direction,
          result,
        });

        expect(verdict.reason).toContain('Guardrail "Policy"');
        expect(JSON.stringify(verdict)).not.toContain(QUOTED);
      }
    });
  });

  describe("when several guardrails refuse an answer", () => {
    /** @scenario "a refused answer is not quoted in its refusal" */
    it("names each of them", async () => {
      const answer = await check({ results: RESULTS.slice(0, 2), direction: "response" });

      expect(answer).toMatchObject({
        verdict: {
          reason:
            'Guardrail "Policy langevals/basic" blocked the answer; Guardrail "Policy langevals/llm_judge" blocked the answer',
        },
      });
    });
  });

  describe("when a guardrail refuses a request", () => {
    /** @scenario "a refused request keeps the evaluator's reason" */
    it.each(RESULTS)("gives the caller the reason of $kind", async (row) => {
      const answer = await check({ results: [row], direction: "request" });

      expect(answer).toMatchObject({
        verdict: { decision: "block", reason: "details" in row.result && row.result.details },
      });
    });
  });
});
