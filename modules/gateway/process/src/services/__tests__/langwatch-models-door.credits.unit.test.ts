/**
 * The models door asks billing who pays before the judge runs (ADR-252 decisions 3 and 7):
 * credits_required, credits_exhausted, a retry when unreadable, and today's path with the flag off.
 * Specs: specs/ai-gateway/credits-required.feature, specs/ai-gateway/credits-exhausted.feature
 */
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import {
  type BillingApi,
  MODEL_CREDITS_FLAG,
  type ModelCallPayerRead,
} from "@langwatch/enterprise-billing-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type {
  InstantEvalJudgeAnswer,
  InstantEvalJudgeApi,
} from "@langwatch/instant-eval-judge-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  LangwatchModelsDoorService,
  type LangwatchModelsOperation,
} from "../langwatch-models-door.service.ts";
import { LangwatchModelsPayerService } from "../langwatch-models-payer.service.ts";

const ORGANIZATION_ID = "org-1";

function judged(): InstantEvalJudgeAnswer {
  return {
    outcome: "judged",
    judgement: {
      verdicts: [{ questionId: "q1", probability: 0.9 }],
      inputTokens: 600,
      isTextTruncated: false,
    },
    priceUsd: 0.0001,
  };
}

const NEVER_BOUGHT: ModelCallPayerRead = { payer: "none", balanceNanoUsd: 0, hasPurchased: false };
const SPENT: ModelCallPayerRead = { payer: "none", balanceNanoUsd: 0, hasPurchased: true };
const WITH_CREDITS: ModelCallPayerRead = {
  payer: "credits",
  balanceNanoUsd: 5_000_000_000,
  hasPurchased: true,
};

function doorOver({
  released = true,
  modelsApiReleased = true,
  payers = [WITH_CREDITS],
}: {
  released?: boolean;
  /** release_langwatch_models_api for the organisation. */
  modelsApiReleased?: boolean;
  /** Billing's answers in turn; the last one repeats. */
  payers?: ModelCallPayerRead[];
} = {}) {
  let nowMs = Date.UTC(2026, 11, 15, 12);
  const judge = vi.fn<InstantEvalJudgeApi["judge"]>(async () => judged());
  const redactPii = vi.fn<DataPrivacyApi["redactPii"]>(async (input) => ({
    text: input.text,
    entities: [],
    usage: { characters: input.text.length, costUsd: 0 },
  }));
  const isEnabled = vi.fn<FeatureFlagApi["isEnabled"]>(async () => released);
  const isModelsApiReleased = vi.fn(
    async (_input: { organizationId: string }) => modelsApiReleased,
  );
  let asked = 0;
  const getModelCallPayer = vi.fn<BillingApi["getModelCallPayer"]>(async () => {
    const answer = payers[Math.min(asked, payers.length - 1)];
    asked += 1;
    if (answer === undefined) throw new Error("no payer scripted");
    return answer;
  });
  const door = LangwatchModelsDoorService.create({
    judge: createApiFixture<InstantEvalJudgeApi>({ judge }),
    pii: createApiFixture<DataPrivacyApi>({ redactPii }),
    payer: LangwatchModelsPayerService.create({
      featureFlags: createApiFixture<FeatureFlagApi>({ isEnabled }),
      billing: createApiFixture<BillingApi>({ getModelCallPayer }),
      now: () => nowMs,
    }),
    isInstantRouted: async () => false,
    isModelsApiReleased,
    licenceOf: async () => "none" as const,
  });
  const call = (
    operation: LangwatchModelsOperation,
    payload: unknown,
    virtualKeyId = "vk-models-project-1",
  ) =>
    door.answer({
      operation,
      raw: JSON.stringify({
        virtual_key_id: virtualKeyId,
        organization_id: ORGANIZATION_ID,
        project_id: "project-1",
        payload,
      }),
    });
  return {
    call,
    judge,
    redactPii,
    isEnabled,
    isModelsApiReleased,
    getModelCallPayer,
    advance: (ms: number) => {
      nowMs += ms;
    },
  };
}

const SYSTEM_ONE = {
  model: "langwatch/instant-preview",
  text: "Thanks so much for your help!",
  questions: [{ id: "q1", kind: "yes_no", question: "Is the reply polite?" }],
};

