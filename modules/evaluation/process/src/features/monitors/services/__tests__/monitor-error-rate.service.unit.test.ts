/**
 * @vitest-environment node
 * @see modules/evaluation/specs/monitor-error-rate.feature
 */
import type { EvaluationExecutionResult } from "@langwatch/evaluation-contract";
import type { EventingCommandSender } from "@langwatch/eventing";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  buildExecuteCommand,
  buildExecutionDeps,
  buildMonitor,
} from "../../../../__tests__/support/evaluation-execution.fixtures.ts";
import type {
  RecordEvaluationLifecycleCompletedCommandData,
  RecordEvaluationRanCommandData,
  RecordMonitorErrorRateExceededCommandData,
  RecordMonitorQueryRefusedCommandData,
  RecordOnlineEvaluationCappedCommandData,
  RecordOnlineEvaluationResumedCommandData,
  RecordBatchWindowSettledCommandData,
  RecordTraceRowsErasedCommandData,
  RecordTraceRowsEraseFailedCommandData,
} from "../../../../eventing/evaluation-lifecycle.events.ts";
import { MemoryMonitorErrorRateRepository } from "../../../../repositories/memory/memory.monitor-error-rate.repository.ts";
import { EvaluationLifecycleService } from "../../../../services/evaluation-lifecycle.service.ts";
import { EvaluationExecutionIntentService } from "../../../execution/services/evaluation-execution-intent.service.ts";
import { MonitorErrorRateService } from "../monitor-error-rate.service.ts";

const REVISION = new Date("2026-10-25T10:00:00.000Z");

const ERROR: EvaluationExecutionResult = {
  status: "error",
  error: "Evaluator timed out",
  details: "Evaluator timed out",
};
const PROCESSED: EvaluationExecutionResult = { status: "processed", score: 1, passed: true };
const FAILED_VERDICT: EvaluationExecutionResult = { status: "processed", score: 0, passed: false };
const SKIPPED: EvaluationExecutionResult = { status: "skipped", details: "no input" };

function recorder<Payload>(sent: Payload[]): EventingCommandSender<Payload> {
  return {
    send: async (payload) => {
      sent.push(payload);
    },
    sendBatch: async (payloads) => {
      sent.push(...payloads);
    },
    close: async () => {},
    waitUntilReady: async () => {},
  };
}

/** The real execution path, over a memory counter and a lifecycle that records what it sends. */
function harness({
  executionMode = "ON_MESSAGE",
  counts = MemoryMonitorErrorRateRepository.create(),
}: {
  executionMode?: "ON_MESSAGE" | "AS_GUARDRAIL" | "MANUALLY";
  counts?: MemoryMonitorErrorRateRepository;
} = {}) {
  const reported: RecordMonitorErrorRateExceededCommandData[] = [];
  const lifecycle = EvaluationLifecycleService.create();
  lifecycle.connect({
    recordEvaluationRan: recorder<RecordEvaluationRanCommandData>([]),
    recordEvaluationLifecycleCompleted: recorder<RecordEvaluationLifecycleCompletedCommandData>([]),
    recordMonitorErrorRateExceeded: recorder(reported),
    recordMonitorQueryRefused: recorder<RecordMonitorQueryRefusedCommandData>([]),
    recordOnlineEvaluationCapped: recorder<RecordOnlineEvaluationCappedCommandData>([]),
    recordOnlineEvaluationResumed: recorder<RecordOnlineEvaluationResumedCommandData>([]),
    recordTraceRowsErased: recorder<RecordTraceRowsErasedCommandData>([]),
    recordBatchWindowSettled: recorder<RecordBatchWindowSettledCommandData>([]),
    recordTraceRowsEraseFailed: recorder<RecordTraceRowsEraseFailedCommandData>([]),
  });
  const deps = buildExecutionDeps({
    monitor: buildMonitor({ executionMode, updatedAt: REVISION }),
  });
  const intent = EvaluationExecutionIntentService.create({
    ...deps,
    monitorErrorRates: MonitorErrorRateService.create({ counts, lifecycle }),
  });
  let sequence = 0;

  async function settle(
    result: EvaluationExecutionResult,
    times: number,
    overrides: { isGuardrail?: boolean } = {},
  ) {
    deps.evaluations.executeForTrace.mockResolvedValue(result);
    const events = [];
    for (let index = 0; index < times; index++) {
      sequence++;
      events.push(
        ...(await intent.handle(
          buildExecuteCommand({ evaluationId: `evaluation-${sequence}`, ...overrides }),
        )),
      );
    }
    return events;
  }

  return { settle, reported };
}

