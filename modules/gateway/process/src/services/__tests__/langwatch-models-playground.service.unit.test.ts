/**
 * One Playground run: Cloud and both release flags or refused, the project's managed key, one
 * paid-only door call, the latency timed and the door's own cost shown (ADR-276).
 * Spec: modules/gateway/specs/langwatch-models-playground.feature
 */
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import { MODEL_CREDITS_FLAG } from "@langwatch/enterprise-billing-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import {
  budgetAppliesToProvider,
  type GatewayApi,
  type GatewayBudgetCheckResult,
  type GatewayVirtualKeyRecord,
  type PlaygroundRunInput,
} from "@langwatch/gateway-contract";
import type { InstantEvalJudgeApi } from "@langwatch/instant-eval-judge-contract";
import {
  LANGWATCH_DECISION_MODEL_ID,
  LANGWATCH_PII_MODEL_ID,
} from "@langwatch/model-provider-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { MemoryGatewayModelsOrgLimitRepository } from "../../repositories/memory/memory.gateway-models-org-limit.repository.ts";
import type { LangwatchModelsDoorAnswer } from "../../rules/langwatch-models-door-refusals.rules.ts";
import { LANGWATCH_MODELS_RELEASE_FLAG } from "../langwatch-models-door-key.service.ts";
import { LangwatchModelsDoorService } from "../langwatch-models-door.service.ts";
import { LangwatchModelsPlaygroundService } from "../langwatch-models-playground.service.ts";
import { modelCreditsNotReleased } from "./langwatch-models-payer.fixture.ts";

const PROJECT_ID = "project-1";
const ORGANIZATION_ID = "org-1";
const TEAM_ID = "team-1";

const WITHIN_BUDGET: GatewayBudgetCheckResult = {
  decision: "allow",
  warnings: [],
  blockReason: null,
  blockedBy: [],
  scopes: [],
};

function spentBudget(scope: string): GatewayBudgetCheckResult {
  return {
    decision: "hard_block",
    warnings: [],
    blockReason: `Budget exceeded for scope=${scope} window=month`,
    blockedBy: [
      {
        budgetId: `budget-${scope}`,
        scope,
        scopeId: `${scope}-1`,
        window: "month",
        limitUsd: "0.0001",
        spentUsd: "0.000337",
      },
    ],
    scopes: [],
  };
}

const PII_RUN: PlaygroundRunInput = {
  projectId: PROJECT_ID,
  model: LANGWATCH_PII_MODEL_ID,
  mode: "pii",
  text: "Ana, ana@example.com",
};

const DECISION_RUN: PlaygroundRunInput = {
  projectId: PROJECT_ID,
  model: LANGWATCH_DECISION_MODEL_ID,
  mode: "decision",
  text: "Sure, call me on 555-0100.",
  question: "Does the reply share a phone number?",
};

const PII_ANSWER: LangwatchModelsDoorAnswer = {
  status: 200,
  headers: { "x-langwatch-route": "pii" },
  body: {
    text: "[PERSON], [EMAIL]",
    entities: [{ type: "PERSON", start: 0, end: 3, score: 0.99 }],
    usage: { characters: 20, cost_usd: 0.00001 },
  },
};

function refused(status: 402 | 403 | 413 | 422 | 429 | 503, code: string) {
  return { status, body: { error: { type: code, code, message: `refused ${code}` } } } as const;
}

type Door = Pick<LangwatchModelsDoorService, "answer">;

