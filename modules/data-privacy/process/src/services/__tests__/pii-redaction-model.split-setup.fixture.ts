import type { PiiLevel } from "@langwatch/data-privacy-contract";
import type { PiiRedactionSpendPricedEventData } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import { type BillingApi, STRICT_CREDITS_FLAG } from "@langwatch/enterprise-billing-contract";
import { entitlementOverMemory } from "@langwatch/entitlement-process/testing";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { ConcurrencyLimiter } from "@langwatch/limiter";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { vi } from "vitest";

import {
  dataPrivacyTestGraph,
  dataPrivacyTestPlacement,
} from "../../app/__tests__/data-privacy.fixture.ts";
import type {
  PiiRedactionModelChannel,
  SplittingPiiRedactionModelChannel,
} from "../../channels/pii-redaction-model.channel.ts";
import { MemoryDataPrivacyProjectScopeRepository } from "../../repositories/memory/memory.data-privacy-project-scope.repository.ts";
import type { PiiPieceAnswerRepository } from "../../repositories/pii-piece-answer.repository.ts";
import { layoutOf } from "../../rules/pii-line-layout.rules.ts";
import { planBatch } from "../../rules/pii-line-plan.rules.ts";
import { piiPieceAnswerKey } from "../../rules/pii-piece-answers.rules.ts";
import {
  type ModelCallContext,
  PII_REDACTION_MODEL_FREE_FLAG,
  PII_REDACTION_MODEL_SPLIT_FLAG,
  PII_REDACTION_MODEL_TIMEOUT_MS,
} from "../../rules/pii-redaction-model.rules.ts";
import { piiRedactionRequestIdKey } from "../../rules/pii-redaction-spend.rules.ts";
import { packCalls, type SplitCall } from "../../rules/pii-redaction-split.rules.ts";
import { DataPrivacyProjectScopeService } from "../data-privacy-project-scope.service.ts";
import type {
  PiiPieceAnswerOutcome,
  PiiRedactionModelFallbackDetail,
  PiiRedactionModelFallbackReason,
  PiiModelMetrics,
  PiiRedactionModelPressure,
  PiiSlotWait,
} from "../pii-analysis-metrics-otel.service.ts";
import { PiiPieceAnswersService } from "../pii-piece-answers.service.ts";
import { PiiRedactionModelCallsService } from "../pii-redaction-model-calls.service.ts";
import type { PiiRedactionModelUsage } from "../pii-redaction-model-usage.service.ts";
import { PiiRedactionModelService } from "../pii-redaction-model.service.ts";
import { PiiRedactionPayerService } from "../pii-redaction-payer.service.ts";
import {
  type PiiRedactionSpendOutbox,
  PiiRedactionSpendService,
} from "../pii-redaction-spend.service.ts";
import { everyCheckPriced, financingOverMemory } from "./pii-model-financing.fixture.ts";
import { type FakeTurn, fakePiiModel, type PlantedValue } from "./pii-redaction-split.fixture.ts";

export const PROJECT_ID = dataPrivacyTestGraph.projectId;
export const ORGANIZATION_ID = dataPrivacyTestGraph.organizationId;
export const KEY = piiRedactionRequestIdKey("test-key-pepper");
/** What `clear` answers for each text of a batch the model did not take. */
export const CHECKED_IN_PROCESS = "checked in the process";
export const metrics = {
  analysisCalled: () => void 0,
  analysisObserved: () => void 0,
  analysisFinished: () => void 0,
};

/** A slot wait timer that keeps each wait in `waits`, timed by the (fake) monotonic clock. */
export function slotWaitsInto(waits: PiiSlotWait[]): PiiModelMetrics["slotWaitStarted"] {
  return (context) => {
    const askedAt = performance.now();
    return (outcome) => waits.push({ context, outcome, waitedMs: performance.now() - askedAt });
  };
}

/** The calls a split batch of `texts` makes when nothing of it is held. */
export function planSpanCalls(texts: readonly string[]): readonly SplitCall[] {
  const layouts = texts.map(layoutOf);
  const held = texts.map(() => []);
  return packCalls(planBatch({ texts, layouts, held, splitting: true }).pieces);
}

