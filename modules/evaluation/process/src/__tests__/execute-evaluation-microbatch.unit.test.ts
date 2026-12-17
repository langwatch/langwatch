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
import { MemoryEvaluationCostRepository } from "../repositories/memory/memory.evaluation-cost.repository.ts";
import { MemoryEvaluationDailySpendRepository } from "../repositories/memory/memory.evaluation-daily-spend.repository.ts";
import { DAILY_CAP_SKIP, dailyCapDayOf, toNanoUsd } from "../rules/evaluation-daily-cap.rules.ts";
import { MICROBATCH_SKIP } from "../rules/evaluation-microbatch.rules.ts";
import { QUERY_MATCH_SKIP } from "../rules/evaluation-query-match.rules.ts";
import { EvaluationLifecycleService } from "../services/evaluation-lifecycle.service.ts";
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
          traceId: TRACE,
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
});
