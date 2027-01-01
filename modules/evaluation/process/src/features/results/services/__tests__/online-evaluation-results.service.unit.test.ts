/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-results.feature
 * @see modules/evaluation/specs/online-evaluation-deterministic.feature
 * @see modules/evaluation/specs/online-evaluation-late-traces.feature
 * The list and Results tab over the memory twin of the `evaluation_runs` read.
 */
import {
  OnlineEvaluationsEditorNotEnabledError,
  onlineEvaluationResultsInputSchema,
  type EvaluationRunData,
  type OnlineEvaluationLatestResultsInput,
  type OnlineEvaluationResultsInput,
  type OnlineEvaluationSummariesInput,
} from "@langwatch/evaluation-contract";
import { QUERY_EVALUATOR_TYPE } from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type {
  OnlineEvaluationBudgetCheck,
  OnlineEvaluationBudgetCheckInput,
} from "@langwatch/gateway-contract";
import {
  MonitorNotFoundError,
  type MonitorApi,
  type MonitorWithEvaluator,
} from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import type {
  Protections,
  TraceApi,
  TraceHeadline,
  TraceHeadlinesInput,
} from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { buildMonitor } from "../../../../__tests__/support/evaluation-execution.fixtures.ts";
import { MemoryEvaluationRepositories } from "../../../../repositories/memory/memory.evaluation.repositories.ts";
import type { OnlineEvaluationResultsRepository } from "../../../../repositories/online-evaluation-results.repository.ts";
import {
  EvaluationEditorFlagService,
  ONLINE_EVALUATIONS_EDITOR_FLAG,
} from "../../../execution/services/evaluation-editor-flag.service.ts";
import { EvaluationRetiredEvaluatorService } from "../../../execution/services/evaluation-retired-evaluator.service.ts";
import { OnlineEvaluationResultsService } from "../online-evaluation-results.service.ts";

const PROJECT = "project-results";
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const FLAG_STORE_DOWN = new Error("flag store is down");
const VIEWER = { id: "user-viewer" };
const NOW = Temporal.Instant.from("2026-12-13T10:00:00Z");
const NOW_MS = NOW.epochMilliseconds;
const WEEK_START = Date.parse("2026-12-07T00:00:00Z");

const visibility = (canSee: boolean) => ({ canSee, restrictVisibleTo: canSee ? null : "Admins" });
const SEES_CONTENT: Protections = { canSeeCapturedInput: true, canSeeCapturedOutput: true };
const CONTENT_HIDDEN: Protections = { canSeeCapturedInput: false, canSeeCapturedOutput: false };
const TOOLS_HIDDEN: Protections = {
  ...SEES_CONTENT,
  contentCategories: {
    input: visibility(true),
    output: visibility(true),
    system: visibility(true),
    tools: visibility(false),
  },
};
const HIDDEN_CASES: [string, Protections][] = [
  ["captured content", CONTENT_HIDDEN],
  ["tool calls", TOOLS_HIDDEN],
];

let sequence = 0;

function run(overrides: Partial<EvaluationRunData> & { evaluatorId: string }): EvaluationRunData {
  sequence += 1;
  const scheduledAt = overrides.scheduledAt ?? NOW_MS - HOUR_MS;
  return {
    evaluationId: `evaluation-${sequence}`,
    evaluatorType: "langevals/llm_boolean",
    evaluatorName: null,
    traceId: `trace-${sequence}`,
    isGuardrail: false,
    status: "processed",
    score: null,
    passed: null,
    label: null,
    details: null,
    inputs: null,
    error: null,
    errorDetails: null,
    createdAt: scheduledAt,
    updatedAt: scheduledAt,
    LastEventOccurredAt: scheduledAt,
    archivedAt: null,
    startedAt: scheduledAt,
    completedAt: scheduledAt,
    costId: null,
    origin: "online",
    ...overrides,
    scheduledAt,
  };
}

function monitor({
  id,
  ...overrides
}: { id: string } & Record<string, unknown>): MonitorWithEvaluator {
  return buildMonitor({
    id,
    projectId: PROJECT,
    createdAt: new Date(NOW_MS - 30 * DAY_MS),
    ...overrides,
  });
}

async function serviceOver({
  runs,
  monitors,
  editorOn = true,
  canSeeCosts = true,
  content = SEES_CONTENT,
  countLateTraces = async ({ since }) => since.map(() => 0),
  headlines = [],
  batchWindows = [],
  budget = { decision: "allow" },
  checkBudget = async () => budget,
  projectModel = null,
}: {
  checkBudget?: (asked: OnlineEvaluationBudgetCheckInput) => Promise<OnlineEvaluationBudgetCheck>;
  /** The project's normal evaluator model, which judges a retired check. */
  projectModel?: string | null;
  /** Where the evaluations' budgets stand now. */
  budget?: OnlineEvaluationBudgetCheck;
  runs: EvaluationRunData[];
  monitors: MonitorWithEvaluator[];
  /** What the trace module answers for the listed traces' names and durations. */
  headlines?: TraceHeadline[];
  /** "unreadable": the flag lookup itself fails. */
  editorOn?: boolean | "unreadable";
  canSeeCosts?: boolean;
  /** What captured content the viewer may read. */
  content?: Protections;
  countLateTraces?: TraceApi["countLateTraces"];
  /** The recorded batch windows, each a day long. */
  batchWindows?: { monitorId: string; periodEndMs: number; byConversation: boolean }[];
}) {
  const repositories = MemoryEvaluationRepositories.create();
  for (const data of runs) await repositories.runs.upsert({ tenantId: PROJECT, data });
  for (const window of batchWindows) {
    const periodStartMs = window.periodEndMs - DAY_MS;
    await repositories.batchWindows.claim({
      ...window,
      projectId: PROJECT,
      periodStartMs,
      nowMs: NOW_MS,
    });
  }
  const repository: OnlineEvaluationResultsRepository = repositories.onlineResults;
  const findBuckets = vi.spyOn(repository, "findBuckets");
  const headlineRequests: TraceHeadlinesInput[] = [];
  const service = OnlineEvaluationResultsService.create({
    budgets: { checkOnlineEvaluationBudget: checkBudget },
    settingsRecovery: { isDisabled: async () => false },
    retiredJudges: EvaluationRetiredEvaluatorService.create({
      evaluators: { findRetiredTypes: async () => [] },
      projectModels: { findModelToCall: async () => projectModel },
      decisionModels: {
        resolveDecisionModel: async () => ({ kind: "langwatch" }),
        listDecisionModelsForProject: async () => [],
      },
      modelEnvResolver: { resolveForEvaluator: async () => ({ env: {} }) as never },
      isSaas: true,
    }),
    stopsTimeoutMs: 50,
    repository,
    windows: repositories.batchWindows,
    monitors: createApiFixture<MonitorApi>({
      list: async () => monitors,
      getById: async ({ id }) => {
        const found = monitors.find((candidate) => candidate.id === id);
        if (!found) throw new MonitorNotFoundError(id);
        return found;
      },
    }),
    readers: { protectionsOf: async () => ({ ...content, canSeeCosts }) },
    traces: createApiFixture<TraceApi>({
      findTraceHeadlines: async (request) => {
        headlineRequests.push(request);
        return headlines.filter((headline) => request.traceIds.includes(headline.traceId));
      },
      countLateTraces,
    }),
    editorFlag: EvaluationEditorFlagService.create({
      flags: createApiFixture<FeatureFlagApi>({
        isEnabled: async (flagKey) => {
          if (editorOn === "unreadable") throw FLAG_STORE_DOWN;
          return editorOn && flagKey === ONLINE_EVALUATIONS_EDITOR_FLAG;
        },
      }),
      projects: createApiFixture<ProjectApi>({ findOrganizationId: async () => "organization_1" }),
    }),
    now: () => NOW,
    skipReasonsTimeoutMs: 100,
  });
  const reads = {
    listSummaries: (input: OnlineEvaluationSummariesInput) => service.listSummaries(input, VIEWER),
    getResults: (input: OnlineEvaluationResultsInput) => service.getResults(input, VIEWER),
    listLatestResults: (input: Omit<OnlineEvaluationLatestResultsInput, "limit">) =>
      service.listLatestResults({ ...input, limit: 10 }, VIEWER),
  };
  return { service: reads, findBuckets, repository, headlineRequests };
}

