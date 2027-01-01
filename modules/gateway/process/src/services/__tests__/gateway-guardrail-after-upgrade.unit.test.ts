/**
 * @vitest-environment node
 * A guardrail made on a monitor, checked before and after the upgrade moves the project's retired
 * evaluators, with the real monitor and evaluator modules over memory.
 * @see modules/gateway/specs/gateway-guardrail-evaluators.feature
 */
import type { EvaluationApi, GuardrailCheckInput } from "@langwatch/evaluation-contract";
import { evaluatorOverMemory } from "@langwatch/evaluator-process/testing";
import { monitorSchema } from "@langwatch/monitor-contract";
import { monitorsOverMemory } from "@langwatch/monitor-process/testing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { guardrailEvaluatorsWith } from "../../__tests__/support/guardrail-evaluators.fixture.ts";
import { MemoryGatewayGuardrailRepository } from "../../repositories/memory/memory.gateway-guardrail.repository.ts";
import { MemoryGatewayStore } from "../../repositories/memory/memory.gateway.store.ts";
import { GatewayGuardrailEvaluationService } from "../gateway-guardrail-evaluation.service.ts";

const PROJECT_ID = "project-1";
const EVALUATOR_ID = "ev-1";
const SAVED_AT = new Date("2026-12-01T00:00:00.000Z");
const caller = { type: "user", id: "user_ada" } as const;

/** A fail-closed guardrail on the monitor of a check whose keys were never set up. */
async function guardrailOn(checkType: string) {
  const evaluators = evaluatorOverMemory({ isSaas: true });
  const of = { projectId: PROJECT_ID, caller };
  await evaluators.create({
    ...of,
    id: EVALUATOR_ID,
    name: "Safety",
    type: "evaluator",
    config: { evaluatorType: "langevals/llm_boolean", settings: { prompt: "Is it polite?" } },
  });
  // Only an earlier release could create one that names a retired id.
  const config = { evaluatorType: checkType, settings: {} };
  await evaluators.update({ ...of, id: EVALUATOR_ID, data: { config } });

  const monitor = monitorSchema.parse({
    id: "mon-1",
    projectId: PROJECT_ID,
    experimentId: null,
    evaluatorId: EVALUATOR_ID,
    checkType,
    name: "Safety",
    slug: "safety",
    executionMode: "AS_GUARDRAIL",
    enabled: true,
    preconditions: [],
    parameters: {},
    mappings: null,
    sample: 1,
    level: "trace",
    threadIdleTimeout: null,
    createdAt: SAVED_AT,
    updatedAt: SAVED_AT,
    query: null,
  });
  const monitors = monitorsOverMemory({ evaluators, seed: [{ ...monitor, evaluator: null }] });

  const store = MemoryGatewayStore.create();
  store.guardrails.set("gr-1", {
    id: "gr-1",
    projectId: PROJECT_ID,
    name: "Safety",
    description: null,
    evaluatorId: EVALUATOR_ID,
    evaluatorLabel: null,
    variables: null,
    usesMonitor: true,
    direction: "PRE",
    failureMode: "FAIL_CLOSED",
    createdById: null,
    updatedById: null,
    archivedAt: null,
    createdAt: SAVED_AT,
    updatedAt: SAVED_AT,
  });
  const ran: GuardrailCheckInput[] = [];
  const service = GatewayGuardrailEvaluationService.create({
    repository: MemoryGatewayGuardrailRepository.create(store),
    guardrailEvaluators: guardrailEvaluatorsWith({ evaluators }),
    monitors,
    evaluations: createApiFixture<EvaluationApi>({
      isPiiGuardrailSwitchedOff: async () => false,
      checkGuardrail: async (input) => {
        ran.push(input);
        return { status: "evaluated", result: { status: "skipped", details: "No keys are set." } };
      },
    }),
  });
  const check = async () => {
    const answer = await service.check({
      projectId: PROJECT_ID,
      guardrailIds: ["gr-1"],
      direction: "request",
      content: { messages: "hello" },
    });
    return "verdict" in answer ? answer.verdict : answer;
  };
  const upgrade = () => monitors.moveTenantRetiredEvaluators({ tenantId: "organization-1" });
  return { check, ran, upgrade };
}

describe("a guardrail made on a monitor, after the upgrade moved the project's checks", () => {
  /** @scenario "A guardrail made on a monitor keeps letting calls through when its check never judged" */
  it.each([
    "azure/content_safety",
    "azure/jailbreak",
    "azure/prompt_injection",
    "openai/moderation",
  ])("lets the call through on %s, whose keys were never set up", async (checkType) => {
    const { check, ran, upgrade } = await guardrailOn(checkType);
    const before = await check();
    expect(before).toMatchObject({ decision: "allow" });

    for (const pass of ["first", "second"]) {
      await expect(upgrade(), pass).resolves.toMatchObject({ status: "finalized" });
      await expect(check(), pass).resolves.toEqual(before);
    }
    expect(ran.map(({ evaluatorType }) => evaluatorType)).toEqual(Array(3).fill(checkType));
  });
});
