/** One judge, its stored results and thumbs, and the daily checks over fakes a test can turn. */
import type { AuthzApi } from "@langwatch/authz-contract";
import type {
  EvaluationExecutionResult,
  TraceEvaluationData,
  ReviewBatchItem,
} from "@langwatch/evaluation-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { MonitorApi, MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TraceApi } from "@langwatch/trace-contract";

import { ErasedTraces } from "../../../../__tests__/support/erased-traces.fixture.ts";
import { buildMonitor } from "../../../../__tests__/support/evaluation-execution.fixtures.ts";
import {
  CHANNEL_WEB,
  planOf,
} from "../../../../__tests__/support/evaluation-query-match.fixtures.ts";
import type { EvaluationProviderSpend } from "../../../../channels/evaluation.channels.ts";
import { MemoryEvaluationDailyCheckRepository } from "../../../../repositories/memory/memory.evaluation-daily-check.repository.ts";
import type {
  OnlineEvaluationResultBucket,
  OnlineEvaluationReviewSampleQuery,
} from "../../../../repositories/online-evaluation-results.repository.ts";
import { resolvedVersionOf } from "../../../../rules/evaluation-resolved-version.rules.ts";
import { EvaluationErasedTraceService } from "../../../../services/evaluation-erased-trace.service.ts";
import type { EvaluationExecutionService } from "../../../execution/services/evaluation-execution.service.ts";
import { EvaluationChecksService } from "../evaluation-checks.service.ts";
import { EvaluationDailyCheckService } from "../evaluation-daily-check.service.ts";
import { EvaluationRejudgePlanService } from "../evaluation-rejudge-plan.service.ts";
import { EvaluationRejudgeService } from "../evaluation-rejudge.service.ts";

export const PROJECT = "project-checks";
export const MONITOR = "monitor-checks";
export const VERSION = 3;
export const NOW = Date.parse("2026-12-26T08:00:00.000Z");
export const TODAY = "2026-12-26";
export const DAY_MS = 86_400_000;
export const KEY = { projectId: PROJECT, monitorId: MONITOR };
export const DUE = { ...KEY, day: TODAY };

export const SMALL = "openai/gpt-6-luna";
export const STRONG = "openai/gpt-6.3-astra";
const JUDGE = "langevals/llm_boolean";

/** What a person taught the judge: one corrected trace. */
export const EXAMPLE = {
  annotationId: "annotation-1",
  variables: { output: "Go away." },
  expected: { passed: false },
  note: "It sends the person away.",
};

/** A judge that names a tone, and fails a rude one. */
export function categoryMonitor(): MonitorWithEvaluator {
  const evaluatorType = "langevals/llm_category";
  const categories = ["kind", "rude"].map((name) => ({ name, description: name }));
  return judgeMonitor({
    checkType: evaluatorType,
    evaluator: {
      version: VERSION,
      config: { evaluatorType, settings: { model: SMALL, prompt: "Which tone?", categories } },
      engine: { kind: "llm_judge", resultType: "category", failOn: ["rude"] },
    },
  });
}

export function judgeMonitor(
  overrides: Record<string, unknown> = {},
  settings: Record<string, unknown> = {},
): MonitorWithEvaluator {
  return buildMonitor({
    id: MONITOR,
    projectId: PROJECT,
    executionMode: "ON_MESSAGE",
    checkType: JUDGE,
    query: "SELECT TraceId FROM traces WHERE TraceName = 'chat'",
    matchPlan: planOf([CHANNEL_WEB]),
    evaluator: {
      version: VERSION,
      config: {
        evaluatorType: JUDGE,
        settings: { model: SMALL, prompt: "Is it kind?", ...settings },
      },
    },
    ...overrides,
  });
}

/** One result of the judge on a trace, as the results store gives it. */
export function runOf(overrides: Partial<TraceEvaluationData> = {}): TraceEvaluationData {
  return {
    evaluationId: "evaluation-1",
    evaluatorId: MONITOR,
    evaluatorVersion: VERSION,
    evaluatorType: JUDGE,
    traceId: "trace-1",
    isGuardrail: false,
    status: "processed",
    passed: true,
    score: null,
    label: null,
    details: null,
    timestamps: { scheduledAt: null, startedAt: null, completedAt: NOW - 1_000 },
    ...overrides,
  } as TraceEvaluationData;
}

export function passedItems(count: number): ReviewBatchItem[] {
  return Array.from({ length: count }, (_, index) => ({
    evaluationId: `evaluation-${index + 1}`,
    traceId: `trace-${index + 1}`,
    passed: true,
    score: null,
    label: null,
  }));
}

type Prices = Record<string, { input: number; output: number }>;

const PRICES: Prices = {
  [SMALL]: { input: 0.000_000_1, output: 0.000_000_4 },
  [STRONG]: { input: 0.000_005, output: 0.000_02 },
  // Below what LangWatch lists for its own hosted models.
  "acme/cheaper": { input: 0.000_000_01, output: 0.000_000_04 },
  // Either side of what a judge on LangWatch Evals is compared at, 0.37 per 1M.
  "acme/at-0.30": { input: 0.000_000_3, output: 0.000_001_2 },
  "acme/at-0.40": { input: 0.000_000_4, output: 0.000_001_6 },
};

