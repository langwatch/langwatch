/** A project's stored traces, one evaluation and its backfill, over fakes a test can turn. */
import {
  type AnalyticsApi,
  LangWatchQLRateLimitedError,
  type LangWatchQLPassInput,
  type LangWatchQLRateBudget,
} from "@langwatch/analytics-contract";
import type { DataPrivacyApi, PiiCheckTerms } from "@langwatch/data-privacy-contract";
import type {
  ExecuteEvaluationCommandData,
  OnlineEvaluationEstimate,
} from "@langwatch/evaluation-contract";
import { PII_DETECTION_EVALUATOR } from "@langwatch/evaluator-contract";
import {
  type MonitorApi,
  type MonitorWithEvaluator,
  withoutQueryOnlyPrecondition,
} from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { Protections, TraceApi, TraceCandidate } from "@langwatch/trace-contract";

import { buildMonitor } from "../../../../__tests__/support/evaluation-execution.fixtures.ts";
import {
  CHANNEL_WEB,
  planOf,
} from "../../../../__tests__/support/evaluation-query-match.fixtures.ts";
import { MemoryEvaluationBackfillRepository } from "../../../../repositories/memory/memory.evaluation-backfill.repository.ts";
import type {
  JudgedTrace,
  OnlineEvaluationResultBucket,
} from "../../../../repositories/online-evaluation-results.repository.ts";
import { backfillRevisionOf } from "../../../../rules/evaluation-backfill.rules.ts";
import { EvaluationDraftPreconditionService } from "../../../execution/services/evaluation-draft-precondition.service.ts";
import { EvaluationQueryMatchService } from "../../../execution/services/evaluation-query-match.service.ts";
import { EvaluationTracePreconditionCheckService } from "../../../execution/services/evaluation-trace-precondition-check.service.ts";
import { EvaluationBackfillPageService } from "../evaluation-backfill-page.service.ts";
import { EvaluationBackfillRunService } from "../evaluation-backfill-run.service.ts";
import { EvaluationBackfillService } from "../evaluation-backfill.service.ts";

export const PROJECT = "project-backfill";
export const MONITOR = "monitor-backfill";
export const MEMBER = { id: "user-1" };
export const NOW = Date.parse("2026-12-23T12:00:00.000Z");
export const MINUTE_MS = 60_000;
export const DAY_MS = 86_400_000;
export const EVALUATOR_VERSION = 3;

const JUDGE = "langevals/llm_boolean";
const TRACE_QUERY =
  "SELECT TraceId, ComputedInput AS question FROM traces WHERE TraceName = 'chat'";
const CONVERSATION_QUERY =
  "SELECT TraceId, ConversationId, TraceCount AS turns FROM conversations WHERE TraceCount >= 1";
const QUESTION = { name: "question", appFunction: null, text: "ComputedInput", source: null };

/** An evaluation of each new trace, matched as it arrives. */
export function traceMonitor(overrides: Record<string, unknown> = {}): MonitorWithEvaluator {
  return buildMonitor({
    id: MONITOR,
    projectId: PROJECT,
    executionMode: "ON_MESSAGE",
    checkType: JUDGE,
    query: TRACE_QUERY,
    matchPlan: planOf([CHANNEL_WEB]),
    updatedAt: new Date(NOW - 10 * DAY_MS),
    evaluator: {
      version: EVALUATOR_VERSION,
      config: { evaluatorType: JUDGE, settings: { model: "openai/gpt-6-luna", prompt: "Good?" } },
    },
    ...overrides,
  });
}

/** An evaluation whose query runs in the micro-batch, so a match carries its variables. */
export function microbatchMonitor(overrides: Record<string, unknown> = {}): MonitorWithEvaluator {
  return traceMonitor({
    matchPlan: { ...planOf([]), mode: "microbatch", variables: [QUESTION] },
    ...overrides,
  });
}

export function conversationMonitor(overrides: Record<string, unknown> = {}): MonitorWithEvaluator {
  return traceMonitor({
    level: "thread",
    query: CONVERSATION_QUERY,
    endRule: { onEndedAttribute: true, alsoEndsWhen: null, quietMinutes: 30 },
    matchPlan: {
      ...planOf([]),
      mode: "conversation_end",
      end: { onEndedAttribute: true, quietMinutes: 30, conditions: [] },
      variables: [{ name: "turns", appFunction: null, text: "TraceCount", source: null }],
    },
    ...overrides,
  });
}

