import type { PiiRedactionSpendPricedEventData } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { ConcurrencyLimiter } from "@langwatch/limiter";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { vi } from "vitest";

import {
  dataPrivacyTestGraph,
  dataPrivacyTestPlacement,
} from "../../app/__tests__/data-privacy.fixture.ts";
import type { PiiModelChannel } from "../../channels/pii-model.channel.ts";
import { MemoryDataPrivacyProjectScopeRepository } from "../../repositories/memory/memory.data-privacy-project-scope.repository.ts";
import {
  type ModelCallContext,
  PII_REDACTION_MODEL_FREE_FLAG,
  PII_REDACTION_MODEL_TIMEOUT_MS,
  type PiiModelRedactionFailure,
} from "../../rules/pii-redaction-model.rules.ts";
import { piiRedactionRequestIdKey } from "../../rules/pii-redaction-spend.rules.ts";
import { planSpan, type SplitCall } from "../../rules/pii-redaction-split.rules.ts";
import { DataPrivacyProjectScopeService } from "../data-privacy-project-scope.service.ts";
import { PiiModelExchangeService } from "../pii-model-exchange.service.ts";
import {
  type PiiRedactionModelFailureLine,
  type PiiRedactionModelUsage,
  PiiRedactionModelService,
} from "../pii-redaction-model.service.ts";
import { PiiRedactionSpendService } from "../pii-redaction-spend.service.ts";
import { type FakeTurn, fakePiiModel, type PlantedValue } from "./pii-redaction-split.fixture.ts";

export const PROJECT_ID = dataPrivacyTestGraph.projectId;
export const ORGANIZATION_ID = dataPrivacyTestGraph.organizationId;
export const KEY = piiRedactionRequestIdKey("test-key-pepper");
export const metrics = {
  analysisCalled: () => void 0,
  analysisObserved: () => void 0,
  analysisFinished: () => void 0,
};

/** The calls the planner makes for `texts`; none when they fit one call. */
export function planSpanCalls(texts: readonly string[]): readonly SplitCall[] {
  const plan = planSpan({ texts });
  return plan.kind === "split" ? plan.calls : [];
}

/** What a test reads back: failure reasons, usage and error lines, priced facts, call contexts. */
function observations() {
  return {
    failures: [] as PiiModelRedactionFailure[],
    usage: [] as PiiRedactionModelUsage[],
    errors: [] as PiiRedactionModelFailureLine[],
    priced: [] as PiiRedactionSpendPricedEventData[],
    contexts: [] as ModelCallContext[],
  };
}
type Observations = ReturnType<typeof observations>;

/** The one model channel; the two fakes only keep each context's calls and turns apart. */
function modelChannel({
  single,
  splitModel,
  seen,
}: {
  single: ReturnType<typeof fakePiiModel>;
  splitModel: ReturnType<typeof fakePiiModel>;
  seen: Observations;
}): PiiModelChannel {
  return {
    detect: (input, options) => {
      const context = options?.context ?? "single";
      if (input.texts.length > 0) seen.contexts.push(context);
      return { single, split: splitModel }[context].channel.detect(input);
    },
  };
}

/** The model service over `channel`, for a paying Cloud organization that accepted the price. */
function modelOver({
  channel,
  slots,
  seen,
}: {
  channel: PiiModelChannel;
  slots: ConcurrencyLimiter;
  seen: Observations;
}) {
  return PiiRedactionModelService.create({
    model: PiiModelExchangeService.create({
      channel,
      metrics,
      timeoutMs: PII_REDACTION_MODEL_TIMEOUT_MS,
    }),
    splitSlots: slots,
    featureFlags: createApiFixture<FeatureFlagApi>({
      // A paying organization: off the free list, so its accepted calls are priced.
      isEnabled: async (key) => key !== PII_REDACTION_MODEL_FREE_FLAG,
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
    entitlements: createApiFixture<EntitlementApi>({}),
    spend: PiiRedactionSpendService.create({
      requestIdKey: KEY,
      recordSpendPriced: async (fact) => {
        seen.priced.push(fact);
      },
    }),
    metrics: {
      redactionFailed: (reason) => seen.failures.push(reason),
      modelRepeatsHeld: () => {},
      evaluationFailed: () => {},
    },
    log: {
      info: (fields) => seen.usage.push(fields as PiiRedactionModelUsage),
      warn: () => {},
      error: (fields) => seen.errors.push(fields as PiiRedactionModelFailureLine),
    },
    now: () => Date.now(),
  });
}

/**
 * The model service over a fake model whose single and split calls are kept apart. Two split
 * slots keep the slot mechanics small to drive; their queue waits unless `slots` says otherwise.
 */
export function setup({
  planted = [],
  turns = [],
  slots,
}: {
  planted?: readonly PlantedValue[];
  turns?: FakeTurn[];
  slots?: ConcurrencyLimiter;
} = {}) {
  const single = fakePiiModel({ planted });
  const splitModel = fakePiiModel({ planted, turns });
  const seen = observations();
  const channel = modelChannel({ single, splitModel, seen });
  const twoSlots = new ConcurrencyLimiter({ maxConcurrent: 2, maxQueued: 100 });
  const model = modelOver({ channel, slots: slots ?? twoSlots, seen });

  const clear = (
    texts: string[],
    extra: { spareNamesAndPlaces?: boolean[]; recordKey?: string } = {},
  ) => model.clear({ texts, projectId: PROJECT_ID, ...extra });
  return {
    clear,
    single,
    splitModel,
    contexts: seen.contexts,
    failures: seen.failures,
    usage: seen.usage,
    errors: seen.errors,
    priced: seen.priced,
  };
}

/**
 * The step's deadline, held by the test: every `AbortSignal.timeout` the service asks for
 * returns this one signal, which `expire` aborts. `asked` lists the durations it was asked for.
 */
export function heldStepDeadline() {
  const controller = new AbortController();
  const asked: number[] = [];
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    asked.push(ms);
    return controller.signal;
  });
  return { expire: () => controller.abort(), asked };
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
