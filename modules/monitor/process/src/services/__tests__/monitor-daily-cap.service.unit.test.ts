/**
 * @vitest-environment node
 * Monitor's side of the daily cap: evaluation's stop marks the monitor row. ADR-275.
 * @see modules/monitor/specs/monitor-daily-cap.feature
 */
import type { EvaluationOnlineEvaluationCappedEventData } from "@langwatch/evaluation-contract";
import type { MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { describe, expect, it, vi } from "vitest";

import { MemoryMonitorRepository } from "../../repositories/memory/memory.monitor.repository.ts";
import { MonitorDailyCapService } from "../monitor-daily-cap.service.ts";

const UPDATED = new Date("2026-12-13T09:00:00.000Z");
const MIDNIGHT = new Date("2026-12-14T00:00:00.000Z");
const NEW_YEAR = new Date("2027-01-01T00:00:00.000Z");

const stored: MonitorWithEvaluator = {
  id: "monitor_1",
  projectId: "project_1",
  experimentId: null,
  evaluatorId: "evaluator_1",
  checkType: "langevals/llm_boolean",
  name: "Polite answers",
  slug: "polite-answers",
  executionMode: "ON_MESSAGE",
  enabled: true,
  preconditions: [],
  parameters: {},
  mappings: { mapping: {}, expansions: [] },
  sample: 1,
  level: "trace",
  threadIdleTimeout: null,
  dailyCapUsd: 1,
  createdAt: UPDATED,
  updatedAt: UPDATED,
  evaluator: null,
};

const fact: EvaluationOnlineEvaluationCappedEventData = {
  tenantId: "project_1",
  occurredAt: Date.parse("2026-12-13T15:00:00.000Z"),
  projectId: "project_1",
  monitorId: "monitor_1",
  day: "2026-12-13",
  capUsd: 1,
  monitorRevision: UPDATED.getTime(),
  spentUsd: 0.97,
  resumesAt: MIDNIGHT.getTime(),
};

function harness(seed: readonly MonitorWithEvaluator[] = [stored]) {
  const repository = MemoryMonitorRepository.create({ seed });
  const markCapped = vi.spyOn(repository, "markCapped");
  const read = () => repository.findById({ id: "monitor_1", projectId: "project_1" });
  return { service: MonitorDailyCapService.create({ repository }), markCapped, read };
}

describe("monitor's daily cap mark", () => {
  describe("when evaluation reports a monitor reached its daily cap", () => {
    /** @scenario "A capped fact marks the monitor capped until the next UTC midnight" */
    it("marks it capped until the next UTC midnight", async () => {
      const { service, read } = harness();

      await service.markCapped(fact);

      expect((await read())?.cappedUntil).toEqual(MIDNIGHT);
    });

    /** @scenario "A redelivered capped fact leaves the mark as it is" */
    it("leaves the mark as it is when the same fact is delivered again", async () => {
      const { service, markCapped, read } = harness();

      await service.markCapped(fact);
      await service.markCapped(fact);

      expect(markCapped).toHaveBeenCalledTimes(1);
      expect((await read())?.cappedUntil).toEqual(MIDNIGHT);
    });
  });

  describe("when evaluation reports a budget stopped the monitor", () => {
    /** @scenario "A stop by a budget marks a monitor whatever its own cap is" */
    it.each([1, null])("marks it with a daily cap of %s", async (dailyCapUsd) => {
      const { service, read } = harness([{ ...stored, dailyCapUsd }]);

      await service.markCapped({
        ...fact,
        capUsd: 100,
        budget: { id: "budget_1", name: "Company AI" },
        resumesAt: NEW_YEAR.getTime(),
      });

      expect((await read())?.cappedUntil).toEqual(NEW_YEAR);
    });
  });

  describe("when evaluation reports a stop that takes over a later one", () => {
    /** @scenario "A stop that takes over a later one moves the mark to its earlier end" */
    it.each([
      { carried: "the end it takes over", cappedUntil: NEW_YEAR, expected: MIDNIGHT },
      {
        carried: "another later end",
        cappedUntil: new Date("2027-02-01T00:00:00.000Z"),
        expected: new Date("2027-02-01T00:00:00.000Z"),
      },
    ])("answers for a monitor that carries $carried", async ({ cappedUntil, expected }) => {
      const { service, read } = harness([{ ...stored, cappedUntil }]);

      await service.markCapped({ ...fact, replacesUntil: NEW_YEAR.getTime() });

      expect((await read())?.cappedUntil).toEqual(expected);
    });
  });

  describe("when evaluation reports the monitor runs again", () => {
    /** @scenario "A resumed fact clears the capped mark" */
    it("clears the mark and leaves the revision as it was", async () => {
      const { service, read } = harness([{ ...stored, cappedUntil: MIDNIGHT }]);

      await service.clearCapped({
        tenantId: "project_1",
        occurredAt: Date.parse("2026-12-13T16:00:00.000Z"),
        projectId: "project_1",
        monitorId: "monitor_1",
        monitorRevision: UPDATED.getTime(),
        cappedUntil: MIDNIGHT.getTime(),
      });

      expect(await read()).toMatchObject({ cappedUntil: null, updatedAt: UPDATED });
    });
  });

  describe("when the fact no longer fits the monitor", () => {
    /** @scenario "A capped fact about a deleted monitor is ignored" */
    it("writes nothing for a monitor that is gone", async () => {
      const { service, markCapped } = harness([]);

      await service.markCapped(fact);

      expect(markCapped).not.toHaveBeenCalled();
    });

    /** @scenario "A capped fact about a cap the monitor no longer has is ignored" */
    it("ignores a fact about a cap the monitor no longer has", async () => {
      const { service, markCapped, read } = harness([{ ...stored, dailyCapUsd: 5 }]);

      await service.markCapped(fact);

      expect(markCapped).not.toHaveBeenCalled();
      expect((await read())?.cappedUntil ?? null).toBeNull();
    });

    it("ignores a fact about an older revision of the monitor", async () => {
      const { service, markCapped } = harness([
        { ...stored, updatedAt: new Date("2026-12-13T16:00:00.000Z") },
      ]);

      await service.markCapped(fact);

      expect(markCapped).not.toHaveBeenCalled();
    });
  });
});
