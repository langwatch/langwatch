import { QUERY_EVALUATOR_TYPE, type EvaluatorApi } from "@langwatch/evaluator-contract";
/**
 * @vitest-environment node
 * A trace-level plan that needs ClickHouse, queued on arrival and judged by the micro-batch.
 * ADR-246.
 * @see modules/evaluation/specs/online-evaluation-microbatch.feature
 */
import type { EventingCommands, EventingCommandSender } from "@langwatch/eventing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowEpochMs } from "@langwatch/time";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { RecordOnlineEvaluationCappedCommandData } from "../eventing/evaluation-lifecycle.events.ts";
import type { EvaluationLifecyclePipeline } from "../eventing/evaluation-lifecycle.pipeline.ts";
import { EvaluationDailyCapService } from "../features/execution/services/evaluation-daily-cap.service.ts";
import { EvaluationEditorFlagService } from "../features/execution/services/evaluation-editor-flag.service.ts";
import { MonitorErrorRateService } from "../features/monitors/services/monitor-error-rate.service.ts";
import { MemoryEvaluationCostRepository } from "../repositories/memory/memory.evaluation-cost.repository.ts";
import { MemoryEvaluationDailySpendRepository } from "../repositories/memory/memory.evaluation-daily-spend.repository.ts";
import { MemoryMonitorErrorRateRepository } from "../repositories/memory/memory.monitor-error-rate.repository.ts";
import { DAILY_CAP_SKIP, dailyCapDayOf, toNanoUsd } from "../rules/evaluation-daily-cap.rules.ts";
import { MICROBATCH_SKIP } from "../rules/evaluation-microbatch.rules.ts";
import { QUERY_MATCH_SKIP } from "../rules/evaluation-query-match.rules.ts";
import { EvaluationLifecycleService } from "../services/evaluation-lifecycle.service.ts";
import { buildMonitor } from "./support/evaluation-execution.fixtures.ts";
import {
  CHANNEL_WEB,
  call,
  column,
  literal,
  matchHarness,
  planOf,
  prepare,
  queryMonitor,
  skippedBecause,
} from "./support/evaluation-query-match.fixtures.ts";

const PROJECT = "project-evaluation-test";
const MONITOR = "monitor-test";
const TRACE = "trace-evaluation-test";

const TEXT_SEARCH = call(
  "greater",
  call("positionCaseInsensitive", column("CapturedInput"), literal("refund")),
  { kind: "literal", value: 0 },
);
const QUESTION = { text: "CapturedInput", alias: "question", appFunction: null };

/** The module's own daily cap over a memory spend store, every flag on. */
function dailyCapOver(spend: MemoryEvaluationDailySpendRepository): EvaluationDailyCapService {
  const lifecycle = EvaluationLifecycleService.create();
  lifecycle.connect(
    createApiFixture<EventingCommands<EvaluationLifecyclePipeline>>({
      recordOnlineEvaluationCapped: createApiFixture<
        EventingCommandSender<RecordOnlineEvaluationCappedCommandData>
      >({ send: async () => undefined }),
    }),
  );
  return EvaluationDailyCapService.create({
    spend,
    costs: MemoryEvaluationCostRepository.create(),
    lifecycle,
    editorFlag: EvaluationEditorFlagService.create({
      flags: { isEnabled: async () => true },
      projects: { findOrganizationId: async () => "organization-test" },
    }),
  });
}

