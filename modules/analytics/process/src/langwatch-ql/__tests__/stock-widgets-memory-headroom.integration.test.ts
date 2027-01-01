/**
 * @vitest-environment node
 * up-loops at 512 MiB, spills scaled: 100k traces, 20 retries and a loop each, 30% other-source.
 * The spans read alone cost ~190 MiB on 4 threads before its floor (ADR-009).
 */
import type { QueryMemoryExceededError } from "@langwatch/analytics-contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ClickHouseLangWatchQLExecutorRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-executor.repository.ts";
import { floorLangWatchQLDedup } from "../../rules/lwql-dedup-floor.rules.ts";
import {
  LOOPS_EXPECTED_ROWS,
  LOOPS_PARAMETERS,
  LOOPS_TENANT,
  LOOPS_VIEWS,
  provisionLoopsViews,
  seedLoopsTenant,
} from "./loops-widgets-seed.ts";
import {
  type LangWatchQLClickHouseHarness,
  startLangWatchQLClickHouse,
} from "./lwql-clickhouse-harness.ts";
import {
  cappedMedian,
  createMeasurer,
  described,
  expectAnswered,
  type Form,
  limitsAt,
  MEMORY_LIMIT_EXCEEDED,
  mib,
  stockQueryForms,
} from "./stock-widgets-measurement.ts";

/**
 * Production's 1 GB is out of reach of a seed CI can write in time. Not 192 MiB either: the spans
 * read alone took ~190 MiB before its floor, so no form could answer under it.
 */
const LOOPS_MEMORY_CAP_BYTES = 512 * 2 ** 20;
const LIMITS = limitsAt(LOOPS_MEMORY_CAP_BYTES);
/** Runs per form: peaks repeat within a few percent, and every gathered run stops at the cap. */
const RUNS = { catalogue: 3, main: 1 } as const satisfies Record<Form, number>;
/** 0.85 leaves room over the ~0.62 measured before both forms read the floored spans (ADR-009). */
const HEADROOM = 0.85;
/** Every run of both forms, each allowed the profile's 60 s, with room to spare. */
const CASE_TIMEOUT_MS = 600_000;

/** The refusal a run stopped at the memory limit carries. */
const MEMORY_REFUSAL: QueryMemoryExceededError["code"] = "query_memory_exceeded";
/** How every gathered run ends: stopped at the memory limit. */
const GATHERED_ENDING = { exceptionCode: MEMORY_LIMIT_EXCEEDED, refusal: MEMORY_REFUSAL };

/** The queries with a gathered form, main's before ADR-009, to compare against. */
const COMPARED = ["up-loops/daily", "up-loops/steps"] as const;
/** Written after ADR-009, so it never had a gathered form: only the catalogue's is measured. */
const REPEATED = "up-loops/repeated";
const LABELS = [...COMPARED, REPEATED] as const;
type Label = (typeof LABELS)[number];
const rowsWord = (n: number) => (n === 1 ? "one row" : `${n} rows`);

/** The gathered form's SQL, frozen from main just before ADR-009, and the catalogue's. */
const sqlOf = stockQueryForms({
  baseline: "stock-widget-queries.memory-headroom-baseline.json",
  labels: COMPARED,
  catalogueOnly: [REPEATED],
});

