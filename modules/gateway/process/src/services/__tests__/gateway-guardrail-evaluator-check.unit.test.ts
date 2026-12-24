/**
 * @vitest-environment node
 * Checking a call with a guardrail that names its evaluator and label itself.
 * @see modules/gateway/specs/gateway-guardrail-evaluators.feature
 */
import type { EvaluationApi, GuardrailCheckInput } from "@langwatch/evaluation-contract";
import type { GatewayGuardrailResource } from "@langwatch/gateway-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  codeEvaluator,
  decisionJudge,
  evaluatorsOf,
  guardrailEvaluatorsWith,
  llmJudge,
  type SeededEvaluator,
} from "../../__tests__/support/guardrail-evaluators.fixture.ts";
import { MemoryGatewayGuardrailRepository } from "../../repositories/memory/memory.gateway-guardrail.repository.ts";
import { MemoryGatewayStore } from "../../repositories/memory/memory.gateway.store.ts";
import type { GuardrailCheckContent } from "../../rules/gateway-guardrail-variables.rules.ts";
import { GatewayGuardrailEvaluationService } from "../gateway-guardrail-evaluation.service.ts";

const PROJECT_ID = "project-1";
const REPLY = { messages: "what is my balance?", output: "It is 10." };

/** One guardrail on `evaluator`, checked once; `ran` holds what evaluation was asked to run. */
function checkerOf({
  evaluator,
  guardrail = {},
  hangs = false,
}: {
  evaluator: SeededEvaluator;
  guardrail?: Partial<GatewayGuardrailResource>;
  hangs?: boolean;
}) {
  const ran: GuardrailCheckInput[] = [];
  const store = MemoryGatewayStore.create();
  const row: GatewayGuardrailResource = {
    id: "gr-1",
    projectId: PROJECT_ID,
    name: "Guardrail",
    description: null,
    evaluatorId: "ev-1",
    evaluatorLabel: null,
    variables: { input: "input" },
    usesMonitor: false,
    direction: "PRE",
    failureMode: "FAIL_CLOSED",
    createdById: null,
    updatedById: null,
    archivedAt: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...guardrail,
  };
  store.guardrails.set(row.id, row);
  const service = GatewayGuardrailEvaluationService.create({
    repository: MemoryGatewayGuardrailRepository.create(store),
    guardrailEvaluators: guardrailEvaluatorsWith({
      evaluators: evaluatorsOf({ "ev-1": evaluator }),
    }),
    monitors: createApiFixture<MonitorApi>(
      row.usesMonitor
        ? {
            listEnabledGuardrailMonitors: async () => [
              { id: "mon-1", evaluatorId: "ev-1", checkType: "judge", parameters: {} },
            ],
          }
        : {},
    ),
    evaluations: createApiFixture<EvaluationApi>({
      checkGuardrail: async (input) => {
        ran.push(input);
        if (hangs) {
          await new Promise((resolve) =>
            input.signal?.addEventListener("abort", resolve, { once: true }),
          );
          return { status: "stopped", by: "cancelled" };
        }
        return { status: "evaluated", result: { status: "processed", passed: true } };
      },
    }),
  });
  const check = (content: GuardrailCheckContent = { messages: "hello" }) =>
    service.check({
      projectId: PROJECT_ID,
      guardrailIds: [row.id],
      direction: row.direction === "PRE" ? "request" : "response",
      content,
    });
  return { check, ran };
}

const FAILURE_MODES = [
  ["FAIL_CLOSED", "block"],
  ["FAIL_OPEN", "allow"],
] as const;

describe("GatewayGuardrailEvaluationService on a guardrail that names its evaluator", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** @scenario "The check runs the evaluator version at the label" */
  it("runs the version at the label with its settings and number", async () => {
    const { check, ran } = checkerOf({
      evaluator: { versions: [decisionJudge, llmJudge], labels: { production: 1 } },
      guardrail: { evaluatorLabel: "production" },
    });

    await expect(check()).resolves.toMatchObject({ verdict: { decision: "allow" } });

    expect(ran).toMatchObject([
      {
        evaluatorId: "ev-1",
        evaluatorType: "langevals/llm_boolean",
        evaluatorVersion: 1,
        settings: { prompt: "is it polite?" },
        data: { input: "hello", output: "" },
      },
    ]);
  });

  /** @scenario "A label moved to a slow engine stops the guardrail by its failure mode" */
  it.each(FAILURE_MODES)(
    "does not run a label that moved to an LLM judge, %s",
    async (failureMode, decision) => {
      const { check, ran } = checkerOf({
        evaluator: { versions: [decisionJudge, llmJudge], labels: { production: 2 } },
        guardrail: { evaluatorLabel: "production", failureMode },
      });

      await expect(check()).resolves.toMatchObject({ verdict: { decision } });
      expect(ran).toEqual([]);
    },
  );

  /** @scenario "An archived evaluator stops the guardrail by its failure mode" */
  it.each(FAILURE_MODES)(
    "does not run an archived evaluator, %s",
    async (failureMode, decision) => {
      const { check, ran } = checkerOf({
        evaluator: { versions: [decisionJudge], isArchived: true },
        guardrail: { failureMode },
      });

      await expect(check()).resolves.toMatchObject({ verdict: { decision } });
      expect(ran).toEqual([]);
    },
  );

  /** @scenario "A code evaluator reads the variables the guardrail maps" */
  it("gives a code evaluator the call and the variables mapped onto it", async () => {
    const { check, ran } = checkerOf({
      evaluator: { versions: [codeEvaluator] },
      guardrail: { variables: { question: "input" } },
    });

    await check();

    expect(ran).toMatchObject([
      {
        data: { input: "hello" },
        mappings: { mapping: { question: { source: "input" } } },
      },
    ]);
  });

  /** @scenario "A judge after the model call reads the request only when its input is mapped" */
  it.each([
    [
      { input: "input", output: "output" },
      { input: REPLY.messages, output: REPLY.output },
    ],
    [{ output: "output" }, { input: "", output: REPLY.output }],
  ] as const)("reads what %j maps after the model call", async (variables, data) => {
    const { check, ran } = checkerOf({
      evaluator: { versions: [decisionJudge] },
      guardrail: { direction: "POST", variables },
    });

    await check(REPLY);

    expect(ran).toMatchObject([{ data }]);
  });

  /** @scenario "A guardrail on a monitor reads only the reply after the model call" */
  it("leaves the input empty for a guardrail on a monitor", async () => {
    const { check, ran } = checkerOf({
      evaluator: { versions: [decisionJudge] },
      guardrail: { direction: "POST", variables: null, usesMonitor: true },
    });

    await check(REPLY);

    expect(ran).toMatchObject([{ data: { input: "", output: REPLY.output } }]);
  });

  /** @scenario "A slow evaluator follows the guardrail's failure mode" */
  it.each([
    ["FAIL_CLOSED", { status: "deadline_exceeded" }],
    ["FAIL_OPEN", { status: "evaluated", verdict: { decision: "allow" } }],
  ] as const)("stops at the limit by the failure mode, %s", async (failureMode, expected) => {
    vi.useFakeTimers();
    const { check } = checkerOf({
      evaluator: { versions: [decisionJudge] },
      guardrail: { failureMode },
      hangs: true,
    });

    const answer = check();
    await vi.advanceTimersByTimeAsync(800);

    await expect(answer).resolves.toMatchObject(expected);
  });
});