describe("OnlineEvaluationResultsService", () => {
  describe("listSummaries()", () => {
    /** @scenario "A day without runs counts zero runs and no result" */
    it("counts zero runs and no pass rate on the days without runs", async () => {
      const { service } = await serviceOver({
        monitors: [monitor({ id: "judge" })],
        runs: [run({ evaluatorId: "judge", passed: true, scheduledAt: WEEK_START + 2 * DAY_MS })],
      });

      const { evaluations } = await service.listSummaries({ projectId: PROJECT });

      const days = evaluations[0]?.days ?? [];
      expect(days).toHaveLength(7);
      expect(days.filter((day) => day.runs === 1).map((day) => day.start)).toEqual([
        WEEK_START + 2 * DAY_MS,
      ]);
      for (const day of days.filter((candidate) => candidate.runs === 0)) {
        expect(day.passRate).toBeNull();
      }
    });

    /** @scenario "Cost and runs per day are spread over the days the evaluation could run" */
    it("spreads a new evaluation's cost over the days since it was created", async () => {
      const { service } = await serviceOver({
        monitors: [monitor({ id: "judge", createdAt: new Date(NOW_MS - 2 * DAY_MS) })],
        runs: [
          run({ evaluatorId: "judge", passed: true, costUsd: 0.4 }),
          run({ evaluatorId: "judge", passed: false, costUsd: 0.6 }),
        ],
      });

      const [summary] = (await service.listSummaries({ projectId: PROJECT })).evaluations;

      expect(summary?.totals.costUsd).toBeCloseTo(1);
      expect(summary?.costPerDayUsd).toBeCloseTo(0.5);
      expect(summary?.runsPerDay).toBeCloseTo(1);
    });

    /** @scenario "A backfilled week is not read as one day's cost" */
    it("spreads a backfilled week over the days it judged", async () => {
      const { service } = await serviceOver({
        monitors: [monitor({ id: "judge", createdAt: new Date(NOW_MS - 60 * 60 * 1000) })],
        runs: [
          run({
            evaluatorId: "judge",
            passed: true,
            costUsd: 0.6,
            scheduledAt: NOW_MS - 5 * DAY_MS,
          }),
          run({ evaluatorId: "judge", passed: true, costUsd: 0.4, scheduledAt: NOW_MS - DAY_MS }),
        ],
      });

      const [summary] = (await service.listSummaries({ projectId: PROJECT })).evaluations;

      expect(summary?.costPerDayUsd).toBeCloseTo(0.2);
      expect(summary?.runsPerDay).toBeCloseTo(0.4);
    });

    /** @scenario "The list says when each evaluation last ran" */
    it("reads the newest run of the week, and none for an evaluation that did not run", async () => {
      const yesterday = NOW_MS - DAY_MS;
      const { service } = await serviceOver({
        monitors: [monitor({ id: "judge" }), monitor({ id: "idle" })],
        runs: [
          run({ evaluatorId: "judge", passed: true, scheduledAt: yesterday - DAY_MS }),
          // Judged an hour ago by a backfill, on a trace of three days ago.
          run({
            evaluatorId: "judge",
            passed: true,
            scheduledAt: NOW_MS - 3 * DAY_MS,
            updatedAt: NOW_MS - HOUR_MS,
          }),
          run({ evaluatorId: "judge", passed: true, scheduledAt: yesterday }),
        ],
      });

      const { evaluations } = await service.listSummaries({ projectId: PROJECT });

      expect(evaluations.map((summary) => summary.lastRunAt)).toEqual([NOW_MS - HOUR_MS, null]);
    });

    /** @scenario "The list reads why an evaluation skipped everything only when it judged nothing" */
    it("carries the most common skip only for an evaluation that judged nothing", async () => {
      const nothing = "Instant Evals skipped this evaluation: nothing_to_judge";
      const { service } = await serviceOver({
        monitors: [monitor({ id: "skipping" }), monitor({ id: "judging" })],
        runs: [
          run({ evaluatorId: "skipping", status: "skipped", details: nothing }),
          run({ evaluatorId: "skipping", status: "skipped", details: nothing }),
          run({ evaluatorId: "skipping", status: "skipped", details: "Too long." }),
          run({ evaluatorId: "judging", status: "skipped", details: nothing }),
          run({ evaluatorId: "judging", passed: true }),
        ],
      });

      const { evaluations } = await service.listSummaries({ projectId: PROJECT });

      expect(evaluations.map((summary) => summary.topSkipReason)).toEqual([nothing, null]);
    });

    /** @scenario "The list reads the code a skip was stored with beside its text" */
    it("carries the stored code of the most common skip, and none for a row without one", async () => {
      const nothing = "Instant Evals skipped this evaluation: nothing_to_judge";
      const { service } = await serviceOver({
        monitors: [monitor({ id: "coded" }), monitor({ id: "older" })],
        runs: [
          run({
            evaluatorId: "coded",
            status: "skipped",
            details: nothing,
            reason: "nothing_to_judge",
          }),
          run({ evaluatorId: "older", status: "skipped", details: nothing }),
        ],
      });

      const { evaluations } = await service.listSummaries({ projectId: PROJECT });

      expect(evaluations.map((summary) => summary.topSkipCode)).toEqual(["nothing_to_judge", null]);
    });

    /** @scenario "A caller who may not read captured content or tool calls reads no skip reason" */
    it.each(HIDDEN_CASES)("counts skips without the reason, %s hidden", async (_, content) => {
      const { service } = await serviceOver({
        monitors: [monitor({ id: "skipping" })],
        runs: [
          run({
            evaluatorId: "skipping",
            status: "skipped",
            details: "No card in: my text",
            reason: "evaluator_missing_field",
          }),
        ],
        content,
      });

      const [summary] = (await service.listSummaries({ projectId: PROJECT })).evaluations;

      expect(summary?.topSkipReason).toBeNull();
      expect(summary?.topSkipCode).toBeNull();
      expect(summary?.totals.skipped).toBe(1);
    });

    /** @scenario "A skip reason that is slow to read never holds back the list" */
    it("answers with the counts and the reasons already read when one read never ends", async () => {
      const ids = ["stuck", "b", "c", "d", "e", "f", "g"];
      const nothing = "Instant Evals skipped this evaluation: nothing_to_judge";
      const { service, repository } = await serviceOver({
        monitors: ids.map((id) => monitor({ id })),
        runs: ids.map((id) => run({ evaluatorId: id, status: "skipped", details: nothing })),
      });
      const read = repository.findFailureReasons.bind(repository);
      let reading = 0;
      let mostAtOnce = 0;
      vi.spyOn(repository, "findFailureReasons").mockImplementation(async (query) => {
        reading += 1;
        mostAtOnce = Math.max(mostAtOnce, reading);
        if (query.monitorId === "stuck") await new Promise(() => {});
        const reasons = await read(query);
        reading -= 1;
        return reasons;
      });

      const { evaluations } = await service.listSummaries({ projectId: PROJECT });

      expect(evaluations.map((summary) => summary.totals.skipped)).toEqual(ids.map(() => 1));
      expect(evaluations.map((summary) => summary.topSkipReason)).toEqual([
        null,
        ...ids.slice(1).map(() => nothing),
      ]);
      expect(mostAtOnce).toBe(4);
    });

    /** @scenario "A caller without cost:view reads every cost as null" */
    it("nulls the list's and the Results tab's costs for a viewer without cost:view", async () => {
      const { service } = await serviceOver({
        monitors: [monitor({ id: "judge" })],
        runs: [run({ evaluatorId: "judge", passed: true, costUsd: 0.4, evaluatorVersion: 3 })],
        canSeeCosts: false,
      });

      const [summary] = (await service.listSummaries({ projectId: PROJECT })).evaluations;
      expect(summary?.totals.costUsd).toBeNull();
      expect(summary?.costPerDayUsd).toBeNull();
      expect(summary?.days.every((day) => day.costUsd === null)).toBe(true);
      expect(summary?.totals.runs).toBe(1);

      const results = await service.getResults({
        projectId: PROJECT,
        monitorId: "judge",
        start: NOW_MS - DAY_MS,
        end: NOW_MS,
      });
      expect(results.totals.costUsd).toBeNull();
      expect(results.series.every((point) => point.costUsd === null)).toBe(true);
      expect(results.versions.every((version) => version.totals.costUsd === null)).toBe(true);
      expect(
        results.versions.every((version) =>
          version.series.every((point) => point.costUsd === null),
        ),
      ).toBe(true);
      expect(results.totals.passRate).toBe(1);
    });

    /** @scenario "Runs that recorded no cost leave the cost unknown, not zero" */
    it("leaves the cost unknown when no run recorded one", async () => {
      const { service } = await serviceOver({
        monitors: [monitor({ id: "judge" })],
        runs: [run({ evaluatorId: "judge", passed: true })],
      });

      const [summary] = (await service.listSummaries({ projectId: PROJECT })).evaluations;

      expect(summary?.totals.costUsd).toBeNull();
      expect(summary?.costPerDayUsd).toBeNull();
    });

    /** @scenario "The list reports the share of judge input the prompt cache served" */
    it("reads the cache read tokens over every judge input token of the week", async () => {
      const { service } = await serviceOver({
        monitors: [monitor({ id: "judge" })],
        runs: [
          run({ evaluatorId: "judge", judgeInputTokens: 2500, judgeCacheReadTokens: 2000 }),
          run({ evaluatorId: "judge", judgeInputTokens: 1500, judgeCacheReadTokens: 1000 }),
        ],
      });

      const [summary] = (await service.listSummaries({ projectId: PROJECT })).evaluations;

      expect(summary?.promptCacheShare).toBeCloseTo(0.75);
    });

    /** @scenario "An evaluation whose runs recorded no judge tokens has no prompt cache share" */
    it("leaves the share unknown when no run recorded judge tokens", async () => {
      const { service } = await serviceOver({
        monitors: [monitor({ id: "judge" }), monitor({ id: "quiet" })],
        runs: [run({ evaluatorId: "judge", passed: true, judgeInputTokens: null })],
      });

      const evaluations = (await service.listSummaries({ projectId: PROJECT })).evaluations;

      expect(evaluations.map((summary) => summary.promptCacheShare)).toEqual([null, null]);
    });

    /** @scenario "A capped evaluation shows when it runs again" */
    it("reads a cap that ends in the future", async () => {
      const tomorrow = Date.parse("2026-12-14T00:00:00Z");
      const { service } = await serviceOver({
        monitors: [monitor({ id: "judge", cappedUntil: new Date(tomorrow) })],
        runs: [],
      });

      const [summary] = (await service.listSummaries({ projectId: PROJECT })).evaluations;

      expect(summary?.cappedUntil).toBe(tomorrow);
    });

    /** @scenario "An evaluation whose budget has room again is not shown as stopped" */
    it.each([
      ["has room", { decision: "allow" as const }, null],
      ["cannot be read", { decision: "unreadable" as const }, "kept"],
    ])("given a budget that %s, reads the stop as %s", async (_words, budget, expected) => {
      const until = Date.parse("2027-01-01T00:00:00Z");
      const parameters = { model: "openai/gpt-5-mini" };
      const { service } = await serviceOver({
        monitors: [monitor({ id: "judge", cappedUntil: new Date(until), parameters })],
        runs: [],
        budget,
      });

      const [summary] = (await service.listSummaries({ projectId: PROJECT })).evaluations;

      expect(summary?.cappedUntil).toBe(expected === null ? null : until);
    });

    /** @scenario "An evaluation whose budget has room again is not shown as stopped" */
    it("reads the model its evaluator leaves to the monitor's parameters", async () => {
      const cappedUntil = new Date("2027-01-01T00:00:00Z");
      const evaluator = { id: "evaluator_1", type: "evaluator", config: { settings: {} } };
      const parameters = { model: "openai/gpt-5-mini" };
      const { service } = await serviceOver({
        monitors: [monitor({ id: "judge", cappedUntil, parameters, evaluator })],
        runs: [],
      });

      const [summary] = (await service.listSummaries({ projectId: PROJECT })).evaluations;

      expect(summary?.cappedUntil).toBeNull();
    });

    /** @scenario "An evaluation no limit can stop is not shown as stopped" */
    it.each([
      { checkType: "langevals/exact_match" },
      { checkType: QUERY_EVALUATOR_TYPE },
      { executionMode: "AS_GUARDRAIL" },
    ])("does not read %j as stopped, whatever its budgets say", async (overrides) => {
      const cappedUntil = new Date("2027-01-01T00:00:00Z");
      const { service } = await serviceOver({
        monitors: [monitor({ id: "judge", cappedUntil, ...overrides })],
        runs: [],
        budget: { decision: "unreadable" },
      });

      const [summary] = (await service.listSummaries({ projectId: PROJECT })).evaluations;

      expect(summary?.cappedUntil).toBeNull();
    });

    /** @scenario "A stopped evaluation shows the date of the budget that stops it now" */
    it.each([{ model: "openai/gpt-5-mini" }, {}])(
      "reads the daily cap's date over an older monthly mark, with settings %j",
      async (parameters) => {
        const cappedUntil = new Date("2027-01-01T00:00:00Z");
        const tomorrow = Date.parse("2026-12-14T00:00:00Z");
        const { service } = await serviceOver({
          monitors: [monitor({ id: "judge", cappedUntil, parameters })],
          runs: [],
          budget: {
            decision: "stop",
            stop: {
              budget: { kind: "daily_cap" },
              limitUsd: 1,
              spentUsd: 1.1,
              resumesAt: tomorrow,
            },
          },
        });

        const [summary] = (await service.listSummaries({ projectId: PROJECT })).evaluations;

        expect(summary?.cappedUntil).toBe(tomorrow);
      },
    );

    /** @scenario "A stopped evaluation shows the date of the budget that stops it now" */
    it("keeps the later date while the budget that set it cannot be read", async () => {
      const cappedUntil = new Date("2027-01-01T00:00:00Z");
      const { service } = await serviceOver({
        monitors: [
          monitor({ id: "judge", cappedUntil, parameters: { model: "openai/gpt-5-mini" } }),
        ],
        runs: [],
        budget: {
          decision: "stop",
          isPartial: true,
          stop: {
            budget: { kind: "daily_cap" },
            limitUsd: 1,
            spentUsd: 1.1,
            resumesAt: Date.parse("2026-12-14T00:00:00Z"),
          },
        },
      });

      const [summary] = (await service.listSummaries({ projectId: PROJECT })).evaluations;

      expect(summary?.cappedUntil).toBe(cappedUntil.getTime());
    });

    /** @scenario "A retired check's stop is read on the model that judges it" */
    it.each([
      ["that names no model", {}, "azure/gpt-5-mini"],
      ["whose own model has room", { model: "openai/gpt-5-mini" }, "azure/gpt-5-mini"],
      ["that no model can judge", { model: "openai/gpt-5-mini" }, null],
    ])("keeps the mark of a retired check %s", async (_words, parameters, projectModel) => {
      const cappedUntil = new Date("2027-01-01T00:00:00Z");
      const tomorrow = Date.parse("2026-12-14T00:00:00Z");
      const spent = { limitUsd: 1, spentUsd: 1.1 };
      const cap = { ...spent, budget: { kind: "daily_cap" as const }, resumesAt: tomorrow };
      const ofJudge = {
        ...spent,
        budget: {
          kind: "budget" as const,
          id: "budget_1",
          name: "Judges",
          scope: "ORGANIZATION" as const,
        },
        resumesAt: cappedUntil.getTime(),
      };
      const { service } = await serviceOver({
        monitors: [
          monitor({ id: "judge", cappedUntil, parameters, checkType: "langevals/sentiment" }),
        ],
        runs: [],
        projectModel,
        checkBudget: async ({ model }) => {
          if (model === "azure/gpt-5-mini") return { decision: "stop", stop: ofJudge };
          return model ? { decision: "allow" } : { decision: "stop", stop: cap };
        },
      });

      const [summary] = (await service.listSummaries({ projectId: PROJECT })).evaluations;

      expect(summary?.cappedUntil).toBe(cappedUntil.getTime());
    });

    /** @scenario "A slow budget does not hold the list back" */
    it("keeps the mark of a budget that does not answer, and drops the other", async () => {
      const cappedUntil = new Date("2027-01-01T00:00:00Z");
      const parameters = { model: "openai/gpt-5-mini" };
      let asked = 0;
      const { service } = await serviceOver({
        monitors: ["slow", "raised"].map((id) => monitor({ id, cappedUntil, parameters })),
        runs: [],
        checkBudget: () =>
          asked++ === 0 ? new Promise(() => undefined) : Promise.resolve({ decision: "allow" }),
      });

      const { evaluations } = await service.listSummaries({ projectId: PROJECT });

      expect(evaluations.map((summary) => summary.cappedUntil)).toEqual([
        cappedUntil.getTime(),
        null,
      ]);
    });

    /** @scenario "A stop says whether only a raise ends it" */
    it.each([
      [null, true],
      [Date.parse("2027-01-01T00:00:00Z"), false],
    ])("given a budget that resets at %s, reads waiting for a raise as %s", async (at, waits) => {
      const budget = {
        decision: "stop" as const,
        stop: {
          budget: {
            kind: "budget" as const,
            id: "budget_1",
            name: "Company AI",
            scope: "ORGANIZATION" as const,
          },
          limitUsd: 5,
          spentUsd: 5.2,
          resumesAt: at,
        },
      };
      const cappedUntil = new Date("2027-01-01T00:00:00Z");
      const parameters = { model: "openai/gpt-5-mini" };
      const { service } = await serviceOver({
        monitors: [monitor({ id: "judge", cappedUntil, parameters })],
        runs: [run({ evaluatorId: "judge", passed: true })],
        budget,
      });

      const [summary] = (await service.listSummaries({ projectId: PROJECT })).evaluations;

      expect(summary?.stopWaitsForRaise).toBe(waits);
    });

    /** @scenario "A cap that has passed is not shown" */
    it("drops a cap that already ended", async () => {
      const { service } = await serviceOver({
        monitors: [monitor({ id: "judge", cappedUntil: new Date(NOW_MS - HOUR_MS) })],
        runs: [],
      });

      const [summary] = (await service.listSummaries({ projectId: PROJECT })).evaluations;

      expect(summary?.cappedUntil).toBeNull();
    });

    /** @scenario "The result leads with the pass rate, then the mean score, then the label share" */
    it("picks the pass rate, then the mean score, then the label share", async () => {
      const { service } = await serviceOver({
        monitors: [
          monitor({ id: "verdict" }),
          monitor({ id: "scored" }),
          monitor({ id: "labelled" }),
          monitor({ id: "idle" }),
        ],
        runs: [
          run({ evaluatorId: "verdict", passed: true, score: 0.9 }),
          run({ evaluatorId: "verdict", passed: false, score: 0.1 }),
          run({ evaluatorId: "scored", score: 0.25 }),
          run({ evaluatorId: "scored", score: 0.75 }),
          run({ evaluatorId: "labelled", label: "refund" }),
          run({ evaluatorId: "labelled", label: "refund" }),
          run({ evaluatorId: "labelled", label: "billing" }),
        ],
      });

      const { evaluations } = await service.listSummaries({ projectId: PROJECT });
      const byId = new Map(evaluations.map((summary) => [summary.monitorId, summary]));

      expect(byId.get("verdict")).toMatchObject({ metric: "pass_rate", totals: { passRate: 0.5 } });
      expect(byId.get("scored")).toMatchObject({ metric: "score", totals: { meanScore: 0.5 } });
      expect(byId.get("labelled")?.metric).toBe("label");
      expect(byId.get("labelled")?.totals.labels.map((share) => share.label)).toEqual([
        "refund",
        "billing",
      ]);
      expect(byId.get("idle")?.metric).toBeNull();
    });

    /** @scenario "The match count is exact when older labels push Matched into the grouped tail" */
    it("counts matches exactly when Matched sits in the grouped labels", async () => {
      const older = ["billing", "refund", "delivery", "returns", "account", "other"].flatMap(
        (label) =>
          Array.from({ length: 10 }, () => run({ evaluatorId: "switched", label, passed: false })),
      );
      const { service } = await serviceOver({
        monitors: [monitor({ id: "switched" })],
        runs: [
          ...older,
          run({ evaluatorId: "switched", label: "Matched", passed: false }),
          run({ evaluatorId: "switched", label: "No match", passed: true }),
          run({ evaluatorId: "switched", label: "No match", passed: true }),
        ],
      });

      const { evaluations } = await service.listSummaries({ projectId: PROJECT });
      const shown = evaluations[0]?.totals.labels.filter((share) => !share.grouped);
      expect(shown?.map((share) => share.label)).not.toContain("Matched");
      expect(evaluations[0]?.totals).toMatchObject({ matched: 1, passCount: 63, passed: 2 });

      const results = await service.getResults({
        projectId: PROJECT,
        monitorId: "switched",
        start: NOW_MS - DAY_MS,
        end: NOW_MS,
      });
      expect(results.totals.matched).toBe(1);
    });

    /** @scenario "A project without online evaluations reads nothing" */
    it("answers an empty list without a read", async () => {
      const { service, findBuckets } = await serviceOver({ monitors: [], runs: [] });

      const summaries = await service.listSummaries({ projectId: PROJECT });

      expect(summaries.evaluations).toEqual([]);
      expect(findBuckets).not.toHaveBeenCalled();
    });
  });

  describe("when traces arrived too late to be judged", () => {
    const window = { start: NOW_MS - 10 * DAY_MS, end: NOW_MS };
    const arriving = (overrides: { id: string } & Record<string, unknown>) =>
      monitor({ executionMode: "ON_MESSAGE", ...overrides });

    /** @scenario "The Results tab carries how many traces arrived too late since the evaluation was created" */
    it("counts the window's late traces since the evaluation was created", async () => {
      const createdAt = NOW_MS - 5 * DAY_MS;
      const countLateTraces = vi.fn<TraceApi["countLateTraces"]>(async () => [120]);
      const { service } = await serviceOver({
        monitors: [arriving({ id: "judge", createdAt: new Date(createdAt) })],
        runs: [],
        countLateTraces,
      });

      const results = await service.getResults({
        projectId: PROJECT,
        monitorId: "judge",
        ...window,
      });

      expect(results.lateTraces).toBe(120);
      expect(countLateTraces).toHaveBeenCalledWith({
        projectId: PROJECT,
        since: [createdAt],
        until: NOW_MS,
      });
    });

    /** @scenario "The list carries late traces only for evaluations that judged nothing this week" */
    it("counts them in the list only for evaluations that judged nothing", async () => {
      const countLateTraces = vi.fn<TraceApi["countLateTraces"]>(async () => [120]);
      const judged = arriving({ id: "judged" });
      const runs = [run({ evaluatorId: "judged", passed: true })];
      const both = await serviceOver({
        monitors: [judged, arriving({ id: "waiting" })],
        runs,
        countLateTraces,
      });

      const { evaluations } = await both.service.listSummaries({ projectId: PROJECT });
      expect(evaluations.map(({ lateTraces }) => lateTraces)).toEqual([undefined, 120]);

      countLateTraces.mockClear();
      const all = await serviceOver({ monitors: [judged], runs, countLateTraces });
      await all.service.listSummaries({ projectId: PROJECT });
      expect(countLateTraces).not.toHaveBeenCalled();
    });

    /** @scenario "Results are still read when the late traces cannot be counted" */
    it("answers without the count when its read fails", async () => {
      const { service } = await serviceOver({
        monitors: [arriving({ id: "judge" })],
        runs: [],
        countLateTraces: () => Promise.reject(new Error("ClickHouse is down")),
      });

      const list = await service.listSummaries({ projectId: PROJECT });
      const results = await service.getResults({
        projectId: PROJECT,
        monitorId: "judge",
        ...window,
      });

      expect(list.evaluations).toHaveLength(1);
      expect(list.evaluations[0]).not.toHaveProperty("lateTraces");
      expect(results).not.toHaveProperty("lateTraces");
    });
  });

  describe("when evaluate calls are filed under an online evaluation's id", () => {
    /** @scenario "An evaluate call's run never counts, whichever evaluation id it is filed under" */
    it("leaves the evaluate runs out of the memory twin, guardrail or not", async () => {
      const { service } = await serviceOver({
        monitors: [monitor({ id: "first" }), monitor({ id: "second" })],
        runs: [
          run({ evaluatorId: "first", passed: true }),
          run({ evaluatorId: "second", passed: true }),
          run({ evaluatorId: "second", passed: false, origin: "evaluate", costUsd: 0.4 }),
          run({ evaluatorId: "second", passed: false, origin: "evaluate", isGuardrail: true }),
        ],
      });

      const summaries = await service.listSummaries({ projectId: PROJECT });
      const second = await service.getResults({
        projectId: PROJECT,
        monitorId: "second",
        start: NOW_MS - DAY_MS,
        end: NOW_MS,
      });

      const runsOf = (id: string) =>
        summaries.evaluations
          .find((summary) => summary.monitorId === id)
          ?.days.reduce((sum, day) => sum + day.runs, 0);
      expect([runsOf("first"), runsOf("second")]).toEqual([1, 1]);
      expect(second.totals).toMatchObject({ runs: 1, passRate: 1, costUsd: null });
    });
  });

  describe("when the editor flag is off", () => {
    /** @scenario "The list and the Results tab are refused while the editor flag is off" */
    it("refuses both reads before any statement", async () => {
      const { service, findBuckets } = await serviceOver({
        monitors: [monitor({ id: "judge" })],
        runs: [],
        editorOn: false,
      });

      await expect(service.listSummaries({ projectId: PROJECT })).rejects.toBeInstanceOf(
        OnlineEvaluationsEditorNotEnabledError,
      );
      await expect(
        service.getResults({
          projectId: PROJECT,
          monitorId: "judge",
          start: NOW_MS - DAY_MS,
          end: NOW_MS,
        }),
      ).rejects.toBeInstanceOf(OnlineEvaluationsEditorNotEnabledError);
      expect(findBuckets).not.toHaveBeenCalled();
    });
  });

  describe("when the editor flag cannot be read", () => {
    /** @scenario "A flag that cannot be read fails the read instead of calling it off" */
    it("fails with the lookup's error, not the flag-off refusal", async () => {
      const { service, findBuckets } = await serviceOver({
        monitors: [monitor({ id: "judge" })],
        runs: [],
        editorOn: "unreadable",
      });

      const failure = service.listSummaries({ projectId: PROJECT });
      await expect(failure).rejects.toBe(FLAG_STORE_DOWN);
      expect(findBuckets).not.toHaveBeenCalled();
    });
  });

  describe("getResults()", () => {
    /** @scenario "The Results tab is refused for an evaluation the project does not have" */
    it("refuses an evaluation the project does not have", async () => {
      const { service, findBuckets } = await serviceOver({ monitors: [], runs: [] });

      await expect(
        service.getResults({
          projectId: PROJECT,
          monitorId: "elsewhere",
          start: NOW_MS - DAY_MS,
          end: NOW_MS,
        }),
      ).rejects.toBeInstanceOf(MonitorNotFoundError);
      expect(findBuckets).not.toHaveBeenCalled();
    });

    /** @scenario "The results count each window in the unit it was judged in" */
    it("counts a window's traces, then a later window's conversations, each item once", async () => {
      const [tracesEnd, conversationsEnd] = [NOW_MS - 2 * DAY_MS, NOW_MS - DAY_MS];
      const judged = ({ end, ...overrides }: Partial<EvaluationRunData> & { end: number }) =>
        run({
          evaluatorId: "batch",
          scheduledAt: end - 1,
          batchPeriodEnd: end,
          conversationId: "conv-1",
          ...overrides,
        });
      const refused = { end: tracesEnd, traceId: "trace-3", conversationId: null };
      const skipped = {
        ...refused,
        status: "skipped" as const,
        details: "The daily cap is spent.",
      };
      const { service } = await serviceOver({
        monitors: [monitor({ id: "batch", level: "batch" })],
        batchWindows: [
          { monitorId: "batch", periodEndMs: tracesEnd, byConversation: false },
          { monitorId: "batch", periodEndMs: conversationsEnd, byConversation: true },
        ],
        runs: [
          judged({ end: tracesEnd, traceId: "trace-1", passed: true, costUsd: 0.01 }),
          judged({ end: tracesEnd, traceId: "trace-2", passed: false, costUsd: 0.02 }),
          judged({ ...skipped, updatedAt: NOW_MS - 2 }),
          judged({ ...skipped, updatedAt: NOW_MS - 1 }),
          judged({
            end: conversationsEnd,
            traceId: "trace-2",
            passed: true,
            costUsd: 0.08,
            updatedAt: NOW_MS - 1,
          }),
          judged({
            end: conversationsEnd,
            traceId: "trace-1",
            passed: false,
            costUsd: 0.04,
            updatedAt: NOW_MS - 2,
          }),
        ],
      });

      const { evaluations } = await service.listSummaries({ projectId: PROJECT });
      const results = await service.getResults({
        projectId: PROJECT,
        monitorId: "batch",
        start: NOW_MS - 3 * DAY_MS,
        end: NOW_MS,
      });

      for (const totals of [evaluations[0]?.totals, results.totals]) {
        expect(totals).toMatchObject({ runs: 3, passed: 2, passCount: 3, skipped: 1 });
        expect(totals?.costUsd).toBeCloseTo(0.15);
      }
      expect(results.failureReasons).toEqual([
        { status: "skipped", message: "The daily cap is spent.", count: 1 },
      ]);
    });

    /** @scenario "The Results tab reads the most frequent error and skip reasons with their counts" */
    it("reads the memory twin's error and skip reasons, most frequent first, cut at 200", async () => {
      const refused = "The judge model refused the request.";
      const long = `The judge answered in a shape it could not read. ${"x".repeat(250)}`;
      const { service } = await serviceOver({
        monitors: [monitor({ id: "judge" })],
        runs: [
          ...Array.from({ length: 3 }, () =>
            run({ evaluatorId: "judge", status: "error", error: refused }),
          ),
          run({ evaluatorId: "judge", status: "error", error: ` ${long} ` }),
          run({ evaluatorId: "judge", status: "skipped", details: "No output to judge." }),
          run({ evaluatorId: "judge", status: "processed", passed: true, details: "Fine." }),
        ],
      });

      const results = await service.getResults({
        projectId: PROJECT,
        monitorId: "judge",
        start: NOW_MS - DAY_MS,
        end: NOW_MS,
      });

      expect(results.failureReasons).toEqual([
        { status: "error", message: refused, count: 3 },
        { status: "error", message: `${long.slice(0, 200)}…`, count: 1 },
        { status: "skipped", message: "No output to judge.", count: 1 },
      ]);
    });

    /** @scenario "Texts that read the same once cut count as one reason" */
    it("counts texts that read the same once cut as one reason, and shows no key text", async () => {
      const shared = `The judge answered in a shape it could not read. ${"x".repeat(250)}`;
      // Built at run time so secret scanners do not read a fixture as a real key.
      const fakeKey = ["sk", "proj", "abcdefghijklmnop1234"].join("-");
      const leaked = `Error code: 401 - Incorrect API key provided: ${fakeKey}`;
      const { service } = await serviceOver({
        monitors: [monitor({ id: "judge" })],
        runs: [
          run({ evaluatorId: "judge", status: "error", error: `${shared} first` }),
          run({ evaluatorId: "judge", status: "error", error: `${shared} second` }),
          run({ evaluatorId: "judge", status: "error", error: leaked }),
        ],
      });

      const results = await service.getResults({
        projectId: PROJECT,
        monitorId: "judge",
        start: NOW_MS - DAY_MS,
        end: NOW_MS,
      });

      expect(results.failureReasons?.map((reason) => reason.count)).toEqual([2, 1]);
      expect(JSON.stringify(results.failureReasons)).not.toContain(fakeKey);
    });

    describe("given errors and skip details that quote a tool result", () => {
      const runs = [
        run({ evaluatorId: "judge", status: "error", error: "Bad tool result: acct 4471" }),
        run({ evaluatorId: "judge", status: "skipped", details: "No order in acct 4471" }),
        run({ evaluatorId: "judge", passed: true }),
      ];
      const resultsFor = async (content: Protections) => {
        const { service } = await serviceOver({
          monitors: [monitor({ id: "judge" })],
          runs,
          content,
        });
        return service.getResults({
          projectId: PROJECT,
          monitorId: "judge",
          start: NOW_MS - DAY_MS,
          end: NOW_MS,
        });
      };

      describe.each([
        ["tool calls", TOOLS_HIDDEN],
        ["captured input", { ...SEES_CONTENT, canSeeCapturedInput: false }],
        ["captured output", { ...SEES_CONTENT, canSeeCapturedOutput: false }],
      ])("when a viewer who cannot see %s reads the tab", (_hidden, content) => {
        /** @scenario "Failure reasons are withheld from a viewer who cannot read evaluator text" */
        it("leaves the failure reasons out", async () => {
          const results = await resultsFor(content);

          expect(results).not.toHaveProperty("failureReasons");
          expect(JSON.stringify(results)).not.toContain("acct 4471");
        });

        /** @scenario "Failure reasons are withheld from a viewer who cannot read evaluator text" */
        it("answers everything else as it does a viewer who sees all content", async () => {
          const full = await resultsFor(SEES_CONTENT);
          const results = await resultsFor(content);

          expect({ ...results, failureReasons: full.failureReasons }).toEqual({
            ...full,
            contentHidden: true,
          });
        });
      });
    });

    /** @scenario "A caller who may not read captured content reads no failure reasons" */
    it("leaves the reasons out, and keeps the counts, for a caller whose content is hidden", async () => {
      const { service } = await serviceOver({
        monitors: [monitor({ id: "judge" })],
        runs: [run({ evaluatorId: "judge", status: "error", error: "Could not parse: my card" })],
        content: CONTENT_HIDDEN,
      });

      const results = await service.getResults({
        projectId: PROJECT,
        monitorId: "judge",
        start: NOW_MS - DAY_MS,
        end: NOW_MS,
      });

      expect(results).not.toHaveProperty("failureReasons");
      expect(results.totals.errors).toBe(1);
    });

    it("reads the rest of the tab when the failure reasons cannot be read", async () => {
      const { service, repository } = await serviceOver({
        monitors: [monitor({ id: "judge" })],
        runs: [run({ evaluatorId: "judge", passed: true })],
      });
      vi.spyOn(repository, "findFailureReasons").mockRejectedValue(new Error("query timed out"));

      const results = await service.getResults({
        projectId: PROJECT,
        monitorId: "judge",
        start: NOW_MS - DAY_MS,
        end: NOW_MS,
      });

      expect(results.totals).toBeDefined();
      expect(results.failureReasons).toBeUndefined();
    });

    it("charts a week by the day, each version apart and all together", async () => {
      const { service } = await serviceOver({
        monitors: [monitor({ id: "judge" })],
        runs: [
          run({
            evaluatorId: "judge",
            passed: false,
            evaluatorVersion: 7,
            scheduledAt: WEEK_START + HOUR_MS,
          }),
          run({
            evaluatorId: "judge",
            passed: true,
            evaluatorVersion: 8,
            scheduledAt: WEEK_START + DAY_MS,
          }),
          run({
            evaluatorId: "judge",
            passed: true,
            evaluatorVersion: 8,
            scheduledAt: WEEK_START + DAY_MS,
          }),
        ],
      });

      const results = await service.getResults({
        projectId: PROJECT,
        monitorId: "judge",
        start: WEEK_START,
        end: WEEK_START + 7 * DAY_MS,
      });

      expect(results.window.granularity).toBe("day");
      expect(results.series).toHaveLength(7);
      expect(results.totals.passRate).toBeCloseTo(2 / 3);
      expect(results.versions.map((version) => [version.version, version.totals.passRate])).toEqual(
        [
          [7, 0],
          [8, 1],
        ],
      );
      expect(results.versions[1]?.series.map((point) => point.start)).toEqual([
        WEEK_START + DAY_MS,
      ]);
      expect(results.scoreHistogram).toBeNull();
    });
  });

  describe("listLatestResults()", () => {
    /** @scenario "A latest result carries its trace's name and duration" */
    it("asks trace once for the listed traces and reads each one's name and duration", async () => {
      const { service, headlineRequests } = await serviceOver({
        monitors: [monitor({ id: "judge" })],
        runs: ["trace_named", "trace_nameless", "trace_missing"].map((traceId, index) =>
          run({ evaluatorId: "judge", traceId, scheduledAt: NOW_MS - (index + 1) * HOUR_MS }),
        ),
        headlines: [
          { traceId: "trace_named", name: "Reschedule", durationMs: 192_000 },
          { traceId: "trace_nameless", name: null, durationMs: 840 },
        ],
      });

      const { results } = await service.listLatestResults({
        projectId: PROJECT,
        monitorId: "judge",
        start: NOW_MS - DAY_MS,
        end: NOW_MS,
      });

      expect(headlineRequests).toEqual([
        {
          projectId: PROJECT,
          traceIds: ["trace_named", "trace_nameless", "trace_missing"],
        },
      ]);
      expect(
        results.map(({ traceId, traceName, durationMs }) => ({ traceId, traceName, durationMs })),
      ).toEqual([
        { traceId: "trace_named", traceName: "Reschedule", durationMs: 192_000 },
        { traceId: "trace_nameless", traceName: null, durationMs: 840 },
        { traceId: "trace_missing", traceName: null, durationMs: null },
      ]);
    });

    /** @scenario "A latest result's details are redacted and cut at 200 characters" */
    it("redacts a key in a result's details and cuts them at 200 characters", async () => {
      // Built at run time so secret scanners do not read a fixture as a real key.
      const fakeKey = ["sk", "proj", "abcdefghijklmnop1234"].join("-");
      const leaked = `Error code: 401 - Incorrect API key provided: ${fakeKey}`;
      const long = `The judge explained its verdict at length. ${"y".repeat(250)}`;
      const { service } = await serviceOver({
        monitors: [monitor({ id: "judge" })],
        runs: [
          run({
            evaluatorId: "judge",
            status: "error",
            error: leaked,
            scheduledAt: NOW_MS - 2 * HOUR_MS,
          }),
          run({ evaluatorId: "judge", passed: true, details: long, scheduledAt: NOW_MS - HOUR_MS }),
        ],
      });

      const { results } = await service.listLatestResults({
        projectId: PROJECT,
        monitorId: "judge",
        start: NOW_MS - DAY_MS,
        end: NOW_MS,
      });

      expect(results.map((result) => result.status)).toEqual(["processed", "error"]);
      expect(results[0]?.details).toBe(`${long.slice(0, 200)}…`);
      expect(results[1]?.details).toContain("Incorrect API key provided");
      expect(JSON.stringify(results)).not.toContain(fakeKey);
    });

    /** @scenario "A caller who may not read captured content or tool calls reads no details" */
    it.each(HIDDEN_CASES)("reads verdicts, not text, with %s hidden", async (_, content) => {
      const { service } = await serviceOver({
        monitors: [monitor({ id: "judge" })],
        runs: [
          run({
            evaluatorId: "judge",
            traceId: "trace_named",
            passed: false,
            details: "The caller said her postcode was 1018 XK.",
            scheduledAt: NOW_MS - HOUR_MS,
          }),
          run({
            evaluatorId: "judge",
            status: "error",
            error: "Could not parse: my card number is on file",
            scheduledAt: NOW_MS - 2 * HOUR_MS,
          }),
        ],
        headlines: [{ traceId: "trace_named", name: "Reschedule", durationMs: 192_000 }],
        content,
      });

      const { results } = await service.listLatestResults({
        projectId: PROJECT,
        monitorId: "judge",
        start: NOW_MS - DAY_MS,
        end: NOW_MS,
      });

      expect(results.map((result) => result.details)).toEqual([null, null]);
      expect(results[0]).toMatchObject({ status: "processed", passed: false });
      expect(results[0]?.traceName).toBe("Reschedule");
      expect(results[1]?.status).toBe("error");
    });
  });

  describe("when the Results tab asks for a window", () => {
    /** @scenario "A window that ends before it starts is refused" */
    it("refuses a window that ends before it starts", () => {
      const parsed = onlineEvaluationResultsInputSchema.safeParse({
        projectId: PROJECT,
        monitorId: "judge",
        start: NOW_MS,
        end: NOW_MS - DAY_MS,
      });
      expect(parsed.success).toBe(false);
    });

    /** @scenario "A window longer than 400 days is refused" */
    it("refuses a window of 401 days", () => {
      const parsed = onlineEvaluationResultsInputSchema.safeParse({
        projectId: PROJECT,
        monitorId: "judge",
        start: NOW_MS - 401 * DAY_MS,
        end: NOW_MS,
      });
      expect(parsed.success).toBe(false);
    });
  });
});
