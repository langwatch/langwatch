/**
 * One Playground run: Cloud and both release flags or refused, the project's managed key, one
 * paid-only door call, the latency timed and the door's own cost shown (ADR-272).
 * Spec: modules/gateway/specs/langwatch-models-playground.feature
 */
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import { MODEL_CREDITS_FLAG } from "@langwatch/enterprise-billing-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { GatewayVirtualKeyRecord, PlaygroundRunInput } from "@langwatch/gateway-contract";
import type { InstantEvalJudgeApi } from "@langwatch/instant-eval-judge-contract";
import {
  LANGWATCH_DECISION_MODEL_ID,
  LANGWATCH_PII_MODEL_ID,
} from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import type { LangwatchModelsDoorAnswer } from "../../rules/langwatch-models-door-refusals.rules.ts";
import { LANGWATCH_MODELS_RELEASE_FLAG } from "../langwatch-models-door-key.service.ts";
import { LangwatchModelsDoorService } from "../langwatch-models-door.service.ts";
import { LangwatchModelsPlaygroundService } from "../langwatch-models-playground.service.ts";
import { modelCreditsNotReleased } from "./langwatch-models-payer.fixture.ts";

const PROJECT_ID = "project-1";
const ORGANIZATION_ID = "org-1";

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
}: {
  isSaas?: boolean;
  flags?: Record<string, boolean>;
  door?: Door;
  clock?: number[];
} = {}) {
  const answer = vi.fn<Door["answer"]>(async () => PII_ANSWER);
  const doorUsed = door ?? createApiFixture<Door>({ answer });
  const isEnabled = vi.fn<FeatureFlagApi["isEnabled"]>(async (flag) => flags[flag] ?? false);
  const ensureForProjectInternal = vi.fn(
    async (input: { id: string; organizationId: string; projectId: string }) =>
      ({ id: input.id }) as GatewayVirtualKeyRecord,
  );
  let tick = 0;
  const playground = LangwatchModelsPlaygroundService.create({
    door: doorUsed,
    managedKeys: { ensureForProjectInternal },
    projects: createApiFixture<ProjectApi>({ findOrganizationId: async () => ORGANIZATION_ID }),
    featureFlags: createApiFixture<FeatureFlagApi>({ isEnabled }),
    isSaas,
    now: () => clock[Math.min(tick++, clock.length - 1)] ?? 0,
  });
  return { playground, answer, isEnabled, ensureForProjectInternal };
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
});
