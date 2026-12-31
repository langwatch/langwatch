/**
 * @vitest-environment node
 * What a refusal says. Every kind of evaluator writes its own text about what it judged, and each
 * is run here with an answer it quotes.
 * Spec: specs/ai-gateway/guardrail-check-endpoint.feature
 */
import { PII_CHECK_REFUSAL_TEXTS } from "@langwatch/data-privacy-contract";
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

import { MemoryGatewayGuardrailRepository } from "../../repositories/memory/memory.gateway-guardrail.repository.ts";
import { MemoryGatewayStore } from "../../repositories/memory/memory.gateway.store.ts";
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
/** The results that hold no verdict, and what the guardrail says of each. */
const NO_VERDICTS: { kind: string; reason: string; result: SingleEvaluationResult }[] = [
  {
    kind: "errors",
    reason:
      'Guardrail "Policy acme/judge" could not run (evaluator_error). The evaluator returned an error.',
    result: {
      status: "error",
      error_type: "Error",
      details: `could not parse ${QUOTED}`,
      traceback: [QUOTED],
    },
  },
  {
    kind: "skips",
    reason: 'Guardrail "Policy acme/judge" did not judge the call',
    result: { status: "skipped", details: `Nothing to judge in ${QUOTED}` },
  },
  {
    kind: "gives no pass, fail, score or label",
    reason: 'Guardrail "Policy acme/judge" got no pass, fail, score or label from its evaluator',
    result: { status: "processed", details: QUOTED },
  },
];

const STORED: Record<GuardrailWireDirection, GatewayGuardrailDirection> = {
  request: "PRE",
  response: "POST",
  stream_chunk: "STREAM_CHUNK",
};
const ANSWER_DIRECTIONS = ["response", "stream_chunk"] as const;
const ALLOWED = {
  decision: "allow",
  reason: null,
  modified_content: null,
  policies_triggered: [],
  failed_open: [],
};

function check({
  results,
  direction,
  usesMonitor = false,
}: {
  results: { checkType: string; result: SingleEvaluationResult }[];
  direction: GuardrailWireDirection;
  usesMonitor?: boolean;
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
      usesMonitor,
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
    guardrailEvaluators: {
      readForCheck: async ({ evaluatorId }) => ({
        kind: "runs",
        run: {
          evaluatorId,
          checkType: evaluatorId,
          settings: {},
          workflowId: null,
          evaluatorVersion: null,
          verdictEngine: null,
        },
      }),
    },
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
  describe.each(ANSWER_DIRECTIONS)("when a guardrail checks an answer (%s)", (direction) => {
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

    /** @scenario "an answer that a monitor's evaluator skips goes through without a reason" */
    it("lets it through without a reason when a monitor's evaluator skips", async () => {
      const result: SingleEvaluationResult = { status: "skipped", details: QUOTED };
      const answer = await check({
        results: [{ checkType: "acme/judge", result }],
        direction,
        usesMonitor: true,
      });

      expect(answer).toEqual({ status: "evaluated", verdict: ALLOWED });
    });

    /** @scenario "PII detection that is not paid for keeps LangWatch's own text on an answer" */
    it("keeps LangWatch's own text when PII detection is not paid for", async () => {
      const details = PII_CHECK_REFUSAL_TEXTS.price_not_accepted;
      const answer = await check({
        results: [{ checkType: PII_DETECTION_EVALUATOR, result: { status: "skipped", details } }],
        direction,
      });

      const failed_open = [{ id: `gr-${PII_DETECTION_EVALUATOR}`, reason: details }];
      expect(answer).toEqual({
        status: "evaluated",
        verdict: { ...ALLOWED, reason: details, failed_open },
      });
    });
  });

  describe("when a fail-closed guardrail has no verdict on an answer", () => {
    /** @scenario "an answer without a verdict is refused without the evaluator's text" */
    it.each(NO_VERDICTS)("refuses it with its own reason when the evaluator $kind", async (row) => {
      const answer = await check({
        results: [{ checkType: "acme/judge", result: row.result }],
        direction: "response",
      });

      expect(answer).toEqual({
        status: "evaluated",
        verdict: {
          decision: "block",
          no_verdict: true,
          reason: row.reason,
          modified_content: null,
          policies_triggered: ["gr-acme/judge"],
          failed_open: [],
        },
      });
    });
  });

  describe("when a guardrail has no verdict on a streamed chunk", () => {
    /** @scenario "a streamed chunk without a verdict goes through without the evaluator's text" */
    it.each(NO_VERDICTS)("lets it through with its own reason when it $kind", async (row) => {
      const answer = await check({
        results: [{ checkType: "acme/judge", result: row.result }],
        direction: "stream_chunk",
      });

      const failed_open = [{ id: "gr-acme/judge", reason: row.reason }];
      expect(answer).toEqual({
        status: "evaluated",
        verdict: { ...ALLOWED, reason: row.reason, failed_open },
      });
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
