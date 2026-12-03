import {
  EMPTY_AUDIENCE,
  type PiiLevel,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";
import { type PiiRedactionSpendPricedEventData } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import { createTenantId } from "@langwatch/eventing";
import type { FeatureFlagApi, FeatureFlagTarget } from "@langwatch/feature-flag-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { OtlpSpan } from "@langwatch/otlp/trace-request";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  dataPrivacyTestGraph,
  dataPrivacyTestPlacement,
} from "../../app/__tests__/data-privacy.fixture.ts";
import { AwsPiiRedactionModelChannel } from "../../channels/aws.pii-redaction-model.channel.ts";
import { MemoryPiiModelChannel } from "../../channels/memory/memory.pii-model.channel.ts";
import {
  type PiiModelChannel,
  PiiRedactionModelError,
  type PiiRedactionModelOutcome,
  type PiiRedactionModelRequest,
} from "../../channels/pii-model.channel.ts";
import type { DataPrivacyProjectScopeRepository } from "../../repositories/data-privacy-project-scope.repository.ts";
import { MemoryDataPrivacyProjectScopeRepository } from "../../repositories/memory/memory.data-privacy-project-scope.repository.ts";
import {
  PII_MODEL_REDACTION_FAILED_EVENT,
  PII_REDACTION_MODEL_BREAKER_COOLDOWN_MS,
  PII_REDACTION_MODEL_FREE_FLAG,
  PII_REDACTION_MODEL_TIMEOUT_MS,
  type PiiModelRedactionFailure,
} from "../../rules/pii-redaction-model.rules.ts";
import { piiRedactionRequestIdKey } from "../../rules/pii-redaction-spend.rules.ts";
import { DataPrivacyProjectScopeService } from "../data-privacy-project-scope.service.ts";
import { OtlpSpanPiiRedactionService } from "../otlp-span-pii-redaction.service.ts";
import { PiiModelExchangeService } from "../pii-model-exchange.service.ts";
import {
  type PiiRedactionModelFailureLine,
  type PiiRedactionModelUsage,
  PiiRedactionModelService,
} from "../pii-redaction-model.service.ts";
import { PiiRedactionSpendService } from "../pii-redaction-spend.service.ts";

const PROJECT_ID = dataPrivacyTestGraph.projectId;
const ORGANIZATION_ID = dataPrivacyTestGraph.organizationId;

const metrics = {
  analysisCalled: () => void 0,
  analysisObserved: () => void 0,
  analysisFinished: () => void 0,
};

const anonymized = (text: string): PiiRedactionModelOutcome => ({
  kind: "detected",
  results: [{ status: "processed", raw_response: { anonymized: text } }],
});

/** The reason a clearing failed with, or `answered`; any other error is named as unexpected. */
const outcomeOf = (clearing: Promise<unknown>): Promise<string> =>
  clearing.then(
    () => "answered",
    (error: unknown) =>
      error instanceof Error && error.name === "PiiModelRedactionFailed" && "reason" in error
        ? String(error.reason)
        : `unexpected ${String(error)}`,
  );

/** The error a failed redaction step throws, matched by name and reason. */
const failedWith = (reason: PiiModelRedactionFailure) => ({
  name: "PiiModelRedactionFailed",
  reason,
});

/** Answers the configured probe, then never answers a real batch until it is aborted. */
const hangingModel: PiiModelChannel = {
  detect: (input: PiiRedactionModelRequest) =>
    input.texts.length === 0
      ? Promise.resolve({ kind: "detected", results: [] })
      : new Promise((_resolve, reject) => {
          input.signal.addEventListener("abort", () =>
            reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
          );
        }),
};

/** A Lambda client whose invoke never answers until its abort signal fires, as the SDK does. */
function hangingLambda() {
  const signals: AbortSignal[] = [];
  const lambda = {
    send: (_command: unknown, options: { abortSignal?: AbortSignal }) =>
      new Promise((_resolve, reject) => {
        const signal = options.abortSignal;
        if (!signal) return reject(new Error("invoke sent without an abort signal"));
        signals.push(signal);
        signal.addEventListener("abort", () => {
          const aborted = new Error("Request aborted");
          aborted.name = "AbortError";
          reject(aborted);
        });
      }),
  } as never;
  return {
    signals,
    channel: AwsPiiRedactionModelChannel.create({
      lambda,
      functionArn:
        "arn:aws:lambda:eu-central-1:123456789012:function:langwatch-pii-redaction-model-all:live",
    }),
  };
}

/** How the scripted model meets one batch. */
type ModelTurn =
  | { kind: "answer"; afterMs?: number }
  | { kind: "hang" }
  | { kind: "stall" }
  | { kind: "throttle" }
  | { kind: "refuse" };

/**
 * A model that meets each batch as its script says, as the Lambda channel would: a hang ends in
 * the SDK's AbortError at the time cap, a throttle in Lambda's TooManyRequestsException. A stall
 * ignores the abort and never settles.
 */
function scriptedModel(turns: ModelTurn[]) {
  const batches: string[][] = [];
  const channel: PiiModelChannel = {
    detect: (input: PiiRedactionModelRequest) => {
      if (input.texts.length === 0) return Promise.resolve({ kind: "detected", results: [] });
      batches.push([...input.texts]);
      const turn = turns.shift() ?? { kind: "answer" };
      if (turn.kind === "stall") return new Promise(() => void 0);
      return new Promise((resolve, reject) => {
        input.signal.addEventListener("abort", () => {
          const aborted = new Error("Request aborted");
          aborted.name = "AbortError";
          reject(aborted);
        });
        if (turn.kind === "answer") {
          const answer = () => resolve(anonymized("call <PERSON>"));
          if (turn.afterMs) setTimeout(answer, turn.afterMs);
          else answer();
        } else if (turn.kind === "throttle") {
          const throttled = new Error("Rate exceeded");
          throttled.name = "TooManyRequestsException";
          reject(throttled);
        } else if (turn.kind === "refuse") {
          reject(new PiiRedactionModelError("PII redaction model answered 500"));
        }
      });
    },
  };
  return { batches, channel };
}

/** One line the service logged: usage at info, a failed step at error. */
type LoggedLine = {
  level: "info" | "warn" | "error";
  fields: PiiRedactionModelUsage & Partial<PiiRedactionModelFailureLine>;
  message: string;
};

