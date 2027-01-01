import {
  DATA_PRIVACY_PRESIDIO_TIMEOUT_MS,
  EMPTY_AUDIENCE,
  type PiiLevel,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";
import { type PiiRedactionSpendPricedEventData } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import {
  type BillingApi,
  type CreditPayer,
  STRICT_CREDITS_FLAG,
} from "@langwatch/enterprise-billing-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import {
  LangevalsPiiDetectionError,
  type PiiDetectionOutcome,
  type PiiDetectionRequest,
} from "@langwatch/evaluation-contract";
import { createTenantId } from "@langwatch/eventing";
import type { FeatureFlagApi, FeatureFlagTarget } from "@langwatch/feature-flag-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { OtlpSpan } from "@langwatch/otlp/trace-request";
import { STRICT_ONLY_PII_ENTITIES } from "@langwatch/redaction";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  dataPrivacyTestGraph,
  dataPrivacyTestPlacement,
} from "../../app/__tests__/data-privacy.fixture.ts";
import { AwsPiiRedactionModelChannel } from "../../channels/aws.pii-redaction-model.channel.ts";
import { MemoryGoogleDlpChannel } from "../../channels/memory/memory.google-dlp.channel.ts";
import { MemoryPresidioChannel } from "../../channels/memory/memory.presidio.channel.ts";
import type { PresidioChannel } from "../../channels/presidio.channel.ts";
import type { DataPrivacyProjectScopeRepository } from "../../repositories/data-privacy-project-scope.repository.ts";
import { MemoryDataPrivacyProjectScopeRepository } from "../../repositories/memory/memory.data-privacy-project-scope.repository.ts";
import { MemoryPiiPieceAnswerRepository } from "../../repositories/memory/memory.pii-piece-answer.repository.ts";
import { modelTextOf, modelTextsOf } from "../../rules/pii-field-pack.rules.ts";
import { piiPieceAnswerKey } from "../../rules/pii-piece-answers.rules.ts";
import {
  MODEL_CALL_RULES,
  PII_REDACTION_MODEL_FREE_FLAG,
  PII_REDACTION_MODEL_TIMEOUT_MS,
} from "../../rules/pii-redaction-model.rules.ts";
import { piiRedactionRequestIdKey } from "../../rules/pii-redaction-spend.rules.ts";
import { DataPrivacyProjectScopeService } from "../data-privacy-project-scope.service.ts";
import { GoogleDlpRedactionService } from "../google-dlp-redaction.service.ts";
import { OtlpSpanPiiRedactionService } from "../otlp-span-pii-redaction.service.ts";
import type {
  PiiModelMetrics,
  PiiRedactionModelFallbackReason,
  PiiRedactionModelPressure,
} from "../pii-analysis-metrics-otel.service.ts";
import { PiiAnalysisService, PRESIDIO_FALLBACK_FLAG } from "../pii-analysis.service.ts";
import { PiiPieceAnswersService } from "../pii-piece-answers.service.ts";
import type { PiiRedactionModelUsage } from "../pii-redaction-model-usage.service.ts";
import { PiiRedactionModelService } from "../pii-redaction-model.service.ts";
import { PiiRedactionPayerService } from "../pii-redaction-payer.service.ts";
import { PiiRedactionPolicyService } from "../pii-redaction-policy.service.ts";
import {
  type PiiRedactionSpendOutbox,
  PiiRedactionSpendService,
} from "../pii-redaction-spend.service.ts";
import { PresidioRedactionService } from "../presidio-redaction.service.ts";
import { everyCheckPriced, financingOverMemory } from "./pii-model-financing.fixture.ts";

const PROJECT_ID = dataPrivacyTestGraph.projectId;
const ORGANIZATION_ID = dataPrivacyTestGraph.organizationId;

const metrics = {
  analysisCalled: () => void 0,
  analysisObserved: () => void 0,
  analysisFinished: () => void 0,
};

const anonymized = (text: string): PiiDetectionOutcome => ({
  kind: "detected",
  results: [{ status: "processed", raw_response: { anonymized: text } }],
});

/** The model's answer for `texts`, each "Ana Silva" a PERSON finding, masked as the model masks. */
const maskedNames = (texts: readonly string[]): PiiDetectionOutcome => ({
  kind: "detected",
  results: texts.map((text) => ({
    status: "processed",
    raw_response: {
      anonymized: text.trim().replaceAll("Ana Silva", "<PERSON>"),
      results: [...text.trim().matchAll(/Ana Silva/g)].map((match) => ({
        entity_type: "PERSON",
        start: match.index,
        end: match.index + match[0].length,
        score: 0.9,
      })),
    },
  })),
});

/** Answers the configured probe, then never answers a real batch until it is aborted. */
const hangingModel: PresidioChannel = {
  detect: (input: PiiDetectionRequest) =>
    input.texts.length === 0
      ? Promise.resolve({ kind: "detected", results: [] })
      : new Promise((_resolve, reject) => {
          input.signal.addEventListener("abort", () => reject(new Error("aborted")));
        }),
};

/** A Presidio that never answers until its abort signal fires, keeping each signal it is sent. */
/** Google DLP finds Ana in the first window of a long text and nothing in the others. */
function answerAnaThenNothing({ dlp, windows }: { dlp: MemoryGoogleDlpChannel; windows: number }) {
  dlp.answerWith([{ start: 5, end: 8, quote: "Ana", infoType: "PERSON_NAME" }]);
  for (let window = 1; window < windows; window += 1) dlp.answerWith([]);
}

function hangingPresidio() {
  const signals: AbortSignal[] = [];
  const channel: PresidioChannel = {
    detect: (input: PiiDetectionRequest) => {
      if (input.texts.length === 0) return Promise.resolve({ kind: "detected", results: [] });
      signals.push(input.signal);
      return new Promise((_resolve, reject) => {
        input.signal.addEventListener("abort", () => reject(new Error("aborted")));
      });
    },
  };
  return { signals, channel };
}

/** The channel, with the empty batch that asks whether it is set up always answered. */
function answeringEmptyBatches(channel: PresidioChannel): PresidioChannel {
  return {
    detect: (request) =>
      request.texts.length === 0
        ? Promise.resolve({ kind: "detected", results: [] })
        : channel.detect(request),
  };
}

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
  | { kind: "answer"; afterMs?: number; maskedName?: boolean }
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
  const channel: PresidioChannel = {
    detect: (input: PiiDetectionRequest) => {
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
          const answer = () =>
            resolve(turn.maskedName ? maskedNames(input.texts) : anonymized("call <PERSON>"));
          if (turn.afterMs) setTimeout(answer, turn.afterMs);
          else answer();
        } else if (turn.kind === "throttle") {
          const throttled = new Error("Rate exceeded");
          throttled.name = "TooManyRequestsException";
          reject(throttled);
        } else if (turn.kind === "refuse") {
          reject(new LangevalsPiiDetectionError("PII redaction model answered 500"));
        }
      });
    },
  };
  return { batches, channel };
}