function playgroundOver({
  isSaas = true,
  flags = { [LANGWATCH_MODELS_RELEASE_FLAG]: true, [MODEL_CREDITS_FLAG]: true },
  door,
  clock = [1_000, 1_250],
  budget = async () => WITHIN_BUDGET,
  requestsPerMinute = 600,
  modelsOrgLimit = MemoryGatewayModelsOrgLimitRepository.create(),
  organizationId = ORGANIZATION_ID,
  precheckTimeoutMs,
}: {
  isSaas?: boolean;
  flags?: Record<string, boolean>;
  door?: Door;
  clock?: number[];
  budget?: GatewayApi["checkBudget"];
  requestsPerMinute?: number;
  modelsOrgLimit?: Pick<MemoryGatewayModelsOrgLimitRepository, "count">;
  organizationId?: string;
  precheckTimeoutMs?: number;
} = {}) {
  const answer = vi.fn<Door["answer"]>(async () => PII_ANSWER);
  const doorUsed = door ?? createApiFixture<Door>({ answer });
  const isEnabled = vi.fn<FeatureFlagApi["isEnabled"]>(async (flag) => flags[flag] ?? false);
  const ensureForProjectInternal = vi.fn(
    async (input: { id: string; organizationId: string; projectId: string }) =>
      ({ id: input.id }) as GatewayVirtualKeyRecord,
  );
  const checkBudget = vi.fn<GatewayApi["checkBudget"]>(budget);
  const { logger, lines } = createTestLogger();
  let tick = 0;
  const playground = LangwatchModelsPlaygroundService.create({
    door: doorUsed,
    managedKeys: { ensureForProjectInternal },
    projects: {
      findSpendAttribution: async () => ({ organizationId, teamId: TEAM_ID }),
    },
    featureFlags: createApiFixture<FeatureFlagApi>({ isEnabled }),
    budgets: createApiFixture<GatewayApi>({ checkBudget }),
    modelsOrgLimit: { requestsPerMinute, counter: modelsOrgLimit },
    ...(precheckTimeoutMs === undefined ? {} : { precheckTimeoutMs }),
    logger,
    isSaas,
    now: () => clock[Math.min(tick++, clock.length - 1)] ?? 0,
  });
  return { playground, answer, isEnabled, ensureForProjectInternal, checkBudget, lines };
}

