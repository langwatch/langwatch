import {
  type HostedCaller,
  hostedClassifyAnswerSchema,
} from "@langwatch/enterprise-connect-contract";
import {
  ConnectLicenseRequiredError,
  connectUsageAnswerSchema,
  ConnectServiceNotEntitledError,
  type ConnectService,
  type ContractTerms,
  type LicensingApi,
} from "@langwatch/enterprise-licensing-contract";
import { ValidationError } from "@langwatch/handled-error";
import {
  type InstantEvalJudgement,
  InstantEvalJudgeStoppedError,
  type InstantEvalLateSpend,
} from "@langwatch/instant-eval-judge-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal, type Instant } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import type { ConnectSpendEntry } from "../connect-spend-buffer.service.ts";
import type { HostedJudge } from "../hosted-services.service.ts";
import { HostedServicesService } from "../hosted-services.service.ts";
import type { HostedBudgetUsage } from "../hosted-usage-reader.service.ts";

const NOW: Instant = Temporal.Instant.from("2026-01-01T00:00:00.000Z");

const CALLER: HostedCaller = {
  virtualKeyId: "vk-managed",
  organizationId: "org-acme",
  projectId: "project-hidden",
};

const QUESTION = { id: "q1", kind: "boolean" as const, instructions: "Is it polite?" };

/** Licensing's answer for a key: one active licence with its services, or none. */
type ManagedKeyLicence = { services: ConnectService[] };

const TERMS: ContractTerms = {
  commitUsdCents: 100_000,
  maximumUsdCents: 100_000,
  overageEnabled: false,
  services: ["instant_evals"],
  termEndsAt: "2027-01-01T00:00:00Z",
  termStartsAt: "2025-12-01T00:00:00Z",
};

class RecordingJudge implements HostedJudge {
  readonly seen: { projectId: string; organizationId: string | undefined; text: string }[] = [];
  readonly signals: (AbortSignal | undefined)[] = [];

  constructor(
    private readonly judgement: InstantEvalJudgement | Error,
    private readonly late?: InstantEvalLateSpend,
  ) {}

  async classify(
    input: Parameters<HostedJudge["classify"]>[0],
    signal?: AbortSignal,
  ): Promise<InstantEvalJudgement> {
    const { projectId, organizationId, text } = input;
    this.seen.push({ projectId, organizationId, text });
    if (this.late) input.onLateSpend(this.late);
    this.signals.push(signal);
    if (this.judgement instanceof Error) throw this.judgement;
    return this.judgement;
  }

  priceOf({ inputTokens, costNanoUsd }: { inputTokens: number; costNanoUsd?: number }) {
    const costUsd =
      costNanoUsd === undefined ? (inputTokens / 1_000_000) * 0.042 : costNanoUsd / 1e9;
    return { costUsd, priceUsd: costUsd * 1.3 };
  }
}

function budget(overrides: Partial<HostedBudgetUsage> = {}): HostedBudgetUsage {
  return {
    id: "budget-contract",
    scope: "organization",
    window: "manual",
    limitUsd: 1000,
    spentUsd: 120,
    onBreach: "block",
    periodStartedAt: Temporal.Instant.from("2025-12-01T00:00:00.000Z"),
    isContract: true,
    ...overrides,
  };
}

function harness(options: {
  /** The keys licensing holds an active licence for; every key does when not named. */
  licences?: Record<string, ManagedKeyLicence>;
  judgement?: InstantEvalJudgement | Error;
  /** A send the judge gave up on, whose cost came later. */
  late?: InstantEvalLateSpend;
  budgets?: HostedBudgetUsage[];
  spendAvailable?: boolean;
  terms?: ContractTerms;
}) {
  const spend: ConnectSpendEntry[] = [];
  const judge = new RecordingJudge(
    options.judgement ?? { verdicts: [], inputTokens: 1_000_000, isTextTruncated: false },
    options.late,
  );
  const caps: { organizationId: string; capUsdCents: number }[] = [];
  const service = HostedServicesService.create({
    licenses: createApiFixture<LicensingApi>({
      findManagedKeyLicense: async ({ virtualKeyId }) => {
        if (!options.licences) return [{ services: ["instant_evals"] }];
        const licence = options.licences[virtualKeyId];
        return licence ? [licence] : [];
      },
      getContractTerms: async () => options.terms ?? TERMS,
    }),
    judge,
    spend: { add: (entry) => void spend.push(entry) },
    usage: {
      read: async () => ({
        budgets: options.budgets ?? [budget()],
        spendAvailable: options.spendAvailable ?? true,
        readAt: NOW,
      }),
    },
    contractBudgets: {
      setCap: async (input) => {
        caps.push(input);
        return { capUsdCents: input.capUsdCents, maximumUsdCents: TERMS.maximumUsdCents };
      },
    },
  });
  return { service, spend, judge, caps };
}

