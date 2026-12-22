/**
 * @vitest-environment node
 * An online evaluation stops judging for the day once it reaches its daily cap. ADR-241.
 * @see modules/evaluation/specs/online-evaluation-daily-cap.feature
 */
import type { EvaluationExecutionResult } from "@langwatch/evaluation-contract";
import { TOPIC_CLUSTERING_EVALUATOR_TYPE } from "@langwatch/evaluator-contract";
import type { EventingCommandSender } from "@langwatch/eventing";
import type { Logger } from "@langwatch/observability";
import { createTestLogger } from "@langwatch/test-harness";
import { nowEpochMs } from "@langwatch/time";
import { describe, expect, it, vi } from "vitest";

import type {
  RecordEvaluationLifecycleCompletedCommandData,
  RecordEvaluationRanCommandData,
  RecordMonitorErrorRateExceededCommandData,
  RecordOnlineEvaluationCappedCommandData,
  RecordBatchWindowSettledCommandData,
  RecordTraceRowsErasedCommandData,
  RecordTraceRowsEraseFailedCommandData,
} from "../eventing/evaluation-lifecycle.events.ts";
import { EvaluationDailyCapService } from "../features/execution/services/evaluation-daily-cap.service.ts";
import { EvaluationEditorFlagService } from "../features/execution/services/evaluation-editor-flag.service.ts";
import { EvaluationExecutionIntentService } from "../features/execution/services/evaluation-execution-intent.service.ts";
import { MemoryEvaluationCostRepository } from "../repositories/memory/memory.evaluation-cost.repository.ts";
import { MemoryEvaluationDailySpendRepository } from "../repositories/memory/memory.evaluation-daily-spend.repository.ts";
import {
  DAILY_CAP_HOLD_TTL_MS,
  DAILY_CAP_SKIP,
  dailyCapDayOf,
  toNanoUsd,
} from "../rules/evaluation-daily-cap.rules.ts";
import { EvaluationLifecycleService } from "../services/evaluation-lifecycle.service.ts";
import {
  buildExecuteCommand,
  buildExecutionDeps,
  buildMonitor,
} from "./support/evaluation-execution.fixtures.ts";

const PROJECT = "project-evaluation-test";
const MONITOR = "monitor-test";

function judged(costUsd: number | null): EvaluationExecutionResult {
  return {
    status: "processed",
    score: 1,
    passed: true,
    ...(costUsd === null ? {} : { cost: { amount: costUsd, currency: "USD" } }),
  };
}

function recorder<Payload>(
  sent: Payload[],
  failures: { left: number } = { left: 0 },
): EventingCommandSender<Payload> {
  return {
    send: async (payload) => {
      if (failures.left > 0) {
        failures.left -= 1;
        throw new Error("the lifecycle pipeline is down");
      }
      sent.push(payload);
    },
    sendBatch: async (payloads) => {
      sent.push(...payloads);
    },
    close: async () => {},
    waitUntilReady: async () => {},
  };
}

/** The real execution path with a daily cap over memory stores. */
function harness(
  input: {
    capUsd?: number | null;
    flag?: boolean;
    result?: EvaluationExecutionResult;
    error?: Error;
    spend?: MemoryEvaluationDailySpendRepository;
    factFailures?: number;
    logger?: Logger;
  } = {},
) {
  const spend = input.spend ?? MemoryEvaluationDailySpendRepository.create();
  const capped: RecordOnlineEvaluationCappedCommandData[] = [];
  const lifecycle = EvaluationLifecycleService.create();
  lifecycle.connect({
    recordEvaluationRan: recorder<RecordEvaluationRanCommandData>([]),
    recordEvaluationLifecycleCompleted: recorder<RecordEvaluationLifecycleCompletedCommandData>([]),
    recordMonitorErrorRateExceeded: recorder<RecordMonitorErrorRateExceededCommandData>([]),
    recordOnlineEvaluationCapped: recorder(capped, { left: input.factFailures ?? 0 }),
    recordTraceRowsErased: recorder<RecordTraceRowsErasedCommandData>([]),
    recordBatchWindowSettled: recorder<RecordBatchWindowSettledCommandData>([]),
    recordTraceRowsEraseFailed: recorder<RecordTraceRowsEraseFailedCommandData>([]),
  });
  const flag = input.flag ?? true;
  const editorFlag = EvaluationEditorFlagService.create({
    flags: { isEnabled: async () => flag },
    projects: { findOrganizationId: async () => "organization-test" },
  });
  const deps = buildExecutionDeps({
    monitor: buildMonitor({
      executionMode: "ON_MESSAGE",
      dailyCapUsd: input.capUsd === undefined ? 1 : input.capUsd,
    }),
    ...(input.result ? { executionResult: input.result } : {}),
    ...(input.error ? { executionError: input.error } : {}),
  });
  const dailyCap = EvaluationDailyCapService.create({
    spend,
    costs: MemoryEvaluationCostRepository.create(),
    lifecycle,
    editorFlag,
    ...(input.logger ? { logger: input.logger } : {}),
  });
  const intent = EvaluationExecutionIntentService.create({ ...deps, dailyCap });
  const day = dailyCapDayOf(nowEpochMs());
  const key = { projectId: PROJECT, monitorId: MONITOR, day: day.day };
  let sequence = 0;

  return {
    deps,
    dailyCap,
    spend,
    capped,
    day,
    key,
    /** Today's counter as the store holds it, in USD. */
    today: () => {
      const state = spend.readDay(key);
      if (state.kind === "unseeded") return state;
      return { spentUsd: state.spent / 1e9, calls: state.calls, holds: state.holds };
    },
    spent: (usd: number, calls: number) =>
      spend.seed({ ...key, spentNanoUsd: toNanoUsd(usd), calls }),
    evaluate: (overrides: { isGuardrail?: boolean } = {}) => {
      sequence += 1;
      return intent.handle(
        buildExecuteCommand({ evaluationId: `evaluation-cap-${sequence}`, ...overrides }),
      );
    },
  };
}