describe("given a month of loops and retries, 30% of the traces from another source", () => {
  let harness: LangWatchQLClickHouseHarness;
  let executor: ClickHouseLangWatchQLExecutorRepository;
  let seedSeconds = Number.NaN;
  const measurer = createMeasurer({
    harness: () => harness,
    executor: () => executor,
    sqlOf,
    parameters: LOOPS_PARAMETERS,
    views: LOOPS_VIEWS,
  });
  const measured = ({ form, label }: { form: Form; label: Label }) =>
    measurer.measured({ form, label, tenant: LOOPS_TENANT, runs: RUNS[form] });
  /** The SQL as the service sends it, once its spans read is seen to reach the floored twin. */
  const flooredSql = ({ form, label }: { form: Form; label: Label }) => {
    const sql = floorLangWatchQLDedup({
      sql: sqlOf({ form, label }),
      database: harness.names.database,
      views: LOOPS_VIEWS,
    });
    expect(sql, `${label}, ${form}`).toContain("spans__floor(");
    return sql;
  };
  const catalogueRows = (label: Label) =>
    executor.execute({
      sql: flooredSql({ form: "catalogue", label }),
      parameters: LOOPS_PARAMETERS,
      tenantCapability: LOOPS_TENANT.keyHash,
      projectIds: [LOOPS_TENANT.tenantId],
    });

  beforeAll(async () => {
    harness = await startLangWatchQLClickHouse({
      suite: "loops-memory-headroom",
      facts: "migrated",
    });
    await provisionLoopsViews({ harness, limits: LIMITS });
    seedSeconds = await seedLoopsTenant({ harness });
    executor = ClickHouseLangWatchQLExecutorRepository.create({
      connection: {
        ...harness.restrictedConnection(),
        database: harness.names.database,
        tenantSetting: harness.names.tenantSetting,
      },
    });
  }, 600_000);

  afterAll(async () => {
    const rows: Record<string, unknown>[] = [];
    for (const [key, pending] of measurer.measurements) {
      const { form, label } = JSON.parse(key) as { form: Form; label: Label };
      const runs = await pending.catch(() => []);
      for (const [n, run] of runs.entries()) {
        rows.push({ form, label, run: n + 1, peakMiB: mib(run.peakBytes), ...run });
      }
    }
    console.table(rows);
    console.table({
      cap: { capMiB: mib(LOOPS_MEMORY_CAP_BYTES), seedSeconds: Number(seedSeconds.toFixed(1)) },
    });
    await executor?.close();
    await harness?.stop();
  }, 120_000);

  it("runs the restricted identity at the scaled cap", async () => {
    const result = await executor.execute({
      sql: "SELECT toString(getSetting('max_memory_usage')) AS cap",
      tenantCapability: LOOPS_TENANT.keyHash,
      projectIds: [LOOPS_TENANT.tenantId],
    });
    expect(result.rows).toEqual([{ cap: String(LOOPS_MEMORY_CAP_BYTES) }]);
  });

  describe.each(LABELS)("when %s runs in the catalogue's form", (label) => {
    /** @scenario "up-loops peaks well below the gathered form (before ADR-009) at a scaled cap" */
    it(
      "answers every run of the catalogue's form with that run's peak below the cap",
      async () => {
        const runs = await measured({ form: "catalogue", label });
        expect(runs).toHaveLength(RUNS.catalogue);
        expectAnswered({ runs, context: label });
        for (const run of runs) {
          expect(run.peakBytes, `${label}: ${described(runs)}`).toBeLessThan(
            LOOPS_MEMORY_CAP_BYTES,
          );
        }
      },
      CASE_TIMEOUT_MS,
    );

    /** @scenario "up-loops in the shipped form returns the rows the seed expects" */
    it(
      `returns the ${rowsWord(LOOPS_EXPECTED_ROWS[label])} the seed expects`,
      async () => {
        const result = await catalogueRows(label);
        expect(result.rows).toHaveLength(LOOPS_EXPECTED_ROWS[label]);
      },
      CASE_TIMEOUT_MS,
    );
  });

  describe(`when ${REPEATED} runs over a seed where every trace loops`, () => {
    /** @scenario "up-loops in the shipped form returns the rows the seed expects" */
    it(
      "counts more than 0 repeated traces, so its one row is not an empty answer",
      async () => {
        const result = await catalogueRows(REPEATED);
        expect(Number(result.rows[0]?.traces)).toBeGreaterThan(0);
      },
      CASE_TIMEOUT_MS,
    );
  });

  describe.each(COMPARED)("when %s runs in the gathered form too", (label) => {
    /** @scenario "up-loops peaks well below the gathered form (before ADR-009) at a scaled cap" */
    it(
      `keeps its median peak at most ${HEADROOM} of the gathered form's, a capped run at the cap`,
      async () => {
        // Both forms read the same floored spans, so they differ only in their gathers and counts.
        flooredSql({ form: "main", label });
        flooredSql({ form: "catalogue", label });
        const gathered = await measured({ form: "main", label });
        const catalogue = await measured({ form: "catalogue", label });
        const context = `${described(catalogue)} against the gathered form ${described(gathered)}`;
        // Every gathered run stops at the cap, so the bar below is HEADROOM x the cap; a broken
        // frozen SQL, or one that answers, fails here instead of moving the bar.
        expect(gathered).toHaveLength(RUNS.main);
        for (const { exceptionCode, refusal } of gathered) {
          expect({ exceptionCode, refusal }, context).toEqual(GATHERED_ENDING);
        }
        const cap = LOOPS_MEMORY_CAP_BYTES;
        expect(cappedMedian({ runs: catalogue, cap }), context).toBeLessThanOrEqual(
          HEADROOM * cappedMedian({ runs: gathered, cap }),
        );
      },
      CASE_TIMEOUT_MS,
    );
  });
});