const DECISIONS = {
  model: "langwatch/instant-preview",
  input: "Can the deploy agent read the production database password?",
  questions: [{ type: "predicate", name: "q1", instructions: "Does the requester back it?" }],
};

function codeOf(answered: { body: unknown }): string | undefined {
  return (answered.body as { error?: { code?: string } }).error?.code;
}

describe("the LangWatch models door with release_model_credits on", () => {
  describe("given an organisation that never bought credits and is not usage-billed", () => {
    /** @scenario "A System One call before any credit purchase is refused with credits_required" */
    it("refuses System One with 402 credits_required and never asks the judge", async () => {
      const { call, judge } = doorOver({ payers: [NEVER_BOUGHT] });

      const answered = await call("systemone", SYSTEM_ONE);

      expect(answered.status).toBe(402);
      expect(codeOf(answered)).toBe("credits_required");
      expect(judge).not.toHaveBeenCalled();
    });

    /** @scenario "A Decisions call before any credit purchase is refused with credits_required" */
    it("refuses Decisions with 402 credits_required and never asks the judge", async () => {
      const { call, judge } = doorOver({ payers: [NEVER_BOUGHT] });

      const answered = await call("decisions", DECISIONS);

      expect(answered.status).toBe(402);
      expect(codeOf(answered)).toBe("credits_required");
      expect(judge).not.toHaveBeenCalled();
    });

    /** @scenario "The free Instant Evals allowance never pays for an API call" */
    it("refuses even though the judge would still admit the call under its free allowance", async () => {
      const { call, judge, getModelCallPayer } = doorOver({ payers: [NEVER_BOUGHT] });

      const answered = await call("systemone", SYSTEM_ONE);

      expect(codeOf(answered)).toBe("credits_required");
      expect(getModelCallPayer).toHaveBeenCalledWith({ organizationId: ORGANIZATION_ID });
      expect(judge).not.toHaveBeenCalled();
    });
  });

  describe("given an organisation whose credits are all spent", () => {
    /** @scenario "A call after the credits ran out is refused with credits_exhausted" */
    it("refuses with 402 credits_exhausted and never asks the judge", async () => {
      const { call, judge } = doorOver({ payers: [SPENT] });

      const answered = await call("systemone", SYSTEM_ONE);

      expect(answered.status).toBe(402);
      expect(codeOf(answered)).toBe("credits_exhausted");
      expect(judge).not.toHaveBeenCalled();
    });
  });

  describe("given an organisation with credits left", () => {
    /** @scenario "A paid model call never draws the free Instant Evals allowance" */
    it("asks the judge to bill it as a model call", async () => {
      const { call, judge } = doorOver();

      const answered = await call("systemone", SYSTEM_ONE);

      expect(answered.status).toBe(200);
      expect(judge).toHaveBeenCalledWith(expect.objectContaining({ billedAs: "model_call" }));
    });

    /** @scenario "A paying answer is kept for a minute" */
    it("asks billing once for two calls within a minute", async () => {
      const { call, getModelCallPayer, advance } = doorOver();

      await call("systemone", SYSTEM_ONE);
      advance(59_000);
      await call("decisions", DECISIONS);

      expect(getModelCallPayer).toHaveBeenCalledTimes(1);
    });
  });

  describe("given a refusal, then a purchase", () => {
    /** @scenario "A refusal is asked again soon, so a purchase is honoured quickly" */
    it("asks billing again eleven seconds later and answers the call", async () => {
      const { call, getModelCallPayer, advance } = doorOver({ payers: [SPENT, WITH_CREDITS] });

      expect(codeOf(await call("systemone", SYSTEM_ONE))).toBe("credits_exhausted");
      advance(11_000);
      const answered = await call("systemone", SYSTEM_ONE);

      expect(answered.status).toBe(200);
      expect(getModelCallPayer).toHaveBeenCalledTimes(2);
    });
  });

  describe("given a usage-billed organisation with no credits", () => {
    /** @scenario "A usage-billed organisation with no credits is answered and billed monthly" */
    it("answers and bills it as a model call", async () => {
      const { call, judge } = doorOver({
        payers: [{ payer: "monthly_bill", balanceNanoUsd: 0, hasPurchased: false }],
      });

      const answered = await call("systemone", SYSTEM_ONE);

      expect(answered.status).toBe(200);
      expect(judge).toHaveBeenCalledWith(expect.objectContaining({ billedAs: "model_call" }));
    });

    /** @scenario "A usage-billed organisation at $0 goes on to the monthly bill" */
    it("answers once its credits are spent", async () => {
      const { call } = doorOver({
        payers: [{ payer: "monthly_bill", balanceNanoUsd: 0, hasPurchased: true }],
      });

      expect((await call("systemone", SYSTEM_ONE)).status).toBe(200);
    });
  });

  describe("given billing cannot read the balance of an organisation that is not usage-billed", () => {
    /** @scenario "A balance that cannot be read refuses with a retry and charges nothing" */
    it("answers 503 hosted_service_unavailable and never asks the judge", async () => {
      const { call, judge } = doorOver({
        payers: [{ payer: "unknown", balanceNanoUsd: null, hasPurchased: true }],
      });

      const answered = await call("systemone", SYSTEM_ONE);

      expect(answered.status).toBe(503);
      expect(codeOf(answered)).toBe("hosted_service_unavailable");
      expect(judge).not.toHaveBeenCalled();
    });
  });

  describe("given billing that has not answered when the door's deadline passes", () => {
    afterEach(() => vi.useRealTimers());

    /** @scenario "A payer read that outlasts the call's deadline refuses with a retry" */
    it("answers 503 hosted_service_unavailable and never asks the judge", async () => {
      vi.useFakeTimers();
      const { call, judge, getModelCallPayer } = doorOver();
      getModelCallPayer.mockImplementationOnce(() => new Promise(() => {}));

      const answering = call("systemone", SYSTEM_ONE);
      await vi.advanceTimersByTimeAsync(75_000);
      const answered = await answering;

      expect(answered.status).toBe(503);
      expect(codeOf(answered)).toBe("hosted_service_unavailable");
      expect(judge).not.toHaveBeenCalled();
    });
  });

  describe("given a release read that has not answered when the door's deadline passes", () => {
    afterEach(() => vi.useRealTimers());

    /** @scenario "A release read that outlasts the call's deadline refuses with a retry" */
    it("answers 503 hosted_service_unavailable and never asks the payer or the judge", async () => {
      vi.useFakeTimers();
      const { call, judge, getModelCallPayer, isModelsApiReleased } = doorOver();
      isModelsApiReleased.mockImplementationOnce(() => new Promise(() => {}));

      const answering = call("systemone", SYSTEM_ONE, "vk-customer");
      await vi.advanceTimersByTimeAsync(75_000);
      const answered = await answering;

      expect([answered.status, codeOf(answered)]).toEqual([503, "hosted_service_unavailable"]);
      expect(getModelCallPayer).not.toHaveBeenCalled();
      expect(judge).not.toHaveBeenCalled();
    });
  });

  describe("given billing that takes 20 seconds to answer", () => {
    afterEach(() => vi.useRealTimers());

    /** @scenario "The judge gets only what is left of the call's deadline" */
    it("stops the judge 55 seconds after asking it, 75 seconds after the call came in", async () => {
      vi.useFakeTimers();
      const { call, judge, getModelCallPayer } = doorOver();
      getModelCallPayer.mockImplementationOnce(
        () => new Promise((resolve) => setTimeout(() => resolve(WITH_CREDITS), 20_000)),
      );
      judge.mockImplementationOnce(
        ({ signal }) =>
          new Promise((_, reject) =>
            signal?.addEventListener("abort", () => reject(signal.reason)),
          ),
      );

      const answering = call("systemone", SYSTEM_ONE);
      await vi.advanceTimersByTimeAsync(20_000);
      const signal = judge.mock.calls[0]?.[0].signal;
      await vi.advanceTimersByTimeAsync(54_999);
      expect(signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const answered = await answering;

      expect(signal?.aborted).toBe(true);
      expect(answered.status).toBe(503);
    });
  });

  describe("given an install off LangWatch Cloud", () => {
    it("goes on to the judge as before, billed as a model call", async () => {
      const { call, judge } = doorOver({
        payers: [{ payer: "licence", balanceNanoUsd: null, hasPurchased: false }],
      });

      expect((await call("systemone", SYSTEM_ONE)).status).toBe(200);
      expect(judge).toHaveBeenCalledTimes(1);
    });
  });

  describe("when a PII call comes in", () => {
    /** @scenario "PII calls keep their own Strict payer" */
    it("does not ask the model call payer", async () => {
      const { call, getModelCallPayer, redactPii } = doorOver({ payers: [NEVER_BOUGHT] });

      const answered = await call("pii-redact", { text: "Call me on 555-0100" });

      expect(answered.status).toBe(200);
      expect(redactPii).toHaveBeenCalledTimes(1);
      expect(getModelCallPayer).not.toHaveBeenCalled();
    });
  });
});

describe("the LangWatch models door with release_model_credits off", () => {
  /** @scenario "With release_model_credits off a model call is admitted as before" */
  it("never asks billing and lets the judge check its free allowance", async () => {
    const { call, judge, isEnabled, getModelCallPayer } = doorOver({
      released: false,
      payers: [NEVER_BOUGHT],
    });

    const answered = await call("systemone", SYSTEM_ONE);

    expect(answered.status).toBe(200);
    expect(isEnabled).toHaveBeenCalledWith(MODEL_CREDITS_FLAG, {
      kind: "organization",
      organizationId: ORGANIZATION_ID,
    });
    expect(getModelCallPayer).not.toHaveBeenCalled();
    expect(judge.mock.calls[0]?.[0]).not.toHaveProperty("billedAs");
  });
});

describe("the LangWatch models door on a call from a LangWatch API key", () => {
  /** @scenario "A LangWatch API key's call charges its budgets as before" */
  it("names no virtual key on the judge call, so the project's managed key is not charged", async () => {
    const door = doorOver({ payers: [WITH_CREDITS] });

    await door.call("systemone", SYSTEM_ONE, "lwm_project-1");

    expect(door.judge).toHaveBeenCalledTimes(1);
    expect(door.judge.mock.calls[0]?.[0]).not.toHaveProperty("virtualKeyId");
  });
});

describe("the LangWatch models door on a call from a virtual key", () => {
  describe("given an organisation with prepaid credits", () => {
    /** @scenario "The organisation's payer pays a virtual key's call" */
    it("asks the payer for the organisation and bills the call as a model call", async () => {
      const door = doorOver({ payers: [WITH_CREDITS] });

      const answered = await door.call("systemone", SYSTEM_ONE, "vk-customer");

      expect(answered.status).toBe(200);
      expect(door.getModelCallPayer).toHaveBeenCalledWith(
        expect.objectContaining({ organizationId: ORGANIZATION_ID }),
      );
      expect(door.judge).toHaveBeenCalledWith(expect.objectContaining({ billedAs: "model_call" }));
    });

    /** @scenario "The door hands the key's id to the judge" */
    it("names the key's id on the judge call, so its spend charges the key's budgets", async () => {
      const door = doorOver({ payers: [WITH_CREDITS] });

      await door.call("systemone", SYSTEM_ONE, "vk-customer");

      expect(door.judge).toHaveBeenCalledWith(
        expect.objectContaining({ virtualKeyId: "vk-customer" }),
      );
    });
  });

  describe("given an organisation without the LangWatch models release", () => {
    /** @scenario "A virtual key's call is refused while its organisation has no LangWatch models" */
    it("refuses System One and Decisions with model_not_allowed and never asks the judge", async () => {
      const door = doorOver({ modelsApiReleased: false });

      const systemOne = await door.call("systemone", SYSTEM_ONE, "vk-customer");
      const decisions = await door.call("decisions", DECISIONS, "vk-customer");

      expect([systemOne.status, codeOf(systemOne)]).toEqual([400, "model_not_allowed"]);
      expect([decisions.status, codeOf(decisions)]).toEqual([400, "model_not_allowed"]);
      expect(door.judge).not.toHaveBeenCalled();
      expect(door.getModelCallPayer).not.toHaveBeenCalled();
    });
  });
});