/** What a test reads back: fallbacks, usage lines, priced facts, call contexts, flag reads. */
function observations() {
  return {
    fallbacks: [] as PiiRedactionModelFallbackReason[],
    /** Each fallback's `detail` label, undefined where it has none. */
    fallbackDetails: [] as (PiiRedactionModelFallbackDetail | undefined)[],
    pressure: [] as PiiRedactionModelPressure[],
    slotWaits: [] as PiiSlotWait[],
    usage: [] as PiiRedactionModelUsage[],
    /** Each batch the model answered or held, as the per-day usage tally counts it. */
    cleared: [] as { outcome: string; sizes: unknown }[],
    priced: [] as PiiRedactionSpendPricedEventData[],
    /** What unpriced calls cost LangWatch, in nano-USD, as its monthly cap counts them. */
    freeCosts: [] as number[],
    contexts: [] as ModelCallContext[],
    warnings: [] as string[],
    splitFlagReads: 0,
    /** Pieces counted per reuse outcome (ADR-213 v3). */
    pieceAnswers: {} as Partial<Record<PiiPieceAnswerOutcome, number>>,
  };
}
type Observations = ReturnType<typeof observations>;

/** The one model channel; the fakes only keep each context's calls and turns apart. */
function modelChannel({
  single,
  splitModel,
  checkModel,
  split,
  seen,
}: {
  single: ReturnType<typeof fakePiiModel>;
  splitModel: ReturnType<typeof fakePiiModel>;
  checkModel: ReturnType<typeof fakePiiModel>;
  split: boolean;
  seen: Observations;
}): PiiRedactionModelChannel {
  const splitting: SplittingPiiRedactionModelChannel = {
    splits: true,
    detect: (input, options) => {
      const context = options?.context ?? "single";
      if (input.texts.length > 0) seen.contexts.push(context);
      return { single, split: splitModel, check: checkModel }[context].channel.detect(input);
    },
  };
  return split ? splitting : single.channel;
}

/** The model's service over `channel`. */
function modelOver({
  channel,
  slots,
  splitFlag,
  seen,
  pieceAnswers,
  keyPepper,
  freeListed,
}: {
  channel: PiiRedactionModelChannel;
  slots: ConcurrencyLimiter | undefined;
  splitFlag: boolean | "unreadable";
  seen: Observations;
  pieceAnswers: PiiPieceAnswerRepository | undefined;
  keyPepper: boolean;
  freeListed: boolean;
}) {
  const featureFlags = createApiFixture<FeatureFlagApi>({
    isEnabled: async (key) => {
      if (key === PII_REDACTION_MODEL_FREE_FLAG) return freeListed;
      if (key === STRICT_CREDITS_FLAG) return false;
      if (key !== PII_REDACTION_MODEL_SPLIT_FLAG) return true;
      seen.splitFlagReads++;
      if (splitFlag === "unreadable") throw new Error("feature flag service unreachable");
      return splitFlag;
    },
  });
  return PiiRedactionModelService.create({
    pieceAnswers:
      pieceAnswers &&
      PiiPieceAnswersService.create({
        repository: pieceAnswers,
        key: keyPepper ? piiPieceAnswerKey("test-key-pepper") : undefined,
        model: "test-model",
        metrics: {
          pieceAnswers: (outcome, pieces) => {
            seen.pieceAnswers[outcome] = (seen.pieceAnswers[outcome] ?? 0) + pieces;
          },
        },
        log: { warn: (_fields, message) => seen.warnings.push(message) },
      }),
    model: PiiRedactionModelCallsService.create({
      channel,
      metrics,
      timeoutMs: PII_REDACTION_MODEL_TIMEOUT_MS,
    }),
    splitSlots: slots,
    featureFlags,
    financing: financingOverMemory({ featureFlags }).financing,
    checkPayers: everyCheckPriced,
    // Credits are not released here, so billing is never asked who pays.
    payers: PiiRedactionPayerService.create({
      featureFlags,
      billing: createApiFixture<BillingApi>(),
    }),
    organizations: createApiFixture<OrganizationApi>({
      isPiiRedactionModelAccepted: async () => true,
    }),
    scopes: DataPrivacyProjectScopeService.create({
      repository: MemoryDataPrivacyProjectScopeRepository.create({
        projects: [dataPrivacyTestPlacement()],
      }),
    }),
    selfHosted: false,
    entitlements: entitlementOverMemory({ paidPlan: "GROWTH" }),
    spend: PiiRedactionSpendService.create({
      requestIdKey: KEY,
      recordSpendPriced: async (fact) => {
        seen.priced.push(fact);
      },
      recordFreeCall: ({ costNanoUsd }) => seen.freeCosts.push(costNanoUsd),
      outbox: createApiFixture<PiiRedactionSpendOutbox>(),
    }),
    metrics: {
      modelFellBack: (reason, scope) => {
        seen.fallbacks.push(reason);
        seen.fallbackDetails.push(scope?.detail);
      },
      modelRepeatsHeld: () => {},
      evaluationFailed: () => {},
      evaluationTallied: () => {},
      modelPressure: (kind) => seen.pressure.push(kind),
      slotWaitStarted: slotWaitsInto(seen.slotWaits),
      modelCleared: ({ outcome, sizes }) => seen.cleared.push({ outcome, sizes }),
    },
    log: {
      info: (fields) => seen.usage.push(fields as PiiRedactionModelUsage),
      warn: (fields, message) => {
        // A redaction batch never logs an evaluator check's line.
        if ("outcome" in fields) seen.usage.push(fields as PiiRedactionModelUsage);
        else seen.warnings.push(message);
      },
    },
    now: () => Date.now(),
  });
}

