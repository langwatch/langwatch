/**
 * A background backtest end to end on a memory eventing runtime: the real start, page, read and
 * command services, pipeline and dataset backtest, over a dataset and a judge a test supplies.
 */
import type { DatasetApi } from "@langwatch/dataset-contract";
import type {
  EvaluationCostRecord,
  OnlineEvaluationBacktestRunStartInput,
  OnlineEvaluationTestPreviewInput,
  OnlineEvaluationTestTrace,
} from "@langwatch/evaluation-contract";
import type { SingleEvaluationResult } from "@langwatch/evaluator-contract";
import { createTenantId, EventSourcing, InMemoryProcessStore } from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import type { OnlineEvaluationBudgetCheck } from "@langwatch/gateway-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { Protections } from "@langwatch/trace-contract";
import { expect, vi } from "vitest";

import { MemoryProviderSpendChannel } from "../../channels/memory/memory.provider-spend.channel.ts";
import { EvaluationBacktestRunStore } from "../../eventing/evaluation-backtest-run.store.ts";
import { EVALUATION_BACKTEST_AGGREGATE_TYPE } from "../../eventing/evaluation-backtest.events.ts";
import { buildEvaluationBacktestPipeline } from "../../eventing/evaluation-backtest.pipeline.ts";
import { EvaluationBacktestCommandsService } from "../../features/backtest/services/evaluation-backtest-commands.service.ts";
import { EvaluationBacktestPageService } from "../../features/backtest/services/evaluation-backtest-page.service.ts";
import { EvaluationBacktestReadService } from "../../features/backtest/services/evaluation-backtest-read.service.ts";
import { EvaluationBacktestStartService } from "../../features/backtest/services/evaluation-backtest-start.service.ts";
import { EvaluationDraftBacktestService } from "../../features/execution/services/evaluation-draft-backtest.service.ts";
import { EvaluationDraftBudgetService } from "../../features/execution/services/evaluation-draft-budget.service.ts";
import type { EvaluationTraceBacktestService } from "../../features/execution/services/evaluation-trace-backtest.service.ts";
import type { EvaluationVerdictRunService } from "../../features/execution/services/evaluation-verdict-run.service.ts";
import {
  MemoryEvaluationBacktestRowRepository,
  MemoryEvaluationBacktestRunRepository,
} from "../../repositories/memory/memory.evaluation-backtest-run.repository.ts";
import { EvaluationErasedTraceService } from "../../services/evaluation-erased-trace.service.ts";
import { datasetPageOf } from "./evaluation-backtest-run.fixtures.ts";

export const PROJECT_ID = "proj-1";
export const DATASET_ID = "dataset-1";
export const USER = { id: "user-1" };
export const RETENTION_DAYS = 30;

type StartOverrides = Partial<Omit<OnlineEvaluationBacktestRunStartInput, "projectId">>;
type DraftRun = Parameters<EvaluationVerdictRunService["runDraft"]>[0];
type TraceBacktest = EvaluationTraceBacktestService["backtest"];

export function startInputOf(
  overrides: StartOverrides = {},
): OnlineEvaluationBacktestRunStartInput {
  return {
    projectId: PROJECT_ID,
    draft: {
      level: "trace",
      query: "SELECT TraceId, ComputedInput AS input FROM traces",
      evaluatorType: "langevals/llm_boolean",
      settings: { prompt: "Was a refund given?" },
      engine: { kind: "llm_judge", resultType: "pass_fail" },
    },
    source: {
      kind: "dataset",
      datasetId: DATASET_ID,
      columns: { input: "question" },
      expectedColumn: "label",
      limit: 1000,
    },
    ...overrides,
  };
}

