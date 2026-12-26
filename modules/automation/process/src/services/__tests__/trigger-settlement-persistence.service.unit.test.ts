import type { TriggerSummary } from "@langwatch/automation-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal, type Instant } from "@langwatch/time";
import type { TraceSummaryData } from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { monitorGateOver, NOTHING_HELD } from "../../__tests__/testing.ts";
import { TriggerSettlementPersistenceService } from "../../features/settlement/services/trigger-settlement-persistence.service.ts";
import type { AutomationSettlementTraceRepository } from "../../repositories/automation-settlement-read.repository.ts";

const trigger: TriggerSummary = {
  id: "trigger-1",
  projectId: "project-1",
  name: "Every trace",
  action: "ADD_TO_DATASET",
  triggerKind: "AUTOMATION",
  actionParams: {},
  filters: {},
  filterQuery: null,
  alertType: null,
  message: null,
  customGraphId: null,
  notificationCadence: "immediately",
  traceDebounceMs: 0,
  templates: {},
} as never;

const fold: TraceSummaryData = {
  traceId: "trace-1",
} as never;

function runtime(
  overrides: {
    confirms?: boolean;
    capDecision?: { allowed: boolean; count: number; cap: number; skipped: number };
    breachThrows?: Error;
    occurredAt?: number;
    occurredAtByTrace?: Record<string, number>;
  } = {},
) {
  const consumePersistCapSlot = vi
    .fn()
    .mockResolvedValue(overrides.capDecision ?? { allowed: true, count: 1, cap: 100, skipped: 0 });
  const handlePersistCapBreach = overrides.breachThrows
    ? vi.fn().mockRejectedValue(overrides.breachThrows)
    : vi.fn().mockResolvedValue(undefined);
  const dispatch = vi.fn().mockResolvedValue(undefined);
  const capture = vi.fn();

  const automation = {
    findActiveTraceTriggersForProject: vi.fn().mockResolvedValue([trigger]),
    filterSendClaimed: vi.fn().mockResolvedValue(new Set<string>()),
    findLapsedSends: vi.fn().mockResolvedValue(new Map<string, number>()),
    resolvePersistDailyCap: vi.fn().mockResolvedValue(100),
    consumePersistCapSlot,
    handlePersistCapBreach,
    claimSend: vi.fn().mockResolvedValue(true),
  } as never;

  const service = TriggerSettlementPersistenceService.create({
    automation,
    projects: {
      findById: vi.fn().mockResolvedValue({ id: "project-1", name: "Project", slug: "project" }),
    } as never,
    // Anything but findSummary throws by name, so a new trace read cannot pass unnoticed.
    traces: createApiFixture<AutomationSettlementTraceRepository>({
      findSummary: vi.fn(async ({ traceId }: { traceId: string }) => {
        const occurredAt = overrides.occurredAtByTrace?.[traceId] ?? overrides.occurredAt;
        return occurredAt === undefined ? fold : { ...fold, traceId, occurredAt };
      }),
    }),
    confirmation: { confirms: vi.fn().mockResolvedValue(overrides.confirms ?? true) } as never,
    persistActions: { dispatch } as never,
    holds: NOTHING_HELD,
    monitorGate: monitorGateOver([]),
    clock: { now: () => Temporal.Instant.from("2026-01-01T00:00:00Z") } as never,
    observability: { recordOverflow: vi.fn(), capture } as never,
  });

  return { service, consumePersistCapSlot, dispatch, handlePersistCapBreach, capture };
}