describe("HostedServicesService.classify", () => {
  /** @scenario "The customer is charged the list rate and never sees the provider cost" */
  it("charges the list rate and never states the provider cost", async () => {
    const { service, spend } = harness({});

    const answer = await service.classify({
      caller: CALLER,
      payload: { text: "hello", questions: [QUESTION] },
    });

    expect(answer.charged_usd).toBeCloseTo(0.042 * 1.3, 10);
    expect(answer).not.toHaveProperty("cost_usd");
    expect(spend[0]?.costUsd).toBeCloseTo(0.042, 10);
    expect(spend[0]?.priceUsd).toBeCloseTo(0.042 * 1.3, 10);
  });

  /** @scenario "A connected install receives the original shortening evidence" */
  it("returns the original fitting from the judged text without changing the charge", async () => {
    const { service, spend } = harness({
      judgement: {
        verdicts: [{ questionId: "q1", probability: 0.9 }],
        inputTokens: 13_500,
        isTextTruncated: true,
        textFitting: { originalTokens: 100_000, fittedTokens: 13_500 },
      },
    });

    const answer = await service.classify({
      caller: CALLER,
      payload: { text: "hello", questions: [QUESTION] },
    });

    expect(answer).toMatchObject({
      verdicts: [{ questionId: "q1", probability: 0.9 }],
      input_tokens: 13_500,
      is_text_truncated: true,
      text_fitting: { original_tokens: 100_000, fitted_tokens: 13_500 },
    });
    expect(hostedClassifyAnswerSchema.parse(answer)).toEqual(answer);
    expect(answer.charged_usd).toBeCloseTo((13_500 / 1_000_000) * 0.042 * 1.3, 10);
    expect(spend).toHaveLength(1);
  });

  it("does not invent fitting when another routed leg was truncated but the verdict has no fitting", async () => {
    const { service } = harness({
      judgement: {
        verdicts: [{ questionId: "q1", probability: 0.9 }],
        inputTokens: 13_500,
        isTextTruncated: true,
      },
    });

    const answer = await service.classify({
      caller: CALLER,
      payload: { text: "hello", questions: [QUESTION] },
    });

    expect(answer.is_text_truncated).toBe(true);
    expect(answer).not.toHaveProperty("text_fitting");
  });

  /** @scenario "A hosted judgement that was routed is charged at the summed cost of its calls" */
  it("charges a routed judgement its calls' summed cost at the markup", async () => {
    const { service, spend } = harness({
      judgement: {
        verdicts: [],
        inputTokens: 1_000_000,
        costNanoUsd: 115_500_000,
        isTextTruncated: false,
      },
    });

    const answer = await service.classify({
      caller: CALLER,
      payload: { text: "hello", questions: [QUESTION] },
    });

    expect(answer.charged_usd).toBeCloseTo(0.1155 * 1.3, 10);
    expect(spend[0]?.costUsd).toBeCloseTo(0.1155, 10);
  });

  /** @scenario "A hosted judgement that was routed is metered whatever way it ends" */
  it("meters a send the judge gave up on, at its cost and the markup", async () => {
    const { service, spend } = harness({
      judgement: { verdicts: [], inputTokens: 0, isTextTruncated: false },
      late: { inputTokens: 500, outputTokens: 900, costNanoUsd: 2_000_000 },
    });

    await service.classify({
      caller: CALLER,
      payload: { text: "hello", questions: [QUESTION] },
    });

    expect(spend).toHaveLength(1);
    expect(spend[0]?.costUsd).toBeCloseTo(0.002, 10);
    expect(spend[0]?.priceUsd).toBeCloseTo(0.002 * 1.3, 10);
  });

  /** @scenario "A hosted judgement that was routed is metered whatever way it ends" */
  it("meters the calls a stopped routed judgement had paid for, and still throws the stop", async () => {
    const stop = new InstantEvalJudgeStoppedError({
      inputTokens: 2_000,
      costNanoUsd: 1_000_000,
      cause: new Error("the install hung up"),
    });
    const { service, spend } = harness({ judgement: stop });

    await expect(
      service.classify({ caller: CALLER, payload: { text: "hello", questions: [QUESTION] } }),
    ).rejects.toBe(stop);
    expect(spend).toHaveLength(1);
    expect(spend[0]).toMatchObject({ virtualKeyId: "vk-managed", inputTokens: 2_000 });
    expect(spend[0]?.costUsd).toBeCloseTo(0.001, 10);
  });

  /** @scenario "A hosted judgement that was routed is metered whatever way it ends" */
  it("meters a routed cost that names no input tokens", async () => {
    const { service, spend } = harness({
      judgement: { verdicts: [], inputTokens: 0, costNanoUsd: 1_000_000, isTextTruncated: false },
    });

    await service.classify({ caller: CALLER, payload: { text: "hello", questions: [QUESTION] } });

    expect(spend).toHaveLength(1);
  });

  /** @scenario "A connected customer is governed by its contract budget, not the free allowance" */
  it("judges for a customer far past any free allowance while its contract budget has headroom", async () => {
    const { service, judge } = harness({ budgets: [budget({ spentUsd: 900, limitUsd: 1000 })] });

    await expect(
      service.classify({ caller: CALLER, payload: { text: "hello", questions: [QUESTION] } }),
    ).resolves.toMatchObject({ input_tokens: 1_000_000 });
    expect(judge.seen).toHaveLength(1);
  });

  /** @scenario A hosted judgement stops when the calling install hangs up */
  it("hands the judge the signal of the call it was given", async () => {
    const { service, judge } = harness({});
    const hangUp = new AbortController();

    await service.classify({
      caller: CALLER,
      payload: { text: "hello", questions: [QUESTION] },
      signal: hangUp.signal,
    });

    expect(judge.signals).toEqual([hangUp.signal]);
  });

  /** @scenario Each license gets its own managed key */
  it("meters each install's spend under its own managed key, both on the one organization", async () => {
    const { service, spend } = harness({
      licences: {
        "vk-managed": { services: ["instant_evals"] },
        "vk-second": { services: ["instant_evals"] },
      },
    });
    const second: HostedCaller = { ...CALLER, virtualKeyId: "vk-second" };

    for (const caller of [CALLER, second]) {
      await service.classify({ caller, payload: { text: "hello", questions: [QUESTION] } });
    }

    expect(spend.map((entry) => entry.virtualKeyId)).toEqual(["vk-managed", "vk-second"]);
    expect(new Set(spend.map((entry) => entry.projectId))).toEqual(new Set(["project-hidden"]));
  });

  /** @scenario "A license without the entitlement is refused" */
  it("refuses a license the service is not part of, judging nothing", async () => {
    const { service, spend, judge } = harness({
      licences: { "vk-managed": { services: ["managed_models"] } },
    });

    await expect(
      service.classify({ caller: CALLER, payload: { text: "hello", questions: [QUESTION] } }),
    ).rejects.toBeInstanceOf(ConnectServiceNotEntitledError);
    expect(judge.seen).toEqual([]);
    expect(spend).toEqual([]);
  });

  /** @scenario "A judge that skips reports the reason and costs nothing" */
  it("reports the skip reason and meters nothing", async () => {
    const { service, spend } = harness({
      judgement: {
        verdicts: [],
        skippedReason: "classifier_rate_limited",
        inputTokens: 0,
        isTextTruncated: false,
      },
    });

    const answer = await service.classify({
      caller: CALLER,
      payload: { text: "hello", questions: [QUESTION] },
    });

    expect(answer.skipped_reason).toBe("classifier_rate_limited");
    expect(spend).toEqual([]);
  });

  /** @scenario "Judged text is not stored" */
  it("meters token counts and cost only, never the judged text", async () => {
    const { service, spend } = harness({});

    await service.classify({
      caller: CALLER,
      payload: { text: "a private sentence", questions: [QUESTION] },
    });

    expect(Object.keys(spend[0] ?? {}).toSorted()).toEqual([
      "costUsd",
      "inputTokens",
      "priceUsd",
      "projectId",
      "virtualKeyId",
    ]);
  });

  it("refuses a payload that is not a classify request", async () => {
    const { service } = harness({});

    await expect(
      service.classify({ caller: CALLER, payload: { text: "", questions: [] } }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("judges for the key itself when the caller names no project", async () => {
    const { service, judge } = harness({});

    await service.classify({
      caller: { ...CALLER, projectId: null },
      payload: { text: "hello", questions: [QUESTION] },
    });

    expect(judge.seen[0]?.projectId).toBe("vk-managed");
    expect(judge.seen[0]?.organizationId).toBe(CALLER.organizationId);
  });
});

describe("HostedServicesService.usage", () => {
  /** @scenario The install parses the usage answer it is given */
  it("answers a body the install's own usage schema parses, contract and budgets included", async () => {
    const { service } = harness({});

    const answer = await service.usage({ caller: CALLER });
    const parsed = connectUsageAnswerSchema.safeParse(answer);

    expect(parsed.success).toBe(true);
    expect(parsed.data?.contract).not.toBeNull();
    expect(parsed.data?.budgets).not.toEqual([]);
  });

  /** @scenario "A connected install reads its usage" */
  it("states what was spent, the cap, what remains and the entitled services", async () => {
    const { service } = harness({});

    const answer = await service.usage({ caller: CALLER });

    expect(answer.contract).toMatchObject({
      cap_usd: 1000,
      spent_usd: 120,
      remaining_usd: 880,
      commit_usd: 1000,
      period_started_at: "2025-12-01T00:00:00Z",
    });
    expect(answer.services).toEqual(["instant_evals"]);
  });

  /** @scenario "A virtual key reads its usage too" */
  it("answers a plain virtual key with its budgets and no entitled services", async () => {
    const { service } = harness({ licences: {} });

    const answer = await service.usage({ caller: CALLER });

    expect(answer.services).toEqual([]);
    expect(answer.contract).toBeNull();
    expect(answer.budgets).toHaveLength(1);
  });

  /** @scenario "Usage says so when live spend is not available" */
  it("marks spend unavailable rather than reporting zero", async () => {
    const { service } = harness({
      spendAvailable: false,
      budgets: [budget({ spentUsd: null })],
    });

    const answer = await service.usage({ caller: CALLER });

    expect(answer.spend_available).toBe(false);
    expect(answer.contract?.spent_usd).toBeNull();
    expect(answer.contract?.remaining_usd).toBeNull();
  });

  /** @scenario "Usage without any budget reports no cap" */
  it("reports no contract where the organization has no budget", async () => {
    const { service } = harness({ budgets: [] });

    const answer = await service.usage({ caller: CALLER });

    expect(answer.contract).toBeNull();
    expect(answer.budgets).toEqual([]);
  });
});

describe("HostedServicesService.setBudget", () => {
  /** @scenario "A virtual key cannot change a budget through this route" */
  it("refuses a caller that holds no license", async () => {
    const { service } = harness({ licences: {} });

    await expect(
      service.setBudget({ caller: CALLER, payload: { cap_usd: 500 } }),
    ).rejects.toBeInstanceOf(ConnectLicenseRequiredError);
  });

  /** @scenario "A cap that is not a positive amount is refused" */
  it("refuses a cap that is not a positive amount", async () => {
    const { service } = harness({});

    await expect(
      service.setBudget({ caller: CALLER, payload: { cap_usd: 0 } }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  /** @scenario A customer lowers its own cap */
  it("moves the cap to the cent and answers the maximum it may reach", async () => {
    const { service, caps } = harness({});

    const answer = await service.setBudget({ caller: CALLER, payload: { cap_usd: 250.5 } });

    expect(caps).toEqual([{ organizationId: "org-acme", capUsdCents: 25_050 }]);
    expect(answer).toEqual({ cap_usd: 250.5, maximum_cap_usd: 1000 });
  });

  /** @scenario "A caller whose key has no active licence reads usage without a contract and cannot set a cap" */
  it("answers usage with no contract and refuses the cap where licensing names no active licence", async () => {
    const { service, caps } = harness({ licences: {} });

    const usage = await service.usage({ caller: CALLER });

    expect(usage.contract).toBeNull();
    expect(usage.services).toEqual([]);
    await expect(
      service.setBudget({ caller: CALLER, payload: { cap_usd: 500 } }),
    ).rejects.toMatchObject({ code: "connect_license_required" });
    expect(caps).toEqual([]);
  });
});
