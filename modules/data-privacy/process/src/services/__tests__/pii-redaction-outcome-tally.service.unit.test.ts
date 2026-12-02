/**
 * @vitest-environment node
 * The PII redaction outcome tally: sums in memory, one write per flush, kept on a failed write.
 * Spec: modules/data-privacy/specs/pii-redaction-outcome-tally.feature
 */
import { describe, expect, it } from "vitest";

import { MemoryPiiRedactionOutcomeRepository } from "../../repositories/memory/memory.pii-redaction-outcome.repository.ts";
import {
  PiiRedactionOutcomeRepository,
  type PiiRedactionOutcomeTally,
} from "../../repositories/pii-redaction-outcome.repository.ts";
import { PiiAnalysisMetricsOtelService } from "../pii-analysis-metrics-otel.service.ts";
import { PiiRedactionOutcomeTallyService } from "../pii-redaction-outcome-tally.service.ts";

const DAY = Date.UTC(2026, 11, 2);
const NOON = DAY + 12 * 60 * 60 * 1000;
const ACME = "organization-acme";

/** A repository that records each write and refuses the ones it is told to. */
class RecordingOutcomeRepository extends PiiRedactionOutcomeRepository {
  readonly writes: PiiRedactionOutcomeTally[][] = [];
  failNext = 0;
  private readonly rows = MemoryPiiRedactionOutcomeRepository.create();

  async addTallies(tallies: readonly PiiRedactionOutcomeTally[]): Promise<void> {
    this.writes.push([...tallies]);
    if (this.failNext > 0) {
      this.failNext -= 1;
      throw new Error("database unavailable");
    }
    await this.rows.addTallies(tallies);
  }

  findTallies(range: { since: number; until: number }): Promise<PiiRedactionOutcomeTally[]> {
    return this.rows.findTallies(range);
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
      metrics.modelRepeatsHeld(0, { organizationId: ACME, outcome: "ok" });
      metrics.modelFellBack("timeout", { organizationId: ACME });

      await tally.flush();

      await expect(tally.findOutcomes({ since: DAY, until: DAY + 1 })).resolves.toEqual([
        { day: DAY, organizationId: ACME, outcome: "ok", batches: 1 },
        { day: DAY, organizationId: ACME, outcome: "timeout", batches: 1 },
      ]);
    });
  });

  describe("when 100 ACME batches end as ok", () => {
    /** @scenario "The tally writes once per flush, not once per batch" */
    it("adds 100 ok to ACME's row in one write", async () => {
      const { repository, tally, metrics } = setup();
      for (let batch = 0; batch < 100; batch++) {
        metrics.modelRepeatsHeld(0, { organizationId: ACME, outcome: "ok" });
      }

      await tally.flush();

      expect(repository.writes).toEqual([
        [{ day: DAY, organizationId: ACME, outcome: "ok", batches: 100 }],
      ]);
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

      expect(repository.writes.at(-1)).toEqual([
        { day: DAY, organizationId: ACME, outcome: "busy", batches: 2 },
      ]);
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
});