export function setUpChecks({
  monitor = judgeMonitor(),
  thumbsDown = [],
  runs = [],
  sample = passedItems(3),
  prices = PRICES,
  buckets = [],
}: {
  monitor?: MonitorWithEvaluator;
  thumbsDown?: string[];
  runs?: TraceEvaluationData[];
  sample?: ReviewBatchItem[];
  prices?: Prices;
  buckets?: Partial<OnlineEvaluationResultBucket>[];
} = {}) {
  const state = {
    now: NOW,
    flag: true,
    judgeDefault: STRONG as string | undefined,
    generalDefault: SMALL as string | undefined,
    canSeeCosts: true,
    thumbsFail: false,
    planFails: false,
    /** Trace's lookup of deleted traces fails; it answers none unless the caller asked to know. */
    erasedLookupFails: false,
    /** The stronger model's answer, in turn by call. */
    answer: async (_call: number): Promise<EvaluationExecutionResult> => ({
      status: "processed",
      passed: true,
      details: "It reads kind.",
      cost: { currency: "USD", amount: 0.01 },
    }),
    budget: async (
      _call: number,
    ): ReturnType<EvaluationProviderSpend["checkOnlineEvaluationBudget"]> => ({
      decision: "allow",
    }),
  };
  const checks = MemoryEvaluationDailyCheckRepository.create();
  const erased = new ErasedTraces();
  const calls: Parameters<EvaluationExecutionService["execute"]>[0][] = [];
  const asked: Parameters<EvaluationProviderSpend["checkOnlineEvaluationBudget"]>[0][] = [];
  const sampled: OnlineEvaluationReviewSampleQuery[] = [];

  const modelProviders = createApiFixture<ModelProviderApi>({
    estimateCost: ({ model, promptTokens, completionTokens }) => {
      const price = prices[model ?? ""];
      return price ? price.input * (promptTokens ?? 0) + price.output * (completionTokens ?? 0) : 0;
    },
  });
  const monitors = createApiFixture<MonitorApi>({
    findById: async () => monitor,
    getById: async () => monitor,
    listOnMessageMonitors: async () => [],
  });
  const traces = createApiFixture<TraceApi>({
    findThumbsDownTraceIds: async () => {
      if (state.thumbsFail) throw new Error("The thumbs could not be read");
      return thumbsDown;
    },
    findSummary: (async ({ traceId }: { traceId: string }) => ({
      traceId,
      occurredAt: NOW - DAY_MS,
    })) as never,
    resolveViewerProtections: (async () => ({ canSeeCosts: state.canSeeCosts })) as never,
  });
  const plan = EvaluationRejudgePlanService.create({
    models: {
      findModelToCall: async ({ featureKey }) => {
        if (state.planFails) throw new Error("The project's models could not be read");
        return (
          (featureKey === "scenarios.judge" ? state.judgeDefault : state.generalDefault) ?? null
        );
      },
    },
    modelProviders,
    rates: { readRates: async () => ({ readable: true, rates: [] }) },
    results: { findBuckets: async () => buckets as OnlineEvaluationResultBucket[] },
    settingsRecovery: { isDisabled: async () => false },
  });
  const now = () => state.now;
  const rejudge = EvaluationRejudgeService.create({
    checks,
    plan,
    results: {
      findReviewSample: async (query) => {
        sampled.push(query);
        return sample.slice(0, query.limit);
      },
    },
    traces,
    pages: {
      openReads: () => ({}) as never,
      matchesOf: async ({ traces: candidates }) =>
        candidates.map((trace) => ({
          trace,
          match: { variables: { output: "Look harder." } },
        })) as never,
    },
    preparation: {
      prepare: async () => ({
        kind: "ready",
        value: {
          monitor,
          ...resolvedVersionOf(monitor),
          settings: (
            monitor.evaluator?.config as { settings?: Record<string, unknown> } | undefined
          )?.settings,
          source: "evaluator" as never,
          variables: { output: "Look harder." },
        },
      }),
    },
    execution: {
      execute: async (input) => {
        calls.push(input);
        return state.answer(calls.length);
      },
    },
    budgets: {
      checkOnlineEvaluationBudget: async (input) => {
        asked.push(input);
        return state.budget(asked.length);
      },
    },
    erasedTraces: EvaluationErasedTraceService.create({
      traces: createApiFixture<TraceApi>({
        findErasedTraceIds: async (input) => {
          if (!state.erasedLookupFails) return erased.api.findErasedTraceIds(input);
          if (input.strict || input.throwOnFailure) throw new Error("The lookup failed");
          return [];
        },
      }),
    }),
    now,
  });
  const daily = EvaluationDailyCheckService.create({
    checks,
    monitors,
    flag: { isOn: async () => state.flag },
    rejudge,
    traces,
    runs: {
      findTraceEvaluations: (async ({ traceIds }: { traceIds: string[] }) =>
        runs.filter(({ traceId }) => traceIds.includes(traceId ?? ""))) as never,
    },
    authz: createApiFixture<AuthzApi>({ authorizeInternal: (async () => ({})) as never }),
    now,
  });
  const review = EvaluationChecksService.create({
    checks,
    plan,
    monitors,
    traces,
    editorFlag: { isOnStrictly: async () => state.flag },
    now,
  });
  const switchOn = () => checks.switchRejudgeOn(KEY);
  const lastCheck = async (kind: "thumbs" | "rejudge") =>
    (await checks.findChecks({ ...KEY, kind, limit: 1 }))[0];
  return { state, checks, erased, calls, asked, sampled, plan, daily, review, switchOn, lastCheck };
}
