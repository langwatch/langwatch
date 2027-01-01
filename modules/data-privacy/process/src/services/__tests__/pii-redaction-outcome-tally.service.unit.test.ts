/**
 * @vitest-environment node
 * The PII redaction outcome tally: sums in memory, one write per flush, kept on a failed write.
 * Spec: modules/data-privacy/specs/pii-redaction-outcome-tally.feature
 */
import type {
  PiiRedactionOutcomeCount,
  PiiRedactionUsageCount,
} from "@langwatch/data-privacy-contract";
import { describe, expect, it, vi } from "vitest";

import { MemoryPiiRedactionOutcomeRepository } from "../../repositories/memory/memory.pii-redaction-outcome.repository.ts";
import {
  PiiRedactionOutcomeRepository,
  type PiiRedactionOutcomeTally,
} from "../../repositories/pii-redaction-outcome.repository.ts";
import { PiiAnalysisMetricsOtelService } from "../pii-analysis-metrics-otel.service.ts";
import {
  PII_REDACTION_OUTCOME_FLUSH_EVERY_MS,
  PiiRedactionOutcomeTallyService,
} from "../pii-redaction-outcome-tally.service.ts";

const DAY = Date.UTC(2026, 11, 2);
const NOON = DAY + 12 * 60 * 60 * 1000;
const ACME = "organization-acme";

/** ACME's trace masking row for the day with `batches` and no sizes. */
const usageRow = ({ outcome, batches }: { outcome: string; batches: number }) => ({
  day: DAY,
  organizationId: ACME,
  use: "trace_masking",
  outcome,
  batches,
  texts: 0,
  characters: 0,
  calls: 0,
  heldTexts: 0,
  heldCalls: 0,
  oversizedBatches: 0,
});

/** The same row as one flush writes it: beside the counts, no unpriced call. */
const writtenRow = (row: { outcome: string; batches: number }) => ({
  ...usageRow(row),
  freeCharacters: 0,
  freeCostNanoUsd: 0,
});

/** A repository that records each write and refuses the ones it is told to. */
class RecordingOutcomeRepository extends PiiRedactionOutcomeRepository {
  readonly writes: PiiRedactionOutcomeTally[][] = [];
  failNext = 0;
  /** When set, each write waits for its own release before it lands. */
  held: (() => void)[] | undefined;
  private readonly rows = MemoryPiiRedactionOutcomeRepository.create();

  async addTallies(tallies: readonly PiiRedactionOutcomeTally[]): Promise<void> {
    this.writes.push([...tallies]);
    const held = this.held;
    if (held) await new Promise<void>((release) => held.push(release));
    if (this.failNext > 0) {
      this.failNext -= 1;
      throw new Error("database unavailable");
    }
    await this.rows.addTallies(tallies);
  }

  findTallies(range: { since: number; until: number }): Promise<PiiRedactionOutcomeCount[]> {
    return this.rows.findTallies(range);
  }

  findUsage(range: { since: number; until: number }): Promise<PiiRedactionUsageCount[]> {
    return this.rows.findUsage(range);
  }

  sumCheckCharacters(range: { organizationId: string; since: number; until: number }) {
    return this.rows.sumCheckCharacters(range);
  }

  hasCheckUse(input: { organizationId: string; until: number }) {
    return this.rows.hasCheckUse(input);
  }

  findModelDays(
    input: Parameters<PiiRedactionOutcomeRepository["findModelDays"]>[0],
  ): ReturnType<PiiRedactionOutcomeRepository["findModelDays"]> {
    return this.rows.findModelDays(input);
  }
}

const setup = () => {
  const repository = new RecordingOutcomeRepository();
  const warnings: string[] = [];
  const tally = PiiRedactionOutcomeTallyService.create({
    repository,
    now: () => NOON,
    log: { warn: (_fields, message) => warnings.push(message) },
  });
  const metrics = PiiAnalysisMetricsOtelService.create({ outcomes: tally });
  return { repository, tally, metrics, warnings };
};

