/**
 * @vitest-environment node
 * The spend comparison and the rollout checks against main's form at production's cap (ADR-009).
 * @see specs/lwql/stock-widgets-read-no-map.feature
 */
import type { QueryMemoryExceededError } from "@langwatch/analytics-contract";
import { DEFAULT_LWQL_RESOURCE_LIMITS } from "@langwatch/analytics-contract/langwatch-ql-limits";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ClickHouseLangWatchQLExecutorRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-executor.repository.ts";
import { flooredViewName, floorLangWatchQLDedup } from "../../rules/lwql-dedup-floor.rules.ts";
import {
  type LangWatchQLClickHouseHarness,
  startLangWatchQLClickHouse,
} from "./lwql-clickhouse-harness.ts";
import {
  CHECKS_TENANT,
  provisionSpendChecksViews,
  SPEND_CHECKS_EXPECTED,
  SPEND_CHECKS_PARAMETERS,
  SPEND_CHECKS_VIEWS,
  SPEND_TENANT,
  seedSpendChecksTenants,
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
const RUNS = 5;
const HEADROOM = 0.85;
/** Five runs of a form, each allowed the profile's 60 s. */
const CASE_TIMEOUT_MS = 600_000;

const SPEND = "ck-kpis/spend";
const CHECKS = "ship-rollout/checks";
const LABELS = [SPEND, CHECKS] as const;
type Label = (typeof LABELS)[number];

const MEMORY_REFUSAL: QueryMemoryExceededError["code"] = "query_memory_exceeded";
type Ending = { exceptionCode: number; refusal: string | undefined };
const ANSWERED: Ending = { exceptionCode: 0, refusal: undefined };
const CAPPED: Ending = { exceptionCode: MEMORY_LIMIT_EXCEEDED, refusal: MEMORY_REFUSAL };
/** How main's runs may end: answered, or stopped at the memory limit; anything else fails. */
const MAIN_ENDINGS: readonly Ending[] = [ANSWERED, CAPPED];
const TENANTS = { [SPEND]: SPEND_TENANT, [CHECKS]: CHECKS_TENANT };

/** Main's SQL, frozen before the rewrite, and the catalogue's. */
const sqlOf = stockQueryForms({
  baseline: "stock-widget-queries.spend-checks-baseline.json",
  labels: LABELS,
});

describe("given 2.5M conversations a period and a release with months of evaluations", () => {
  let harness: LangWatchQLClickHouseHarness;
  let executor: ClickHouseLangWatchQLExecutorRepository;
  let seedSeconds = Number.NaN;
  const measurer = createMeasurer({
    harness: () => harness,
    executor: () => executor,
    sqlOf,
    parameters: SPEND_CHECKS_PARAMETERS,
    views: SPEND_CHECKS_VIEWS,
  });
  const measured = ({ form, label }: { form: Form; label: Label }) =>
    measurer.measured({ form, label, tenant: TENANTS[label], runs: RUNS });
  const floored = ({ form, label }: { form: Form; label: Label }) =>
    floorLangWatchQLDedup({
      sql: sqlOf({ form, label }),
      database: harness.names.database,
      views: SPEND_CHECKS_VIEWS,
    });
  /** The catalogue form's one row, floored as the service sends it. */
  async function catalogueRow(label: Label): Promise<Record<string, unknown>> {
    const tenant = TENANTS[label];
    const result = await executor.execute({
      sql: floored({ form: "catalogue", label }),
      parameters: SPEND_CHECKS_PARAMETERS,
      tenantCapability: tenant.keyHash,
      projectIds: [tenant.tenantId],
    });
    expect(result.rows).toHaveLength(1);
    return result.rows[0] ?? {};
  }

  beforeAll(async () => {
    harness = await startLangWatchQLClickHouse({
      suite: "spend-checks-memory-headroom",
      facts: "migrated",
    });
    await provisionSpendChecksViews({
      harness,
      limits: LIMITS,
      tenants: [SPEND_TENANT, CHECKS_TENANT],
    });
    seedSeconds = await seedSpendChecksTenants({ harness });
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
      const { form, label } = JSON.parse(key) as { form: Form; label: Label };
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

  /** @scenario "The spend comparison and rollout checks peak well below their earlier form at production's cap" */
  it("sends the checks' evaluation read to its floored twin, which main's never reached", () => {
    const twin = flooredViewName("evaluation_metrics");
    expect(floored({ form: "catalogue", label: CHECKS })).toContain(twin);
    expect(floored({ form: "main", label: CHECKS })).not.toContain(twin);
  });

  describe.each(LABELS)("when %s runs in both forms", (label) => {
    /** @scenario "The spend comparison and rollout checks peak well below their earlier form at production's cap" */
    it(
      "answers every run of the catalogue's form with that run's peak below the cap",
      async () => {
        const runs = await measured({ form: "catalogue", label });
        expect(runs).toHaveLength(RUNS);
        expectAnswered({ runs, context: label });
        for (const run of runs) {
          expect(run.peakBytes, `${label}: ${described(runs)}`).toBeLessThan(MEMORY_CAP_BYTES);
        }
      },
      CASE_TIMEOUT_MS,
    );

    /** @scenario "The spend comparison and rollout checks peak well below their earlier form at production's cap" */
    it(
      `keeps its median peak at most ${HEADROOM} of main's, a capped run at the cap`,
      async () => {
        const main = await measured({ form: "main", label });
        const catalogue = await measured({ form: "catalogue", label });
        const context = `${described(catalogue)} against main ${described(main)}`;
        expect(main).toHaveLength(RUNS);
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

  describe("when the catalogue's forms run over the seed", () => {
    /** @scenario "The spend comparison and rollout checks in the shipped form return the seed's exact counts" */
    it(
      "counts each period's 2.5M conversations exactly, a conversation in both in each",
      async () => {
        const row = await catalogueRow(SPEND);
        const { spend } = SPEND_CHECKS_EXPECTED;
        expect(Number(row.conversations)).toBe(spend.conversations);
        expect(Number(row.conversations_prev)).toBe(spend.conversations_prev);
        expect(Number(row.cost)).toBe(spend.cost);
        expect(Number(row.cost_prev)).toBe(spend.cost_prev);
      },
      CASE_TIMEOUT_MS,
    );

    /** @scenario "The spend comparison and rollout checks in the shipped form return the seed's exact counts" */
    it(
      "counts each week's scored checks around the release, never the months before",
      async () => {
        const row = await catalogueRow(CHECKS);
        const { checks } = SPEND_CHECKS_EXPECTED;
        expect(Number(row.before_checks)).toBe(checks.before_checks);
        expect(Number(row.after_checks)).toBe(checks.after_checks);
        expect(Number(row.before_rate)).toBe(checks.before_rate);
        expect(Number(row.after_rate)).toBe(checks.after_rate);
      },
      CASE_TIMEOUT_MS,
    );
  });
});
