/**
 * @vitest-environment node
 * A deterministic online evaluation: queued for the micro-batch on arrival, its result read from
 * the column the page pass selected, with no model call, no cap and no cost. ADR-247.
 * @see modules/evaluation/specs/online-evaluation-deterministic.feature
 */
import { QUERY_EVALUATOR_TYPE } from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowEpochMs } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { EvaluationDailyCapService } from "../features/execution/services/evaluation-daily-cap.service.ts";
import { EvaluationResultColumnsService } from "../features/execution/services/evaluation-result-columns.service.ts";
import { MemoryEvaluationCostRepository } from "../repositories/memory/memory.evaluation-cost.repository.ts";
import { MemoryEvaluationDailySpendRepository } from "../repositories/memory/memory.evaluation-daily-spend.repository.ts";
import { dailyCapDayOf, toNanoUsd } from "../rules/evaluation-daily-cap.rules.ts";
import {
  DETERMINISTIC_SKIP,
  deterministicResultOf,
} from "../rules/evaluation-deterministic.rules.ts";
import { runsOnMicrobatch } from "../rules/evaluation-microbatch.rules.ts";
import { EvaluationLifecycleService } from "../services/evaluation-lifecycle.service.ts";
import {
  CHANNEL_WEB,
  matchHarness,
  planOf,
  prepare,
  queryMonitor,
  skippedBecause,
} from "./support/evaluation-query-match.fixtures.ts";

const PROJECT = "project-evaluation-test";
const MONITOR = "monitor-test";

/** The evaluator version a deterministic evaluation runs, reading the column as configured. */
const queryEvaluator = (settings: Record<string, unknown> = {}) => ({
  type: "evaluator",
  config: { evaluatorType: QUERY_EVALUATOR_TYPE, settings },
});

/** A plan that streams: the arriving trace could match in memory, yet the query engine waits. */
const deterministicMonitor = (
  input: { query?: string | null; dailyCapUsd?: number; settings?: Record<string, unknown> } = {},
) =>
  queryMonitor({
    plan: planOf([CHANNEL_WEB]),
    evaluator: queryEvaluator(input.settings),
    ...(input.query === undefined ? {} : { query: input.query }),
    ...(input.dailyCapUsd === undefined ? {} : { dailyCapUsd: input.dailyCapUsd }),
  });

/** The real daily cap over memory, with the evaluation's 1 USD cap already spent today. */
async function spentDailyCap() {
  const spend = MemoryEvaluationDailySpendRepository.create();
  const key = { projectId: PROJECT, monitorId: MONITOR, day: dailyCapDayOf(nowEpochMs()).day };
  await spend.seed({ ...key, spentNanoUsd: toNanoUsd(1), calls: 10 });
  const dailyCap = EvaluationDailyCapService.create({
    spend,
    costs: MemoryEvaluationCostRepository.create(),
    lifecycle: EvaluationLifecycleService.create(),
    editorFlag: { isOn: async () => true },
  });
  return { dailyCap, today: () => spend.readDay(key) };
}

const engine = (settings: Record<string, unknown> = {}) => ({
  kind: "query" as const,
  resultType: "matched" as const,
  column: "matched",
  failOnMatch: true,
  ...settings,
});