describe("given the PII redaction outcome tally", () => {
  describe("when the model answers one ACME batch and another falls back with timeout", () => {
    /** @scenario "Each routed batch is tallied per day, organization and outcome" */
    it("holds 1 ok and 1 timeout in ACME's row for the day once flushed", async () => {
      const { tally, metrics } = setup();
      metrics.modelCleared({ organizationId: ACME, outcome: "ok" });
      metrics.modelFellBack("timeout", { organizationId: ACME });

      await tally.flush();

      await expect(tally.findOutcomes({ since: DAY, until: DAY + 1 })).resolves.toEqual([
        { day: DAY, organizationId: ACME, outcome: "ok", batches: 1 },
        { day: DAY, organizationId: ACME, outcome: "timeout", batches: 1 },
      ]);
    });
  });

  describe("when ACME's batches carry sizes and one evaluator check times out", () => {
    /** @scenario "Each batch's sizes are tallied per day, organization, use and outcome" */
    it("sums texts, characters, calls, held repeats and oversized batches per use and outcome", async () => {
      const { tally, metrics } = setup();
      const split = { texts: 3, characters: 9_000, calls: 2, heldCalls: 1, oversizedBatches: 1 };
      metrics.modelCleared({ organizationId: ACME, outcome: "ok", sizes: split });
      metrics.modelCleared({ organizationId: ACME, outcome: "ok", sizes: { texts: 1, calls: 1 } });
      metrics.modelCleared({ organizationId: ACME, outcome: "held", sizes: { heldTexts: 2 } });
      metrics.modelFellBack("timeout", {
        organizationId: ACME,
        sizes: { texts: 1, characters: 40, calls: 1 },
      });
      metrics.evaluationTallied({
        organizationId: ACME,
        use: "evaluator",
        outcome: "timeout",
        sizes: { texts: 1, characters: 500, calls: 1 },
      });

      await expect(tally.findUsage({ since: DAY, until: DAY + 1 })).resolves.toEqual([
        {
          ...usageRow({ outcome: "timeout", batches: 1 }),
          use: "evaluator",
          texts: 1,
          characters: 500,
          calls: 1,
        },
        { ...usageRow({ outcome: "held", batches: 1 }), heldTexts: 2 },
        {
          ...usageRow({ outcome: "ok", batches: 2 }),
          texts: 4,
          characters: 9_000,
          calls: 3,
          heldCalls: 1,
          oversizedBatches: 1,
        },
        { ...usageRow({ outcome: "timeout", batches: 1 }), texts: 1, characters: 40, calls: 1 },
      ]);
      await expect(tally.findOutcomes({ since: DAY, until: DAY + 1 })).resolves.toEqual([
        { day: DAY, organizationId: ACME, outcome: "held", batches: 1 },
        { day: DAY, organizationId: ACME, outcome: "ok", batches: 2 },
        { day: DAY, organizationId: ACME, outcome: "timeout", batches: 1 },
      ]);
    });
  });

  describe("when 100 ACME batches end as ok", () => {
    /** @scenario "The tally writes once per flush, not once per batch" */
    it("adds 100 ok to ACME's row in one write", async () => {
      const { repository, tally, metrics } = setup();
      for (let batch = 0; batch < 100; batch++) {
        metrics.modelCleared({ organizationId: ACME, outcome: "ok" });
      }

      await tally.flush();

      expect(repository.writes).toEqual([[writtenRow({ outcome: "ok", batches: 100 })]]);
    });
  });

  describe("when the first write fails and the tally flushes again", () => {
    /** @scenario "A failed tally write keeps its counts for the next flush" */
    it("carries the counts of both flushes in the second write, without throwing", async () => {
      const { repository, tally, metrics, warnings } = setup();
      repository.failNext = 1;
      metrics.modelFellBack("busy", { organizationId: ACME });
      await expect(tally.flush()).resolves.toBeUndefined();
      metrics.modelFellBack("busy", { organizationId: ACME });

      await tally.flush();

      expect(repository.writes.at(-1)).toEqual([writtenRow({ outcome: "busy", batches: 2 })]);
      expect(warnings).toHaveLength(1);
    });
  });

  describe("when a batch falls back before its organization is known", () => {
    /** @scenario "A fallback with no organization is counted only in the metrics" */
    it("writes nothing", async () => {
      const { repository, tally, metrics } = setup();
      metrics.modelFellBack("routing_error");

      await tally.flush();

      expect(repository.writes).toEqual([]);
    });
  });

  describe("when a fallback carries a detail", () => {
    /** @scenario "A fallback's detail is tallied as part of its reason" */
    it("tallies it as the reason and the detail joined, one plain word", async () => {
      const { tally, metrics } = setup();
      metrics.modelFellBack("unplaceable", { organizationId: ACME, detail: "rebuild" });
      metrics.modelFellBack("error", { organizationId: ACME, detail: "http_5xx", characters: 9 });

      await tally.flush();

      await expect(tally.findOutcomes({ since: DAY, until: DAY + 1 })).resolves.toEqual([
        { day: DAY, organizationId: ACME, outcome: "error-http_5xx", batches: 1 },
        { day: DAY, organizationId: ACME, outcome: "unplaceable-rebuild", batches: 1 },
      ]);
    });
  });

  describe("when the process closes data-privacy", () => {
    /** @scenario "A process that stops cleanly writes its pending tally" */
    it("writes the pending sums once, and nothing more after", async () => {
      const { repository, tally, metrics } = setup();
      metrics.modelFellBack("busy", { organizationId: ACME });

      await tally.close();
      await tally.close();

      expect(repository.writes).toEqual([[writtenRow({ outcome: "busy", batches: 1 })]]);
    });

    /** @scenario "A process that stops cleanly writes its pending tally" */
    it("writes nothing for a count made between two closes", async () => {
      const { repository, tally, metrics } = setup();
      metrics.modelFellBack("busy", { organizationId: ACME });
      await tally.close();
      metrics.modelFellBack("busy", { organizationId: ACME });

      await tally.close();

      expect(repository.writes).toHaveLength(1);
    });

    /** @scenario "A process that stops cleanly writes its pending tally" */
    it("gives up on a write that hangs, with one warning, instead of holding up shutdown", async () => {
      const repository = new RecordingOutcomeRepository();
      repository.held = [];
      const warnings: string[] = [];
      const tally = PiiRedactionOutcomeTallyService.create({
        repository,
        now: () => NOON,
        closeWithinMs: 10,
        log: { warn: (_fields, message) => warnings.push(message) },
      });
      tally.record({ organizationId: ACME, outcome: "busy" });

      await tally.close();

      expect(repository.writes).toHaveLength(1);
      expect(warnings).toEqual(["PII redaction outcome tally not written before close; abandoned"]);
    });

    /** @scenario "A process that stops cleanly writes its pending tally" */
    it("writes the sums again when the first write is refused", async () => {
      const { repository, tally, metrics } = setup();
      repository.failNext = 1;
      metrics.modelFellBack("busy", { organizationId: ACME });

      await tally.close();

      expect(repository.writes).toHaveLength(2);
      await expect(repository.findTallies({ since: DAY, until: DAY + 1 })).resolves.toEqual([
        { day: DAY, organizationId: ACME, outcome: "busy", batches: 1 },
      ]);
    });

    /** @scenario "A process that stops cleanly writes its pending tally" */
    it("says the counts are abandoned when the second write is refused too", async () => {
      const { repository, tally, metrics, warnings } = setup();
      repository.failNext = 2;
      metrics.modelFellBack("busy", { organizationId: ACME });

      await tally.close();

      expect(repository.writes).toHaveLength(2);
      expect(warnings.at(-1)).toBe(
        "PII redaction outcome tally not written before close; abandoned",
      );
    });

    /** @scenario "A process that stops cleanly writes its pending tally" */
    it("starts no flush timer for a count made after close", async () => {
      vi.useFakeTimers();
      try {
        const { repository, tally, metrics } = setup();
        await tally.close();
        metrics.modelFellBack("busy", { organizationId: ACME });

        await vi.advanceTimersByTimeAsync(PII_REDACTION_OUTCOME_FLUSH_EVERY_MS * 2);

        expect(repository.writes).toEqual([]);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("when a read waits on one write and a newer flush starts another", () => {
    /** @scenario "A read of the outcomes waits for every write in flight" */
    it("reads only after the newer write lands, with the counts of both", async () => {
      const { repository, tally, metrics } = setup();
      repository.held = [];
      metrics.modelFellBack("busy", { organizationId: ACME });
      const first = tally.flush();
      metrics.modelFellBack("busy", { organizationId: ACME });
      const newer = tally.flush();
      let read: PiiRedactionOutcomeCount[] | undefined;
      const reading = tally.findOutcomes({ since: DAY, until: DAY + 1 }).then((rows) => {
        read = rows;
      });

      repository.held.shift()?.();
      await first;
      await new Promise((settle) => setTimeout(settle, 0));
      expect(read).toBeUndefined();
      repository.held.shift()?.();
      await Promise.all([newer, reading]);

      expect(read).toEqual([{ day: DAY, organizationId: ACME, outcome: "busy", batches: 2 }]);
    });
  });
});
