/**
 * @vitest-environment node
 * The spend comparison against main's form at production's cap (ADR-009).
 * @see specs/lwql/stock-widgets-read-no-map.feature
 */
import type { QueryMemoryExceededError } from "@langwatch/analytics-contract";
import { DEFAULT_LWQL_RESOURCE_LIMITS } from "@langwatch/analytics-contract/langwatch-ql-limits";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ClickHouseLangWatchQLExecutorRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-executor.repository.ts";
import {
  type LangWatchQLClickHouseHarness,
  startLangWatchQLClickHouse,
} from "./lwql-clickhouse-harness.ts";
import {
  provisionSpendChecksViews,
  SPEND_CHECKS_VIEWS,
  SPEND_EXPECTED,
  SPEND_PARAMETERS,
  SPEND_TENANT,
  seedSpendTenant,
} from "./spend-checks-widgets-seed.ts";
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
 * Production's own. Both forms keep a key per trace_metrics row in the view's LIMIT 1 BY
 * (compatibility 25.10) and spill the first-row grouping at half the cap: ~256 MiB by 1.8M rows
 * in CI. Main's two distinct states over 2.5M conversations a period come on top of that.
 */
const MEMORY_CAP_BYTES = DEFAULT_LWQL_RESOURCE_LIMITS.maxMemoryUsageBytes;
const LIMITS = limitsAt(MEMORY_CAP_BYTES);
/** Most runs per form: main's only sets the bar near the cap; a catalogue peak can settle first. */
const RUNS = { catalogue: 3, main: 1 } as const satisfies Record<Form, number>;
const HEADROOM = 0.85;
/** Peaks repeat within a few percent, so one a tenth inside the headroom bar stays inside it. */
const SETTLED_PEAK_BYTES = 0.9 * HEADROOM * MEMORY_CAP_BYTES;
/** Every run of both forms, each allowed the profile's 60 s, with room to spare. */
const CASE_TIMEOUT_MS = 600_000;

const SPEND = "ck-kpis/spend";

const MEMORY_REFUSAL: QueryMemoryExceededError["code"] = "query_memory_exceeded";
type Ending = { exceptionCode: number; refusal: string | undefined };
const ANSWERED: Ending = { exceptionCode: 0, refusal: undefined };
const CAPPED: Ending = { exceptionCode: MEMORY_LIMIT_EXCEEDED, refusal: MEMORY_REFUSAL };
/** How main's runs may end: answered, or stopped at the memory limit; anything else fails. */
const MAIN_ENDINGS: readonly Ending[] = [ANSWERED, CAPPED];

/** Main's SQL, frozen before the rewrite, and the catalogue's. */
const sqlOf = stockQueryForms({
  baseline: "stock-widget-queries.spend-checks-baseline.json",
  labels: [SPEND],
});

describe("given 2.5M conversations a period", () => {
  let harness: LangWatchQLClickHouseHarness;
  let executor: ClickHouseLangWatchQLExecutorRepository;
  let seedSeconds = Number.NaN;
  const measurer = createMeasurer({
    harness: () => harness,
    executor: () => executor,
    sqlOf,
    parameters: SPEND_PARAMETERS,
    views: SPEND_CHECKS_VIEWS,
  });
  const measured = (form: Form) =>
    measurer.measured({
      form,
      label: SPEND,
      tenant: SPEND_TENANT,
      runs: RUNS[form],
      isSettled: (run) => run.peakBytes <= SETTLED_PEAK_BYTES,
    });

  beforeAll(async () => {
    harness = await startLangWatchQLClickHouse({
      suite: "spend-checks-memory-headroom",
      facts: "migrated",
    });
    await provisionSpendChecksViews({ harness, limits: LIMITS, tenants: [SPEND_TENANT] });
    seedSeconds = await seedSpendTenant({ harness });
    executor = ClickHouseLangWatchQLExecutorRepository.create({
      connection: {
        ...harness.restrictedConnection(),
        database: harness.names.database,
        tenantSetting: harness.names.tenantSetting,
      },
    });
  }, 900_000);

  afterAll(async () => {
    const rows: Record<string, unknown>[] = [];
    for (const [key, pending] of measurer.measurements) {
      const { form, label } = JSON.parse(key) as { form: Form; label: string };
      const runs = await pending.catch(() => []);
      for (const [n, run] of runs.entries()) {
        rows.push({ form, label, run: n + 1, peakMiB: mib(run.peakBytes), ...run });
      }
    }
    console.table(rows);
    console.table({
      cap: { capMiB: mib(MEMORY_CAP_BYTES), seedSeconds: Number(seedSeconds.toFixed(1)) },
    });
    await executor?.close();
    await harness?.stop();
  }, 120_000);

  it("runs the restricted identity at production's cap", async () => {
    const result = await executor.execute({
      sql: "SELECT toString(getSetting('max_memory_usage')) AS cap",
      tenantCapability: SPEND_TENANT.keyHash,
      projectIds: [SPEND_TENANT.tenantId],
    });
    expect(result.rows).toEqual([{ cap: String(MEMORY_CAP_BYTES) }]);
  });

  describe(`when ${SPEND} runs in both forms`, () => {
    /** @scenario "The spend comparison peaks well below its earlier form at production's cap" */
    it(
      "answers every run of the catalogue's form with that run's peak below the cap",
      async () => {
        const runs = await measured("catalogue");
        expectAnswered({ runs, context: SPEND });
        for (const run of runs) {
          expect(run.peakBytes, `${SPEND}: ${described(runs)}`).toBeLessThan(MEMORY_CAP_BYTES);
        }
      },
      CASE_TIMEOUT_MS,
    );

    /** @scenario "The spend comparison peaks well below its earlier form at production's cap" */
    it(
      `keeps its median peak at most ${HEADROOM} of main's, a capped run at the cap`,
      async () => {
        const main = await measured("main");
        const catalogue = await measured("catalogue");
        const context = `${described(catalogue)} against main ${described(main)}`;
        expect(main).toHaveLength(RUNS.main);
        // Only an expected ending is a measure: a broken frozen SQL must fail, not set the bar.
        for (const { exceptionCode, refusal } of main) {
          expect(MAIN_ENDINGS, context).toContainEqual({ exceptionCode, refusal });
        }
        const cap = MEMORY_CAP_BYTES;
        expect(cappedMedian({ runs: catalogue, cap }), context).toBeLessThanOrEqual(
          HEADROOM * cappedMedian({ runs: main, cap }),
        );
      },
      CASE_TIMEOUT_MS,
    );
  });

  describe("when the catalogue's form runs over the seed", () => {
    /** @scenario "The spend comparison in the shipped form returns the seed's exact counts" */
    it(
      "counts each period's 2.5M conversations exactly, a conversation in both in each",
      async () => {
        await measured("catalogue");
        const rows = await measurer.measuredRows({
          form: "catalogue",
          label: SPEND,
          tenant: SPEND_TENANT,
        });
        expect(rows).toHaveLength(1);
        const row = rows[0] ?? {};
        expect(Number(row.conversations)).toBe(SPEND_EXPECTED.conversations);
        expect(Number(row.conversations_prev)).toBe(SPEND_EXPECTED.conversations_prev);
        expect(Number(row.cost)).toBe(SPEND_EXPECTED.cost);
        expect(Number(row.cost_prev)).toBe(SPEND_EXPECTED.cost_prev);
      },
      CASE_TIMEOUT_MS,
    );
  });
});