/** An evaluation that reads its result from the query, so it pays no judge. */
export function queryEngineMonitor(): MonitorWithEvaluator {
  return microbatchMonitor({
    checkType: "langwatch/query",
    evaluator: {
      version: EVALUATOR_VERSION,
      config: { evaluatorType: "langwatch/query", settings: { column: "question" } },
    },
  });
}

/** PII detection on every new trace, as the upgrade's move leaves one that was on. */
export function piiMonitor(): MonitorWithEvaluator {
  return traceMonitor({
    checkType: PII_DETECTION_EVALUATOR,
    evaluator: {
      version: EVALUATOR_VERSION,
      config: { evaluatorType: PII_DETECTION_EVALUATOR, settings: {} },
    },
  });
}

/** `count` traces, `everyMs` apart, the newest at `newestMs`; `trace-0` is the newest. */
export function storedTraces({
  count,
  newestMs = NOW - 60 * MINUTE_MS,
  everyMs = 1_000,
  conversationId = null,
}: {
  count: number;
  newestMs?: number;
  everyMs?: number;
  conversationId?: string | null;
}): TraceCandidate[] {
  return Array.from({ length: count }, (_, index) => ({
    traceId: `trace-${index}`,
    occurredAt: newestMs - index * everyMs,
    conversationId,
    isBlockedWithoutOutput: false,
  }));
}

export const indexOf = (traceId: string) => Number(traceId.split("-")[1]);

function inRange(range: { from: number; to: number }) {
  return (trace: TraceCandidate) => trace.occurredAt >= range.from && trace.occurredAt < range.to;
}

type HarnessInput = Readonly<{
  monitor?: MonitorWithEvaluator;
  traces?: TraceCandidate[];
  /** Whether the query's conditions hold on the trace; every trace unless a test says. */
  matches?: (traceId: string) => boolean;
  /** The input of a stored trace, which a kept condition reads. */
  inputOf?: (traceId: string) => string;
  /** The attributes of a stored trace's summary, such as its origin and labels. */
  attributesOf?: (traceId: string) => Record<string, string>;
  judged?: readonly JudgedTrace[];
  retentionDays?: number;
  buckets?: OnlineEvaluationResultBucket[];
  estimate?: OnlineEvaluationEstimate;
  canSeeCosts?: boolean;
  /** What the data-privacy rules hide from the member, or that they cannot be read. */
  viewerRules?: Pick<Protections, "hiddenAttributes" | "policyUnresolved">;
  /** The terms PII checks run under; the price is accepted unless a test says. */
  piiTerms?: PiiCheckTerms["terms"];
  /** The data-privacy module that answers them instead. */
  privacy?: Pick<DataPrivacyApi, "getPiiCheckTerms">;
  /** The most traces one row read holds before it reads incomplete. */
  maxRowRead?: number;
}>;