function setup({
  modelConfigured = true,
  free = false,
  freeFails = false,
  accepted = true,
  acceptanceFails = false,
  model,
  modelTimeoutMs = 60_000,
  selfHosted = false,
  planType = "ENTERPRISE",
  planSource = "license",
  planFails = false,
}: {
  modelConfigured?: boolean;
  /** On the free list: the model at a price of zero, with no acceptance needed. */
  free?: boolean;
  freeFails?: boolean;
  /** An organization admin accepted the model's price. */
  accepted?: boolean;
  acceptanceFails?: boolean;
  model?: PiiModelChannel;
  modelTimeoutMs?: number;
  selfHosted?: boolean;
  planType?: string;
  planSource?: string;
  planFails?: boolean;
} = {}) {
  const memoryModel = MemoryPiiModelChannel.create(
    modelConfigured ? { endpoint: "http://pii-redaction-model:8080" } : {},
  );

  const flagReads: { key: string; target: FeatureFlagTarget }[] = [];
  const freeList = { free };
  const featureFlags = createApiFixture<FeatureFlagApi>({
    isEnabled: async (key, target) => {
      flagReads.push({ key, target });
      if (key !== PII_REDACTION_MODEL_FREE_FLAG) throw new Error(`unexpected flag read: ${key}`);
      if (freeFails) throw new Error("flag store unreachable");
      return freeList.free;
    },
  });
  const freeListReads = () => flagReads.filter(({ key }) => key === PII_REDACTION_MODEL_FREE_FLAG);
  const setFree = (value: boolean) => {
    freeList.free = value;
  };

  const acceptanceReads: string[] = [];
  const organizations = createApiFixture<OrganizationApi>({
    isPiiRedactionModelAccepted: async ({ organizationId }) => {
      acceptanceReads.push(organizationId);
      if (acceptanceFails) throw new Error("database unreachable");
      return accepted;
    },
  });

  const planReads: string[] = [];
  const entitlements = createApiFixture<EntitlementApi>({
    getActivePlan: async ({ organizationId }) => {
      planReads.push(organizationId);
      if (planFails) throw new Error("licence store unreachable");
      return { planSource, type: planType, name: planType, free: planSource === "free" } as never;
    },
  });

  const placements = MemoryDataPrivacyProjectScopeRepository.create({
    projects: [dataPrivacyTestPlacement()],
  });
  const scopeReads: string[] = [];
  let scopeReadFails = false;
  const repository: DataPrivacyProjectScopeRepository = {
    find: async (input) => {
      scopeReads.push(input.projectId);
      if (scopeReadFails) {
        scopeReadFails = false;
        throw new Error("database unreachable");
      }
      return placements.find(input);
    },
  };
  const failNextScopeRead = () => {
    scopeReadFails = true;
  };

  const failures: PiiModelRedactionFailure[] = [];
  const held: number[] = [];
  const lines: LoggedLine[] = [];
  const priced: PiiRedactionSpendPricedEventData[] = [];
  const spend = PiiRedactionSpendService.create({
    requestIdKey: piiRedactionRequestIdKey("test-key-pepper"),
    recordSpendPriced: async (fact) => {
      priced.push(fact);
    },
  });
  const logged =
    (level: LoggedLine["level"]) =>
    (fields: object, message: string): void => {
      // A redaction batch never logs an evaluator check's line.
      if ("outcome" in fields)
        lines.push({ level, fields: fields as LoggedLine["fields"], message });
    };

  const service = PiiRedactionModelService.create({
    model: PiiModelExchangeService.create({
      channel: model ?? memoryModel,
      metrics,
      timeoutMs: modelTimeoutMs,
    }),
    featureFlags,
    organizations,
    scopes: DataPrivacyProjectScopeService.create({ repository }),
    selfHosted,
    entitlements,
    spend,
    metrics: {
      redactionFailed: (reason) => failures.push(reason),
      modelRepeatsHeld: (texts) => held.push(texts),
      evaluationFailed: () => {},
    },
    log: { info: logged("info"), warn: logged("warn"), error: logged("error") },
    now: () => Date.now(),
  });

  /** The batches the model was actually sent, leaving out the empty configured probe. */
  const sent = () => memoryModel.batches.filter((batch) => batch.texts.length > 0);
  const usage = () => lines.filter((line) => line.level === "info");
  const errors = () => lines.filter((line) => line.level === "error");

  return {
    service,
    memoryModel,
    flagReads,
    freeListReads,
    setFree,
    acceptanceReads,
    planReads,
    scopeReads,
    failNextScopeRead,
    sent,
    failures,
    held,
    lines,
    usage,
    errors,
    priced,
  };
}

const strictBatch = (
  { projectId }: { projectId: string | undefined } = { projectId: PROJECT_ID },
) => ({ texts: ["call Ana"], projectId });

/** A resolved policy at the given PII level, capturing every category. */
function policyAt({
  level,
  entities = [],
}: {
  level: PiiLevel;
  entities?: string[];
}): ResolvedDataPrivacy {
  const capture = () => ({ disposition: "capture" as const, audience: { ...EMPTY_AUDIENCE } });
  return {
    categories: { input: capture(), output: capture(), system: capture(), tools: capture() },
    pii: { level, entities, exceptPatterns: [] },
    secrets: { enabled: false, customPatterns: [] },
    customAttributes: [],
  };
}

function spanWith(value: string): OtlpSpan {
  return {
    traceId: "trace-1",
    spanId: "span-1",
    name: "llm",
    kind: 1,
    startTimeUnixNano: "1",
    endTimeUnixNano: "2",
    attributes: [{ key: "langwatch.input", value: { stringValue: value } }],
    events: [],
    links: [],
    status: {},
    droppedAttributesCount: 0,
    droppedEventsCount: 0,
    droppedLinksCount: 0,
  };
}

/** The whole redaction pass over the model service, its policy resolved as `resolve` says. */
function redactionUnder({
  model,
  resolve,
}: {
  model: PiiRedactionModelService;
  resolve: () => Promise<ResolvedDataPrivacy>;
}) {
  return OtlpSpanPiiRedactionService.create({
    model,
    isProduction: true,
    nativePolicyEnforced: true,
    piiRedactionMaxAttributeLength: 400_000,
    dataPrivacy: { getResolvedForProject: resolve },
  });
}

/** One span redacted at STRICT through the whole span pass; resolves to its stored input. */
async function redactSpanUnder(input: {
  model: PiiRedactionModelService;
  resolve: () => Promise<ResolvedDataPrivacy>;
  span?: OtlpSpan;
}) {
  const span = input.span ?? spanWith("call Ana");
  await redactionUnder(input).redactSpan({
    span,
    resource: null,
    piiRedactionLevel: "STRICT",
    tenantId: createTenantId(PROJECT_ID),
  });
  return span.attributes[0]?.value.stringValue;
}