describe("MonitorErrorRateService", () => {
  describe("when 45 of an on-message monitor's 50 runs in the hour errored", () => {
    /** @scenario "A monitor whose runs are mostly errors is reported once it reaches the threshold" */
    it("records the fact on the 45th error, with the counts and the most common error", async () => {
      const { settle, reported } = harness();

      await settle(PROCESSED, 5);
      await settle(ERROR, 44);
      expect(reported).toEqual([]);

      await settle(ERROR, 1);

      expect(reported).toEqual([
        expect.objectContaining({
          tenantId: "project-evaluation-test",
          projectId: "project-evaluation-test",
          monitorId: "monitor-test",
          monitorRevision: REVISION.getTime(),
          windowMs: 60 * 60 * 1000,
          runs: 50,
          errors: 45,
          topError: expect.stringContaining("did not answer in time"),
        }),
      ]);
    });
  });

  describe("when a quiet monitor's provider refuses its key on every run", () => {
    const REFUSED: EvaluationExecutionResult = {
      status: "error",
      error: "Error code: 401 - Incorrect API key provided: sk-bogus******7890",
      details: "Error code: 401 - Incorrect API key provided: sk-bogus******7890",
    };

    /** @scenario "A quiet monitor whose project setup refuses every run is reported at ten runs" */
    it("records the fact on the tenth refused run, naming the cause", async () => {
      const { settle, reported } = harness();

      await settle(REFUSED, 9);
      expect(reported).toEqual([]);

      await settle(REFUSED, 1);

      expect(reported).toEqual([
        expect.objectContaining({
          runs: 10,
          errors: 10,
          topError: expect.stringContaining("rejected its credentials"),
        }),
      ]);
    });

    /** @scenario "A quiet monitor whose project setup refuses every run is reported at ten runs" */
    it("waits for the usual volume when the errors are passing ones", async () => {
      const { settle, reported } = harness();

      await settle(ERROR, 20);

      expect(reported).toEqual([]);
    });

    /** @scenario "A quiet monitor whose project setup refuses every run is reported at ten runs" */
    it("waits for the usual volume when the window mixes other errors, whatever the order", async () => {
      const { settle, reported } = harness();

      await settle(ERROR, 9);
      await settle(REFUSED, 1);
      expect(reported).toEqual([]);

      await settle(REFUSED, 9);
      await settle(ERROR, 1);

      expect(reported).toEqual([]);
    });
  });

  describe("when a monitor's own code raises on every run", () => {
    const RAISED: EvaluationExecutionResult = {
      status: "error",
      error: "ValueError: order 401 has no items",
      reason: "evaluator_error",
    };

    /** @scenario "A code evaluator's own errors never count as setup errors" */
    it("waits for the usual volume, then records the code's own message and cause", async () => {
      const { settle, reported } = harness();

      await settle(RAISED, 49);
      expect(reported).toEqual([]);

      await settle(RAISED, 1);

      expect(reported).toEqual([
        expect.objectContaining({
          runs: 50,
          errors: 50,
          topError: "ValueError: order 401 has no items",
          topCause: "evaluator_error",
        }),
      ]);
    });
  });

  describe("when a free organization's Instant Evals judge refuses every run", () => {
    const FREE_EVALS_USED_UP: EvaluationExecutionResult = {
      status: "error",
      error:
        "Instant Evals could not judge this trace: instant_eval_free_budget_exhausted. This organization has used its $1 of free Instant Evals.",
      details:
        "Instant Evals could not judge this trace: instant_eval_free_budget_exhausted. This organization has used its $1 of free Instant Evals.",
    };

    /** @scenario "A monitor whose free Instant Evals are used up is reported at ten runs" */
    it("records the fact on the tenth refused run, saying the free evals are used up", async () => {
      const { settle, reported } = harness();

      await settle(FREE_EVALS_USED_UP, 9);
      expect(reported).toEqual([]);

      await settle(FREE_EVALS_USED_UP, 1);

      expect(reported).toEqual([
        expect.objectContaining({
          runs: 10,
          errors: 10,
          topError: expect.stringContaining("free Instant Evals budget is used up"),
        }),
      ]);
    });
  });

  describe("when a paying organization's Instant Evals judge refuses every run", () => {
    const LIMIT_REACHED: EvaluationExecutionResult = {
      status: "error",
      error:
        "Instant Evals could not judge this trace: instant_eval_limit_reached. This organization reached its Instant Evals limit.",
      details:
        "Instant Evals could not judge this trace: instant_eval_limit_reached. This organization reached its Instant Evals limit.",
    };

    /** @scenario "A monitor whose paying organization reached the Instant Evals limit still pauses at ten runs" */
    it("records the fact on the tenth refused run, naming the limit and no upgrade", async () => {
      const { settle, reported } = harness();

      await settle(LIMIT_REACHED, 10);

      expect(reported).toEqual([
        expect.objectContaining({
          runs: 10,
          errors: 10,
          topError: expect.stringContaining("reached its Instant Evals limit"),
        }),
      ]);
      expect(JSON.stringify(reported)).not.toMatch(/upgrade/i);
    });
  });

  describe("when the organization's monthly Instant Evals maximum refuses every run", () => {
    const refusal =
      "Instant Evals could not judge this trace: instant_eval_limit_reached. This organization has used its maximum of $50 of Instant Evals this month. It resets on the 1st of next month (UTC).";
    const MONTHLY_MAXIMUM: EvaluationExecutionResult = {
      status: "error",
      error: refusal,
      details: refusal,
    };

    /** @scenario "A monthly maximum's refusals never pause an online evaluation" */
    it("records nothing, and judges on once the month is over", async () => {
      const { settle, reported } = harness();

      await settle(MONTHLY_MAXIMUM, 200);
      await settle(PROCESSED, 1);

      expect(reported).toEqual([]);
    });

    /** @scenario "A monthly maximum's refusals never pause an online evaluation" */
    it("still records a refused key beside them, at ten runs", async () => {
      const { settle, reported } = harness();
      const error = "Error code: 401 - Incorrect API key provided: sk-bogus******7890";

      await settle(MONTHLY_MAXIMUM, 50);
      await settle({ status: "error", error, details: error }, 10);

      expect(reported).toEqual([expect.objectContaining({ runs: 10, errors: 10 })]);
    });
  });

  describe("when 49 runs all errored", () => {
    /** @scenario "A monitor below the minimum volume is not reported" */
    it("records nothing", async () => {
      const { settle, reported } = harness();

      await settle(ERROR, 49);

      expect(reported).toEqual([]);
    });
  });

  describe("when every run returned a failed verdict or was skipped", () => {
    /** @scenario "Failed verdicts and skipped runs are not errors" */
    it("records nothing", async () => {
      const { settle, reported } = harness();

      await settle(FAILED_VERDICT, 100);
      await settle(SKIPPED, 100);

      expect(reported).toEqual([]);
    });
  });

  describe("when 89 of 100 runs errored", () => {
    /** @scenario "A monitor under the error ratio is not reported" */
    it("records nothing", async () => {
      const { settle, reported } = harness();

      await settle(PROCESSED, 11);
      await settle(ERROR, 89);

      expect(reported).toEqual([]);
    });
  });

  describe("when the revision was already reported", () => {
    /** @scenario "The fact is recorded once per monitor revision, not per evaluation" */
    it("records no further fact for 100 more errors", async () => {
      const { settle, reported } = harness();

      await settle(ERROR, 50);
      await settle(ERROR, 100);

      expect(reported).toHaveLength(1);
    });
  });

  describe("when the runs are a guardrail's or a manual monitor's", () => {
    /** @scenario "Guardrails and manual monitors are never counted" */
    it("records nothing for a guardrail run of an on-message monitor", async () => {
      const { settle, reported } = harness();

      await settle(ERROR, 100, { isGuardrail: true });

      expect(reported).toEqual([]);
    });

    /** @scenario "Guardrails and manual monitors are never counted" */
    it("records nothing for a manual monitor", async () => {
      const { settle, reported } = harness({ executionMode: "MANUALLY" });

      await settle(ERROR, 100);

      expect(reported).toEqual([]);
    });
  });

  describe("when the counter store refuses every write", () => {
    /** @scenario "Counting never fails the evaluation" */
    it("still emits the evaluation's reported event", async () => {
      const { settle, reported } = harness({
        counts: MemoryMonitorErrorRateRepository.create({ refuse: true }),
      });

      const events = await settle(ERROR, 1);

      expect(events).toEqual([
        expect.objectContaining({
          type: "lw.evaluation.reported",
          data: expect.objectContaining({
            status: "error",
            error: expect.stringContaining("did not answer in time"),
          }),
        }),
      ]);
      expect(reported).toEqual([]);
    });
  });

  describe("when the judge reads the runs in the last hour", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    const key = { projectId: "project-1", monitorId: "monitor-1", monitorRevision: 1 };

    function serviceOver(countRuns: MemoryMonitorErrorRateRepository["countRuns"]) {
      const counts = MemoryMonitorErrorRateRepository.create();
      counts.countRuns = countRuns;
      return MonitorErrorRateService.create({
        counts,
        lifecycle: EvaluationLifecycleService.create(),
      });
    }

    /** @scenario "A match rate that does not arrive in time reads as no runs" */
    it("reads 0 when the store never answers", async () => {
      vi.useFakeTimers();
      const service = serviceOver(() => new Promise<number>(() => {}));

      const read = service.runsLastHour(key);
      await vi.advanceTimersByTimeAsync(500);

      await expect(read).resolves.toBe(0);
    });

    /** @scenario "A match rate that does not arrive in time reads as no runs" */
    it("reads 0 when the store refuses", async () => {
      const service = MonitorErrorRateService.create({
        counts: MemoryMonitorErrorRateRepository.create({ refuse: true }),
        lifecycle: EvaluationLifecycleService.create(),
      });

      await expect(service.runsLastHour(key)).resolves.toBe(0);
    });

    it("counts only the runs settled in the last hour", async () => {
      vi.useFakeTimers({ now: new Date("2026-12-15T12:00:00.000Z") });
      const counts = MemoryMonitorErrorRateRepository.create();
      const service = MonitorErrorRateService.create({
        counts,
        lifecycle: EvaluationLifecycleService.create(),
      });
      const now = Date.now();
      const settle = (at: number) => counts.record({ ...key, outcome: "processed", now: at });
      await settle(now - 2 * 60 * 60 * 1000);
      await settle(now - 90 * 60 * 1000);
      for (const minutesAgo of [1, 10, 30, 50]) await settle(now - minutesAgo * 60 * 1000);

      await expect(service.runsLastHour(key)).resolves.toBe(4);
    });
  });

  describe("when a judge asks whether its stable block repeats", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    const block = { projectId: "project-1", monitorId: "monitor-1", digest: "abc" };
    const HOUR_MS = 60 * 60 * 1000;

    function serviceOver(counts: MemoryMonitorErrorRateRepository) {
      return MonitorErrorRateService.create({
        counts,
        lifecycle: EvaluationLifecycleService.create(),
      });
    }

    /** @scenario "Trace system instructions that change on every trace get no cache marker" */
    it("answers yes only within the hour after the block was recorded as sent", async () => {
      vi.useFakeTimers({ now: new Date("2026-12-15T12:00:00.000Z") });
      const service = serviceOver(MemoryMonitorErrorRateRepository.create());

      const first = await service.stableBlockRepeats({ ...block, withinMs: HOUR_MS });
      const unrecorded = await service.stableBlockRepeats({ ...block, withinMs: HOUR_MS });
      await service.stableBlockSent(block);
      await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
      const again = await service.stableBlockRepeats({ ...block, withinMs: HOUR_MS });
      const other = await service.stableBlockRepeats({
        ...block,
        digest: "def",
        withinMs: HOUR_MS,
      });
      await vi.advanceTimersByTimeAsync(61 * 60 * 1000);
      const later = await service.stableBlockRepeats({ ...block, withinMs: HOUR_MS });

      expect({ first, unrecorded, again, other, later }).toEqual({
        first: false,
        unrecorded: false,
        again: true,
        other: false,
        later: false,
      });
    });

    /** @scenario "Trace system instructions that change on every trace get no cache marker" */
    it("counts a repeat only within the marker's own cache lifetime", async () => {
      vi.useFakeTimers({ now: new Date("2026-12-15T12:00:00.000Z") });
      const service = serviceOver(MemoryMonitorErrorRateRepository.create());

      await service.stableBlockSent(block);
      await vi.advanceTimersByTimeAsync(4 * 60 * 1000);
      const fiveMinuteSoon = await service.stableBlockRepeats({
        ...block,
        withinMs: 5 * 60 * 1000,
      });
      await vi.advanceTimersByTimeAsync(6 * 60 * 1000);
      const fiveMinuteLate = await service.stableBlockRepeats({
        ...block,
        withinMs: 5 * 60 * 1000,
      });
      const hourLate = await service.stableBlockRepeats({ ...block, withinMs: HOUR_MS });

      expect({ fiveMinuteSoon, fiveMinuteLate, hourLate }).toEqual({
        fiveMinuteSoon: true,
        fiveMinuteLate: false,
        hourLate: true,
      });
    });

    it("answers no, and records without throwing, when the store refuses", async () => {
      const service = serviceOver(MemoryMonitorErrorRateRepository.create({ refuse: true }));

      await expect(service.stableBlockSent(block)).resolves.toBeUndefined();
      await expect(service.stableBlockRepeats({ ...block, withinMs: HOUR_MS })).resolves.toBe(
        false,
      );
    });

    it("answers no when the store never answers", async () => {
      vi.useFakeTimers();
      const counts = MemoryMonitorErrorRateRepository.create();
      counts.hasStableBlock = () => new Promise<boolean>(() => {});

      const read = serviceOver(counts).stableBlockRepeats({ ...block, withinMs: HOUR_MS });
      await vi.advanceTimersByTimeAsync(500);

      await expect(read).resolves.toBe(false);
    });
  });
});