export function setup({
  planted = [],
  turns = [],
  split = true,
  splitFlag = true,
  slots,
  singleTurnOf,
  splitTurnOf,
  checkTurnOf,
  pieceAnswers,
  keyPepper = true,
  freeListed = false,
}: {
  /** Where earlier piece answers are kept (ADR-213 v3); none are reused when absent. */
  pieceAnswers?: PiiPieceAnswerRepository;
  /** Whether the deployment has a key pepper; without one no answer is read or kept. */
  keyPepper?: boolean;
  planted?: readonly PlantedValue[];
  turns?: FakeTurn[];
  /** Whether the one model channel can split: a Lambda channel can, an HTTP one cannot. */
  split?: boolean;
  /** The organization's split flag (ADR-207 decision 9); `unreadable` when its read throws. */
  splitFlag?: boolean | "unreadable";
  slots?: ConcurrencyLimiter;
  /** LangWatch pays for the organization; otherwise its accepted calls are priced. */
  freeListed?: boolean;
  /** How the model meets each context's calls that `turns` does not script. */
  singleTurnOf?: (texts: readonly string[]) => FakeTurn;
  splitTurnOf?: (texts: readonly string[]) => FakeTurn;
  checkTurnOf?: (texts: readonly string[]) => FakeTurn;
} = {}) {
  const single = fakePiiModel({ planted, turnOf: singleTurnOf });
  const splitModel = fakePiiModel({ planted, turns, turnOf: splitTurnOf });
  const checkModel = fakePiiModel({ planted, turnOf: checkTurnOf });
  const seen = observations();
  const channel = modelChannel({ single, splitModel, checkModel, split, seen });
  // Two slots keep the slot mechanics small to drive; the default count is the rules table's.
  const twoSlots = new ConcurrencyLimiter({ maxConcurrent: 2, maxQueued: 100 });
  const model = modelOver({
    channel,
    slots: slots ?? twoSlots,
    splitFlag,
    seen,
    pieceAnswers,
    keyPepper,
    freeListed,
  });

  /** An evaluator or guardrail check of one text (ADR-213), for names, places and addresses. */
  const evaluate = (
    text: string,
    extra: {
      signal?: AbortSignal;
      projectId?: string;
      entities?: string[];
      minThreshold?: number;
    } = {},
  ) =>
    model.evaluate({
      projectId: PROJECT_ID,
      text,
      entities: ["person", "location", "email_address"],
      minThreshold: 0.5,
      ...extra,
    });

  const localChecks: string[][] = [];
  const clear = async (
    texts: string[],
    extra: {
      spareNamesAndPlaces?: boolean[];
      recordKey?: string;
      effectivePiiLevel?: PiiLevel;
      fields?: (string | undefined)[];
    } = {},
  ) => {
    const cleared = await model.findClearing({
      texts,
      piiRedactionLevel: "STRICT",
      effectivePiiLevel: "strict",
      projectId: PROJECT_ID,
      ...extra,
    });
    if (cleared) return cleared;
    localChecks.push(texts);
    return texts.map(() => CHECKED_IN_PROCESS);
  };
  return {
    clear,
    /** The model's service itself, for a span redaction service to run over. */
    model,
    evaluate,
    /** The batches the model did not take, left to the check in the process. */
    localChecks: () => localChecks,
    single,
    splitModel,
    checkModel,
    contexts: seen.contexts,
    flagReads: () => seen.splitFlagReads,
    fallbacks: seen.fallbacks,
    fallbackDetails: seen.fallbackDetails,
    pressure: seen.pressure,
    slotWaits: seen.slotWaits,
    usage: seen.usage,
    cleared: seen.cleared,
    warnings: seen.warnings,
    priced: seen.priced,
    freeCosts: seen.freeCosts,
    pieceAnswers: seen.pieceAnswers,
  };
}

/** Lets every settled promise run its callbacks, without moving the clock. */
export const flush = () => vi.advanceTimersByTimeAsync(0);

/** Where each call's texts sit in `text`: every sent piece located, in order. */
export function piecesOf({ text, calls }: { text: string; calls: readonly string[][] }) {
  return calls.flat().map((piece) => {
    const start = text.indexOf(piece);
    return { start, end: start + piece.length };
  });
}
