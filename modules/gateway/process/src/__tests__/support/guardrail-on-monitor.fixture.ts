/**
 * A guardrail made on a monitor whose evaluator names an older check, over the real monitor and
 * evaluator modules in memory, and the upgrade that moves it.
 * @see modules/gateway/specs/gateway-guardrail-evaluators.feature
 */
import type { EvaluationApi } from "@langwatch/evaluation-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import type {
  GatewayGuardrailDirection,
  GatewayGuardrailVariables,
  GuardrailWireDirection,
} from "@langwatch/gateway-contract";
import { monitorSchema } from "@langwatch/monitor-contract";
import { monitorsOverMemory } from "@langwatch/monitor-process/testing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";

import { MemoryGatewayGuardrailRepository } from "../../repositories/memory/memory.gateway-guardrail.repository.ts";
import { MemoryGatewayStore } from "../../repositories/memory/memory.gateway.store.ts";
import {
  type GuardrailCheckContent,
  GUARDRAIL_STORED_DIRECTION,
} from "../../rules/gateway-guardrail-variables.rules.ts";
import type { GuardrailCheckVerdict } from "../../rules/gateway-guardrail-verdict.rules.ts";
import { GatewayGuardrailEvaluationService } from "../../services/gateway-guardrail-evaluation.service.ts";
import { guardrailEvaluatorsWith } from "./guardrail-evaluators.fixture.ts";

const PROJECT_ID = "project-1";
const EVALUATOR_ID = "ev-1";
const SAVED_AT = new Date("2026-12-01T00:00:00.000Z");
const of = { projectId: PROJECT_ID, caller: { type: "user", id: "user_ada" } } as const;

export type CheckedSide = Exclude<GuardrailWireDirection, "stream_chunk">;
export type FailureMode = "FAIL_CLOSED" | "FAIL_OPEN";
type JudgeConfig = { evaluatorType: string; settings: Record<string, unknown> };
type SavedJudge = JudgeConfig & { failOn?: readonly string[] | undefined };

const idOf = ({ side, failureMode }: { side: CheckedSide; failureMode: FailureMode }) =>
  `gr-${side}-${failureMode}`;

/** One guardrail for each side and failure mode, on the one monitor or naming its evaluator. */
function guardrailsWith(
  variables: GatewayGuardrailVariables | null,
): MemoryGatewayGuardrailRepository {
  const store = MemoryGatewayStore.create();
  for (const side of ["request", "response"] as const) {
    const direction: GatewayGuardrailDirection = GUARDRAIL_STORED_DIRECTION[side];
    for (const failureMode of ["FAIL_CLOSED", "FAIL_OPEN"] as const) {
      const id = idOf({ side, failureMode });
      store.guardrails.set(id, {
        id,
        projectId: PROJECT_ID,
        name: "Safety",
        description: null,
        evaluatorId: EVALUATOR_ID,
        evaluatorLabel: null,
        variables,
        usesMonitor: variables === null,
        direction,
        failureMode,
        createdById: null,
        updatedById: null,
        archivedAt: null,
        createdAt: SAVED_AT,
        updatedAt: SAVED_AT,
      });
    }
  }
  return MemoryGatewayGuardrailRepository.create(store);
}

export async function guardrailOnMonitor({
  checkType,
  evaluators,
  checkGuardrail,
  variables = null,
}: {
  checkType: string;
  /** What a guardrail that names its evaluator maps; null for one made on the monitor. */
  variables?: GatewayGuardrailVariables | null;
  evaluators: EvaluatorApi;
  checkGuardrail: EvaluationApi["checkGuardrail"];
}) {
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
  const service = GatewayGuardrailEvaluationService.create({
    repository: guardrailsWith(variables),
    guardrailEvaluators: guardrailEvaluatorsWith({ evaluators }),
    monitors,
    evaluations: createApiFixture<EvaluationApi>({
      isPiiGuardrailSwitchedOff: async () => false,
      checkGuardrail,
    }),
  });

  /** What the gateway answers a call whose text on the checked side is a plain greeting. */
  const check = async ({
    side = "request",
    failureMode = "FAIL_CLOSED",
  }: { side?: CheckedSide; failureMode?: FailureMode } = {}): Promise<GuardrailCheckVerdict> => {
    const content: GuardrailCheckContent =
      side === "request"
        ? { messages: "hello" }
        : { output: "Good morning.", ...(variables ? { messages: "" } : {}) };
    const answer = await service.check({
      projectId: PROJECT_ID,
      guardrailIds: [idOf({ side, failureMode })],
      direction: side,
      content,
    });
    if (answer.status !== "evaluated") throw new Error("the guardrail gave no verdict");
    return answer.verdict;
  };
  const upgrade = () => monitors.moveTenantRetiredEvaluators({ tenantId: "organization-1" });
  /** What the evaluator runs now: its type, the question of a judge and the answers that fail. */
  const saved = async (): Promise<SavedJudge> => {
    const evaluator = await evaluators.findById({ id: EVALUATOR_ID, projectId: PROJECT_ID });
    if (!evaluator) throw new Error("the evaluator was not saved");
    const { evaluatorType, settings } = evaluator.config as JudgeConfig;
    const { engine } = evaluator;
    const isJudge = engine?.kind === "llm_judge" || engine?.kind === "decision";
    return { evaluatorType, settings, failOn: isJudge ? engine.failOn : undefined };
  };
  /** A member saves other settings, such as another question. */
  const change = async ({ failOn, ...config }: SavedJudge) => {
    await evaluators.update({
      ...of,
      id: EVALUATOR_ID,
      data: { config },
      ...(failOn ? { failOn } : {}),
    });
  };
  /** A member rewords the judge's question, which still reads the same fields. */
  const rewordQuestion = async (others: Record<string, unknown> = {}) => {
    const { evaluatorType, settings } = await saved();
    const prompt = `${String(settings.prompt)}\nBe strict.`;
    await change({ evaluatorType, settings: { ...settings, prompt, ...others } });
  };
  return { check, upgrade, saved, change, rewordQuestion };
}