const skippedAtCap = [
  expect.objectContaining({
    type: "lw.evaluation.reported",
    data: expect.objectContaining({
      status: "skipped",
      details: DAILY_CAP_SKIP.details,
      reason: "daily_cap_reached",
    }),
  }),
];

describe("an online evaluation with a daily cap of 1.00 USD", () => {
  describe("when the next call fits under the cap", () => {
    /** @scenario "A run under the cap is judged and its cost counted" */
    it("judges it, counts its cost and leaves no hold behind", async () => {
      const cap = harness({ result: judged(0.1) });
      await cap.spent(0.4, 4);

      const events = await cap.evaluate();

      expect(cap.deps.evaluations.executeForTrace).toHaveBeenCalledTimes(1);
      expect(events).toContainEqual(
        expect.objectContaining({ data: expect.objectContaining({ status: "processed" }) }),
      );
      expect(cap.today()).toEqual({ spentUsd: 0.5, calls: 5, holds: 0 });
    });
  });

  describe("when the next call would pass the cap", () => {
    /** @scenario "A run that would pass the cap is skipped as daily_cap_reached" */
    it("skips the run without calling the judge and reports why", async () => {
      const cap = harness({ result: judged(0.19) });
      await cap.spent(0.95, 5);

      const events = await cap.evaluate();

      expect(cap.deps.evaluations.executeForTrace).not.toHaveBeenCalled();
      expect(events).toEqual(skippedAtCap);
    });

    /** @scenario "The first refusal of the day records one capped fact" */
    it("records one capped fact for the day, naming when it runs again", async () => {
      const cap = harness();
      await cap.spent(1, 10);

      const first = await cap.evaluate();
      const second = await cap.evaluate();

      expect([...first, ...second]).toEqual([...skippedAtCap, ...skippedAtCap]);
      expect(cap.capped).toEqual([
        expect.objectContaining({
          projectId: PROJECT,
          monitorId: MONITOR,
          day: cap.day.day,
          capUsd: 1,
          monitorRevision: 0,
          spentUsd: 1,
          resumesAt: cap.day.endsAt,
        }),
      ]);
    });

    /** @scenario "A capped fact that could not be recorded is claimed again by the next refusal" */
    it("records the fact on the next refusal when the first record failed", async () => {
      const cap = harness({ factFailures: 1 });
      await cap.spent(1, 10);

      const first = await cap.evaluate();
      expect(cap.capped).toEqual([]);
      const second = await cap.evaluate();

      expect([...first, ...second]).toEqual([...skippedAtCap, ...skippedAtCap]);
      expect(cap.capped).toHaveLength(1);
    });
  });

  describe("when only calls in flight leave no room", () => {
    /** @scenario "A run refused only by calls in flight records no capped fact" */
    it("skips the run and records no capped fact", async () => {
      const cap = harness({ result: judged(0.2) });
      await cap.spent(0.8, 4);
      await cap.spend.hold({
        ...cap.key,
        holdId: "evaluation-in-flight",
        spendId: "evaluation-cost:in-flight",
        capNanoUsd: toNanoUsd(1),
        now: nowEpochMs(),
        holdTtlMs: DAILY_CAP_HOLD_TTL_MS,
      });

      const events = await cap.evaluate();

      expect(cap.deps.evaluations.executeForTrace).not.toHaveBeenCalled();
      expect(events).toEqual(skippedAtCap);
      expect(cap.capped).toEqual([]);
    });
  });

  describe("when a batch window asks the cap before its first page", () => {
    const monitor = buildMonitor({ id: MONITOR, dailyCapUsd: 1 });

    /** @scenario "The cap probe that finds the day spent records the evaluation as capped" */
    it("records the capped fact once the day is spent", async () => {
      const cap = harness();
      await cap.spent(1, 10);

      await expect(cap.dailyCap.isSpent({ projectId: PROJECT, monitor })).resolves.toBe(true);

      expect(cap.capped).toEqual([
        expect.objectContaining({ projectId: PROJECT, monitorId: MONITOR, day: cap.day.day }),
      ]);
    });

    /** @scenario "The cap probe that finds the day spent records the evaluation as capped" */
    it("records nothing when only calls in flight leave no room", async () => {
      const cap = harness();
      await cap.spent(0.8, 4);
      await cap.spend.hold({
        ...cap.key,
        holdId: "evaluation-in-flight",
        spendId: "evaluation-cost:in-flight",
        capNanoUsd: toNanoUsd(1),
        now: nowEpochMs(),
        holdTtlMs: DAILY_CAP_HOLD_TTL_MS,
      });

      await expect(cap.dailyCap.isSpent({ projectId: PROJECT, monitor })).resolves.toBe(false);

      expect(cap.capped).toEqual([]);
    });
  });

  describe("when an earlier cap is set again the same day", () => {
    /** @scenario "Restoring an earlier cap records the capped fact again" */
    it("records the fact again for the new monitor revision", async () => {
      const cap = harness();
      await cap.spent(1, 10);
      await cap.evaluate();
      const edited = buildMonitor({
        executionMode: "ON_MESSAGE",
        dailyCapUsd: 1,
        updatedAt: new Date(60_000),
      });
      cap.deps.monitors.getById.mockResolvedValue(edited);

      await cap.evaluate();

      expect(cap.capped.map((fact) => fact.monitorRevision)).toEqual([0, 60_000]);
    });
  });

  /** @scenario "A judge call that fails drops its hold and counts nothing" */
  it("drops the hold of a judge call that throws and counts nothing", async () => {
    const cap = harness({ error: new Error("the judge provider is down") });
    await cap.spent(0.4, 4);

    await cap.evaluate();

    expect(cap.deps.evaluations.executeForTrace).toHaveBeenCalledTimes(1);
    expect(cap.today()).toEqual({ spentUsd: 0.4, calls: 4, holds: 0 });
  });

  /** @scenario "A judge that spends nothing never reaches the cap" */
  it("never caps a judge that reports no cost", async () => {
    const cap = harness({ result: judged(null) });

    for (let index = 0; index < 100; index++) await cap.evaluate();

    expect(cap.deps.evaluations.executeForTrace).toHaveBeenCalledTimes(100);
    expect(cap.today()).toEqual({ spentUsd: 0, calls: 0, holds: 0 });
  });

  describe("when no cap applies", () => {
    /** @scenario "A monitor without a cap reads no counter" */
    it("judges a monitor with no cap and reads no counter", async () => {
      const cap = harness({ capUsd: null });
      const hold = vi.spyOn(cap.spend, "hold");

      await cap.evaluate();

      expect(cap.deps.evaluations.executeForTrace).toHaveBeenCalledTimes(1);
      expect(hold).not.toHaveBeenCalled();
    });

    /** @scenario "Without the flag a cap is not enforced" */
    it("judges past the cap without the flag", async () => {
      const cap = harness({ flag: false });
      await cap.spent(1, 10);

      await cap.evaluate();

      expect(cap.deps.evaluations.executeForTrace).toHaveBeenCalledTimes(1);
    });

    /** @scenario "A topic clustering batch evaluation runs whatever the editor flag says" */
    it("still caps a topic clustering batch without the flag", async () => {
      const cap = harness({ flag: false });
      await cap.spent(1, 10);
      const monitor = {
        id: MONITOR,
        dailyCapUsd: 1,
        updatedAt: new Date(0),
        level: "batch",
        checkType: TOPIC_CLUSTERING_EVALUATOR_TYPE,
      };

      const hold = await cap.dailyCap.hold({
        data: buildExecuteCommand({ evaluationId: "topics-window" }).data,
        monitor,
        spendId: "evaluation-cost:topics-window",
      });

      expect(hold).toEqual({ kind: "capped" });
    });

    /** @scenario "A guardrail check is not capped" */
    it("judges a guardrail run past the cap and reads no counter", async () => {
      const cap = harness();
      await cap.spent(1, 10);
      const hold = vi.spyOn(cap.spend, "hold");

      await cap.evaluate({ isGuardrail: true });

      expect(cap.deps.evaluations.executeForTrace).toHaveBeenCalledTimes(1);
      expect(hold).not.toHaveBeenCalled();
    });
  });

  /** @scenario "A counter that cannot be reached lets the run through" */
  it("lets the run through when the counter cannot be reached, and logs it", async () => {
    const { logger, lines } = createTestLogger();
    const cap = harness({
      spend: MemoryEvaluationDailySpendRepository.create({ refuse: true }),
      logger,
    });

    await cap.evaluate();

    expect(cap.deps.evaluations.executeForTrace).toHaveBeenCalledTimes(1);
    expect(lines.findLine("warn", "daily spend counter could not be read")).toMatchObject({
      monitorId: MONITOR,
    });
  });
});