/** What the harness answers with; a test changes it while a run is under way. */
export type BacktestWorld = {
  /** The dataset's rows in order; null for an archived dataset. */
  rows: readonly Record<string, unknown>[] | null;
  traces: readonly OnlineEvaluationTestTrace[];
  /** Traces the query found at the start and no longer finds. */
  gone: readonly string[];
  /** Traces a member erases for good while their page is judged. */
  erasedWhileJudged: readonly string[];
  /** When each trace started, as its owner answers it. */
  traceStarts: Readonly<Record<string, number>>;
  /** Whether the owner's list of erased traces cannot be read. */
  isErasureLookupDown: boolean;
  /** Called once a page of traces was judged, before its verdicts are kept. */
  onTracesJudged: () => void;
  /** Awaited by each read of the dataset. */
  onDatasetRead: () => Promise<void>;
  flag: boolean;
  budget: OnlineEvaluationBudgetCheck;
  protections: Partial<Protections>;
  judge: (input: DraftRun) => Promise<SingleEvaluationResult>;
};

export const passing: SingleEvaluationResult = {
  status: "processed",
  passed: true,
  details: "The refund was given.",
  cost: { amount: 0.25, currency: "USD" },
};

export function backtestRunHarness(answers: Partial<BacktestWorld> = {}) {
  const world: BacktestWorld = {
    rows: [],
    traces: [],
    gone: [],
    erasedWhileJudged: [],
    traceStarts: {},
    isErasureLookupDown: false,
    onTracesJudged: () => {},
    onDatasetRead: async () => {},
    flag: true,
    budget: { decision: "allow" },
    protections: { canSeeCosts: true, canSeeCapturedInput: true, canSeeCapturedOutput: true },
    judge: async () => passing,
    ...answers,
  };
  const calls: DraftRun[] = [];
  const costs: EvaluationCostRecord[] = [];
  const previews: OnlineEvaluationTestPreviewInput[] = [];
  const stamped = { runs: new Set<number>(), rows: new Set<number>() };
  const runs = MemoryEvaluationBacktestRunRepository.create();
  const erased = new Set<string>();
  const rows = MemoryEvaluationBacktestRowRepository.create({
    isRemoved: (traceId) => erased.has(traceId),
  });
  const datasets = createApiFixture<DatasetApi>({
    findDatasetPage: async (input) => {
      await world.onDatasetRead();
      return world.rows === null
        ? null
        : datasetPageOf({ input, datasetId: DATASET_ID, rows: world.rows });
    },
  });
  const flag = { isOn: async () => world.flag };
  const spend = MemoryProviderSpendChannel.create({ check: async () => world.budget });
  const budgets = EvaluationDraftBudgetService.create({ budgets: spend });
  const traces = {
    resolveViewerProtections: async () => world.protections as Protections,
    findTraceStartTimes: async ({ traceIds }: { traceIds: readonly string[] }) =>
      traceIds.flatMap((traceId) => {
        const startedAt = world.traceStarts[traceId];
        return startedAt === undefined ? [] : [{ traceId, startedAt }];
      }),
  };
  const recordEntry = async (entry: EvaluationCostRecord) => {
    costs.push(entry);
    return { id: entry.id };
  };
  const datasetBacktests = EvaluationDraftBacktestService.create({
    flag,
    budgets,
    datasets,
    traces,
    costs: { recordEntry },
    runner: {
      runDraft: (input) => {
        calls.push(input);
        return world.judge(input);
      },
    },
    execution: {
      readTraceMedia: async () => {
        throw new Error("a dataset row reads no trace");
      },
    },
  });
  const commands = EvaluationBacktestCommandsService.create();
  const pages = EvaluationBacktestPageService.create({
    runs,
    rows: {
      findBetween: (input) => rows.findBetween(input),
      upsertRows: (input) => {
        for (const row of input.rows) stamped.rows.add(input.retentionDaysOf(row));
        return rows.upsertRows(input);
      },
      eraseTraces: (input) => rows.eraseTraces(input),
    },
    datasetBacktests,
    traceBacktests: { backtest: listedTraceBacktest({ world, erased }) },
    commands,
    retention: { getRetentionDays: async () => RETENTION_DAYS },
    erasedTraces: EvaluationErasedTraceService.create({
      traces: {
        findErasedTraceIds: async ({ traceIds }) => {
          if (world.isErasureLookupDown) throw new Error("the erased traces cannot be read");
          return traceIds.filter((id) => erased.has(id));
        },
      },
    }),
    traces,
  });
  const eventStore = EventStoreMemory.createForTesting();
  const eventing = new EventSourcing({
    eventStore,
    processStore: InMemoryProcessStore.createForTesting(),
  });
  const { commands: senders } = eventing.register(
    buildEvaluationBacktestPipeline({
      runs: EvaluationBacktestRunStore.create({
        runs: {
          findById: (input) => runs.findById(input),
          upsert: (input) => {
            stamped.runs.add(input.retentionDays);
            return runs.upsert(input);
          },
        },
        defaultRetentionDays: () => 49,
      }),
      retention: {
        resolve: async () => ({
          traces: RETENTION_DAYS,
          scenarios: RETENTION_DAYS,
          experiments: RETENTION_DAYS,
        }),
      },
      pages,
      commands,
    }),
  );
  commands.connect(senders);
  const reads = EvaluationBacktestReadService.create({
    runs,
    rows,
    commands,
    traces,
    monitors: { findById: async () => undefined },
  });
  const starts = EvaluationBacktestStartService.create({
    flag,
    datasets,
    budgets,
    commands,
    tests: {
      preview: async ({ input }) => {
        previews.push(input);
        return {
          window: { from: "2026-12-17T00:00:00Z", to: "2026-12-24T00:00:00Z" },
          cutToDays: null,
          traces: world.traces.slice(0, input.limit),
          hasMore: false,
        };
      },
    },
  });
  const getRun = async (backtestId: string) => {
    const { run } = await reads.getRun({
      input: { projectId: PROJECT_ID, monitorId: null, backtestId },
      by: USER,
    });
    return run;
  };

  return {
    world,
    calls,
    costs,
    previews,
    budgetChecks: spend.checked,
    stamped,
    runs,
    rows,
    erased,
    pages,
    reads,
    commands,
    start: (overrides?: StartOverrides) =>
      starts.start({ input: startInputOf(overrides), by: USER }),
    getRun,
    /** Waits for the worker to end the run, and answers how it reads. */
    async ended(backtestId: string) {
      return vi.waitFor(async () => {
        const run = await getRun(backtestId);
        expect(["finished", "stopped", "failed"]).toContain(run?.status);
        return run;
      });
    },
    rowsOf: async (backtestId: string) =>
      (await reads.listRows({ input: { projectId: PROJECT_ID, backtestId }, by: USER })).rows,
    eventsOf: (backtestId: string) =>
      eventStore.getEvents({
        aggregateId: backtestId,
        aggregateType: EVALUATION_BACKTEST_AGGREGATE_TYPE,
        context: { tenantId: createTenantId(PROJECT_ID) },
      }),
    close: () => eventing.close(),
  };
}

/** The trace backtest over the world's traces: the named ones that are still there. */
function listedTraceBacktest({
  world,
  erased,
}: {
  world: BacktestWorld;
  erased: Set<string>;
}): TraceBacktest {
  return async ({ input, run }) => {
    const found = world.traces.filter(
      ({ traceId }) => input.traceIds?.includes(traceId) && !world.gone.includes(traceId),
    );
    await run?.beforeCalls(found.map((trace) => trace.traceId));
    for (const traceId of world.erasedWhileJudged) erased.add(traceId);
    world.onTracesJudged();
    return {
      window: { from: "2026-12-17T00:00:00Z", to: "2026-12-24T00:00:00Z" },
      rows: found.map((trace) => ({ ...trace, previous: null, agrees: null })),
      hasMore: false,
      agreement: { matched: 0, compared: 0 },
      totalCostUsd: 0,
      hasLateCosts: false,
    };
  };
}