function setup({
  modelConfigured = true,
  allowlisted = true,
  flagFails = false,
  flagHangs = false,
  free = false,
  freeFails = false,
  accepted = true,
  acceptanceFails = false,
  model,
  modelTimeoutMs = 60_000,
  presidioChannel,
  selfHosted = false,
  planType = "ENTERPRISE",
  planSource = "license",
  planFails = false,
  creditsReleased = false,
  payer = "credits",
  spendStalls = false,
}: {
  modelConfigured?: boolean;
  allowlisted?: boolean;
  flagFails?: boolean;
  /** The model flag's read never answers. */
  flagHangs?: boolean;
  /** On the free list: the model at a price of zero, with no acceptance needed. */
  free?: boolean;
  freeFails?: boolean;
  /** An organization admin accepted the model's price. */
  accepted?: boolean;
  acceptanceFails?: boolean;
  model?: PresidioChannel;
  modelTimeoutMs?: number;
  presidioChannel?: PresidioChannel;
  selfHosted?: boolean;
  planType?: string;
  planSource?: string;
  planFails?: boolean;
  /** release_strict_credits is on for the organization (ADR-250). */
  creditsReleased?: boolean;
  /** Who billing says pays, when asked. */
  payer?: CreditPayer;
  /** Neither the queue nor the outbox ever answers a spend write. */
  spendStalls?: boolean;
} = {}) {
  const presidio = MemoryPresidioChannel.create({ endpoint: "http://langevals:5562" });
  const memoryModel = MemoryPresidioChannel.create(
    modelConfigured ? { endpoint: "http://pii-redaction-model:8080" } : {},
  );
  const dlp = MemoryGoogleDlpChannel.create();

  const flagReads: { key: string; target: FeatureFlagTarget }[] = [];
  const freeList = { free };
  const featureFlags = createApiFixture<FeatureFlagApi>({
    isEnabled: async (key, target) => {
      flagReads.push({ key, target });
      if (key === PII_REDACTION_MODEL_FREE_FLAG) {
        if (freeFails) throw new Error("flag store unreachable");
        return freeList.free;
      }
      if (key === STRICT_CREDITS_FLAG) return creditsReleased;
      if (flagFails) throw new Error("flag store unreachable");
      if (flagHangs) return new Promise<boolean>(() => void 0);
      return allowlisted;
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

  const payerReads: string[] = [];
  const billing = createApiFixture<BillingApi>({
    getCreditPayer: async ({ organizationId }) => {
      payerReads.push(organizationId);
      return { payer, balanceNanoUsd: null };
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
    findMany: (input) => placements.findMany(input),
  };
  const failNextScopeRead = () => {
    scopeReadFails = true;
  };

  const fallbacks: PiiRedactionModelFallbackReason[] = [];
  const pressure: PiiRedactionModelPressure[] = [];
  const fallbackScopes: Parameters<PiiModelMetrics["modelFellBack"]>[1][] = [];
  const held: number[] = [];
  const clearedBatches: string[] = [];
  const usage: { level: "info" | "warn"; fields: PiiRedactionModelUsage; message: string }[] = [];
  const priced: PiiRedactionSpendPricedEventData[] = [];
  const spend = PiiRedactionSpendService.create({
    requestIdKey: piiRedactionRequestIdKey("test-key-pepper"),
    recordSpendPriced: async (fact) => {
      priced.push(fact);
      if (spendStalls) await new Promise<never>(() => void 0);
    },
    outbox: createApiFixture<PiiRedactionSpendOutbox>(
      spendStalls ? { keep: () => new Promise<never>(() => void 0) } : {},
    ),
  });

  const analysis = PiiAnalysisService.create({
    presidio: PresidioRedactionService.create({
      presidio: presidioChannel ?? presidio,
      metrics,
      timeoutMs: DATA_PRIVACY_PRESIDIO_TIMEOUT_MS,
    }),
    model: PiiRedactionModelService.create({
      model: PresidioRedactionService.create({
        presidio: model ?? memoryModel,
        metrics,
        timeoutMs: modelTimeoutMs,
        method: "pii_redaction_model",
      }),
      pieceAnswers: PiiPieceAnswersService.create({
        repository: MemoryPiiPieceAnswerRepository.create(),
        key: piiPieceAnswerKey("test-key-pepper"),
        model: "test-model",
        metrics: { pieceAnswers: () => void 0 },
      }),
      featureFlags,
      organizations,
      scopes: DataPrivacyProjectScopeService.create({ repository }),
      selfHosted,
      entitlements,
      allowance: { capOf: async () => "uncapped" },
      payers: PiiRedactionPayerService.create({ featureFlags, billing, now: () => Date.now() }),
      financing: financingOverMemory({ featureFlags, selfHosted, now: () => Date.now() }).financing,
      checkPayers: everyCheckPriced,
      spend,
      metrics: {
        modelFellBack: (reason, scope) => {
          fallbacks.push(reason);
          fallbackScopes.push(scope);
        },
        modelRepeatsHeld: (texts) => held.push(texts),
        evaluationFailed: () => {},
        evaluationTallied: () => {},
        modelPressure: (kind) => pressure.push(kind),
        slotWaitStarted: () => () => {},
        modelCleared: ({ outcome }) => clearedBatches.push(outcome),
      },
      log: {
        info: (fields, message) =>
          usage.push({ level: "info", fields: fields as PiiRedactionModelUsage, message }),
        warn: (fields, message) => {
          // A redaction batch never logs an evaluator check's line.
          if ("outcome" in fields) {
            usage.push({ level: "warn", fields: fields as PiiRedactionModelUsage, message });
          }
        },
      },
      now: () => Date.now(),
    }),
    metrics: { presidioCalled: () => {} },
    featureFlags: createApiFixture<FeatureFlagApi>({
      isEnabled: async (key) => key === PRESIDIO_FALLBACK_FLAG,
    }),
    log: { error: () => {} },
    dlp: GoogleDlpRedactionService.create({ dlp, disabled: false, metrics }),
  });

  /** The batches each service was actually sent, leaving out the empty configured probe. */
  const sent = (channel: MemoryPresidioChannel) =>
    channel.batches.filter((batch) => batch.texts.length > 0);

  return {
    pressure,
    analysis,
    presidio,
    memoryModel,
    dlp,
    flagReads,
    freeListReads,
    setFree,
    acceptanceReads,
    planReads,
    payerReads,
    scopeReads,
    failNextScopeRead,
    sent,
    fallbacks,
    fallbackScopes,
    held,
    clearedBatches,
    usage,
    priced,
  };
}

const strictBatch = (
  { projectId }: { projectId: string | undefined } = { projectId: PROJECT_ID },
) => ({
  texts: ["call Ana"],
  piiRedactionLevel: "STRICT" as const,
  effectivePiiLevel: "strict" as const,
  projectId,
});

/** Clears `batches` short batches one after another, each given both tries' time caps. */
async function clearOneByOne({
  analysis,
  batches,
}: {
  analysis: PiiAnalysisService;
  batches: number;
}): Promise<void> {
  for (let batch = 0; batch < batches; batch++) {
    const cleared = analysis.clearPresidio(strictBatch());
    await vi.advanceTimersByTimeAsync(2 * PII_REDACTION_MODEL_TIMEOUT_MS);
    await expect(cleared).resolves.toEqual(["call [PERSON]"]);
  }
}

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

describe("PiiRedactionModelService", () => {
  describe("when a long text comes back within a day", () => {
    const prompt = `You help Ana Silva's team. ${"Answer politely and briefly. ".repeat(110)}`;
    /** The model's answer for `texts`, each name a PERSON finding, masked as the model masks. */
    const answered = (...texts: string[]): PiiDetectionOutcome => ({
      kind: "detected",
      // The model reads each text trimmed, so its offsets and masked text are of the trimmed text.
      results: texts.map((sent) => {
        const text = sent.trim();
        const findings = [...text.matchAll(/Ana Silva|Ana|Rui/g)].map((match) => ({
          entity_type: "PERSON",
          start: match.index,
          end: match.index + match[0].length,
          score: 0.9,
        }));
        const anonymized = text.replaceAll(/Ana Silva|Ana|Rui/g, "<PERSON>");
        return { status: "processed", raw_response: { anonymized, results: findings } };
      }),
    });
    const batch = (message: string) => ({ ...strictBatch(), texts: [prompt, message] });

    /** @scenario "A long text sent again is cleared from the first answer, not sent to the model again" */
    it("sends only the new text, clears the repeat as first answered and prices the whole span", async () => {
      const { analysis, memoryModel, sent, priced } = setup();
      memoryModel.answerWith(answered(prompt, "call Ana"));
      await analysis.clearPresidio(batch("call Ana"));
      memoryModel.answerWith(answered("ask Rui"));

      const second = await analysis.clearPresidio(batch("ask Rui"));

      expect(prompt.length).toBeGreaterThan(3_000);
      expect(sent(memoryModel).map((request) => request.texts)).toEqual([
        [prompt, "call Ana"],
        ["ask Rui"],
      ]);
      expect(second).toEqual([prompt.replace("Ana Silva", "[PERSON]"), "ask [PERSON]"]);
      expect(priced.map((fact) => fact.characters)).toEqual([prompt.length + 8, prompt.length + 7]);
      memoryModel.answerWith(answered("ask Rui"));
      await analysis.clearPresidio({ ...batch("ask Rui"), recordKey: "trace-1:span-1" });
      memoryModel.answerWith(answered("ask Rui"));
      await analysis.clearPresidio({ ...batch("ask Rui"), recordKey: "trace-1:span-1" });
      expect(priced).toHaveLength(4);
      const [, , run, retry] = priced;
      expect(run?.requestId).toEqual(expect.any(String));
      expect(retry?.requestId).toBe(run?.requestId);
    });

    /** @scenario "A long text sent again is cleared from the first answer, not sent to the model again" */
    it("leaves one usage line per span, naming and counting the texts it held", async () => {
      const { analysis, memoryModel, held, clearedBatches, usage } = setup();
      memoryModel.answerWith(answered(prompt, "call Ana"));
      await analysis.clearPresidio(batch("call Ana"));
      memoryModel.answerWith(answered("ask Rui"));
      await analysis.clearPresidio(batch("ask Rui"));
      await analysis.clearPresidio({ ...strictBatch(), texts: [prompt] });

      expect(
        usage.map((line) => [line.fields.outcome, line.fields.texts, line.fields.held]),
      ).toEqual([
        ["ok", 2, undefined],
        ["ok", 1, 1],
        ["held", 0, 1],
      ]);
      expect(usage[2]?.fields).toMatchObject({ characters: 0, durationMs: 0 });
      expect(held).toEqual([0, 1, 1]);
      expect(clearedBatches).toEqual(["ok", "ok", "held"]);
    });

    /** @scenario "A line's answer is reused only under the same project and settings" */
    it("never reuses a text cleared for no entities where the level's own entities apply", async () => {
      const { analysis, memoryModel, sent } = setup();
      memoryModel.answerWith({
        kind: "detected",
        results: [prompt, "call Ana"].map((text) => ({
          status: "processed",
          raw_response: { anonymized: text, results: [] },
        })),
      });
      await analysis.clearPresidio({ ...batch("call Ana"), entities: [] });
      memoryModel.answerWith(answered(prompt, "ask Rui"));

      const second = await analysis.clearPresidio(batch("ask Rui"));

      expect(sent(memoryModel).map((request) => request.texts)).toEqual([
        [prompt, "call Ana"],
        [prompt, "ask Rui"],
      ]);
      expect(second?.[0]).not.toContain("Ana Silva");
    });
  });

  describe("when one call holds 64 spans and neither the queue nor the outbox answers", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    /** @scenario "A call holding many spans waits for their spend writes together" */
    it("returns the redaction within one fact's bound, each span's fact tried three times", async () => {
      vi.useFakeTimers();
      const { analysis, memoryModel, priced } = setup({ spendStalls: true });
      const texts = Array.from({ length: 64 }, (_, span) => `call Ana Silva, order ${span}`);
      const pieces = texts.map(({ length }, text) => ({
        text,
        start: 0,
        end: length,
        whole: true,
      }));
      const packed = modelTextsOf({ texts, pieces }).map((modelText) =>
        modelTextOf({ texts, modelText }),
      );
      memoryModel.answerWith(maskedNames(packed));
      let settled = false;

      const clearing = analysis
        .clearPresidio({
          ...strictBatch(),
          texts,
          recordKeys: texts.map((_, span) => `trace-1:span-${span}`),
        })
        .finally(() => {
          settled = true;
        });
      // Three writes of 500 ms, 300 ms of waits between them, then the outbox's 5 s.
      await vi.advanceTimersByTimeAsync(6_799);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);

      expect(settled).toBe(true);
      expect(await clearing).toEqual(texts.map((_, span) => `call [PERSON], order ${span}`));
      expect(priced).toHaveLength(3 * 64);
      expect(new Set(priced.map(({ requestId }) => requestId)).size).toBe(64);
    });
  });

  describe("given a self-hosted deployment that names the model, with its flag forced on", () => {
    describe("when the organization's active plan is not Enterprise", () => {
      /** @scenario "A self-hosted organization without an Enterprise licence keeps the fallback path" */
      it("sends the batch to Presidio, counts it not_licensed and prices nothing", async () => {
        const { analysis, presidio, memoryModel, sent, fallbacks, priced } = setup({
          selfHosted: true,
          planType: "OPEN_SOURCE",
        });
        presidio.answerWith(anonymized("call <PERSON>"));

        const cleared = await analysis.clearPresidio(strictBatch());

        expect(cleared).toEqual(["call [PERSON]"]);
        expect(sent(memoryModel)).toHaveLength(0);
        expect(sent(presidio)).toHaveLength(1);
        expect(fallbacks).toEqual(["not_licensed"]);
        expect(priced).toEqual([]);
      });

      it("logs the organization once a minute, not once per batch", async () => {
        vi.useFakeTimers();
        try {
          const { analysis, presidio, usage, fallbacks } = setup({
            selfHosted: true,
            planType: "OPEN_SOURCE",
          });
          for (let batch = 0; batch < 3; batch++) presidio.answerWith(anonymized("call <PERSON>"));
          const outcomes = () => usage.map((line) => [line.level, line.fields.outcome]);

          await analysis.clearPresidio(strictBatch());
          await vi.advanceTimersByTimeAsync(59_999);
          await analysis.clearPresidio(strictBatch());
          expect(outcomes()).toEqual([["info", "not_licensed"]]);
          expect(usage[0]?.fields).toMatchObject({
            organizationId: ORGANIZATION_ID,
            findings: 0,
          });

          await vi.advanceTimersByTimeAsync(1);
          await analysis.clearPresidio(strictBatch());
          expect(outcomes()).toEqual([
            ["info", "not_licensed"],
            ["info", "not_licensed"],
          ]);
          expect(fallbacks).toEqual(["not_licensed", "not_licensed", "not_licensed"]);
        } finally {
          vi.useRealTimers();
        }
      });
    });

    describe("when the organization's Enterprise licence has expired", () => {
      /** @scenario "A self-hosted organization whose Enterprise licence expired keeps the fallback path" */
      it("sends the batch to Presidio and counts it not_licensed", async () => {
        // Entitlement answers a lapsed licence with the free baseline plan (its
        // "An expired license resolves the baseline plan" scenario).
        const { analysis, presidio, memoryModel, sent, fallbacks } = setup({
          selfHosted: true,
          planSource: "free",
          planType: "OPEN_SOURCE",
        });
        presidio.answerWith(anonymized("call <PERSON>"));

        const cleared = await analysis.clearPresidio(strictBatch());

        expect(cleared).toEqual(["call [PERSON]"]);
        expect(sent(memoryModel)).toHaveLength(0);
        expect(sent(presidio)).toHaveLength(1);
        expect(fallbacks).toEqual(["not_licensed"]);
      });
    });

    describe("when the organization's active plan is Enterprise", () => {
      /** @scenario "A self-hosted organization with an Enterprise licence goes to the PII redaction model" */
      it("sends the batch to the model and leaves Presidio uncalled", async () => {
        const { analysis, presidio, memoryModel, sent, planReads } = setup({ selfHosted: true });
        memoryModel.answerWith(anonymized("call <PERSON>"));

        const cleared = await analysis.clearPresidio(strictBatch());

        expect(cleared).toEqual(["call [PERSON]"]);
        expect(sent(memoryModel)).toHaveLength(1);
        expect(sent(presidio)).toHaveLength(0);
        expect(planReads).toEqual([ORGANIZATION_ID]);
      });

      /** @scenario "A self-hosted install's call is recorded at a price of zero without reading the free list" */
      it("records the call at zero and reads neither the free list nor the acceptance", async () => {
        const { analysis, memoryModel, priced, freeListReads, acceptanceReads } = setup({
          selfHosted: true,
          accepted: false,
        });
        memoryModel.answerWith(anonymized("call <PERSON>"));

        await analysis.clearPresidio(strictBatch());

        expect(priced).toEqual([expect.objectContaining({ characters: 8, priceNanoUsd: 0 })]);
        expect(freeListReads()).toEqual([]);
        expect(acceptanceReads).toEqual([]);
      });
    });

    /** @scenario "A self-hosted organization's plan is read once a minute" */
    it("reads the organization's plan once a minute, sharing a read in flight", async () => {
      vi.useFakeTimers();
      try {
        const { analysis, memoryModel, planReads } = setup({ selfHosted: true });
        for (let batch = 0; batch < 4; batch++) memoryModel.answerWith(anonymized("call <PERSON>"));

        await Promise.all([
          analysis.clearPresidio(strictBatch()),
          analysis.clearPresidio(strictBatch()),
        ]);
        await vi.advanceTimersByTimeAsync(59_999);
        await analysis.clearPresidio(strictBatch());
        expect(planReads).toEqual([ORGANIZATION_ID]);

        await vi.advanceTimersByTimeAsync(1);
        await analysis.clearPresidio(strictBatch());
        expect(planReads).toEqual([ORGANIZATION_ID, ORGANIZATION_ID]);
      } finally {
        vi.useRealTimers();
      }
    });

    it("sends the batch to Presidio as a routing error when the plan cannot be read", async () => {
      const { analysis, presidio, memoryModel, sent, fallbacks } = setup({
        selfHosted: true,
        planFails: true,
      });
      presidio.answerWith(anonymized("call <PERSON>"));

      await analysis.clearPresidio(strictBatch());

      expect(sent(memoryModel)).toHaveLength(0);
      expect(sent(presidio)).toHaveLength(1);
      expect(fallbacks).toEqual(["routing_error"]);
    });

    it("never reads the plan when the flag is off for the organization", async () => {
      const { analysis, presidio, planReads } = setup({ selfHosted: true, allowlisted: false });
      presidio.answerWith(anonymized("call <PERSON>"));

      await analysis.clearPresidio(strictBatch());

      expect(planReads).toEqual([]);
    });
  });

  describe("given LangWatch Cloud and an allowlisted organization on a plan other than Enterprise", () => {
    /** @scenario "LangWatch Cloud routes the model without reading the plan" */
    it("sends the batch to the model and never reads the plan", async () => {
      const { analysis, memoryModel, sent, planReads } = setup({ planType: "LAUNCH" });
      memoryModel.answerWith(anonymized("call <PERSON>"));

      await analysis.clearPresidio(strictBatch());

      expect(sent(memoryModel)).toHaveLength(1);
      expect(planReads).toEqual([]);
    });
  });

  describe("given LangWatch Cloud and an organization on the model flag, not on the free list", () => {
    describe("when no organization admin accepted the model's price", () => {
      /** @scenario "A Strict organization that never accepted the price stays on the fallback, unbilled" */
      it("sends the batch to Presidio, counts it not_accepted and prices nothing", async () => {
        const { analysis, presidio, memoryModel, sent, fallbacks, priced } = setup({
          accepted: false,
        });
        presidio.answerWith(anonymized("call <PERSON>"));

        const cleared = await analysis.clearPresidio(strictBatch());

        expect(cleared).toEqual(["call [PERSON]"]);
        expect(sent(memoryModel)).toHaveLength(0);
        expect(sent(presidio)).toHaveLength(1);
        expect(fallbacks).toEqual(["not_accepted"]);
        expect(priced).toEqual([]);
      });

      /** @scenario "A Strict organization that never accepted the price stays on the fallback, unbilled" */
      it("logs the organization once a minute, not once per batch", async () => {
        vi.useFakeTimers();
        try {
          const { analysis, presidio, usage, fallbacks } = setup({ accepted: false });
          for (let batch = 0; batch < 3; batch++) presidio.answerWith(anonymized("call <PERSON>"));
          const outcomes = () => usage.map((line) => [line.level, line.fields.outcome]);

          await analysis.clearPresidio(strictBatch());
          await vi.advanceTimersByTimeAsync(59_999);
          await analysis.clearPresidio(strictBatch());
          expect(outcomes()).toEqual([["info", "not_accepted"]]);
          expect(usage[0]).toEqual({
            level: "info",
            message: "PII redaction model call",
            fields: {
              organizationId: ORGANIZATION_ID,
              projectId: PROJECT_ID,
              texts: 1,
              characters: 8,
              findings: 0,
              outcome: "not_accepted",
              durationMs: 0,
            },
          });

          await vi.advanceTimersByTimeAsync(1);
          await analysis.clearPresidio(strictBatch());
          expect(outcomes()).toEqual([
            ["info", "not_accepted"],
            ["info", "not_accepted"],
          ]);
          expect(fallbacks).toEqual(["not_accepted", "not_accepted", "not_accepted"]);
        } finally {
          vi.useRealTimers();
        }
      });
    });

    describe("when release_strict_credits is on and nobody pays for Strict", () => {
      /** @scenario "A Strict check is routed by its payer" */
      it("sends the batch to Presidio, counts it no_credits and logs it once a minute", async () => {
        vi.useFakeTimers();
        try {
          const { analysis, presidio, memoryModel, sent, fallbacks, usage, priced, payerReads } =
            setup({ accepted: true, creditsReleased: true, payer: "none" });
          presidio.answerWith(anonymized("call <PERSON>"));
          presidio.answerWith(anonymized("call <PERSON>"));

          await analysis.clearPresidio(strictBatch());
          await vi.advanceTimersByTimeAsync(59_999);
          await analysis.clearPresidio(strictBatch());

          expect(sent(memoryModel)).toHaveLength(0);
          expect(sent(presidio)).toHaveLength(2);
          expect(fallbacks).toEqual(["no_credits", "no_credits"]);
          expect(usage.map((line) => [line.level, line.fields.outcome])).toEqual([
            ["info", "no_credits"],
          ]);
          expect(priced).toEqual([]);
          expect(payerReads).toEqual([ORGANIZATION_ID]);
        } finally {
          vi.useRealTimers();
        }
      });
    });

    describe("when an organization admin accepted the model's price", () => {
      /** @scenario "An organization that accepted the price goes to the model and is priced" */
      it("sends the batch to the model and prices it at the published rate", async () => {
        const { analysis, presidio, memoryModel, sent, priced, acceptanceReads } = setup({
          accepted: true,
        });
        memoryModel.answerWith(anonymized("call <PERSON>"));

        await analysis.clearPresidio(strictBatch());

        expect(sent(memoryModel)).toHaveLength(1);
        expect(sent(presidio)).toHaveLength(0);
        expect(priced).toEqual([expect.objectContaining({ characters: 8, priceNanoUsd: 4_000 })]);
        expect(acceptanceReads).toEqual([ORGANIZATION_ID]);
      });
    });

    /** @scenario "The free list and the acceptance are read once a minute per organization" */
    /** @scenario "The free list is read once per minute per organization" */
    it("reads the free list and the acceptance once a minute", async () => {
      vi.useFakeTimers();
      try {
        const { analysis, memoryModel, freeListReads, acceptanceReads } = setup();
        for (let batch = 0; batch < 4; batch++) memoryModel.answerWith(anonymized("call <PERSON>"));

        await Promise.all([
          analysis.clearPresidio(strictBatch()),
          analysis.clearPresidio(strictBatch()),
        ]);
        await vi.advanceTimersByTimeAsync(59_999);
        await analysis.clearPresidio(strictBatch());
        expect(freeListReads()).toHaveLength(1);
        expect(acceptanceReads).toEqual([ORGANIZATION_ID]);

        await vi.advanceTimersByTimeAsync(1);
        await analysis.clearPresidio(strictBatch());
        expect(freeListReads()).toHaveLength(2);
        expect(acceptanceReads).toEqual([ORGANIZATION_ID, ORGANIZATION_ID]);
      } finally {
        vi.useRealTimers();
      }
    });

    /** @scenario "The free list and the acceptance are read once a minute per organization" */
    it("sends the batch to Presidio as a routing error when the acceptance cannot be read", async () => {
      const { analysis, presidio, memoryModel, sent, fallbacks, priced } = setup({
        acceptanceFails: true,
      });
      presidio.answerWith(anonymized("call <PERSON>"));

      await expect(analysis.clearPresidio(strictBatch())).resolves.toEqual(["call [PERSON]"]);
      expect(sent(memoryModel)).toHaveLength(0);
      expect(fallbacks).toEqual(["routing_error"]);
      expect(priced).toEqual([]);
    });

    /** @scenario "A batch whose free list cannot be read goes to the fallback and is priced for nobody" */
    it("sends the batch to Presidio as a routing error when the free list cannot be read", async () => {
      const { analysis, presidio, memoryModel, sent, fallbacks, priced } = setup({
        freeFails: true,
      });
      presidio.answerWith(anonymized("call <PERSON>"));

      await expect(analysis.clearPresidio(strictBatch())).resolves.toEqual(["call [PERSON]"]);
      expect(sent(memoryModel)).toHaveLength(0);
      expect(fallbacks).toEqual(["routing_error"]);
      expect(priced).toEqual([]);
    });
  });

  describe("given LangWatch Cloud and an organization on the model flag and the free list", () => {
    /** @scenario "An organization on the free list reaches the model with no acceptance" */
    it("sends the batch to the model, records it at zero and never reads the acceptance", async () => {
      const { analysis, memoryModel, sent, priced, acceptanceReads } = setup({
        free: true,
        accepted: false,
      });
      memoryModel.answerWith(anonymized("call <PERSON>"));

      await analysis.clearPresidio(strictBatch());

      expect(sent(memoryModel)).toHaveLength(1);
      expect(priced).toEqual([expect.objectContaining({ characters: 8, priceNanoUsd: 0 })]);
      expect(acceptanceReads).toEqual([]);
    });

    /** @scenario "A free-list change during a model call never prices that call" */
    it("records the call at zero when the organization leaves the free list mid-call", async () => {
      let answer: (() => void) | undefined;
      const slowModel: PresidioChannel = {
        detect: (input: PiiDetectionRequest) =>
          input.texts.length === 0
            ? Promise.resolve({ kind: "detected", results: [] })
            : new Promise((resolve) => {
                answer = () => resolve(anonymized("call <PERSON>"));
              }),
      };
      const { analysis, priced, setFree, freeListReads } = setup({
        free: true,
        accepted: false,
        model: slowModel,
      });

      const clearing = analysis.clearPresidio(strictBatch());
      await vi.waitFor(() => expect(answer).toBeDefined());
      setFree(false);
      answer?.();

      await expect(clearing).resolves.toEqual(["call [PERSON]"]);
      expect(priced).toEqual([expect.objectContaining({ characters: 8, priceNanoUsd: 0 })]);
      expect(freeListReads()).toHaveLength(1);
    });
  });

  describe("given an organization allowlisted for the model", () => {
    /** @scenario "An allowlisted organization's strict analysis goes to the PII redaction model" */
    it("sends the batch to the model and leaves Presidio uncalled", async () => {
      const { analysis, presidio, memoryModel, flagReads, sent } = setup();
      memoryModel.answerWith(anonymized("call <PERSON>"));

      const cleared = await analysis.clearPresidio(strictBatch());

      expect(cleared).toEqual(["call [PERSON]"]);
      expect(sent(memoryModel)).toHaveLength(1);
      expect(sent(presidio)).toHaveLength(0);
      expect(flagReads).toEqual([
        {
          key: "release_pii_redaction_model_enabled",
          target: { kind: "project", projectId: PROJECT_ID, organizationId: ORGANIZATION_ID },
        },
        {
          key: "release_pii_redaction_model_free",
          target: { kind: "organization", organizationId: ORGANIZATION_ID },
        },
        // Accepted and priced, so whether credits are released is asked too (ADR-250).
        {
          key: "release_strict_credits",
          target: { kind: "organization", organizationId: ORGANIZATION_ID },
        },
      ]);
    });

    it("reads the project's organization once for consecutive batches", async () => {
      const { analysis, memoryModel, scopeReads } = setup();
      memoryModel.answerWith(anonymized("call <PERSON>"));
      memoryModel.answerWith(anonymized("call <PERSON>"));

      await analysis.clearPresidio(strictBatch());
      await analysis.clearPresidio(strictBatch());

      expect(scopeReads).toEqual([PROJECT_ID]);
    });

    it("reads the project's organization once for concurrent batches", async () => {
      const { analysis, memoryModel, scopeReads } = setup();
      memoryModel.answerWith(anonymized("call <PERSON>"));
      memoryModel.answerWith(anonymized("call <PERSON>"));
      memoryModel.answerWith(anonymized("call <PERSON>"));

      const cleared = await Promise.all([
        analysis.clearPresidio(strictBatch()),
        analysis.clearPresidio(strictBatch()),
        analysis.clearPresidio(strictBatch()),
      ]);

      expect(cleared).toEqual([["call [PERSON]"], ["call [PERSON]"], ["call [PERSON]"]]);
      expect(scopeReads).toEqual([PROJECT_ID]);
    });

    it("reads the organization again after a failed lookup", async () => {
      const { analysis, memoryModel, presidio, scopeReads, failNextScopeRead } = setup();
      presidio.answerWith(anonymized("call <PERSON>"));
      memoryModel.answerWith(anonymized("call <PERSON>"));
      failNextScopeRead();

      await expect(analysis.clearPresidio(strictBatch())).resolves.toEqual(["call [PERSON]"]);
      await expect(analysis.clearPresidio(strictBatch())).resolves.toEqual(["call [PERSON]"]);

      expect(scopeReads).toEqual([PROJECT_ID, PROJECT_ID]);
    });

    describe("when the organization lookup is a minute old", () => {
      afterEach(() => {
        vi.useRealTimers();
      });

      it("reads the project's organization again", async () => {
        vi.useFakeTimers();
        const { analysis, memoryModel, scopeReads } = setup();
        memoryModel.answerWith(anonymized("call <PERSON>"));
        memoryModel.answerWith(anonymized("call <PERSON>"));
        memoryModel.answerWith(anonymized("call <PERSON>"));

        await analysis.clearPresidio(strictBatch());
        await vi.advanceTimersByTimeAsync(59_999);
        await analysis.clearPresidio(strictBatch());
        expect(scopeReads).toEqual([PROJECT_ID]);

        await vi.advanceTimersByTimeAsync(1);
        await expect(analysis.clearPresidio(strictBatch())).resolves.toEqual(["call [PERSON]"]);
        expect(scopeReads).toEqual([PROJECT_ID, PROJECT_ID]);
      });
    });
  });

  describe("when a batch is routed to the model", () => {
    /** @scenario "Each PII redaction model call leaves one usage log line" */
    it("logs one line with counts and ids, and no text or finding value", async () => {
      const { analysis, memoryModel, fallbacks, usage } = setup();
      memoryModel.answerWith({
        kind: "detected",
        results: [
          {
            status: "processed",
            raw_response: {
              anonymized: "call <PERSON> at <PHONE_NUMBER>\n---\nnothing here",
              results: [
                { entity_type: "PERSON", start: 5, end: 8, score: 0.9 },
                { entity_type: "PHONE_NUMBER", start: 12, end: 23, score: 0.9 },
              ],
            },
          },
        ],
      });

      await analysis.clearPresidio({
        texts: ["call Ana at +3161234567", "nothing here"],
        piiRedactionLevel: "STRICT",
        effectivePiiLevel: "strict",
        projectId: PROJECT_ID,
      });

      expect(usage).toHaveLength(1);
      const [line] = usage;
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
      expect(fallbacks).toEqual([]);
    });

    /** @scenario "Each PII redaction model call leaves one usage log line" */
    it("logs a refusal as an error with its class name only, and counts it", async () => {
      const { analysis, presidio, fallbacks, fallbackScopes, usage } = setup({
        model: scriptedModel([{ kind: "refuse" }, { kind: "refuse" }]).channel,
      });
      presidio.answerWith(anonymized("call <PERSON>"));

      await analysis.clearPresidio(strictBatch());

      expect(fallbacks).toEqual(["error"]);
      expect(fallbackScopes).toEqual([
        {
          organizationId: ORGANIZATION_ID,
          detail: "malformed",
          characters: 8,
          sizes: {
            texts: 1,
            characters: 8,
            calls: 1,
            heldTexts: 0,
            heldCalls: 0,
            oversizedBatches: 0,
          },
        },
      ]);
      expect(usage).toHaveLength(1);
      expect(usage[0]!.level).toBe("warn");
      expect(usage[0]!.fields).toMatchObject({
        outcome: "error",
        errorName: "LangevalsPiiDetectionError",
        detail: "malformed",
        findings: 0,
        texts: 1,
        characters: 8,
        retried: true,
      });
      expect(JSON.stringify(usage[0])).not.toContain("Ana");
    });

    /** @scenario "Each PII redaction model call leaves one usage log line" */
    it("names a refusal the model reported in its result as result_error", async () => {
      const { analysis, presidio, memoryModel, fallbackScopes, usage } = setup();
      memoryModel.answerWith({
        kind: "detected",
        results: [
          {
            status: "error",
            error_type: "ValueError",
            details: "the model failed on Ana",
            traceback: [],
          },
        ],
      });
      presidio.answerWith(anonymized("call <PERSON>"));

      await analysis.clearPresidio(strictBatch());

      expect(fallbackScopes).toEqual([
        {
          organizationId: ORGANIZATION_ID,
          detail: "result_error",
          characters: 8,
          sizes: {
            texts: 1,
            characters: 8,
            calls: 1,
            heldTexts: 0,
            heldCalls: 0,
            oversizedBatches: 0,
          },
        },
      ]);
      expect(usage[0]!.fields).toMatchObject({ outcome: "error", detail: "result_error" });
      expect(JSON.stringify(usage[0])).not.toContain("Ana");
    });

    describe("when the model has not answered in time", () => {
      afterEach(() => {
        vi.useRealTimers();
      });

      /** @scenario "Each PII redaction model call leaves one usage log line" */
      it("logs the call as a timeout and counts the fallback", async () => {
        vi.useFakeTimers();
        const lambda = hangingLambda();
        const { analysis, presidio, fallbacks, usage } = setup({
          model: lambda.channel,
          modelTimeoutMs: PII_REDACTION_MODEL_TIMEOUT_MS,
        });
        presidio.answerWith(anonymized("call <PERSON>"));

        const cleared = analysis.clearPresidio(strictBatch());
        await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_TIMEOUT_MS);
        await cleared;

        expect(fallbacks).toEqual(["timeout"]);
        expect(usage).toHaveLength(1);
        expect(usage[0]!.level).toBe("warn");
        expect(usage[0]!.fields).toMatchObject({ outcome: "timeout", errorName: "AbortError" });
        expect(usage[0]!.fields).not.toHaveProperty("retried");
        expect(usage[0]!.fields.durationMs).toBeGreaterThanOrEqual(PII_REDACTION_MODEL_TIMEOUT_MS);
      });
    });

    it("counts a routing that cannot be decided as a fallback, tallied for its organization", async () => {
      const { analysis, presidio, fallbacks, fallbackScopes, usage } = setup({ flagFails: true });
      presidio.answerWith(anonymized("call <PERSON>"));

      await analysis.clearPresidio(strictBatch());

      expect(fallbacks).toEqual(["routing_error"]);
      expect(fallbackScopes).toEqual([
        {
          organizationId: ORGANIZATION_ID,
          characters: 8,
          sizes: {
            texts: 1,
            characters: 8,
            calls: 0,
            heldTexts: 0,
            heldCalls: 0,
            oversizedBatches: 0,
          },
        },
      ]);
      expect(usage).toHaveLength(0);
    });

    it("counts a routing whose project cannot be read with no organization to tally", async () => {
      const { analysis, presidio, fallbacks, fallbackScopes, failNextScopeRead } = setup();
      presidio.answerWith(anonymized("call <PERSON>"));
      failNextScopeRead();

      await analysis.clearPresidio(strictBatch());

      expect(fallbacks).toEqual(["routing_error"]);
      expect(fallbackScopes).toEqual([
        {
          organizationId: undefined,
          characters: 8,
          sizes: {
            texts: 1,
            characters: 8,
            calls: 0,
            heldTexts: 0,
            heldCalls: 0,
            oversizedBatches: 0,
          },
        },
      ]);
    });
  });

  describe("given an allowlisted organization, by its resolved privacy policy", () => {
    /** The whole redaction pass, its policy resolved as `resolve` says. */
    function redactionUnder({
      analysis,
      resolve,
    }: {
      analysis: PiiAnalysisService;
      resolve: () => Promise<ResolvedDataPrivacy>;
    }) {
      return OtlpSpanPiiRedactionService.create({
        transport: analysis,
        isProduction: true,
        nativePolicyEnforced: true,
        piiRedactionMaxAttributeLength: 400_000,
        dataPrivacy: { getResolvedForProject: resolve },
      });
    }

    /** A span redacted through the whole span pass. */
    async function redactSpanUnder(input: {
      analysis: PiiAnalysisService;
      resolve: () => Promise<ResolvedDataPrivacy>;
    }) {
      const service = redactionUnder(input);
      const span = spanWith("call Ana");
      await service.redactSpan({
        span,
        resource: null,
        piiRedactionLevel: "STRICT",
        tenantId: createTenantId(PROJECT_ID),
      });
      return span.attributes[0]?.value.stringValue;
    }

    /** @scenario "Only a batch whose effective PII level is strict reaches the PII redaction model" */
    it("sends a strict policy's batch to the model", async () => {
      const { analysis, presidio, memoryModel, sent } = setup();
      memoryModel.answerWith(anonymized("call <PERSON>"));

      const redacted = await redactSpanUnder({
        analysis,
        resolve: async () => policyAt({ level: "strict" }),
      });

      expect(redacted).toBe("call [PERSON]");
      expect(sent(memoryModel)).toHaveLength(1);
      expect(sent(presidio)).toHaveLength(0);
    });

    /** @scenario "Only a batch whose effective PII level is strict reaches the PII redaction model" */
    it("sends an essential policy's batch to the model when the request says STRICT", async () => {
      const { analysis, presidio, memoryModel, sent } = setup();
      memoryModel.answerWith(anonymized("call <PERSON>"));

      const redacted = await redactSpanUnder({
        analysis,
        resolve: async () => policyAt({ level: "essential" }),
      });

      expect(redacted).toBe("call [PERSON]");
      expect(sent(memoryModel)).toHaveLength(1);
      expect(sent(presidio)).toHaveLength(0);
    });

    /** @scenario "Only a batch whose effective PII level is strict reaches the PII redaction model" */
    it("sends a custom policy's batch to Presidio, though the request says STRICT", async () => {
      const { analysis, presidio, memoryModel, flagReads, sent } = setup();
      presidio.answerWith(anonymized("call <PERSON>"));

      const redacted = await redactSpanUnder({
        analysis,
        // Every analysis-service entity, so the batch is the one a strict policy sends.
        resolve: async () => policyAt({ level: "custom", entities: [...STRICT_ONLY_PII_ENTITIES] }),
      });

      expect(redacted).toBe("call [PERSON]");
      expect(sent(presidio)).toHaveLength(1);
      expect(sent(memoryModel)).toHaveLength(0);
      expect(flagReads).toHaveLength(0);
    });

    /** @scenario "Only a batch whose effective PII level is strict reaches the PII redaction model" */
    it("sends the batch to Presidio when the policy cannot be loaded, counted as level_unresolved", async () => {
      const { analysis, presidio, memoryModel, sent, fallbacks, fallbackScopes } = setup();
      presidio.answerWith(anonymized("call <PERSON>"));

      const redacted = await redactSpanUnder({
        analysis,
        resolve: () => Promise.reject(new Error("database unreachable")),
      });

      expect(redacted).toBe("call [PERSON]");
      expect(sent(presidio)).toHaveLength(1);
      expect(sent(memoryModel)).toHaveLength(0);
      await vi.waitFor(() => expect(fallbacks).toEqual(["level_unresolved"]));
      expect(fallbackScopes[0]).toMatchObject({ organizationId: ORGANIZATION_ID });
    });

    it("sends the batch to Presidio without waiting for the level_unresolved count", async () => {
      const { analysis, presidio, sent, fallbacks } = setup({ flagHangs: true });
      presidio.answerWith(anonymized("call <PERSON>"));

      const redacted = await redactSpanUnder({
        analysis,
        resolve: () => Promise.reject(new Error("database unreachable")),
      });

      expect(redacted).toBe("call [PERSON]");
      expect(sent(presidio)).toHaveLength(1);
      expect(fallbacks).toEqual([]);
    });

    it("leaves the once-a-minute usage line to the next routed batch", async () => {
      const { analysis, presidio, usage, fallbacks, acceptanceReads } = setup({ accepted: false });
      presidio.answerWith(anonymized("call <PERSON>"));
      presidio.answerWith(anonymized("call <PERSON>"));

      await redactSpanUnder({
        analysis,
        resolve: () => Promise.reject(new Error("database unreachable")),
      });
      await vi.waitFor(() => expect(fallbacks).toEqual(["level_unresolved"]));
      await redactSpanUnder({ analysis, resolve: async () => policyAt({ level: "strict" }) });

      expect(acceptanceReads).toEqual([ORGANIZATION_ID]);
      expect(usage.map((line) => line.fields.outcome)).toEqual(["not_accepted"]);
    });

    it("does not count an unresolved policy of a project the model is not routed for", async () => {
      const { analysis, presidio, memoryModel, sent, fallbacks, flagReads } = setup({
        allowlisted: false,
      });
      presidio.answerWith(anonymized("call <PERSON>"));

      await redactSpanUnder({
        analysis,
        resolve: () => Promise.reject(new Error("database unreachable")),
      });
      await vi.waitFor(() => expect(flagReads).toHaveLength(1));
      await new Promise((settle) => setTimeout(settle, 0));

      expect(sent(memoryModel)).toHaveLength(0);
      expect(fallbacks).toEqual([]);
    });

    it("does not count a custom policy's batch, nor read the flag for it", async () => {
      const { analysis, presidio, flagReads, fallbacks } = setup();
      presidio.answerWith(anonymized("call <PERSON>"));

      await redactSpanUnder({
        analysis,
        resolve: async () => policyAt({ level: "custom", entities: [...STRICT_ONLY_PII_ENTITIES] }),
      });

      expect(flagReads).toHaveLength(0);
      expect(fallbacks).toEqual([]);
    });

    it("sends a strict policy's log record to the model too", async () => {
      const { analysis, presidio, memoryModel, sent } = setup();
      memoryModel.answerWith(anonymized("call <PERSON>"));
      const log = { body: "call Ana", attributes: {}, resourceAttributes: {} };

      await redactionUnder({
        analysis,
        resolve: async () => policyAt({ level: "strict" }),
      }).redactLog(log, "STRICT", createTenantId(PROJECT_ID));

      expect(log.body).toBe("call [PERSON]");
      expect(sent(memoryModel)).toHaveLength(1);
      expect(sent(presidio)).toHaveLength(0);
    });

    it("keeps a batch with no resolved level on Presidio without asking the flag", async () => {
      const { analysis, presidio, memoryModel, flagReads, sent } = setup();
      presidio.answerWith(anonymized("call <PERSON>"));

      await analysis.clearPresidio({ ...strictBatch(), effectivePiiLevel: undefined });

      expect(sent(memoryModel)).toHaveLength(0);
      expect(flagReads).toHaveLength(0);
    });
  });

  describe("when the model answers a batch, for billing", () => {
    /** @scenario "An answered batch is priced at the published rate per character" */
    it("records one priced fact for the organization and the project", async () => {
      const { analysis, memoryModel, priced } = setup();
      memoryModel.answerWith(anonymized("call <PERSON>"));

      await analysis.clearPresidio(strictBatch());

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

    /** @scenario "A batch the model did not answer is not priced" */
    it("records nothing when the model refuses and Presidio answers", async () => {
      const { analysis, presidio, priced } = setup();
      presidio.answerWith(anonymized("call <PERSON>"));

      await analysis.clearPresidio(strictBatch());

      expect(priced).toEqual([]);
    });

    /** @scenario "A batch the model did not answer is not priced" */
    it("records nothing when the model times out, nor while the model is skipped after", async () => {
      const abortingModel: PresidioChannel = {
        detect: (input: PiiDetectionRequest) =>
          input.texts.length === 0
            ? Promise.resolve({ kind: "detected", results: [] })
            : new Promise((_resolve, reject) => {
                input.signal.addEventListener("abort", () =>
                  reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
                );
              }),
      };
      const { analysis, presidio, priced, fallbacks } = setup({
        model: abortingModel,
        modelTimeoutMs: 5,
      });
      presidio.answerWith(anonymized("call <PERSON>"));
      presidio.answerWith(anonymized("call <PERSON>"));
      presidio.answerWith(anonymized("call <PERSON>"));
      presidio.answerWith(anonymized("call <PERSON>"));

      // The third timeout in a row opens the breaker; its retry, the probe, times out too.
      await analysis.clearPresidio(strictBatch());
      await analysis.clearPresidio(strictBatch());
      await analysis.clearPresidio(strictBatch());
      await analysis.clearPresidio(strictBatch());

      expect(fallbacks).toEqual(["timeout", "timeout", "timeout", "breaker_open"]);
      expect(priced).toEqual([]);
    });

    /** @scenario "A batch the model did not answer is not priced" */
    it("records nothing for a batch too long for the model", async () => {
      const { analysis, presidio, priced } = setup();
      presidio.answerWith(anonymized("x"));

      await analysis.clearPresidio({ ...strictBatch(), texts: ["x".repeat(8_001)] });

      expect(priced).toEqual([]);
    });

    /** @scenario "An organization that is not allowlisted is never priced" */
    it("records nothing for an organization not allowlisted", async () => {
      const { analysis, presidio, priced } = setup({ allowlisted: false });
      presidio.answerWith(anonymized("call <PERSON>"));

      await analysis.clearPresidio(strictBatch());

      expect(priced).toEqual([]);
    });

    describe("given spans redacted through the whole span pass", () => {
      async function redactSpans(spans: OtlpSpan[]) {
        const { analysis, memoryModel, priced } = setup();
        const service = OtlpSpanPiiRedactionService.create({
          transport: analysis,
          isProduction: true,
          nativePolicyEnforced: true,
          piiRedactionMaxAttributeLength: 400_000,
          dataPrivacy: { getResolvedForProject: async () => policyAt({ level: "strict" }) },
        });
        for (const span of spans) {
          memoryModel.answerWith(anonymized("call <PERSON>"));
          await service.redactSpan({
            span,
            resource: null,
            piiRedactionLevel: "STRICT",
            tenantId: createTenantId(PROJECT_ID),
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

  describe("given an organization not allowlisted for the model", () => {
    /** @scenario "An operator can go back to Presidio" */
    it("sends the batch to Presidio and nothing to the model", async () => {
      const { analysis, presidio, memoryModel, sent } = setup({ allowlisted: false });
      presidio.answerWith(anonymized("call <PERSON>"));

      const cleared = await analysis.clearPresidio(strictBatch());

      expect(cleared).toEqual(["call [PERSON]"]);
      expect(sent(presidio)).toHaveLength(1);
      expect(sent(memoryModel)).toHaveLength(0);
    });

    it("leaves no usage line and counts no fallback", async () => {
      const { analysis, presidio, fallbacks, usage } = setup({ allowlisted: false });
      presidio.answerWith(anonymized("call <PERSON>"));

      await analysis.clearPresidio(strictBatch());

      expect(usage).toHaveLength(0);
      expect(fallbacks).toHaveLength(0);
    });

    it("keeps a batch with no project on Presidio without asking the flag", async () => {
      const { analysis, presidio, flagReads } = setup();
      presidio.answerWith(anonymized("call <PERSON>"));

      await analysis.clearPresidio(strictBatch({ projectId: void 0 }));

      expect(flagReads).toHaveLength(0);
    });
  });

  describe("when the model fails for an allowlisted organization", () => {
    /** @scenario "A model failure sends the batch to the fallback, never to unredacted text" */
    it("sends the batch to Presidio when the model refuses", async () => {
      const { analysis, presidio, memoryModel, sent } = setup();
      presidio.answerWith(anonymized("call <PERSON>"));

      const cleared = await analysis.clearPresidio(strictBatch());

      expect(sent(memoryModel)).toHaveLength(2);
      expect(cleared).toEqual(["call [PERSON]"]);
    });

    /** @scenario "A model failure sends the batch to the fallback, never to unredacted text" */
    it("sends the batch to Presidio when the model runs out of time", async () => {
      const { analysis, presidio } = setup({ model: hangingModel, modelTimeoutMs: 5 });
      presidio.answerWith(anonymized("call <PERSON>"));

      await expect(analysis.clearPresidio(strictBatch())).resolves.toEqual(["call [PERSON]"]);
    });

    describe("when the model has not answered at the time cap", () => {
      afterEach(() => {
        vi.useRealTimers();
      });

      /** @scenario "A slow model call is aborted at 50 seconds" */
      it("aborts the Lambda invoke at 50 seconds and sends the batch to Presidio", async () => {
        vi.useFakeTimers();
        const lambda = hangingLambda();
        const { analysis, presidio, sent } = setup({
          model: lambda.channel,
          modelTimeoutMs: PII_REDACTION_MODEL_TIMEOUT_MS,
        });
        presidio.answerWith(anonymized("call <PERSON>"));

        const cleared = analysis.clearPresidio(strictBatch());
        await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_TIMEOUT_MS - 1);
        expect(lambda.signals).toHaveLength(1);
        expect(lambda.signals[0]!.aborted).toBe(false);
        expect(sent(presidio)).toHaveLength(0);

        await vi.advanceTimersByTimeAsync(1);
        expect(lambda.signals[0]!.aborted).toBe(true);
        // A timeout that leaves the breaker closed is not tried again (ADR-207 v11).
        await expect(cleared).resolves.toEqual(["call [PERSON]"]);
        expect(lambda.signals).toHaveLength(1);
        expect(sent(presidio)).toHaveLength(1);
      });

      /** @scenario "A slow model call is aborted at 50 seconds" */
      it("gives Presidio its own full timeout, so DLP is reached after 110 seconds", async () => {
        vi.useFakeTimers();
        expect(PII_REDACTION_MODEL_TIMEOUT_MS).toBe(50_000);
        expect(DATA_PRIVACY_PRESIDIO_TIMEOUT_MS).toBe(60_000);
        const lambda = hangingLambda();
        const slowPresidio = hangingPresidio();
        const { analysis, dlp } = setup({
          model: lambda.channel,
          modelTimeoutMs: PII_REDACTION_MODEL_TIMEOUT_MS,
          presidioChannel: slowPresidio.channel,
        });
        dlp.answerWith([{ start: 5, end: 8, quote: "Ana", infoType: "PERSON_NAME" }]);
        const policy = PiiRedactionPolicyService.create({
          transport: analysis,
          isProduction: true,
          nativePolicyEnforced: true,
          piiRedactionMaxAttributeLength: 400_000,
          dataPrivacy: { getResolvedForProject: () => Promise.reject(new Error("unused")) },
        });

        const clearing = policy.clearBatch([{ text: "call Ana", isNameExempt: false }], {
          piiRedactionLevel: "STRICT",
          effectivePiiLevel: "strict",
          mainMethod: "presidio",
          projectId: PROJECT_ID,
        });
        await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_TIMEOUT_MS);
        expect(lambda.signals).toHaveLength(1);
        expect(lambda.signals[0]!.aborted).toBe(true);
        expect(slowPresidio.signals).toHaveLength(1);

        await vi.advanceTimersByTimeAsync(DATA_PRIVACY_PRESIDIO_TIMEOUT_MS - 1);
        expect(slowPresidio.signals[0]!.aborted).toBe(false);
        expect(dlp.inspections).toHaveLength(0);

        await vi.advanceTimersByTimeAsync(1);
        expect(slowPresidio.signals[0]!.aborted).toBe(true);
        expect((await clearing).texts).toEqual(["call [REDACTED]"]);
        expect(dlp.inspections).toHaveLength(1);
      });

      /** A text Presidio reads in two requests; `answersAfterMs` says which it answers, when. */
      const clearTwoRequests = (answersAfterMs: readonly number[]) => {
        vi.useFakeTimers();
        const signals: AbortSignal[] = [];
        const presidioChannel: PresidioChannel = {
          detect: (request: PiiDetectionRequest) => {
            const answerMs = answersAfterMs[signals.length];
            signals.push(request.signal);
            return new Promise((resolve, reject) => {
              request.signal.addEventListener("abort", () => reject(new Error("aborted")));
              const results = request.texts.map(() => ({ status: "skipped" as const }));
              if (answerMs !== undefined)
                setTimeout(() => resolve({ kind: "detected", results }), answerMs);
            });
          },
        };
        const { analysis, dlp } = setup({
          presidioChannel: answeringEmptyBatches(presidioChannel),
        });
        answerAnaThenNothing({ dlp, windows: 5 });
        const policy = PiiRedactionPolicyService.create({
          transport: analysis,
          isProduction: true,
          nativePolicyEnforced: true,
          piiRedactionMaxAttributeLength: 1_000_000,
          dataPrivacy: { getResolvedForProject: () => Promise.reject(new Error("unused")) },
        });
        const text = "call Ana ".repeat(66_000);
        const clearing = policy.clearBatch([{ text, isNameExempt: false }], {
          piiRedactionLevel: "ESSENTIAL",
          effectivePiiLevel: "essential",
          mainMethod: "presidio",
          projectId: PROJECT_ID,
        });
        return { cleared: clearing.then(({ texts }) => texts), dlp, signals, text };
      };

      /** @scenario "Each Presidio request of a batch gets its own 60 seconds" */
      it("answers a text whose requests take 40 seconds each, without Google DLP", async () => {
        const { cleared, dlp, signals } = clearTwoRequests([40_000, 40_000]);

        await vi.advanceTimersByTimeAsync(80_000);

        expect(await cleared).toEqual([null]);
        expect(signals).toHaveLength(2);
        expect(dlp.inspections).toHaveLength(0);
      });

      /** @scenario "Each Presidio request of a batch gets its own 60 seconds" */
      it("stops a request 60 seconds after it started and sends the batch to Google DLP", async () => {
        const { cleared, dlp, signals, text } = clearTwoRequests([40_000]);
        await vi.advanceTimersByTimeAsync(40_000);
        expect(signals).toHaveLength(2);

        await vi.advanceTimersByTimeAsync(DATA_PRIVACY_PRESIDIO_TIMEOUT_MS - 1);
        expect(signals[1]!.aborted).toBe(false);
        expect(dlp.inspections).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(1);

        expect(signals[1]!.aborted).toBe(true);
        const [redacted] = await cleared;
        expect(signals).toHaveLength(2);
        expect(dlp.inspections.map((inspection) => inspection.text).join("")).toBe(text);
        expect(redacted?.startsWith("call [REDACTED] ")).toBe(true);
      });
    });

    /** @scenario "A model failure sends the batch to the fallback, never to unredacted text" */
    it("sends the batch to Presidio when the flag cannot be read", async () => {
      const { analysis, presidio, memoryModel, sent } = setup({ flagFails: true });
      presidio.answerWith(anonymized("call <PERSON>"));

      await expect(analysis.clearPresidio(strictBatch())).resolves.toEqual(["call [PERSON]"]);
      expect(sent(memoryModel)).toHaveLength(0);
    });

    /** @scenario "A model failure sends the batch to the fallback, never to unredacted text" */
    it("reaches the Google DLP fallback when Presidio fails too", async () => {
      const { analysis, dlp, presidio, memoryModel, sent } = setup();
      dlp.answerWith([{ start: 5, end: 8, quote: "Ana", infoType: "PERSON_NAME" }]);
      const policy = PiiRedactionPolicyService.create({
        transport: analysis,
        isProduction: true,
        nativePolicyEnforced: true,
        piiRedactionMaxAttributeLength: 400_000,
        dataPrivacy: { getResolvedForProject: () => Promise.reject(new Error("unused")) },
      });

      const { texts } = await policy.clearBatch([{ text: "call Ana", isNameExempt: false }], {
        piiRedactionLevel: "STRICT",
        effectivePiiLevel: "strict",
        mainMethod: "presidio",
        projectId: PROJECT_ID,
      });

      expect(sent(memoryModel)).toHaveLength(2);
      expect(sent(presidio)).toHaveLength(1);
      expect(dlp.inspections).toHaveLength(1);
      expect(texts).toEqual(["call [REDACTED]"]);
    });
  });

  describe("given a deployment that names no model", () => {
    /** @scenario "A deployment that names no model behaves exactly as today" */
    it("sends the batch to Presidio without reading the flag or the project", async () => {
      const { analysis, presidio, flagReads, scopeReads, sent } = setup({ modelConfigured: false });
      presidio.answerWith(anonymized("call <PERSON>"));

      const cleared = await analysis.clearPresidio(strictBatch());

      expect(cleared).toEqual(["call [PERSON]"]);
      expect(sent(presidio)).toHaveLength(1);
      expect(flagReads).toHaveLength(0);
      expect(scopeReads).toHaveLength(0);
    });
  });

  describe("given an allowlisted organization and a long batch", () => {
    /** @scenario "A long batch skips the model and goes to the fallback" */
    it("sends a batch over 8,000 characters to Presidio and nothing to the model", async () => {
      const { analysis, presidio, memoryModel, sent } = setup();
      presidio.answerWith({
        kind: "detected",
        results: [
          { status: "processed", raw_response: { anonymized: "<PERSON>" } },
          { status: "skipped" },
        ],
      });

      const cleared = await analysis.clearPresidio({
        texts: ["a".repeat(5_000), "b".repeat(3_001)],
        piiRedactionLevel: "STRICT",
        effectivePiiLevel: "strict",
        projectId: PROJECT_ID,
      });

      expect(cleared).toEqual(["[PERSON]", null]);
      expect(sent(memoryModel)).toHaveLength(0);
      expect(sent(presidio)).toHaveLength(1);
    });

    it("still sends a batch of exactly 8,000 characters to the model", async () => {
      const { analysis, presidio, memoryModel, sent } = setup();
      memoryModel.answerWith(anonymized("<PERSON>"));

      await analysis.clearPresidio({
        texts: ["a".repeat(8_000)],
        piiRedactionLevel: "STRICT",
        effectivePiiLevel: "strict",
        projectId: PROJECT_ID,
      });

      expect(sent(memoryModel)).toHaveLength(1);
      expect(sent(presidio)).toHaveLength(0);
    });

    /** @scenario "Each PII redaction model call leaves one usage log line" */
    it("logs a long batch as too_long and counts it", async () => {
      const { analysis, presidio, fallbacks, usage } = setup();
      presidio.answerWith(anonymized("<PERSON>"));

      await analysis.clearPresidio({
        texts: ["a".repeat(8_001)],
        piiRedactionLevel: "STRICT",
        effectivePiiLevel: "strict",
        projectId: PROJECT_ID,
      });

      expect(fallbacks).toEqual(["too_long"]);
      expect(usage.map((line) => line.fields)).toEqual([
        {
          organizationId: ORGANIZATION_ID,
          projectId: PROJECT_ID,
          texts: 1,
          characters: 8_001,
          oversized: true,
          findings: 0,
          outcome: "too_long",
          durationMs: 0,
        },
      ]);
    });
  });

  describe("given a model that has just timed out", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    /** Answers every Presidio batch, so a skipped or failed model call still clears. */
    function setupWith(turns: ModelTurn[]) {
      vi.useFakeTimers();
      const model = scriptedModel(turns);
      const context = setup({
        model: model.channel,
        modelTimeoutMs: PII_REDACTION_MODEL_TIMEOUT_MS,
      });
      for (let i = 0; i < 10; i++) context.presidio.answerWith(anonymized("call <PERSON>"));
      return { ...context, model };
    }

    /** One batch that waits out the time cap per try, two when its timeout opens the breaker. */
    async function timeOut(analysis: PiiAnalysisService, tries = 2) {
      const cleared = analysis.clearPresidio(strictBatch());
      await vi.advanceTimersByTimeAsync(tries * PII_REDACTION_MODEL_TIMEOUT_MS);
      await expect(cleared).resolves.toEqual(["call [PERSON]"]);
    }

    /** The four model turns of `openBreaker`: every one of them times out. */
    const OPENING_TIMEOUTS: ModelTurn[] = Array.from({ length: 4 }, () => ({ kind: "hang" }));

    /** Two batches whose one try times out: not retried, so the next timeout opens the breaker. */
    async function timeOutTwice(analysis: PiiAnalysisService) {
      await timeOut(analysis, 1);
      await timeOut(analysis, 1);
    }

    /**
     * Opens the single-call breaker: two batches time out on their one try, the third timeout in a
     * row opens it, and that batch's retry, the cool-down's probe, times out too.
     */
    async function openBreaker(analysis: PiiAnalysisService) {
      await timeOutTwice(analysis);
      await timeOut(analysis);
    }

    /** @scenario "A model that times out three times in a row is skipped for a minute" */
    it("sends the next batches to Presidio without calling the model", async () => {
      const { analysis, model, presidio, sent, fallbacks, usage } = setupWith([
        ...OPENING_TIMEOUTS,
      ]);

      await openBreaker(analysis);
      await expect(analysis.clearPresidio(strictBatch())).resolves.toEqual(["call [PERSON]"]);
      await expect(analysis.clearPresidio(strictBatch())).resolves.toEqual(["call [PERSON]"]);

      expect(model.batches).toHaveLength(4);
      expect(sent(presidio)).toHaveLength(5);
      expect(fallbacks).toEqual(["timeout", "timeout", "timeout", "breaker_open", "breaker_open"]);
      expect(usage.map((line) => line.fields.outcome)).toEqual([
        "timeout",
        "timeout",
        "timeout",
        "breaker_open",
        "breaker_open",
      ]);
      expect(usage[3]).toEqual({
        level: "info",
        message: "PII redaction model call",
        fields: {
          organizationId: ORGANIZATION_ID,
          projectId: PROJECT_ID,
          texts: 1,
          characters: 8,
          findings: 0,
          outcome: "breaker_open",
          durationMs: 0,
        },
      });
      expect(JSON.stringify(usage)).not.toContain("Ana");
    });

    /** @scenario "A model that times out three times in a row is skipped for a minute" */
    it.each([
      {
        timeouts: 1,
        // A batch that times out, one that is answered, then two that time out.
        turns: [{ kind: "hang" }, { kind: "answer" }, { kind: "hang" }, { kind: "hang" }],
        batches: 5,
        fallbacks: ["timeout", "timeout", "timeout"],
      },
      {
        timeouts: 2,
        // Two batches that time out, one that is answered, then two that time out.
        turns: [
          { kind: "hang" },
          { kind: "hang" },
          { kind: "answer" },
          { kind: "hang" },
          { kind: "hang" },
        ],
        batches: 6,
        fallbacks: ["timeout", "timeout", "timeout", "timeout"],
      },
    ] as { timeouts: number; turns: ModelTurn[]; batches: number; fallbacks: string[] }[])(
      "keeps calling the model after $timeouts timeouts and an answer, which counts from zero again",
      async ({ turns, batches, fallbacks: expected }) => {
        const { analysis, model, fallbacks } = setupWith(turns);
        const sentTurns = turns.length;

        await clearOneByOne({ analysis, batches });

        expect(model.batches).toHaveLength(sentTurns + 1);
        expect(fallbacks).toEqual(expected);
      },
    );

    /** @scenario "A model that times out three times in a row is skipped for a minute" */
    it("keeps skipping the model until the cool-down has passed", async () => {
      expect(MODEL_CALL_RULES.single.coolDownMs).toBe(60_000);
      const { analysis, model } = setupWith([...OPENING_TIMEOUTS, { kind: "answer" }]);

      await openBreaker(analysis);
      await vi.advanceTimersByTimeAsync(MODEL_CALL_RULES.single.coolDownMs - 1);
      await analysis.clearPresidio(strictBatch());
      expect(model.batches).toHaveLength(4);

      await vi.advanceTimersByTimeAsync(1);
      await analysis.clearPresidio(strictBatch());
      expect(model.batches).toHaveLength(5);
    });

    /** @scenario "A model that times out three times in a row is skipped for a minute" */
    it("lets one batch try the model after the cool-down while the others skip it", async () => {
      const { analysis, model, fallbacks } = setupWith([
        ...OPENING_TIMEOUTS,
        { kind: "answer", afterMs: 1_000 },
      ]);

      await openBreaker(analysis);
      await vi.advanceTimersByTimeAsync(MODEL_CALL_RULES.single.coolDownMs);
      const batches = [
        analysis.clearPresidio(strictBatch()),
        analysis.clearPresidio(strictBatch()),
        analysis.clearPresidio(strictBatch()),
      ];
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(Promise.all(batches)).resolves.toEqual([
        ["call [PERSON]"],
        ["call [PERSON]"],
        ["call [PERSON]"],
      ]);

      expect(model.batches).toHaveLength(5);
      expect(fallbacks).toEqual(["timeout", "timeout", "timeout", "breaker_open", "breaker_open"]);
    });

    /** @scenario "A model that times out three times in a row is skipped for a minute" */
    it("sends every batch to the model again once the try succeeds", async () => {
      const { analysis, model, fallbacks } = setupWith([...OPENING_TIMEOUTS]);

      await openBreaker(analysis);
      await vi.advanceTimersByTimeAsync(MODEL_CALL_RULES.single.coolDownMs);
      await analysis.clearPresidio(strictBatch());
      await analysis.clearPresidio(strictBatch());
      await analysis.clearPresidio(strictBatch());

      expect(model.batches).toHaveLength(7);
      expect(fallbacks).toEqual(["timeout", "timeout", "timeout"]);
    });

    /** @scenario "A model that times out three times in a row is skipped for a minute" */
    /** @scenario "A batch that is too long, unplaceable or met by an open breaker is not retried" */
    it("skips the model for another cool-down when the try times out too", async () => {
      const { analysis, model, fallbacks } = setupWith([...OPENING_TIMEOUTS, { kind: "hang" }]);

      await openBreaker(analysis);
      await vi.advanceTimersByTimeAsync(MODEL_CALL_RULES.single.coolDownMs);
      // The try after a cool-down is a probe: it is never retried.
      await timeOut(analysis, 1);
      await vi.advanceTimersByTimeAsync(MODEL_CALL_RULES.single.coolDownMs - 1);
      await analysis.clearPresidio(strictBatch());
      expect(model.batches).toHaveLength(5);

      await vi.advanceTimersByTimeAsync(1);
      await analysis.clearPresidio(strictBatch());
      expect(model.batches).toHaveLength(6);
      expect(fallbacks).toEqual(["timeout", "timeout", "timeout", "timeout", "breaker_open"]);
    });

    it("tries the model again a cool-down after a try that never settles", async () => {
      const { analysis, model } = setupWith([...OPENING_TIMEOUTS, { kind: "stall" }]);

      await openBreaker(analysis);
      await vi.advanceTimersByTimeAsync(MODEL_CALL_RULES.single.coolDownMs);
      void analysis.clearPresidio(strictBatch());
      await vi.advanceTimersByTimeAsync(MODEL_CALL_RULES.single.coolDownMs - 1);
      await analysis.clearPresidio(strictBatch());
      expect(model.batches).toHaveLength(5);

      await vi.advanceTimersByTimeAsync(1);
      await analysis.clearPresidio(strictBatch());
      expect(model.batches).toHaveLength(6);
    });

    /** @scenario "A model that times out three times in a row is skipped for a minute" */
    it("keeps skipping when a batch sent before the timeout answers late", async () => {
      const { analysis, model, fallbacks } = setupWith([
        { kind: "hang" },
        { kind: "hang" },
        { kind: "hang" },
        { kind: "answer", afterMs: 45_000 },
        { kind: "hang" },
      ]);

      await timeOutTwice(analysis);
      const timedOut = analysis.clearPresidio(strictBatch());
      await vi.advanceTimersByTimeAsync(20_000);
      const late = analysis.clearPresidio(strictBatch());
      await vi.advanceTimersByTimeAsync(45_000);
      await late;
      await vi.advanceTimersByTimeAsync(35_000);
      await timedOut;
      await analysis.clearPresidio(strictBatch());

      expect(model.batches).toHaveLength(5);
      expect(fallbacks).toEqual(["timeout", "timeout", "timeout", "breaker_open"]);
    });

    /** @scenario "A model that times out three times in a row is skipped for a minute" */
    it("still calls the model after a throttle, which is not a timeout", async () => {
      const { analysis, model, fallbacks } = setupWith([{ kind: "throttle" }]);

      const throttled = analysis.clearPresidio(strictBatch());
      await analysis.clearPresidio(strictBatch());
      await vi.advanceTimersByTimeAsync(2_000);
      await throttled;

      expect(model.batches).toHaveLength(3);
      expect(fallbacks).toEqual([]);
    });

    /** @scenario "A model that times out three times in a row is skipped for a minute" */
    it("still calls the model after a refusal, which is not a timeout", async () => {
      const { analysis, model, fallbacks } = setupWith([{ kind: "refuse" }, { kind: "refuse" }]);

      await analysis.clearPresidio(strictBatch());
      await analysis.clearPresidio(strictBatch());

      expect(model.batches).toHaveLength(3);
      expect(fallbacks).toEqual(["error"]);
    });

    /** @scenario "A model that times out three times in a row is skipped for a minute" */
    it("closes after a try the model refuses, since it answered in time", async () => {
      const { analysis, model, fallbacks } = setupWith([...OPENING_TIMEOUTS, { kind: "refuse" }]);

      await openBreaker(analysis);
      await vi.advanceTimersByTimeAsync(MODEL_CALL_RULES.single.coolDownMs);
      await analysis.clearPresidio(strictBatch());
      await analysis.clearPresidio(strictBatch());

      expect(model.batches).toHaveLength(6);
      expect(fallbacks).toEqual(["timeout", "timeout", "timeout", "error"]);
    });

    /** @scenario "A model call that fails is tried once more before the batch goes to the fallback" */
    it.each([
      // Only the third timeout in a row is retried, as the probe of the cool-down it opened.
      {
        cause: "third timeout in a row",
        first: { kind: "hang" } as ModelTurn,
        waitMs: PII_REDACTION_MODEL_TIMEOUT_MS,
        before: 2,
      },
      { cause: "refusal", first: { kind: "refuse" } as ModelTurn, waitMs: 0, before: 0 },
    ])(
      "answers from the retry after a $cause, priced once and logged as retried",
      async ({ first, waitMs, before }) => {
        const earlier: ModelTurn[] = Array.from({ length: before }, () => ({ kind: "hang" }));
        const { analysis, model, fallbacks, usage, priced, pressure } = setupWith([
          ...earlier,
          first,
        ]);
        if (before > 0) await timeOutTwice(analysis);

        const cleared = analysis.clearPresidio(strictBatch());
        await vi.advanceTimersByTimeAsync(waitMs);
        await expect(cleared).resolves.toEqual(["call [PERSON]"]);
        await analysis.clearPresidio(strictBatch());

        expect(model.batches).toHaveLength(before + 3);
        expect(fallbacks).toEqual(earlier.map(() => "timeout"));
        expect(usage[before]!.fields).toMatchObject({ outcome: "ok", retried: true });
        expect(usage[before + 1]!.fields).not.toHaveProperty("retried");
        expect(priced).toHaveLength(2);
        expect(pressure).toEqual(["retry", "retry_succeeded"]);
      },
    );

    /** @scenario "A model call that fails is tried once more before the batch goes to the fallback" */
    it("counts a batch whose retry fails too by its first failure, logging the retry's apart", async () => {
      const { analysis, fallbacks, usage } = setupWith([
        { kind: "hang" },
        { kind: "hang" },
        { kind: "hang" },
        { kind: "refuse" },
      ]);

      await timeOutTwice(analysis);
      await timeOut(analysis, 1);

      expect(fallbacks).toEqual(["timeout", "timeout", "timeout"]);
      expect(usage[2]!.fields).toMatchObject({
        outcome: "timeout",
        errorName: "AbortError",
        retried: true,
        retryOutcome: "error",
      });
    });

    /** @scenario "A batch whose every line is held is cleared from the kept answers while the breaker is open" */
    it("answers a fully held batch as held, with no call and no Presidio, while the model is skipped", async () => {
      const { analysis, model, sent, presidio, fallbacks, clearedBatches } = setupWith([
        { kind: "answer", maskedName: true },
        ...OPENING_TIMEOUTS,
      ]);
      const prompt = `You help Ana Silva's team. ${"Answer politely and briefly. ".repeat(110)}`;
      const longBatch = { ...strictBatch(), texts: [prompt] };
      await analysis.clearPresidio(longBatch);
      await openBreaker(analysis);
      const modelCalls = model.batches.length;
      const presidioBatches = sent(presidio).length;

      await analysis.clearPresidio(longBatch);

      expect(clearedBatches.at(-1)).toBe("held");
      expect(fallbacks).toEqual(["timeout", "timeout", "timeout"]);
      expect(model.batches).toHaveLength(modelCalls);
      expect(sent(presidio)).toHaveLength(presidioBatches);
    });

    /** @scenario "A batch that is too long, unplaceable or met by an open breaker is not retried" */
    it("logs a long batch as too_long, not breaker_open, while the model is skipped", async () => {
      const { analysis, fallbacks } = setupWith([...OPENING_TIMEOUTS]);

      await openBreaker(analysis);
      await analysis.clearPresidio({
        texts: ["a".repeat(8_001)],
        piiRedactionLevel: "STRICT",
        effectivePiiLevel: "strict",
        projectId: PROJECT_ID,
      });

      expect(fallbacks).toEqual(["timeout", "timeout", "timeout", "too_long"]);
    });
  });
});