const microbatchMonitor = (input: { sample?: number } = {}) =>
  queryMonitor({ plan: planOf([TEXT_SEARCH], [QUESTION]), ...input });

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a trace whose online evaluation runs on the micro-batch", () => {
  describe("when it settles with the micro-batch flag on", () => {
    /** @scenario "A settled trace is queued for the micro-batch instead of judged on arrival" */
    it("queues the trace for the monitor and records nothing yet", async () => {
      const harness = matchHarness({ microbatchFlag: true });

      const { deps, events } = await prepare({
        monitor: microbatchMonitor(),
        harness,
        attempt: 1,
      });

      expect(events).toEqual([]);
      expect(deps.evaluations.executeForTrace).not.toHaveBeenCalled();
      expect(harness.traces.findSummary).not.toHaveBeenCalled();
      const queued = await harness.queue.takeDue({
        projectId: PROJECT,
        monitorId: MONITOR,
        now: Number.MAX_SAFE_INTEGER,
        limit: 10,
      });
      expect(queued).toEqual([
        {
          slot: TRACE,
          entry: {
            ticks: 0,
            data: expect.objectContaining({
              tenantId: PROJECT,
              evaluatorId: MONITOR,
              traceId: TRACE,
            }),
          },
        },
      ]);
    });

    /** @scenario "The captured input and output are not queued" */
    it("queues neither the captured input nor the captured output", async () => {
      const harness = matchHarness({ microbatchFlag: true });

      await prepare({
        monitor: microbatchMonitor(),
        harness,
        attempt: 1,
        overrides: { computedInput: "my card number is 4111", computedOutput: "refunded" },
      });

      const [queued] = await harness.queue.takeDue({
        projectId: PROJECT,
        monitorId: MONITOR,
        now: Number.MAX_SAFE_INTEGER,
        limit: 10,
      });
      expect(queued?.entry?.data).not.toHaveProperty("computedInput");
      expect(queued?.entry?.data).not.toHaveProperty("computedOutput");
    });

    /** @scenario "A trace excluded by sampling is not queued" */
    it("queues nothing for a trace outside the sample", async () => {
      const harness = matchHarness({ microbatchFlag: true });

      await prepare({ monitor: microbatchMonitor({ sample: 0 }), harness, attempt: 1 });

      expect(await harness.queue.findMonitors({ projectId: PROJECT })).toEqual([]);
    });
  });

  /** @scenario "Without the micro-batch flag the plan is dropped on arrival as before" */
  it("drops the run and queues nothing without the micro-batch flag", async () => {
    const harness = matchHarness({ microbatchFlag: false });

    const first = await prepare({ monitor: microbatchMonitor(), harness, attempt: 1 });
    const retry = await prepare({ monitor: microbatchMonitor(), harness, attempt: 2 });

    expect(first.events).toEqual([]);
    expect(retry.events).toEqual(skippedBecause(QUERY_MATCH_SKIP.microbatch));
    expect(await harness.queue.findMonitors({ projectId: PROJECT })).toEqual([]);
  });

  describe("when the micro-batch sends the matched trace", () => {
    /** @scenario "A matched run skips the in-memory match and reads the carried variables" */
    it("judges it with the carried variables, reading no summary for the plan", async () => {
      const harness = matchHarness({ microbatchFlag: true });

      const { deps } = await prepare({
        monitor: microbatchMonitor(),
        harness,
        attempt: 1,
        overrides: { microbatch: { variables: { question: "where is my refund?" } } },
      });

      expect(harness.traces.findSummary).not.toHaveBeenCalled();
      expect(harness.traces.matchesFilterQuery).not.toHaveBeenCalled();
      expect(deps.evaluations.executeForTrace).toHaveBeenCalledWith(
        expect.objectContaining({ variables: { question: "where is my refund?" } }),
      );
      expect(await harness.queue.findMonitors({ projectId: PROJECT })).toEqual([]);
    });

    /** @scenario "A matched run of a plan without variables keeps the monitor's mappings" */
    it("judges a plan without variables through the monitor's own mappings", async () => {
      const harness = matchHarness({ microbatchFlag: true });
      const monitor = queryMonitor({ plan: planOf([TEXT_SEARCH]) });

      const { deps } = await prepare({
        monitor,
        harness,
        attempt: 1,
        overrides: { microbatch: { variables: null } },
      });

      expect(deps.evaluations.executeForTrace).toHaveBeenCalledTimes(1);
      const [command] = deps.evaluations.executeForTrace.mock.calls[0]!;
      expect(command).not.toHaveProperty("variables");
      expect(command.mappings).toEqual(monitor.mappings ?? null);
    });

    /** @scenario "A matched run whose monitor no longer runs on the micro-batch is dropped" */
    it("drops a match whose monitor was saved with a streaming plan since", async () => {
      const harness = matchHarness({ microbatchFlag: true });

      const { deps, events } = await prepare({
        monitor: queryMonitor({ plan: planOf([CHANNEL_WEB]) }),
        harness,
        attempt: 1,
        overrides: { microbatch: { variables: { question: "where is my refund?" } } },
      });

      expect(events).toEqual([]);
      expect(deps.evaluations.executeForTrace).not.toHaveBeenCalled();

      const retried = await prepare({
        monitor: queryMonitor({ plan: planOf([CHANNEL_WEB]) }),
        harness,
        attempt: 2,
        overrides: { microbatch: { variables: { question: "where is my refund?" } } },
      });
      expect(retried.events).toEqual(skippedBecause(MICROBATCH_SKIP.moved));
    });

    /** @scenario "Variables too large to carry end as a reported skip" */
    it("ends a match whose variables were too large as a reported skip", async () => {
      const harness = matchHarness({ microbatchFlag: true });

      const { deps, events } = await prepare({
        monitor: microbatchMonitor(),
        harness,
        attempt: 1,
        overrides: { microbatch: { variables: null, isOversized: true } },
      });

      expect(events).toEqual(skippedBecause(MICROBATCH_SKIP.oversized));
      expect(deps.evaluations.executeForTrace).not.toHaveBeenCalled();
    });

    /** @scenario "A matched run counts toward the daily cap" */
    it("skips the run once today's spend has reached the monitor's cap", async () => {
      const harness = matchHarness({ microbatchFlag: true });
      const spend = MemoryEvaluationDailySpendRepository.create();
      const day = dailyCapDayOf(nowEpochMs());
      await spend.seed({
        projectId: PROJECT,
        monitorId: MONITOR,
        day: day.day,
        spentNanoUsd: toNanoUsd(1),
        calls: 10,
      });

      const { deps, events } = await prepare({
        monitor: queryMonitor({ plan: planOf([TEXT_SEARCH], [QUESTION]), dailyCapUsd: 1 }),
        harness,
        attempt: 1,
        overrides: { microbatch: { variables: { question: "where is my refund?" } } },
        dailyCap: dailyCapOver(spend),
      });

      expect(deps.evaluations.executeForTrace).not.toHaveBeenCalled();
      expect(events).toEqual([
        expect.objectContaining({
          data: expect.objectContaining({
            status: "skipped",
            details: DAILY_CAP_SKIP.details,
          }),
        }),
      ]);
    });
  });

  describe("when the online evaluation was saved between the match and the run", () => {
    const EVALUATOR = "evaluator-test";
    const QUESTION_VARIABLES = { question: "where is my refund?" };
    /** One evaluator version, judging with its own prompt. */
    const versionOf = (version: number, id = EVALUATOR) => ({
      id,
      version,
      type: "evaluator",
      config: { evaluatorType: "langevals/llm_boolean", settings: { prompt: `v${version}` } },
    });
    const savedAt = (version: number, input: { enabled?: boolean; id?: string } = {}) => {
      const monitor = queryMonitor({
        plan: planOf([TEXT_SEARCH], [QUESTION]),
        evaluator: versionOf(version, input.id),
      });
      return { ...monitor, enabled: input.enabled ?? true };
    };
    const matchedAt = (evaluator: { id: string; version: number | null } | undefined) => ({
      microbatch: {
        variables: QUESTION_VARIABLES,
        ...(evaluator === undefined ? {} : { evaluator }),
      },
    });
    const v1 = buildMonitor({ evaluator: versionOf(1) }).evaluator!;

    /** @scenario "A matched run is judged with the evaluator version it was matched at" */
    it("judges with the version it matched at and records that version", async () => {
      const { deps, events } = await prepare({
        monitor: savedAt(2),
        harness: matchHarness({ microbatchFlag: true }),
        attempt: 1,
        overrides: matchedAt({ id: EVALUATOR, version: 1 }),
        evaluatorVersions: [v1],
      });

      expect(deps.evaluations.executeForTrace).toHaveBeenCalledWith(
        expect.objectContaining({ settings: { prompt: "v1" }, variables: QUESTION_VARIABLES }),
      );
      expect(events).toEqual([
        expect.objectContaining({ data: expect.objectContaining({ evaluatorVersion: 1 }) }),
      ]);
    });

    /** @scenario "A matched run whose evaluator version can no longer be read is dropped" */
    it("drops a match whose version is gone, and a retry ends as skipped saying so", async () => {
      const harness = matchHarness({ microbatchFlag: true });
      const first = await prepare({
        monitor: savedAt(2),
        harness,
        attempt: 1,
        overrides: matchedAt({ id: EVALUATOR, version: 1 }),
      });
      expect(first.events).toEqual([]);
      expect(first.deps.evaluations.executeForTrace).not.toHaveBeenCalled();

      const retried = await prepare({
        monitor: savedAt(2),
        harness,
        attempt: 2,
        overrides: matchedAt({ id: EVALUATOR, version: 1 }),
      });
      expect(retried.events).toEqual(skippedBecause(MICROBATCH_SKIP.revisionGone));
    });

    /** @scenario "A matched run whose online evaluation now runs another evaluator is dropped" */
    it("drops a match whose online evaluation runs another evaluator since", async () => {
      const { deps, events } = await prepare({
        monitor: savedAt(1, { id: "evaluator-other" }),
        harness: matchHarness({ microbatchFlag: true }),
        attempt: 2,
        overrides: matchedAt({ id: EVALUATOR, version: 1 }),
      });

      expect(deps.evaluations.executeForTrace).not.toHaveBeenCalled();
      expect(events).toEqual(skippedBecause(MICROBATCH_SKIP.evaluatorChanged));
    });

    /** @scenario "A matched run whose online evaluation was turned off is dropped" */
    it("drops a match whose online evaluation was turned off since", async () => {
      const { deps, events } = await prepare({
        monitor: savedAt(1, { enabled: false }),
        harness: matchHarness({ microbatchFlag: true }),
        attempt: 2,
        overrides: matchedAt({ id: EVALUATOR, version: 1 }),
      });

      expect(deps.evaluations.executeForTrace).not.toHaveBeenCalled();
      expect(events).toEqual(skippedBecause(MICROBATCH_SKIP.turnedOff));
    });

    /** @scenario "A match made with no evaluator is dropped once the online evaluation runs one" */
    it("drops a match made with no evaluator once the online evaluation runs one", async () => {
      const { deps, events } = await prepare({
        monitor: savedAt(1),
        harness: matchHarness({ microbatchFlag: true }),
        attempt: 2,
        overrides: { microbatch: { variables: QUESTION_VARIABLES, evaluator: null } },
      });

      expect(deps.evaluations.executeForTrace).not.toHaveBeenCalled();
      expect(events).toEqual(skippedBecause(MICROBATCH_SKIP.evaluatorChanged));
    });

    /** @scenario "A match naming an evaluator is dropped once the online evaluation runs none" */
    it("drops a match naming an evaluator once the online evaluation runs none", async () => {
      const { deps, events } = await prepare({
        monitor: microbatchMonitor(),
        harness: matchHarness({ microbatchFlag: true }),
        attempt: 2,
        overrides: matchedAt({ id: EVALUATOR, version: 1 }),
      });

      expect(deps.evaluations.executeForTrace).not.toHaveBeenCalled();
      expect(events).toEqual(skippedBecause(MICROBATCH_SKIP.evaluatorChanged));
    });

    /** @scenario "A match whose evaluator had no version number is judged with the current version" */
    it("judges a match whose evaluator had no version number with the current version", async () => {
      const { deps, events } = await prepare({
        monitor: savedAt(2),
        harness: matchHarness({ microbatchFlag: true }),
        attempt: 1,
        overrides: matchedAt({ id: EVALUATOR, version: null }),
      });

      expect(deps.evaluations.executeForTrace).toHaveBeenCalledWith(
        expect.objectContaining({ settings: { prompt: "v2" } }),
      );
      expect(events).toEqual([
        expect.objectContaining({ data: expect.objectContaining({ evaluatorVersion: 2 }) }),
      ]);
    });

    /** @scenario "Whether a match still runs on the micro-batch is decided by the online evaluation as saved now" */
    it("drops a match the saved online evaluation no longer runs on the micro-batch", async () => {
      const streaming = queryMonitor({ plan: planOf([CHANNEL_WEB]), evaluator: versionOf(2) });
      const deterministicV1 = buildMonitor({
        evaluator: {
          id: EVALUATOR,
          version: 1,
          type: "evaluator",
          config: { evaluatorType: QUERY_EVALUATOR_TYPE, settings: { column: "matched" } },
        },
      }).evaluator!;

      const { deps, events } = await prepare({
        monitor: streaming,
        harness: matchHarness({ microbatchFlag: true }),
        attempt: 2,
        overrides: matchedAt({ id: EVALUATOR, version: 1 }),
        evaluatorVersions: [deterministicV1],
      });

      expect(deps.evaluations.executeForTrace).not.toHaveBeenCalled();
      expect(events).toEqual(skippedBecause(MICROBATCH_SKIP.moved));
    });

    /** @scenario "A match judged at an older version reads the settings saved with the match" */
    it("judges an older version with the settings saved with the match", async () => {
      const settingsInParameters = buildMonitor({
        evaluator: {
          id: EVALUATOR,
          version: 1,
          type: "evaluator",
          config: { evaluatorType: "langevals/llm_boolean" },
        },
      }).evaluator!;
      const live = { ...savedAt(2), parameters: { prompt: "saved since" } };

      const { deps } = await prepare({
        monitor: live,
        harness: matchHarness({ microbatchFlag: true }),
        attempt: 1,
        overrides: {
          microbatch: {
            variables: QUESTION_VARIABLES,
            evaluator: { id: EVALUATOR, version: 1 },
            parameters: { prompt: "at the match" },
          },
        },
        evaluatorVersions: [settingsInParameters],
      });

      expect(deps.evaluations.executeForTrace).toHaveBeenCalledWith(
        expect.objectContaining({ settings: { prompt: "at the match" } }),
      );
    });

    /** @scenario "A run judged at an older version does not count toward the automatic pause" */
    it("counts a run judged at an older version toward no error rate", async () => {
      const monitorErrorRates = MonitorErrorRateService.create({
        counts: MemoryMonitorErrorRateRepository.create(),
        lifecycle: EvaluationLifecycleService.create(),
      });
      const live = { ...savedAt(2), executionMode: "ON_MESSAGE" as const };
      const revision = {
        projectId: PROJECT,
        monitorId: MONITOR,
        monitorRevision: live.updatedAt.getTime(),
      };

      const pinned = await prepare({
        monitor: live,
        harness: matchHarness({ microbatchFlag: true }),
        attempt: 1,
        overrides: matchedAt({ id: EVALUATOR, version: 1 }),
        evaluatorVersions: [v1],
        monitorErrorRates,
      });
      expect(pinned.deps.evaluations.executeForTrace).toHaveBeenCalledTimes(1);
      expect(await monitorErrorRates.runsLastHour(revision)).toBe(0);

      await prepare({
        monitor: live,
        harness: matchHarness({ microbatchFlag: true }),
        attempt: 1,
        overrides: matchedAt({ id: EVALUATOR, version: 2 }),
        monitorErrorRates,
      });
      expect(await monitorErrorRates.runsLastHour(revision)).toBe(1);
    });

    /** @scenario "A match made at an LLM version reads the mapped trace data after a deterministic version was saved" */
    it("judges an LLM version's match without variables through the mappings", async () => {
      const deterministicV2 = {
        id: EVALUATOR,
        version: 2,
        type: "evaluator",
        config: { evaluatorType: QUERY_EVALUATOR_TYPE, settings: { column: "matched" } },
      };
      const live = queryMonitor({ plan: planOf([TEXT_SEARCH]), evaluator: deterministicV2 });

      const { deps } = await prepare({
        monitor: live,
        harness: matchHarness({ microbatchFlag: true }),
        attempt: 1,
        overrides: { microbatch: { variables: null, evaluator: { id: EVALUATOR, version: 1 } } },
        evaluatorVersions: [v1],
      });

      expect(deps.evaluations.executeForTrace).toHaveBeenCalledTimes(1);
      const [command] = deps.evaluations.executeForTrace.mock.calls[0]!;
      expect(command).not.toHaveProperty("variables");
      expect(command.settings).toEqual({ prompt: "v1" });
    });

    /** @scenario "A match judged at its current version reads the settings saved with the match" */
    it("judges the current version with the settings saved with the match", async () => {
      const settingsInParameters = {
        id: EVALUATOR,
        version: 2,
        type: "evaluator",
        config: { evaluatorType: "langevals/llm_boolean" },
      };
      const live = {
        ...queryMonitor({
          plan: planOf([TEXT_SEARCH], [QUESTION]),
          evaluator: settingsInParameters,
        }),
        parameters: { prompt: "saved since" },
      };

      const { deps } = await prepare({
        monitor: live,
        harness: matchHarness({ microbatchFlag: true }),
        attempt: 1,
        overrides: {
          microbatch: {
            variables: QUESTION_VARIABLES,
            evaluator: { id: EVALUATOR, version: 2 },
            parameters: { prompt: "at the match" },
          },
        },
      });

      expect(deps.evaluations.executeForTrace).toHaveBeenCalledWith(
        expect.objectContaining({ settings: { prompt: "at the match" } }),
      );
    });

    /** @scenario "A matched run is not sampled again" */
    it("judges a match even when the sample saved since leaves its trace out", async () => {
      const { deps } = await prepare({
        monitor: { ...savedAt(2), sample: 0 },
        harness: matchHarness({ microbatchFlag: true }),
        attempt: 1,
        overrides: matchedAt({ id: EVALUATOR, version: 2 }),
      });

      expect(deps.evaluations.executeForTrace).toHaveBeenCalledTimes(1);
    });

    /** @scenario "A matched run whose evaluator version cannot be read for now fails instead of being dropped" */
    it("fails the run when the evaluator version cannot be read for now", async () => {
      const outage = createApiFixture<EvaluatorApi>({
        getById: async () => {
          throw new Error("The evaluator store is down");
        },
      });

      await expect(
        prepare({
          monitor: savedAt(2),
          harness: matchHarness({ microbatchFlag: true }),
          attempt: 1,
          overrides: matchedAt({ id: EVALUATOR, version: 1 }),
          evaluators: outage,
        }),
      ).rejects.toThrow("The evaluator store is down");
    });

    /** @scenario "A match queued before matches named a version is judged with the current version" */
    it("judges a match that names no version with the monitor's current version", async () => {
      const { deps, events } = await prepare({
        monitor: savedAt(2),
        harness: matchHarness({ microbatchFlag: true }),
        attempt: 1,
        overrides: matchedAt(undefined),
      });

      expect(deps.evaluations.executeForTrace).toHaveBeenCalledWith(
        expect.objectContaining({ settings: { prompt: "v2" } }),
      );
      expect(events).toEqual([
        expect.objectContaining({ data: expect.objectContaining({ evaluatorVersion: 2 }) }),
      ]);
    });
  });
});