describe("LangwatchModelsPlaygroundService.run", () => {
  describe("given a run off LangWatch cloud", () => {
    it("refuses models_playground_not_enabled before any flag or model is asked", async () => {
      const { playground, answer, isEnabled } = playgroundOver({ isSaas: false });

      await expect(playground.run(PII_RUN)).rejects.toMatchObject({
        code: "models_playground_not_enabled",
        httpStatus: 403,
      });
      expect(isEnabled).not.toHaveBeenCalled();
      expect(answer).not.toHaveBeenCalled();
    });
  });

  describe("given release_langwatch_models_api off for the organisation", () => {
    it("refuses models_playground_not_enabled and never calls the door", async () => {
      const { playground, answer } = playgroundOver({
        flags: { [LANGWATCH_MODELS_RELEASE_FLAG]: false, [MODEL_CREDITS_FLAG]: true },
      });

      await expect(playground.run(PII_RUN)).rejects.toMatchObject({
        code: "models_playground_not_enabled",
      });
      expect(answer).not.toHaveBeenCalled();
    });
  });

  describe("given release_model_credits off for the organisation", () => {
    /** @scenario "With credits switched off a run is refused, never paid from the free allowance" */
    it("refuses models_playground_not_enabled and never calls the door", async () => {
      const { playground, answer, isEnabled } = playgroundOver({
        flags: { [LANGWATCH_MODELS_RELEASE_FLAG]: true, [MODEL_CREDITS_FLAG]: false },
      });

      await expect(playground.run(PII_RUN)).rejects.toMatchObject({
        code: "models_playground_not_enabled",
        httpStatus: 403,
      });
      expect(isEnabled).toHaveBeenCalledWith(MODEL_CREDITS_FLAG, {
        kind: "organization",
        organizationId: ORGANIZATION_ID,
      });
      expect(answer).not.toHaveBeenCalled();
    });
  });

  describe("given both flags read on but the door's payer still says not released", () => {
    it("is refused by the door's paid-only mode before the judge runs", async () => {
      const judge = vi.fn<InstantEvalJudgeApi["judge"]>();
      const door = LangwatchModelsDoorService.create({
        judge: createApiFixture<InstantEvalJudgeApi>({ judge }),
        pii: createApiFixture<DataPrivacyApi>({}, "data-privacy, not asked by a Decision run"),
        payer: modelCreditsNotReleased(),
        isInstantRouted: async () => false,
        isModelsApiReleased: async () => true,
        licenceOf: async () => "none" as const,
      });
      const { playground } = playgroundOver({ door });

      await expect(playground.run(DECISION_RUN)).rejects.toMatchObject({
        code: "models_playground_not_enabled",
        httpStatus: 403,
      });
      expect(judge).not.toHaveBeenCalled();
    });
  });

  describe("given a member on Cloud with both flags on", () => {
    it("runs under the project's managed key, asking the door in paid-only mode", async () => {
      const { playground, answer, ensureForProjectInternal } = playgroundOver();

      await playground.run(PII_RUN);

      expect(ensureForProjectInternal).toHaveBeenCalledWith({
        id: `lwm_${PROJECT_ID}`,
        organizationId: ORGANIZATION_ID,
        projectId: PROJECT_ID,
      });
      const asked = answer.mock.calls[0]?.[0];
      expect(asked?.operation).toBe("pii-redact");
      expect(asked?.paidOnly).toBe(true);
      expect(JSON.parse(asked?.raw ?? "{}")).toEqual({
        virtual_key_id: `lwm_${PROJECT_ID}`,
        organization_id: ORGANIZATION_ID,
        project_id: PROJECT_ID,
        payload: { text: "Ana, ana@example.com" },
      });
    });

    /** @scenario "The cost shown is the cost the credits paid" */
    it("shows the cost the door charged for the call and calls the door once", async () => {
      const { playground, answer } = playgroundOver();

      const result = await playground.run(PII_RUN);

      expect(result.costUsd).toBe(0.00001);
      expect(answer).toHaveBeenCalledTimes(1);
    });

    it("times the door call as the run's latency", async () => {
      const { playground } = playgroundOver({ clock: [1_000, 1_250] });

      const result = await playground.run(PII_RUN);

      expect(result.latencyMs).toBe(250);
    });

    it("asks the door afresh for each run", async () => {
      const { playground, answer } = playgroundOver();

      await playground.run(PII_RUN);
      await playground.run(PII_RUN);

      expect(answer).toHaveBeenCalledTimes(2);
    });
  });

  describe("given the door refuses the run", () => {
    it.each([
      { status: 402, code: "credits_required" },
      { status: 402, code: "credits_exhausted" },
      { status: 402, code: "pii_credits_required" },
      { status: 403, code: "pii_price_not_accepted" },
      { status: 413, code: "payload_too_large" },
      { status: 429, code: "rate_limited" },
      { status: 503, code: "hosted_service_unavailable" },
      { status: 422, code: "model_call_incomplete" },
    ] as const)("throws $code with the door's status $status", async ({ status, code }) => {
      const answer = vi.fn<Door["answer"]>(async () => refused(status, code));
      const { playground } = playgroundOver({ door: createApiFixture<Door>({ answer }) });

      await expect(playground.run(PII_RUN)).rejects.toMatchObject({ code, httpStatus: status });
      expect(answer).toHaveBeenCalledTimes(1);
    });

    it("throws models_playground_not_enabled when the door's paid-only mode refuses", async () => {
      const answer = vi.fn<Door["answer"]>(async () =>
        refused(403, "models_playground_not_enabled"),
      );
      const { playground } = playgroundOver({ door: createApiFixture<Door>({ answer }) });

      await expect(playground.run(DECISION_RUN)).rejects.toMatchObject({
        code: "models_playground_not_enabled",
        httpStatus: 403,
      });
    });
  });

  describe("given the model refused the text", () => {
    /** @scenario "A run the model refused asks for another model and says what it was charged" */
    it.each([
      ["was charged", { usage: { input_tokens: 900, output_tokens: 0, cost_usd: 0.0009 } }, 0.0009],
      ["had no charge", {}, undefined],
    ])(
      "says so on a run that %s, without the tips of a run cut short",
      async (_n, usage, costUsd) => {
        const door = {
          ...refused(422, "model_call_incomplete"),
          isTextRefused: true,
        } as const;
        const answer = vi.fn<Door["answer"]>(async () => ({
          ...door,
          body: { ...door.body, ...usage },
        }));
        const { playground } = playgroundOver({ door: createApiFixture<Door>({ answer }) });

        const error: unknown = await playground.run(DECISION_RUN).catch((e: unknown) => e);

        expect(error).toMatchObject({ code: "model_call_incomplete", httpStatus: 422 });
        expect(error).toHaveProperty("meta", {
          reason: "model_refused",
          ...(costUsd === undefined ? {} : { costUsd }),
        });
        expect(error).toMatchObject({ tips: [] });
      },
    );

    /** @scenario "A run the model refused asks for another model and says what it was charged" */
    it("says so for a Decision answer that leaves its question open", async () => {
      const answer = vi.fn<Door["answer"]>(async () => ({
        status: 200,
        headers: {},
        body: { model: LANGWATCH_DECISION_MODEL_ID, verdicts: [], usage: { cost_usd: 0.00002 } },
        isTextRefused: true,
      }));
      const { playground } = playgroundOver({ door: createApiFixture<Door>({ answer }) });

      await expect(playground.run(DECISION_RUN)).rejects.toMatchObject({
        code: "model_call_incomplete",
        meta: { costUsd: 0.00002, reason: "model_refused" },
      });
    });
  });

  describe("given the door answers a charged call the page cannot read", () => {
    it("throws model_call_incomplete naming the charged cost", async () => {
      const answer = vi.fn<Door["answer"]>(async () => ({
        status: 200,
        headers: {},
        body: { model: LANGWATCH_DECISION_MODEL_ID, verdicts: [], usage: { cost_usd: 0.00002 } },
      }));
      const { playground } = playgroundOver({ door: createApiFixture<Door>({ answer }) });

      await expect(playground.run(DECISION_RUN)).rejects.toMatchObject({
        code: "model_call_incomplete",
        httpStatus: 422,
        meta: { costUsd: 0.00002 },
      });
    });
  });

  describe("given a spent blocking budget on the project, its team or its organisation", () => {
    /** @scenario "A spent blocking budget on the project, team or organisation refuses the run" */
    it.each(["project", "team", "organization"])(
      "refuses budget_exceeded 402 naming the %s budget, and never calls the door",
      async (scope) => {
        const { playground, answer } = playgroundOver({ budget: async () => spentBudget(scope) });

        await expect(playground.run(DECISION_RUN)).rejects.toMatchObject({
          code: "budget_exceeded",
          httpStatus: 402,
          meta: { budget_id: `budget-${scope}`, budget_scope: scope, budget_window: "month" },
        });
        expect(answer).not.toHaveBeenCalled();
      },
    );

    it("asks the gateway's own check for the project's organisation, team and managed key", async () => {
      const { playground, checkBudget } = playgroundOver();

      await playground.run(PII_RUN);

      expect(checkBudget).toHaveBeenCalledWith({
        organizationId: ORGANIZATION_ID,
        teamId: TEAM_ID,
        projectId: PROJECT_ID,
        virtualKeyId: `lwm_${PROJECT_ID}`,
        principalUserId: null,
        providerKey: null,
        projectedCostUsd: 0,
      });
    });
  });

  describe("given a spent budget that does not bind a Playground run", () => {
    /** @scenario "A budget that does not bind the run never refuses it" */
    it.each(["attributed_user", "virtual_key", "principal"])(
      "a spent %s budget lets the run reach the door",
      async (scope) => {
        const { playground, answer } = playgroundOver({ budget: async () => spentBudget(scope) });

        await playground.run(PII_RUN);

        expect(answer).toHaveBeenCalledTimes(1);
      },
    );

    /** @scenario "A budget that does not bind the run never refuses it" */
    it("a spent budget on one provider lets the run reach the door", async () => {
      const providerBudget = { providerKey: "openai" };
      const { playground, answer } = playgroundOver({
        budget: async (input) =>
          budgetAppliesToProvider(providerBudget, input.providerKey)
            ? spentBudget("project")
            : WITHIN_BUDGET,
      });

      await playground.run(PII_RUN);

      expect(answer).toHaveBeenCalledTimes(1);
    });

    /** @scenario "A budget that does not bind the run never refuses it" */
    it("a budget that only warns lets the run reach the door", async () => {
      const { playground, answer } = playgroundOver({
        budget: async () => ({ ...WITHIN_BUDGET, decision: "soft_warn" }),
      });

      await playground.run(PII_RUN);

      expect(answer).toHaveBeenCalledTimes(1);
    });
  });

  describe("given the budget check cannot run", () => {
    /** @scenario "A budget check that cannot run does not stop the run" */
    it("logs it and lets the run reach the door, as the gateway's precheck does", async () => {
      const { playground, answer, lines } = playgroundOver({
        budget: async () => {
          throw new Error("clickhouse unreachable");
        },
      });

      await playground.run(PII_RUN);

      expect(answer).toHaveBeenCalledTimes(1);
      expect(lines.findLine("warn", "playground budget check failed")).toBeDefined();
    });

    /** @scenario "A budget check that cannot run does not stop the run" */
    it("lets the run reach the door when the check never answers, once the deadline passes", async () => {
      const { playground, answer, lines } = playgroundOver({
        budget: () => new Promise(() => undefined),
        precheckTimeoutMs: 20,
      });

      await playground.run(PII_RUN);

      expect(answer).toHaveBeenCalledTimes(1);
      expect(lines.findLine("warn", "playground budget check failed")).toBeDefined();
    });
  });

  describe("given the organisation's LangWatch models limit is 2 requests per minute", () => {
    /** @scenario "An organisation over its LangWatch models request limit is refused like an API call" */
    it("refuses the third run in the minute rate_limited 429 before the door, and spares another organisation", async () => {
      const counter = MemoryGatewayModelsOrgLimitRepository.create();
      const { playground, answer } = playgroundOver({
        requestsPerMinute: 2,
        modelsOrgLimit: counter,
      });

      await playground.run(PII_RUN);
      await playground.run(PII_RUN);
      const third = playground.run(PII_RUN);

      await expect(third).rejects.toMatchObject({ code: "rate_limited", httpStatus: 429 });
      await expect(third).rejects.toThrow(/2 requests per minute/);
      expect(answer).toHaveBeenCalledTimes(2);
      const other = playgroundOver({
        requestsPerMinute: 2,
        modelsOrgLimit: counter,
        organizationId: "org-2",
      });
      await other.playground.run(PII_RUN);
      expect(other.answer).toHaveBeenCalledTimes(1);
    });

    it("lets the run reach the door when the counter cannot answer, and logs it", async () => {
      const { playground, answer, lines } = playgroundOver({
        requestsPerMinute: 2,
        modelsOrgLimit: {
          count: async () => {
            throw new Error("redis connection is not ready");
          },
        },
      });

      await playground.run(PII_RUN);

      expect(answer).toHaveBeenCalledTimes(1);
      expect(lines.findLine("warn", "playground request limit could not be counted")).toBeDefined();
    });

    it("lets the run reach the door when the counter never answers, once the deadline passes", async () => {
      const { playground, answer, lines } = playgroundOver({
        requestsPerMinute: 2,
        modelsOrgLimit: { count: () => new Promise(() => undefined) },
        precheckTimeoutMs: 20,
      });

      await playground.run(PII_RUN);

      expect(answer).toHaveBeenCalledTimes(1);
      expect(lines.findLine("warn", "playground request limit could not be counted")).toBeDefined();
    });

    /** @scenario "A request limit of 0 turns the limit off for runs too" */
    it("with a limit of 0 lets every run through", async () => {
      const { playground, answer } = playgroundOver({ requestsPerMinute: 0 });

      for (let run = 0; run < 5; run++) await playground.run(PII_RUN);

      expect(answer).toHaveBeenCalledTimes(5);
    });
  });
});