describe("given a settled match at persist dispatch", () => {
  describe("when its filters still pass at dispatch time", () => {
    /** @scenario "A confirmed persist dispatch consumes a ceiling slot" */
    it("consumes one slot of the trigger's daily ceiling", async () => {
      const { service, consumePersistCapSlot, dispatch } = runtime({ confirms: true });

      await service.dispatch({
        projectId: "project-1",
        triggerId: "trigger-1",
        traceIds: ["trace-1"],
      });

      expect(consumePersistCapSlot).toHaveBeenCalledTimes(1);
      expect(dispatch).toHaveBeenCalledTimes(1);
    });
  });

  describe("when its filters no longer pass at dispatch time", () => {
    /** @scenario "A match that fails its filters at dispatch consumes nothing" */
    it("consumes no ceiling slot and dispatches no action", async () => {
      const { service, consumePersistCapSlot, dispatch } = runtime({ confirms: false });

      await service.dispatch({
        projectId: "project-1",
        triggerId: "trigger-1",
        traceIds: ["trace-1"],
      });

      expect(consumePersistCapSlot).not.toHaveBeenCalled();
      expect(dispatch).not.toHaveBeenCalled();
    });
  });

  describe("when the trigger has reached its daily ceiling", () => {
    /** @scenario "A dispatch over the ceiling is dropped without an error" */
    it("dispatches nothing for it and completes rather than retrying", async () => {
      const { service, dispatch } = runtime({
        confirms: true,
        capDecision: { allowed: false, count: 101, cap: 100, skipped: 1 },
      });

      await expect(
        service.dispatch({ projectId: "project-1", triggerId: "trigger-1", traceIds: ["trace-1"] }),
      ).resolves.toBeUndefined();
      expect(dispatch).not.toHaveBeenCalled();
    });
  });

  describe("when the containment path fails while handling a breach", () => {
    /** @scenario "A containment failure never breaks the dispatch it was watching" */
    it("does not retry the persist dispatch because of the containment failure", async () => {
      const { service, capture } = runtime({
        confirms: true,
        capDecision: { allowed: false, count: 101, cap: 100, skipped: 1 },
        breachThrows: new Error("mailer down"),
      });

      await expect(
        service.dispatch({ projectId: "project-1", triggerId: "trigger-1", traceIds: ["trace-1"] }),
      ).resolves.toBeUndefined();
      expect(capture).toHaveBeenCalledWith(
        expect.any(Error),
        expect.objectContaining({ phase: "persist-cap-breach" }),
      );
    });
  });
});

describe("given a confirmed match, the day its ceiling slot is counted on", () => {
  const NOW = Temporal.Instant.from("2026-01-01T00:00:00Z");
  const TODAY = Math.floor(NOW.epochMilliseconds / 86_400_000);
  const dispatchOne = (service: TriggerSettlementPersistenceService) =>
    service.dispatch({ projectId: "project-1", triggerId: "trigger-1", traceIds: ["trace-1"] });
  const countedAt = (consume: ReturnType<typeof vi.fn>) =>
    (consume.mock.calls[0]![0] as { now: Instant }).now.epochMilliseconds;

  describe("when the trace occurred on an earlier day (a replayed backlog)", () => {
    /** @scenario "A replayed trace counts toward the day it occurred" */
    it("counts the slot at the trace's own time and reports a breach on that day", async () => {
      const occurredAt = Temporal.Instant.from("2025-12-29T15:30:00Z").epochMilliseconds;
      const { service, consumePersistCapSlot, handlePersistCapBreach } = runtime({
        occurredAt,
        capDecision: { allowed: false, count: 101, cap: 100, skipped: 1 },
      });

      await dispatchOne(service);

      expect(countedAt(consumePersistCapSlot)).toBe(occurredAt);
      expect(handlePersistCapBreach).toHaveBeenCalledWith(
        expect.objectContaining({ day: TODAY - 3 }),
      );
    });
  });

  describe("when the trace is dated after now (an SDK clock ahead of ours)", () => {
    /** @scenario "A future-dated trace counts toward today" */
    it("counts the slot today, never in tomorrow's counter", async () => {
      const { service, consumePersistCapSlot, handlePersistCapBreach } = runtime({
        occurredAt: NOW.epochMilliseconds + 3 * 60 * 60 * 1_000,
        capDecision: { allowed: false, count: 101, cap: 100, skipped: 1 },
      });

      await dispatchOne(service);

      expect(countedAt(consumePersistCapSlot)).toBe(NOW.epochMilliseconds);
      expect(handlePersistCapBreach).toHaveBeenCalledWith(expect.objectContaining({ day: TODAY }));
    });
  });
  describe("when one replayed page holds matches from two days past their ceiling", () => {
    /** @scenario "One replayed page reports a breach for each day it passes the ceiling on" */
    it("reports a breach for each of the two days", async () => {
      const { service, handlePersistCapBreach } = runtime({
        occurredAtByTrace: {
          "trace-a": Temporal.Instant.from("2025-12-29T10:00:00Z").epochMilliseconds,
          "trace-b": Temporal.Instant.from("2025-12-30T10:00:00Z").epochMilliseconds,
        },
        capDecision: { allowed: false, count: 101, cap: 100, skipped: 1 },
      });
      await service.dispatch({
        projectId: "project-1",
        triggerId: "trigger-1",
        traceIds: ["trace-a", "trace-b"],
      });
      const days = handlePersistCapBreach.mock.calls.map(([call]) => (call as { day: number }).day);
      expect(days.toSorted((a, b) => a - b)).toEqual([TODAY - 3, TODAY - 2]);
    });
  });
});