describe("a deterministic online evaluation", () => {
  describe("when a trace settles", () => {
    /** @scenario "A settled trace is queued even when the plan could match on arrival" */
    it("queues it for the micro-batch and records nothing yet", async () => {
      const harness = matchHarness({ microbatchFlag: true });

      const { deps, events } = await prepare({
        monitor: deterministicMonitor(),
        harness,
        attempt: 1,
      });

      expect(events).toEqual([]);
      expect(harness.traces.findSummary).not.toHaveBeenCalled();
      expect(deps.evaluations.executeForTrace).not.toHaveBeenCalled();
      expect(await harness.queue.findMonitors({ projectId: PROJECT })).toEqual([MONITOR]);
    });

    /** @scenario "Without the micro-batch flag a deterministic evaluation judges nothing" */
    it("drops the run and queues nothing without the micro-batch flag", async () => {
      const harness = matchHarness({ microbatchFlag: false });

      const { deps, events } = await prepare({ monitor: deterministicMonitor(), harness });

      expect(events).toEqual(skippedBecause(DETERMINISTIC_SKIP.needsMicrobatch));
      expect(deps.evaluations.executeForTrace).not.toHaveBeenCalled();
      expect(await harness.queue.findMonitors({ projectId: PROJECT })).toEqual([]);
    });

    /** @scenario "A deterministic evaluation without a query judges nothing" */
    it("drops the run of an evaluation with no query", async () => {
      const harness = matchHarness({ microbatchFlag: true });

      const { deps, events } = await prepare({
        monitor: deterministicMonitor({ query: null }),
        harness,
      });

      expect(events).toEqual(skippedBecause(DETERMINISTIC_SKIP.needsQuery));
      expect(deps.evaluations.executeForTrace).not.toHaveBeenCalled();
    });
  });

  describe("when it cannot be queued", () => {
    /** @scenario "A deterministic evaluation is dropped with the reason that stopped it" */
    it("names a stale plan apart from a missing query", async () => {
      const stale = deterministicMonitor();
      const { events } = await prepare({
        monitor: { ...stale, matchPlan: { ...stale.matchPlan!, version: 1 } },
        harness: matchHarness({ microbatchFlag: true }),
      });

      expect(events).toEqual(skippedBecause(DETERMINISTIC_SKIP.stalePlan));
    });

    /** @scenario "A deterministic evaluation is dropped with the reason that stopped it" */
    it("names the editor flag being off apart from the micro-batch flag", async () => {
      const { events } = await prepare({
        monitor: deterministicMonitor(),
        harness: matchHarness({ flag: false, microbatchFlag: true }),
      });

      expect(events).toEqual(skippedBecause(DETERMINISTIC_SKIP.editorOff));
    });
  });

  /** @scenario "The micro-batch keeps a deterministic evaluation whose plan streams" */
  it("runs on the micro-batch with a plan that streams", () => {
    expect(runsOnMicrobatch(deterministicMonitor())).toBe(true);
    expect(runsOnMicrobatch(queryMonitor({ plan: planOf([CHANNEL_WEB]) }))).toBe(false);
  });

  describe("when the micro-batch sends a matched trace", () => {
    /** @scenario "A deterministic run calls no model, holds no cap and costs zero" */
    it("reports the column's result with no judge, no cap hold and a cost of zero", async () => {
      const harness = matchHarness({ microbatchFlag: true });
      const { dailyCap, today } = await spentDailyCap();
      const resultColumns = EvaluationResultColumnsService.create({
        flags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => true }),
        projects: createApiFixture<ProjectApi>({
          findOrganizationId: async () => "organization-test",
        }),
      });

      const { deps, events } = await prepare({
        monitor: deterministicMonitor({ dailyCapUsd: 1 }),
        harness,
        attempt: 1,
        overrides: { microbatch: { variables: { matched: 1 } } },
        dailyCap,
        resultColumns,
      });

      expect(deps.evaluations.executeForTrace).not.toHaveBeenCalled();
      expect(deps.costRecorder.recordCost).not.toHaveBeenCalled();
      expect(today()).toMatchObject({ spent: toNanoUsd(1), calls: 10, holds: 0 });
      expect(events).toEqual([
        expect.objectContaining({
          type: "lw.evaluation.reported",
          data: expect.objectContaining({
            status: "processed",
            passed: false,
            label: "Matched",
            evaluatorType: QUERY_EVALUATOR_TYPE,
            engine: "query",
            costUsd: 0,
            judgedOn: null,
          }),
        }),
      ]);
    });

    /** @scenario "A deterministic run calls no model, holds no cap and costs zero" */
    it("records a cost of zero on a run it skips", async () => {
      const resultColumns = EvaluationResultColumnsService.create({
        flags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => true }),
        projects: createApiFixture<ProjectApi>({
          findOrganizationId: async () => "organization-test",
        }),
      });

      const { events } = await prepare({
        monitor: deterministicMonitor(),
        harness: matchHarness({ microbatchFlag: true }),
        attempt: 1,
        overrides: { microbatch: { variables: { matched: null } } },
        resultColumns,
      });

      expect(events).toEqual([
        expect.objectContaining({
          data: expect.objectContaining({ status: "skipped", costUsd: 0 }),
        }),
      ]);
    });

    /** @scenario "A column the query does not select is an error naming it" */
    it("reports an error naming the column when the plan carried no variables", async () => {
      const harness = matchHarness({ microbatchFlag: true });

      const { events } = await prepare({
        monitor: deterministicMonitor(),
        harness,
        attempt: 1,
        overrides: { microbatch: { variables: null } },
      });

      expect(events).toEqual([
        expect.objectContaining({
          data: expect.objectContaining({
            status: "error",
            error: expect.stringContaining("does not select matched"),
          }),
        }),
      ]);
    });
  });

  describe("when the column is read", () => {
    /** @scenario "A true column is Matched and fails" */
    it("reads 1 as Matched, which fails", () => {
      expect(deterministicResultOf({ engine: engine(), variables: { matched: 1 } })).toEqual({
        status: "processed",
        passed: false,
        label: "Matched",
        cost: { amount: 0, currency: "USD" },
      });
    });

    /** @scenario "A false column is No match and passes" */
    it("reads false as No match, which passes", () => {
      expect(deterministicResultOf({ engine: engine(), variables: { matched: false } })).toEqual({
        status: "processed",
        passed: true,
        label: "No match",
        cost: { amount: 0, currency: "USD" },
      });
    });

    /** @scenario "A match that passes when the evaluator says so" */
    it("passes a match when a match does not fail", () => {
      const result = deterministicResultOf({
        engine: engine({ failOnMatch: false }),
        variables: { matched: "true" },
      });
      expect(result).toMatchObject({ status: "processed", passed: true, label: "Matched" });
    });

    /** @scenario "A numeric column is the score" */
    it("reads a number sent as text as the score, with no verdict", () => {
      const result = deterministicResultOf({
        engine: engine({ resultType: "score", column: "tokens" }),
        variables: { tokens: "48213" },
      });
      expect(result).toEqual({
        status: "processed",
        score: 48213,
        cost: { amount: 0, currency: "USD" },
      });
    });

    /** @scenario "A null column is a skipped run" */
    it("skips a trace the query computed nothing for", () => {
      expect(deterministicResultOf({ engine: engine(), variables: { matched: null } })).toEqual({
        status: "skipped",
        details: DETERMINISTIC_SKIP.noValue,
      });
    });

    /** @scenario "A column the query does not select is an error naming it" */
    it("errors naming a column the variables do not hold", () => {
      expect(deterministicResultOf({ engine: engine(), variables: { repeats: 9 } })).toMatchObject({
        status: "error",
        error_type: "QueryResultColumnMissing",
        details: expect.stringContaining("does not select matched"),
      });
    });

    /** @scenario "A value of another shape is an error naming it" */
    it("errors naming the column and the value it held", () => {
      expect(deterministicResultOf({ engine: engine(), variables: { matched: "maybe" } })).toEqual({
        status: "error",
        error_type: "QueryResultUnreadable",
        details: 'The query\'s matched is "maybe", which is not true or false.',
        traceback: [],
      });
    });

    /** @scenario "A score that is not a number is an error" */
    it("errors on a score that is not a number", () => {
      const result = deterministicResultOf({
        engine: engine({ resultType: "score", column: "tokens" }),
        variables: { tokens: "many" },
      });
      expect(result).toMatchObject({
        status: "error",
        error_type: "QueryResultUnreadable",
        details: expect.stringContaining("tokens"),
      });
    });

    /** @scenario "A run without variables says the engine runs only in the micro-batch" */
    it("skips a run handed no variables", () => {
      expect(deterministicResultOf({ engine: engine(), variables: undefined })).toEqual({
        status: "skipped",
        details: DETERMINISTIC_SKIP.needsMicrobatch,
      });
    });
  });
});