describe("PiiRedactionModelService", () => {
  describe("when a long text comes back within ten minutes", () => {
    const prompt = `You help Ana Silva's team. ${"Answer politely and briefly. ".repeat(110)}`;
    const answered = (...texts: string[]): PiiRedactionModelOutcome => ({
      kind: "detected",
      results: texts.map((text) => ({ status: "processed", raw_response: { anonymized: text } })),
    });
    const batch = (message: string) => ({ ...strictBatch(), texts: [prompt, message] });

    /** @scenario "A long text sent again is cleared from the first answer, not sent to the model again" */
    it("sends only the new text, clears the repeat as first answered and prices the whole span", async () => {
      const { service, memoryModel, sent, priced } = setup();
      const clearedPrompt = prompt.replace("Ana Silva", "<PERSON>");
      memoryModel.answerWith(answered(clearedPrompt, "call <PERSON>"));
      await service.clear(batch("call Ana"));
      memoryModel.answerWith(answered("ask <PERSON>"));

      const second = await service.clear(batch("ask Rui"));

      expect(prompt.length).toBeGreaterThan(3_000);
      expect(sent().map((request) => request.texts)).toEqual([[prompt, "call Ana"], ["ask Rui"]]);
      expect(second).toEqual([prompt.replace("Ana Silva", "[PERSON]"), "ask [PERSON]"]);
      expect(priced.map((fact) => fact.characters)).toEqual([prompt.length + 8, prompt.length + 7]);
      memoryModel.answerWith(answered("ask <PERSON>"));
      await service.clear({ ...batch("ask Rui"), recordKey: "trace-1:span-1" });
      memoryModel.answerWith(answered("ask <PERSON>"));
      await service.clear({ ...batch("ask Rui"), recordKey: "trace-1:span-1" });
      expect(priced).toHaveLength(4);
      const [, , run, retry] = priced;
      expect(run?.requestId).toEqual(expect.any(String));
      expect(retry?.requestId).toBe(run?.requestId);
    });

    /** @scenario "A long text sent again is cleared from the first answer, not sent to the model again" */
    /** @scenario "A span whose every text is held is priced with no model call" */
    it("leaves one usage line per span, naming and counting the texts it held", async () => {
      const { service, memoryModel, sent, held, usage, priced } = setup();
      memoryModel.answerWith(answered(prompt, "call <PERSON>"));
      await service.clear(batch("call Ana"));
      memoryModel.answerWith(answered("ask <PERSON>"));
      await service.clear(batch("ask Rui"));
      await service.clear({ ...strictBatch(), texts: [prompt] });

      expect(
        usage().map((line) => [line.fields.outcome, line.fields.texts, line.fields.held]),
      ).toEqual([
        ["ok", 2, undefined],
        ["ok", 1, 1],
        ["held", 1, 1],
      ]);
      expect(usage()[2]?.fields).toMatchObject({ characters: prompt.length, durationMs: 0 });
      expect(held).toEqual([0, 1, 1]);
      expect(sent()).toHaveLength(2);
      expect(priced.at(-1)?.characters).toBe(prompt.length);
    });

    /** @scenario "A held text is reused only in the same scope and for ten minutes" */
    it("never reuses a text cleared for no entities where the strict entities apply", async () => {
      const { service, memoryModel, sent } = setup();
      memoryModel.answerWith(answered(prompt, "call Ana"));
      await service.clear({ ...batch("call Ana"), entities: [] });
      memoryModel.answerWith(answered(prompt.replace("Ana Silva", "<PERSON>"), "ask <PERSON>"));

      const second = await service.clear(batch("ask Rui"));

      expect(sent().map((request) => request.texts)).toEqual([
        [prompt, "call Ana"],
        [prompt, "ask Rui"],
      ]);
      expect(second[0]).not.toContain("Ana Silva");
    });
  });

  describe("given a self-hosted deployment that names the model", () => {
    describe("when the organization's active plan is not Enterprise", () => {
      /** @scenario "A self-hosted organization without an Enterprise licence cannot redact Strict" */
      it("fails the step as not_licensed, calls no model and prices nothing", async () => {
        const { service, sent, failures, priced } = setup({
          selfHosted: true,
          planType: "OPEN_SOURCE",
        });

        await expect(service.clear(strictBatch())).rejects.toMatchObject(
          failedWith("not_licensed"),
        );

        expect(sent()).toHaveLength(0);
        expect(failures).toEqual(["not_licensed"]);
        expect(priced).toEqual([]);
      });
    });

    describe("when the organization's Enterprise licence has expired", () => {
      /** @scenario "A self-hosted organization without an Enterprise licence cannot redact Strict" */
      it("fails the step as not_licensed", async () => {
        // Entitlement answers a lapsed licence with the free baseline plan.
        const { service, sent, failures } = setup({
          selfHosted: true,
          planSource: "free",
          planType: "OPEN_SOURCE",
        });

        await expect(service.clear(strictBatch())).rejects.toMatchObject(
          failedWith("not_licensed"),
        );

        expect(sent()).toHaveLength(0);
        expect(failures).toEqual(["not_licensed"]);
      });
    });

    describe("when the organization's active plan is Enterprise", () => {
      /** @scenario "A self-hosted organization with an Enterprise licence goes to the PII redaction model" */
      it("sends the batch to the model", async () => {
        const { service, memoryModel, sent, planReads } = setup({ selfHosted: true });
        memoryModel.answerWith(anonymized("call <PERSON>"));

        const cleared = await service.clear(strictBatch());

        expect(cleared).toEqual(["call [PERSON]"]);
        expect(sent()).toHaveLength(1);
        expect(planReads).toEqual([ORGANIZATION_ID]);
      });

      /** @scenario "A self-hosted install's call is recorded at a price of zero without reading the free list" */
      /** @scenario "A self-hosted organization with an Enterprise licence goes to the PII redaction model" */
      it("records the call at zero and reads neither the free list nor the acceptance", async () => {
        const { service, memoryModel, priced, freeListReads, acceptanceReads } = setup({
          selfHosted: true,
          accepted: false,
        });
        memoryModel.answerWith(anonymized("call <PERSON>"));

        await service.clear(strictBatch());

        expect(priced).toEqual([expect.objectContaining({ characters: 8, priceNanoUsd: 0 })]);
        expect(freeListReads()).toEqual([]);
        expect(acceptanceReads).toEqual([]);
      });
    });

    describe("when several batches of one organization arrive within a minute", () => {
      afterEach(() => {
        vi.useRealTimers();
      });

      /** @scenario "A self-hosted organization's plan is read once a minute" */
      it("reads the organization's plan once a minute, sharing a read in flight", async () => {
        vi.useFakeTimers();
        const { service, memoryModel, planReads } = setup({ selfHosted: true });
        for (let batch = 0; batch < 4; batch++) memoryModel.answerWith(anonymized("call <PERSON>"));

        await Promise.all([service.clear(strictBatch()), service.clear(strictBatch())]);
        await vi.advanceTimersByTimeAsync(59_999);
        await service.clear(strictBatch());
        expect(planReads).toEqual([ORGANIZATION_ID]);

        await vi.advanceTimersByTimeAsync(1);
        await service.clear(strictBatch());
        expect(planReads).toEqual([ORGANIZATION_ID, ORGANIZATION_ID]);
      });
    });

    /** @scenario "A self-hosted organization's plan is read once a minute" */
    it("fails the step as routing_error when the plan cannot be read", async () => {
      const { service, sent, failures } = setup({ selfHosted: true, planFails: true });

      await expect(service.clear(strictBatch())).rejects.toMatchObject(failedWith("routing_error"));

      expect(sent()).toHaveLength(0);
      expect(failures).toEqual(["routing_error"]);
    });
  });

  describe("given LangWatch Cloud and an organization that accepted the price, on a plan other than Enterprise", () => {
    /** @scenario "LangWatch Cloud routes the model without reading the plan" */
    it("sends the batch to the model and never reads the plan", async () => {
      const { service, memoryModel, sent, planReads } = setup({ planType: "LAUNCH" });
      memoryModel.answerWith(anonymized("call <PERSON>"));

      await service.clear(strictBatch());

      expect(sent()).toHaveLength(1);
      expect(planReads).toEqual([]);
    });
  });

  describe("given LangWatch Cloud and an organization not on the free list", () => {
    describe("when no organization admin accepted the model's price", () => {
      /** @scenario "A Strict organization that never accepted the price cannot redact Strict" */
      /** @scenario "An organization that is not allowlisted is never priced" */
      it("fails the step as not_accepted, calls no model and prices nothing", async () => {
        const { service, sent, failures, priced } = setup({ accepted: false });

        await expect(service.clear(strictBatch())).rejects.toMatchObject(
          failedWith("not_accepted"),
        );

        expect(sent()).toHaveLength(0);
        expect(failures).toEqual(["not_accepted"]);
        expect(priced).toEqual([]);
      });
    });

    describe("when an organization admin accepted the model's price", () => {
      /** @scenario "An organization that accepted the price goes to the model and is priced" */
      it("sends the batch to the model and prices it at the published rate", async () => {
        const { service, memoryModel, sent, priced, acceptanceReads } = setup({ accepted: true });
        memoryModel.answerWith(anonymized("call <PERSON>"));

        await service.clear(strictBatch());

        expect(sent()).toHaveLength(1);
        expect(priced).toEqual([expect.objectContaining({ characters: 8, priceNanoUsd: 4_000 })]);
        expect(acceptanceReads).toEqual([ORGANIZATION_ID]);
      });
    });

    describe("when several batches arrive within a minute", () => {
      afterEach(() => {
        vi.useRealTimers();
      });

      /** @scenario "The free list and the acceptance are read once a minute per organization" */
      /** @scenario "The free list is read once per minute per organization" */
      it("reads the free list and the acceptance once a minute", async () => {
        vi.useFakeTimers();
        const { service, memoryModel, freeListReads, acceptanceReads } = setup();
        for (let batch = 0; batch < 4; batch++) memoryModel.answerWith(anonymized("call <PERSON>"));

        await Promise.all([service.clear(strictBatch()), service.clear(strictBatch())]);
        await vi.advanceTimersByTimeAsync(59_999);
        await service.clear(strictBatch());
        expect(freeListReads()).toHaveLength(1);
        expect(acceptanceReads).toEqual([ORGANIZATION_ID]);

        await vi.advanceTimersByTimeAsync(1);
        await service.clear(strictBatch());
        expect(freeListReads()).toHaveLength(2);
        expect(acceptanceReads).toEqual([ORGANIZATION_ID, ORGANIZATION_ID]);
      });
    });

    /** @scenario "The free list and the acceptance are read once a minute per organization" */
    it("fails the step as routing_error when the acceptance cannot be read", async () => {
      const { service, sent, failures, priced } = setup({ acceptanceFails: true });

      await expect(service.clear(strictBatch())).rejects.toMatchObject(failedWith("routing_error"));
      expect(sent()).toHaveLength(0);
      expect(failures).toEqual(["routing_error"]);
      expect(priced).toEqual([]);
    });

    /** @scenario "A batch whose free list cannot be read fails and is priced for nobody" */
    /** @scenario "The free list and the acceptance are read once a minute per organization" */
    it("fails the step as routing_error when the free list cannot be read", async () => {
      const { service, sent, failures, priced } = setup({ freeFails: true });

      await expect(service.clear(strictBatch())).rejects.toMatchObject(failedWith("routing_error"));
      expect(sent()).toHaveLength(0);
      expect(failures).toEqual(["routing_error"]);
      expect(priced).toEqual([]);
    });
  });

  describe("given LangWatch Cloud and an organization on the free list", () => {
    /** @scenario "An organization on the free list reaches the model with no acceptance" */
    /** @scenario "A free organization's call is recorded at a price of zero" */
    it("sends the batch to the model, records it at zero and never reads the acceptance", async () => {
      const { service, memoryModel, sent, priced, acceptanceReads } = setup({
        free: true,
        accepted: false,
      });
      memoryModel.answerWith(anonymized("call <PERSON>"));

      await service.clear(strictBatch());

      expect(sent()).toHaveLength(1);
      expect(priced).toEqual([expect.objectContaining({ characters: 8, priceNanoUsd: 0 })]);
      expect(acceptanceReads).toEqual([]);
    });

    /** @scenario "A free-list change during a model call never prices that call" */
    it("records the call at zero when the organization leaves the free list mid-call", async () => {
      let answer: (() => void) | undefined;
      const slowModel: PiiModelChannel = {
        detect: (input: PiiRedactionModelRequest) =>
          input.texts.length === 0
            ? Promise.resolve({ kind: "detected", results: [] })
            : new Promise((resolve) => {
                answer = () => resolve(anonymized("call <PERSON>"));
              }),
      };
      const { service, priced, setFree, freeListReads } = setup({
        free: true,
        accepted: false,
        model: slowModel,
      });

      const clearing = service.clear(strictBatch());
      await vi.waitFor(() => expect(answer).toBeDefined());
      setFree(false);
      answer?.();

      await expect(clearing).resolves.toEqual(["call [PERSON]"]);
      expect(priced).toEqual([expect.objectContaining({ characters: 8, priceNanoUsd: 0 })]);
      expect(freeListReads()).toHaveLength(1);
    });
  });

  describe("given an organization on the model", () => {
    /** @scenario "A Strict batch goes to the PII redaction model" */
    it("sends the batch to the model, reading no rollout flag", async () => {
      const { service, memoryModel, flagReads, sent } = setup();
      memoryModel.answerWith(anonymized("call <PERSON>"));

      const cleared = await service.clear(strictBatch());

      expect(cleared).toEqual(["call [PERSON]"]);
      expect(sent()).toHaveLength(1);
      expect(flagReads).toEqual([
        {
          key: "release_pii_redaction_model_free",
          target: { kind: "organization", organizationId: ORGANIZATION_ID },
        },
      ]);
    });

    it("reads the project's organization once for consecutive batches", async () => {
      const { service, memoryModel, scopeReads } = setup();
      memoryModel.answerWith(anonymized("call <PERSON>"));
      memoryModel.answerWith(anonymized("call <PERSON>"));

      await service.clear(strictBatch());
      await service.clear(strictBatch());

      expect(scopeReads).toEqual([PROJECT_ID]);
    });

    it("reads the project's organization once for concurrent batches", async () => {
      const { service, memoryModel, scopeReads } = setup();
      for (let batch = 0; batch < 3; batch++) memoryModel.answerWith(anonymized("call <PERSON>"));

      const cleared = await Promise.all([
        service.clear(strictBatch()),
        service.clear(strictBatch()),
        service.clear(strictBatch()),
      ]);

      expect(cleared).toEqual([["call [PERSON]"], ["call [PERSON]"], ["call [PERSON]"]]);
      expect(scopeReads).toEqual([PROJECT_ID]);
    });

    it("fails a batch whose organization lookup failed, and reads it again for the next", async () => {
      const { service, memoryModel, scopeReads, failNextScopeRead } = setup();
      memoryModel.answerWith(anonymized("call <PERSON>"));
      failNextScopeRead();

      await expect(service.clear(strictBatch())).rejects.toMatchObject(failedWith("routing_error"));
      await expect(service.clear(strictBatch())).resolves.toEqual(["call [PERSON]"]);

      expect(scopeReads).toEqual([PROJECT_ID, PROJECT_ID]);
    });

    describe("when the organization lookup is a minute old", () => {
      afterEach(() => {
        vi.useRealTimers();
      });

      it("reads the project's organization again", async () => {
        vi.useFakeTimers();
        const { service, memoryModel, scopeReads } = setup();
        for (let batch = 0; batch < 3; batch++) memoryModel.answerWith(anonymized("call <PERSON>"));

        await service.clear(strictBatch());
        await vi.advanceTimersByTimeAsync(59_999);
        await service.clear(strictBatch());
        expect(scopeReads).toEqual([PROJECT_ID]);

        await vi.advanceTimersByTimeAsync(1);
        await expect(service.clear(strictBatch())).resolves.toEqual(["call [PERSON]"]);
        expect(scopeReads).toEqual([PROJECT_ID, PROJECT_ID]);
      });
    });

    it("fails a batch with no project without reading any flag", async () => {
      const { service, flagReads, scopeReads, failures } = setup();

      await expect(service.clear(strictBatch({ projectId: void 0 }))).rejects.toMatchObject(
        failedWith("no_project"),
      );

      expect(flagReads).toHaveLength(0);
      expect(scopeReads).toHaveLength(0);
      expect(failures).toEqual(["no_project"]);
    });
  });

  describe("when the model answers a batch", () => {
    /** @scenario "Each PII redaction model call leaves one usage log line" */
    it("logs one line with counts and ids, and no text or finding value", async () => {
      const { service, memoryModel, failures, lines } = setup();
      memoryModel.answerWith({
        kind: "detected",
        results: [
          {
            status: "processed",
            raw_response: {
              anonymized: "call <PERSON> at <PHONE_NUMBER>",
              results: [
                { entity_type: "PERSON", start: 5, end: 8, score: 0.9 },
                { entity_type: "PHONE_NUMBER", start: 12, end: 24, score: 0.9 },
              ],
            },
          },
          { status: "skipped" },
        ],
      });

      await service.clear({
        texts: ["call Ana at +3161234567", "nothing here"],
        projectId: PROJECT_ID,
      });

      expect(lines).toHaveLength(1);
      const [line] = lines;
      expect(line!.level).toBe("info");
      expect(line!.message).toBe("PII redaction model call");
      expect(line!.fields).toEqual({
        organizationId: ORGANIZATION_ID,
        projectId: PROJECT_ID,
        texts: 2,
        characters: 35,
        findings: 2,
        outcome: "ok",
        durationMs: expect.any(Number),
      });
      const written = JSON.stringify(line);
      expect(written).not.toContain("Ana");
      expect(written).not.toContain("3161234567");
      expect(written).not.toContain("nothing here");
      expect(failures).toEqual([]);
    });

    /** @scenario "An answered batch is priced at the published rate per character" */
    it("records one priced fact for the organization and the project", async () => {
      const { service, memoryModel, priced } = setup();
      memoryModel.answerWith(anonymized("call <PERSON>"));

      await service.clear(strictBatch());

      expect(priced).toEqual([
        expect.objectContaining({
          organizationId: ORGANIZATION_ID,
          projectId: PROJECT_ID,
          characters: 8,
          texts: 1,
          priceNanoUsd: 4_000,
        }),
      ]);
    });

    /** @scenario "A batch answered with the wrong number of results is refused" */
    it("fails the step as error when the model answers fewer results than texts", async () => {
      const { service, memoryModel, priced } = setup();
      memoryModel.answerWith(anonymized("call <PERSON>"));

      await expect(
        service.clear({ texts: ["call Ana", "ask Rui"], projectId: PROJECT_ID }),
      ).rejects.toMatchObject(failedWith("error"));
      expect(priced).toEqual([]);
    });
  });

  describe("when the model fails for an organization on it", () => {
    /** @scenario "A model failure fails the redaction step, never stores unredacted text" */
    /** @scenario "A failed redaction step is counted and logged at error for the alert" */
    it("throws the reason with no text, counts it and logs it at error by its class name", async () => {
      const { service, failures, lines, priced } = setup({
        model: scriptedModel([{ kind: "refuse" }]).channel,
      });

      const failure = await service.clear(strictBatch()).catch((error: unknown) => error);

      expect(failure).toMatchObject(failedWith("error"));
      expect(String(failure)).not.toContain("Ana");
      expect(failures).toEqual(["error"]);
      expect(priced).toEqual([]);
      expect(lines).toHaveLength(1);
      expect(lines[0]!.level).toBe("error");
      expect(lines[0]!.fields).toEqual({
        organizationId: ORGANIZATION_ID,
        projectId: PROJECT_ID,
        texts: 1,
        characters: 8,
        event: PII_MODEL_REDACTION_FAILED_EVENT,
        failures: 1,
        findings: 0,
        outcome: "error",
        durationMs: expect.any(Number),
        errorName: "PiiRedactionModelError",
      });
      expect(JSON.stringify(lines[0])).not.toContain("Ana");
    });

    /** @scenario "A model failure fails the redaction step, never stores unredacted text" */
    it("fails the step as timeout when the model runs out of time", async () => {
      const { service, failures } = setup({ model: hangingModel, modelTimeoutMs: 5 });

      await expect(service.clear(strictBatch())).rejects.toMatchObject(failedWith("timeout"));
      expect(failures).toEqual(["timeout"]);
    });

    /** @scenario "A model failure fails the redaction step, never stores unredacted text" */
    it("fails the step as throttled when the model throttles it", async () => {
      const { service, failures } = setup({ model: scriptedModel([{ kind: "throttle" }]).channel });

      await expect(service.clear(strictBatch())).rejects.toMatchObject(failedWith("throttled"));
      expect(failures).toEqual(["throttled"]);
    });

    describe("when failures repeat within a minute", () => {
      afterEach(() => {
        vi.useRealTimers();
      });

      /** @scenario "A failed redaction step is counted and logged at error for the alert" */
      it("logs one line per reason and organization a minute, carrying the failures since", async () => {
        vi.useFakeTimers();
        const { service, errors, failures } = setup({ accepted: false });
        const outcomes = () =>
          errors().map((line) => [line.fields.outcome, line.fields.failures, line.fields.event]);

        await outcomeOf(service.clear(strictBatch()));
        await vi.advanceTimersByTimeAsync(59_999);
        await outcomeOf(service.clear(strictBatch()));
        expect(outcomes()).toEqual([["not_accepted", 1, PII_MODEL_REDACTION_FAILED_EVENT]]);
        expect(errors()[0]?.fields).toMatchObject({ organizationId: ORGANIZATION_ID });

        await vi.advanceTimersByTimeAsync(1);
        await outcomeOf(service.clear(strictBatch()));
        expect(outcomes()).toEqual([
          ["not_accepted", 1, PII_MODEL_REDACTION_FAILED_EVENT],
          ["not_accepted", 2, PII_MODEL_REDACTION_FAILED_EVENT],
        ]);
        expect(failures).toEqual(["not_accepted", "not_accepted", "not_accepted"]);
      });

      /** @scenario "A failed redaction step is counted and logged at error for the alert" */
      it("logs each reason of one organization on its own line", async () => {
        const { service, errors } = setup({
          model: scriptedModel([{ kind: "refuse" }, { kind: "throttle" }]).channel,
        });

        await outcomeOf(service.clear(strictBatch()));
        await outcomeOf(service.clear(strictBatch()));
        await outcomeOf(service.clear(strictBatch()));

        expect(errors().map((line) => line.fields.outcome)).toEqual([
          "error",
          "throttled",
          "breaker_open",
        ]);
      });
    });

    describe("when the model has not answered at the time cap", () => {
      afterEach(() => {
        vi.useRealTimers();
      });

      /** @scenario "A slow model call is aborted at 50 seconds" */
      it("aborts the Lambda invoke at 50 seconds and fails the step as timeout", async () => {
        vi.useFakeTimers();
        expect(PII_REDACTION_MODEL_TIMEOUT_MS).toBe(50_000);
        const lambda = hangingLambda();
        const { service, failures, errors } = setup({
          model: lambda.channel,
          modelTimeoutMs: PII_REDACTION_MODEL_TIMEOUT_MS,
        });

        const outcome = outcomeOf(service.clear(strictBatch()));
        await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_TIMEOUT_MS - 1);
        expect(lambda.signals).toHaveLength(1);
        expect(lambda.signals[0]!.aborted).toBe(false);

        await vi.advanceTimersByTimeAsync(1);

        expect(lambda.signals[0]!.aborted).toBe(true);
        expect(await outcome).toBe("timeout");
        expect(failures).toEqual(["timeout"]);
        expect(errors()[0]!.fields).toMatchObject({ outcome: "timeout", errorName: "AbortError" });
        expect(errors()[0]!.fields.durationMs).toBeGreaterThanOrEqual(
          PII_REDACTION_MODEL_TIMEOUT_MS,
        );
      });
    });
  });

  describe("when the model does not answer a batch, for billing", () => {
    /** @scenario "A batch the model did not answer is not priced" */
    it("records nothing when the model refuses", async () => {
      const { service, priced } = setup({ model: scriptedModel([{ kind: "refuse" }]).channel });

      expect(await outcomeOf(service.clear(strictBatch()))).toBe("error");
      expect(priced).toEqual([]);
    });

    /** @scenario "A batch the model did not answer is not priced" */
    it("records nothing when the model times out, nor while its breaker is open after", async () => {
      const { service, priced, failures } = setup({ model: hangingModel, modelTimeoutMs: 5 });

      expect(await outcomeOf(service.clear(strictBatch()))).toBe("timeout");
      expect(await outcomeOf(service.clear(strictBatch()))).toBe("breaker_open");

      expect(failures).toEqual(["timeout", "breaker_open"]);
      expect(priced).toEqual([]);
    });

    /** @scenario "A batch the model did not answer is not priced" */
    it("records nothing when the model throttles the batch", async () => {
      const { service, priced } = setup({ model: scriptedModel([{ kind: "throttle" }]).channel });

      expect(await outcomeOf(service.clear(strictBatch()))).toBe("throttled");
      expect(priced).toEqual([]);
    });
  });

  describe("given a deployment that names no model", () => {
    /** @scenario "A deployment that names no model refuses Strict in production" */
    it("fails the step as not_configured without reading any flag or the project", async () => {
      const { service, flagReads, scopeReads, failures } = setup({ modelConfigured: false });

      await expect(service.clear(strictBatch())).rejects.toMatchObject(
        failedWith("not_configured"),
      );

      expect(failures).toEqual(["not_configured"]);
      expect(flagReads).toHaveLength(0);
      expect(scopeReads).toHaveLength(0);
    });

    /** @scenario "A deployment that names no model refuses Strict in production" */
    it("fails a production span's Strict pass rather than storing it", async () => {
      const { service } = setup({ modelConfigured: false });

      await expect(
        redactSpanUnder({ model: service, resolve: async () => policyAt({ level: "strict" }) }),
      ).rejects.toMatchObject(failedWith("not_configured"));
    });
  });

  describe("given a model that has just timed out", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    function setupWith(turns: ModelTurn[]) {
      vi.useFakeTimers();
      const model = scriptedModel(turns);
      const context = setup({
        model: model.channel,
        modelTimeoutMs: PII_REDACTION_MODEL_TIMEOUT_MS,
      });
      return { ...context, model };
    }

    /** One batch that waits out the full time cap on the model and fails as timeout. */
    async function timeOut(service: PiiRedactionModelService) {
      const outcome = outcomeOf(service.clear(strictBatch()));
      await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_TIMEOUT_MS);
      expect(await outcome).toBe("timeout");
    }

    /** @scenario "A model that times out is skipped for two minutes" */
    it("fails the next batches at once without calling the model", async () => {
      const { service, model, failures, errors } = setupWith([{ kind: "hang" }]);

      await timeOut(service);
      expect(await outcomeOf(service.clear(strictBatch()))).toBe("breaker_open");
      expect(await outcomeOf(service.clear(strictBatch()))).toBe("breaker_open");

      expect(model.batches).toHaveLength(1);
      expect(failures).toEqual(["timeout", "breaker_open", "breaker_open"]);
      expect(errors().map((line) => line.fields.outcome)).toEqual(["timeout", "breaker_open"]);
      expect(errors()[1]!.fields).toEqual({
        organizationId: ORGANIZATION_ID,
        projectId: PROJECT_ID,
        texts: 1,
        characters: 8,
        event: PII_MODEL_REDACTION_FAILED_EVENT,
        failures: 1,
        findings: 0,
        outcome: "breaker_open",
        durationMs: 0,
      });
      expect(JSON.stringify(errors())).not.toContain("Ana");
    });

    /** @scenario "A model that times out is skipped for two minutes" */
    it("keeps skipping the model until the cool-down has passed", async () => {
      expect(PII_REDACTION_MODEL_BREAKER_COOLDOWN_MS).toBe(120_000);
      const { service, model } = setupWith([{ kind: "hang" }, { kind: "answer" }]);

      await timeOut(service);
      await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_BREAKER_COOLDOWN_MS - 1);
      expect(await outcomeOf(service.clear(strictBatch()))).toBe("breaker_open");
      expect(model.batches).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(1);
      expect(await outcomeOf(service.clear(strictBatch()))).toBe("answered");
      expect(model.batches).toHaveLength(2);
    });

    /** @scenario "A model that times out is skipped for two minutes" */
    it("lets one batch try the model after the cool-down while the others fail", async () => {
      const { service, model, failures } = setupWith([
        { kind: "hang" },
        { kind: "answer", afterMs: 1_000 },
      ]);

      await timeOut(service);
      await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_BREAKER_COOLDOWN_MS);
      const outcomes = Promise.all([
        outcomeOf(service.clear(strictBatch())),
        outcomeOf(service.clear(strictBatch())),
        outcomeOf(service.clear(strictBatch())),
      ]);
      await vi.advanceTimersByTimeAsync(1_000);

      expect(await outcomes).toEqual(["answered", "breaker_open", "breaker_open"]);
      expect(model.batches).toHaveLength(2);
      expect(failures).toEqual(["timeout", "breaker_open", "breaker_open"]);
    });

    /** @scenario "A model that times out is skipped for two minutes" */
    it("sends every batch to the model again once the try succeeds", async () => {
      const { service, model, failures } = setupWith([{ kind: "hang" }]);

      await timeOut(service);
      await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_BREAKER_COOLDOWN_MS);
      await service.clear(strictBatch());
      await service.clear(strictBatch());
      await service.clear(strictBatch());

      expect(model.batches).toHaveLength(4);
      expect(failures).toEqual(["timeout"]);
    });

    /** @scenario "A model that times out is skipped for two minutes" */
    it("skips the model for another cool-down when the try times out too", async () => {
      const { service, model, failures } = setupWith([{ kind: "hang" }, { kind: "hang" }]);

      await timeOut(service);
      await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_BREAKER_COOLDOWN_MS);
      await timeOut(service);
      await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_BREAKER_COOLDOWN_MS - 1);
      await outcomeOf(service.clear(strictBatch()));
      expect(model.batches).toHaveLength(2);

      await vi.advanceTimersByTimeAsync(1);
      await service.clear(strictBatch());
      expect(model.batches).toHaveLength(3);
      expect(failures).toEqual(["timeout", "timeout", "breaker_open"]);
    });

    it("tries the model again a cool-down after a try that never settles", async () => {
      const { service, model } = setupWith([{ kind: "hang" }, { kind: "stall" }]);

      await timeOut(service);
      await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_BREAKER_COOLDOWN_MS);
      void outcomeOf(service.clear(strictBatch()));
      await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_BREAKER_COOLDOWN_MS - 1);
      await outcomeOf(service.clear(strictBatch()));
      expect(model.batches).toHaveLength(2);

      await vi.advanceTimersByTimeAsync(1);
      await service.clear(strictBatch());
      expect(model.batches).toHaveLength(3);
    });

    /** @scenario "A model that times out is skipped for two minutes" */
    it("keeps skipping when a batch sent before the timeout answers late", async () => {
      const { service, model, failures } = setupWith([
        { kind: "hang" },
        { kind: "answer", afterMs: 45_000 },
      ]);

      const timedOut = outcomeOf(service.clear(strictBatch()));
      await vi.advanceTimersByTimeAsync(20_000);
      const late = outcomeOf(service.clear(strictBatch()));
      await vi.advanceTimersByTimeAsync(30_000);
      expect(await timedOut).toBe("timeout");
      await vi.advanceTimersByTimeAsync(15_000);
      expect(await late).toBe("answered");
      expect(await outcomeOf(service.clear(strictBatch()))).toBe("breaker_open");

      expect(model.batches).toHaveLength(2);
      expect(failures).toEqual(["timeout", "breaker_open"]);
    });

    /** @scenario "A model that times out is skipped for two minutes" */
    it("skips the model after it is throttled, counting the throttle", async () => {
      const { service, model, failures, errors } = setupWith([{ kind: "throttle" }]);

      expect(await outcomeOf(service.clear(strictBatch()))).toBe("throttled");
      expect(await outcomeOf(service.clear(strictBatch()))).toBe("breaker_open");

      expect(model.batches).toHaveLength(1);
      expect(failures).toEqual(["throttled", "breaker_open"]);
      expect(errors()[0]!.fields).toMatchObject({
        outcome: "throttled",
        errorName: "TooManyRequestsException",
      });
    });

    /** @scenario "A model that times out is skipped for two minutes" */
    it("still calls the model after a refusal, which is not a timeout", async () => {
      const { service, model, failures } = setupWith([{ kind: "refuse" }]);

      expect(await outcomeOf(service.clear(strictBatch()))).toBe("error");
      expect(await outcomeOf(service.clear(strictBatch()))).toBe("answered");

      expect(model.batches).toHaveLength(2);
      expect(failures).toEqual(["error"]);
    });

    /** @scenario "A model that times out is skipped for two minutes" */
    it("closes after a try the model refuses, since it answered in time", async () => {
      const { service, model, failures } = setupWith([{ kind: "hang" }, { kind: "refuse" }]);

      await timeOut(service);
      await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_BREAKER_COOLDOWN_MS);
      expect(await outcomeOf(service.clear(strictBatch()))).toBe("error");
      expect(await outcomeOf(service.clear(strictBatch()))).toBe("answered");

      expect(model.batches).toHaveLength(3);
      expect(failures).toEqual(["timeout", "error"]);
    });
  });

  describe("given the whole span pass in production, by the resolved privacy policy", () => {
    /** @scenario "A Strict batch goes to the PII redaction model" */
    it("sends a strict policy's span to the model", async () => {
      const { service, memoryModel, sent } = setup();
      memoryModel.answerWith(anonymized("call <PERSON>"));

      const redacted = await redactSpanUnder({
        model: service,
        resolve: async () => policyAt({ level: "strict" }),
      });

      expect(redacted).toBe("call [PERSON]");
      expect(sent()).toHaveLength(1);
    });

    /** @scenario "The ingestion call may escalate while the policy sits at the default" */
    it("sends an essential policy's span to the model when the request says STRICT", async () => {
      const { service, memoryModel, sent } = setup();
      memoryModel.answerWith(anonymized("call <PERSON>"));

      const redacted = await redactSpanUnder({
        model: service,
        resolve: async () => policyAt({ level: "essential" }),
      });

      expect(redacted).toBe("call [PERSON]");
      expect(sent()).toHaveLength(1);
    });

    /** @scenario "A custom level's model-only identifiers go to the PII redaction model too" */
    it("sends a custom policy's span to the model, asking only for its selections, priced", async () => {
      const { service, memoryModel, sent, priced } = setup();
      memoryModel.answerWith(anonymized("call <PERSON>"));

      const redacted = await redactSpanUnder({
        model: service,
        resolve: async () => policyAt({ level: "custom", entities: ["PERSON"] }),
      });

      expect(redacted).toBe("call [PERSON]");
      expect(sent().map((request) => request.entities)).toEqual([["PERSON"]]);
      expect(priced).toEqual([expect.objectContaining({ characters: 8, priceNanoUsd: 4_000 })]);
    });

    /** @scenario "A policy that cannot be read fails the step instead of redacting less" */
    it("throws when the policy cannot be loaded, calling no model", async () => {
      const { service, sent, flagReads } = setup();
      const span = spanWith("call Ana");

      await expect(
        redactSpanUnder({
          model: service,
          resolve: () => Promise.reject(new Error("database unreachable")),
          span,
        }),
      ).rejects.toThrow("database unreachable");
      expect(sent()).toHaveLength(0);
      expect(flagReads).toHaveLength(0);
    });

    /** @scenario "A Strict span the model cannot answer fails its step and is never stored" */
    it("throws the model's failure for a span it cannot answer", async () => {
      const refusing = setup({ model: scriptedModel([{ kind: "refuse" }]).channel });
      const unaccepted = setup({ accepted: false });
      const strict = async () => policyAt({ level: "strict" });

      await expect(
        redactSpanUnder({ model: refusing.service, resolve: strict }),
      ).rejects.toMatchObject(failedWith("error"));
      await expect(
        redactSpanUnder({ model: unaccepted.service, resolve: strict }),
      ).rejects.toMatchObject(failedWith("not_accepted"));
      expect(unaccepted.sent()).toHaveLength(0);
    });

    it("sends a strict policy's log record to the model too", async () => {
      const { service, memoryModel, sent } = setup();
      memoryModel.answerWith(anonymized("call <PERSON>"));
      const log = { body: "call Ana", attributes: {}, resourceAttributes: {} };

      await redactionUnder({
        model: service,
        resolve: async () => policyAt({ level: "strict" }),
      }).redactLog(log, "STRICT", createTenantId(PROJECT_ID));

      expect(log.body).toBe("call [PERSON]");
      expect(sent()).toHaveLength(1);
    });

    describe("when spans are priced", () => {
      async function redactSpans(spans: OtlpSpan[]) {
        const { service, memoryModel, priced } = setup();
        for (const span of spans) {
          memoryModel.answerWith(anonymized("call <PERSON>"));
          await redactSpanUnder({
            model: service,
            resolve: async () => policyAt({ level: "strict" }),
            span,
          });
        }
        return priced.map((fact) => fact.requestId);
      }

      /** @scenario "The same span redacted twice is one request" */
      it("gives a span redacted twice the same request id", async () => {
        const [first, again] = await redactSpans([spanWith("call Ana"), spanWith("call Ana")]);

        expect(again).toBe(first);
      });

      /** @scenario "Two spans with the same text are two requests" */
      it("gives two spans with the same text different request ids", async () => {
        const other = { ...spanWith("call Ana"), spanId: "span-2" };

        const [first, second] = await redactSpans([spanWith("call Ana"), other]);

        expect(second).not.toBe(first);
      });
    });
  });
});