/** The backfill's services over one memory store, and what they read, sent and waited for. */
export function backfillHarness(input: HarnessInput = {}) {
  const backfills = MemoryEvaluationBackfillRepository.create();
  const stored = (input.traces ?? []).toSorted((a, b) => b.occurredAt - a.occurredAt);
  const state = {
    flag: true,
    now: NOW,
    monitor: (input.monitor ?? traceMonitor()) as MonitorWithEvaluator | undefined,
    /** The windows of queries that are used up. */
    spentBudgets: [] as LangWatchQLRateBudget[],
    /** Set, the next send fails, as when the process stops. */
    failsSend: false,
  };
  const passes: LangWatchQLPassInput[] = [];
  const listed: { from: number; to: number; limit: number }[] = [];
  const sent: ExecuteEvaluationCommandData[] = [];
  const waits: number[] = [];
  const conditionReads: string[] = [];
  const conditionReadTimes: (number | undefined)[] = [];

  const analytics = createApiFixture<AnalyticsApi>({
    resolveApiKeyRunCaller: async ({ projectId }) => ({ id: projectId, lwqlKey: "key" }),
    resolveProjectProtections: async () => ({
      catalogue: { permissions: [] },
      canSeeCosts: true,
      canSeeCapturedInput: true,
      canSeeCapturedOutput: true,
    }),
    assertLangWatchQLWithinBounds: async ({ budget }) => {
      if (budget && state.spentBudgets.includes(budget)) {
        throw new LangWatchQLRateLimitedError({ retryAfterSeconds: 30 });
      }
    },
    validateLangWatchQL: () => ({ parameters: [], appFunctions: [] }) as never,
    executeLangWatchQLPass: async (pass) => {
      passes.push(pass);
      if (pass.pass.kind !== "page") throw new Error("a backfill reads pages only");
      const { traceIds, conversationIds } = pass.pass;
      if (conversationIds && !pass.sql.startsWith("SELECT TraceId, ConversationId ")) {
        throw new Error("the query has to output ConversationId");
      }
      const isInWindow = inRange({
        from: Date.parse(pass.timeWindow?.start ?? ""),
        to: Date.parse(pass.timeWindow?.end ?? ""),
      });
      const wanted = new Set(traceIds);
      const asked = stored.filter(
        (trace) => wanted.has(trace.traceId) && (input.matches?.(trace.traceId) ?? true),
      );
      // The conversations view has a row per conversation, on its last trace.
      const rows = conversationIds
        ? asked.filter(
            (trace) =>
              stored.find(
                (other) => other.conversationId === trace.conversationId && isInWindow(other),
              ) === trace,
          )
        : asked;
      return { columns: [], rows: rows.map(({ traceId }) => ({ TraceId: traceId })) } as never;
    },
    hydrateLangWatchQLTextPage: async ({ traceIds }) => ({
      rows: traceIds.map((TraceId) => ({ TraceId, question: `question of ${TraceId}`, turns: 3 })),
      isComplete: traceIds.length <= (input.maxRowRead ?? Number.POSITIVE_INFINITY),
    }),
  });
  const traces = createApiFixture<TraceApi>({
    findSummary: async ({ traceId, occurredAtMs }) => {
      conditionReads.push(traceId);
      conditionReadTimes.push(occurredAtMs);
      return {
        attributes: input.attributesOf?.(traceId) ?? {},
        models: [],
        occurredAt: NOW,
        totalDurationMs: 0,
        containsErrorStatus: false,
        computedInput: input.inputOf?.(traceId),
      } as never;
    },
    listTraceCandidates: async ({ from, to, limit, before }) => {
      listed.push({ from, to, limit });
      return stored
        .filter(inRange({ from, to }))
        .filter(
          (trace) =>
            !before ||
            trace.occurredAt < before.occurredAt ||
            (trace.occurredAt === before.occurredAt && trace.traceId < before.traceId),
        )
        .slice(0, limit);
    },
    countTraceCandidates: async (range) => stored.filter(inRange(range)).length,
    findTraceCandidateSample: async ({ everyNth, limit, ...range }) =>
      stored
        .filter(inRange(range))
        .filter((_, index) => index % everyNth === 0)
        .slice(0, limit),
    resolveViewerProtections: async () =>
      ({ canSeeCosts: input.canSeeCosts ?? true, ...input.viewerRules }) as Awaited<
        ReturnType<TraceApi["resolveViewerProtections"]>
      >,
  });
  const monitors = createApiFixture<MonitorApi>({
    findById: async () => state.monitor,
    getById: async () => {
      if (!state.monitor) throw new Error("the test deleted the evaluation");
      return state.monitor;
    },
  });
  const flag = { isOnStrictly: async () => state.flag };
  const judged = new Map((input.judged ?? []).map((row) => [row.traceId, row]));
  const results = {
    findJudgedTraces: async ({ traceIds }: { traceIds: readonly string[] }) =>
      traceIds.flatMap((traceId) => judged.get(traceId) ?? []),
    findBuckets: async () => input.buckets ?? [],
  };
  const wait = async (ms: number) => {
    waits.push(ms);
  };
  const pages = EvaluationBackfillPageService.create({ analytics, results, wait });
  const checks = EvaluationTracePreconditionCheckService.create({
    traces,
    queryMatch: EvaluationQueryMatchService.create({
      flags: { isEnabled: async () => state.flag },
      projects: { findOrganizationId: async () => "organization-test" },
      traces,
    }),
  });
  const service = EvaluationBackfillService.create({
    backfills,
    flag,
    monitors,
    traces,
    retention: { findRetentionDays: async () => [input.retentionDays ?? 0] },
    results,
    estimates: {
      estimate: async () => input.estimate ?? ({ valid: false } as OnlineEvaluationEstimate),
    },
    settingsRecovery: { isDisabled: async () => false },
    pages,
    preconditions: EvaluationDraftPreconditionService.create({ traces }),
    privacy:
      input.privacy ??
      createApiFixture<DataPrivacyApi>({
        getPiiCheckTerms: async () => ({
          terms: input.piiTerms ?? { kind: "charged", by: "checks_price", since: 0 },
          monthlyMaximumNanoUsd: null,
          usedNanoUsd: null,
          pausedUntil: null,
        }),
      }),
    now: () => state.now,
  });
  const worker = () =>
    EvaluationBackfillRunService.create({
      backfills,
      flag,
      monitors,
      traces,
      pages,
      dispatch: async (data) => {
        if (state.failsSend) throw new Error("the process stopped");
        sent.push(data);
      },
      now: () => state.now,
      wait,
    });
  let runner = worker();
  const key = { projectId: PROJECT, monitorId: MONITOR };
  const revisionNow = () => backfillRevisionOf(state.monitor ?? traceMonitor());
  const read = async () => {
    const [row] = await backfills.findLatest(key);
    if (!row) throw new Error("no backfill was started");
    return row;
  };
  return {
    state,
    backfills,
    service,
    passes,
    listed,
    sent,
    waits,
    /** The traces whose own content a kept condition was checked on, in order. */
    conditionReads,
    /** The time each of those reads was given, so it does not look the trace up first. */
    conditionReadTimes,
    /** The sent traces whose run meets the evaluation's own conditions, as the run decides it. */
    judged: async () => {
      const { preconditions, ...monitor } = state.monitor ?? traceMonitor();
      const met = await Promise.all(
        sent.map((data) =>
          checks.decide({
            data,
            monitor: { ...monitor, preconditions: withoutQueryOnlyPrecondition(preconditions) },
            spans: [],
          }),
        ),
      );
      return sent.filter((_, index) => met[index]?.kind === "met").map(({ traceId }) => traceId);
    },
    read,
    preview: (from: number) => service.preview({ ...key, from }, MEMBER),
    start: (from: number, limitUsd: number | null = 5) =>
      service.start({ ...key, from, expected: 1, revision: revisionNow(), limitUsd }, MEMBER),
    run: async () => runner.run(await read()),
    /** A new worker process takes the job over, as after a deploy. */
    restartWorker: () => {
      runner = worker();
    },
    /** Settles every sent trace, as the judge does. */
    settleAll: async () => {
      const row = await read();
      const open = row.sent - row.judged - row.skipped - row.failed;
      for (let index = 0; index < open; index += 1) {
        await backfills.settle({ ...row, outcome: "judged", costUsd: 0, nowMs: state.now });
      }
    },
  };
}

/** One week's results of a version: `priced` runs that cost `costUsd` in all. */
export function bucketOf({
  version = EVALUATOR_VERSION,
  priced,
  costUsd,
}: {
  version?: number;
  priced: number;
  costUsd: number;
}): OnlineEvaluationResultBucket {
  return {
    monitorId: MONITOR,
    start: NOW - 7 * DAY_MS,
    version,
    runs: priced,
    errors: 0,
    skipped: 0,
    passed: 0,
    passCount: 0,
    matched: 0,
    scoreSum: 0,
    scoreCount: 0,
    labelCounts: {},
    costUsd,
    costCount: priced,
    judgeInputTokens: 0,
    judgeCacheReadTokens: 0,
    firstRunAt: NOW - 7 * DAY_MS,
    lastRunAt: NOW - DAY_MS,
    lastJudgedAt: NOW - DAY_MS,
  };
}
