/**
 * @vitest-environment node
 * att-change/change on a 60-day board reads 120 days. Sent as the service sends it, under the cap C
 * at 25.10, the rows it reads no longer grow with older history; the sweep shows main's refused
 * (code 241).
 * @see specs/lwql/stock-widgets-on-trace-metrics.feature
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ClickHouseLangWatchQLExecutorRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-executor.repository.ts";
import { floorLangWatchQLDedup } from "../../rules/lwql-dedup-floor.rules.ts";
import {
  PARAMETERS,
  PERMANENT_TENANTS,
  provisionAttributionViews,
  SEED_BUDGET_SECONDS,
  seedAttributionTenants,
  SWEEP_ONLY_TENANTS,
  SWEEP_TENANTS,
  type TenantName,
  TENANTS,
  type TenantSeed,
  VIEWS,
} from "./attribution-widgets-seed.ts";
import {
  type LangWatchQLClickHouseHarness,
  startLangWatchQLClickHouse,
} from "./lwql-clickhouse-harness.ts";
import { COST_COUNTED_ONCE } from "./stock-cost-counted-once.ts";
import {
  createMeasurer,
  described,
  expectAnswered,
  type Form,
  limitsAt,
  lowest,
  MEMORY_LIMIT_EXCEEDED,
  mib,
  type Run,
  stockQueryForms,
} from "./stock-widgets-measurement.ts";

/** The three queries the fix changed; the cost queries run in the catalogue's form only. */
const COMPARED_LABELS = ["att-change/change", "att-change/units", "att-table/passRates"] as const;
type QueryLabel = (typeof COMPARED_LABELS)[number] | (typeof COST_COUNTED_ONCE)[number];

/** Main's SQL for the three, frozen before the fix, and the catalogue's. */
const sqlOf = stockQueryForms({
  baseline: "stock-widget-queries.attribution-baseline.json",
  labels: COMPARED_LABELS,
  catalogueOnly: COST_COUNTED_ONCE,
});
/** Main read traces as written, before its keyed floor was always on, so drop its floor column. */
const MAIN_VIEWS = VIEWS.map((view) => {
  const { floorColumn, ...dedup } = view.dedup;
  return view.name !== "traces" || floorColumn === undefined ? view : { ...view, dedup };
});

/**
 * C, below the shipped 1 GB: CI cannot seed production-size history in time. Swept at C, the
 * new form peaks at most 136.6 MiB at every history size to 4M; main answers at 375k (at most
 * 118.6 MiB) and is refused at the cap (code 241) at 1.5M and 4M. Retune here.
 */
const ATTRIBUTION_MEMORY_CAP_BYTES = 192 * 2 ** 20;
/**
 * How far a read may sit from the no-history tenant's once older history no longer counts. Rows
 * read repeat exactly; main's att-change/change reads 39% more. Only the sweep compares peaks:
 * at this seed size noise moves one by a third, and main's own stays within a tenth.
 */
const HISTORY_TOLERANCE = 0.1;
/** Up to nine runs a case, each allowed the profile's 60 s. */
const CASE_TIMEOUT_MS = 600_000;

/**
 * The one-off sweep to 4M traces of history; too slow to seed on every pull request. It runs only
 * with LWQL_ATTRIBUTION_MEMORY_SWEEP=1, set by hand locally or by a one-off env line in
 * langwatch-app-ci.yml, as for the 468cd7dc578 proof run.
 */
const SWEEP = process.env.LWQL_ATTRIBUTION_MEMORY_SWEEP === "1";
/** Runs of each query per tenant: the sweep compares the lowest peak of three. */
const RUNS = SWEEP ? 3 : 1;
const SWEEP_SEED_BUDGET_SECONDS = 900;
/** Up to twelve runs a sweep case. */
const SWEEP_CASE_TIMEOUT_MS = 900_000;

/** Production's ceilings at C, the cap every describe but units runs under. */
const LIMITS = limitsAt(ATTRIBUTION_MEMORY_CAP_BYTES);
/**
 * A raised test cap for units alone. Its evaluations read sets the floor, so units stays over the
 * 192 MiB cap in both forms on this seed; at this cap its runs finish and their peaks are real.
 * Production's cap is unchanged.
 */
const UNITS_MEASURE_CAP_BYTES = 1024 * 2 ** 20;
const UNITS_LIMITS = limitsAt(UNITS_MEASURE_CAP_BYTES);

/**
 * No spill while att-change/change is measured: half of C is its GROUP BY state size, so timing
 * would decide whether a run spills and peaks a third higher. Production spills at half of 1 GB.
 * The cost queries keep the scaled budget, since some fit under C only by spilling.
 */
const MEASURED_WITHOUT_SPILL = {
  max_bytes_before_external_group_by: 0,
  max_bytes_ratio_before_external_group_by: 0,
  max_bytes_before_external_sort: 0,
  max_bytes_ratio_before_external_sort: 0,
};

/** The tasks#1125 cost queries; ship-rollout/traffic reads prompt_versions, a Postgres view. */
const COST_QUERIES = COST_COUNTED_ONCE.filter((label) => label !== "ship-rollout/traffic");

type SweepCase = { label: QueryLabel; form: Form; tenant: TenantSeed };
type SweepRow = SweepCase & { runs: readonly Run[] };

/** How far the rows read on the tenant with history sit from those on the one without. */
const rowsDrift = ({ large, bare }: { large: readonly Run[]; bare: readonly Run[] }) => {
  const without = Math.min(...bare.map((run) => run.rowsRead));
  return Math.abs(Math.max(...large.map((run) => run.rowsRead)) - without) / without;
};

const distinct = (values: readonly (string | number)[]) => [...new Set(values)].join(", ");

/** The sweep's peaks as a markdown table, one row a query, form and history size. */
function sweepTable(rows: readonly SweepRow[]): string {
  const sorted = rows.toSorted(
    (a, b) =>
      a.label.localeCompare(b.label) ||
      a.tenant.historyTraces - b.tenant.historyTraces ||
      a.form.localeCompare(b.form),
  );
  const lines = [
    "| Query | Form | Older history (traces) | Peak MiB per run | Exit code | Type | Refusal |",
    "|---|---|---:|---|---|---|---|",
  ];
  for (const { label, form, tenant, runs } of sorted) {
    const cells = [
      label,
      form === "main" ? "main" : "new",
      tenant.historyTraces.toLocaleString("en-GB"),
      runs.map((run) => mib(run.peakBytes)).join(" / "),
      distinct(runs.map((run) => run.exceptionCode)),
      distinct(runs.map((run) => run.type)),
      distinct(runs.map((run) => run.refusal ?? "-")),
    ];
    lines.push(`| ${cells.join(" | ")} |`);
  }
  return lines.join("\n");
}

describe("given two tenants' attribution traces, read over a 60-day period and the window before it", () => {
  const fileStartedAt = performance.now();
  let harness: LangWatchQLClickHouseHarness;
  let executor: ClickHouseLangWatchQLExecutorRepository;
  let seedSeconds = Number.NaN;
  const measuring = {
    harness: () => harness,
    executor: () => executor,
    sqlOf,
    parameters: PARAMETERS,
    views: VIEWS,
    mainViews: MAIN_VIEWS,
  };
  const measurer = createMeasurer(measuring);
  const { measurements } = measurer;
  /** A separate cache, so units' raised-cap runs never mix with the 192 MiB ones. */
  const unitsMeasurer = createMeasurer(measuring);

  const measured = ({
    form,
    label,
    tenant,
  }: {
    form: Form;
    label: QueryLabel;
    tenant: TenantSeed;
  }) => measurer.measured({ form, label, tenant, runs: RUNS });

  beforeAll(async () => {
    harness = await startLangWatchQLClickHouse({
      suite: "attribution-widgets-memory",
      facts: "migrated",
      server: "native-when-configured",
    });
    await provisionAttributionViews({ harness, limits: LIMITS });
    seedSeconds = await seedAttributionTenants({
      harness,
      tenants: PERMANENT_TENANTS,
    });
    console.table({ seed: { seconds: Number(seedSeconds.toFixed(1)) } });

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
    for (const [capBytes, cached] of [
      [ATTRIBUTION_MEMORY_CAP_BYTES, measurements],
      [UNITS_MEASURE_CAP_BYTES, unitsMeasurer.measurements],
    ] as const) {
      for (const [key, pending] of cached) {
        const { form, label, tenant } = JSON.parse(key) as {
          form: Form;
          label: QueryLabel;
          tenant: TenantName;
        };
        const runs = await pending.catch(() => []);
        const sql = sqlOf({ form, label });
        const database = harness.names.database;
        const floored = floorLangWatchQLDedup({ sql, database, views: VIEWS }) !== sql;
        for (const [n, run] of runs.entries()) {
          const peakMiB = mib(run.peakBytes);
          rows.push({
            capMiB: mib(capBytes),
            form,
            label,
            tenant,
            run: n + 1,
            floored,
            peakMiB,
            ...run,
          });
        }
      }
    }
    console.table(rows);
    console.table({
      cap: {
        capBytes: ATTRIBUTION_MEMORY_CAP_BYTES,
        seedSeconds: Number(seedSeconds.toFixed(1)),
        fileSeconds: Number(((performance.now() - fileStartedAt) / 1000).toFixed(1)),
      },
    });
    await executor?.close();
    await harness?.stop();
  }, 120_000);

  /** The restricted identity's spill budget for GROUP BY, read as it. */
  const groupBySpill = async () => {
    const result = await executor.execute({
      sql:
        "SELECT toString(getSetting('max_bytes_before_external_group_by')) AS bytes, " +
        "toString(getSetting('max_bytes_ratio_before_external_group_by')) AS ratio",
      tenantCapability: TENANTS.LARGE.keyHash,
      projectIds: [TENANTS.LARGE.tenantId],
    });
    return result.rows;
  };

  it("runs the restricted identity at compatibility 25.10, four threads, the cap and the scaled spill budget", async () => {
    const result = await executor.execute({
      sql:
        "SELECT toString(getSetting('compatibility')) AS compatibility, " +
        "toString(getSetting('max_threads')) AS threads, " +
        "toString(getSetting('max_memory_usage')) AS cap",
      tenantCapability: TENANTS.LARGE.keyHash,
      projectIds: [TENANTS.LARGE.tenantId],
    });
    expect(result.rows).toEqual([
      { compatibility: "25.10", threads: "4", cap: String(ATTRIBUTION_MEMORY_CAP_BYTES) },
    ]);
    const [spill] = await groupBySpill();
    expect(spill?.bytes).toBe(String(LIMITS.maxBytesBeforeExternalGroupBy));
  });

  it(`seeds the two tenants within ${SEED_BUDGET_SECONDS} seconds`, () => {
    expect(seedSeconds).toBeLessThanOrEqual(SEED_BUDGET_SECONDS);
  });

  describe("when att-change/change is measured without spill", () => {
    beforeAll(async () => {
      await harness.applyAccessModel({
        views: VIEWS,
        sourceDatabase: harness.factDatabase,
        limits: LIMITS,
        profileOverrides: MEASURED_WITHOUT_SPILL,
      });
    }, 120_000);

    afterAll(async () => {
      await harness.applyAccessModel({
        views: VIEWS,
        sourceDatabase: harness.factDatabase,
        limits: LIMITS,
      });
    }, 120_000);

    it("runs the restricted identity with no GROUP BY spill", async () => {
      expect(await groupBySpill()).toEqual([{ bytes: "0", ratio: "0" }]);
    });

    describe("when main's att-change/change runs with and without 300 days of older history", () => {
      it.each([TENANTS.LARGE, TENANTS.BARE])(
        "answers on $name within the cap",
        async (tenant) => {
          const label = "att-change/change";
          const runs = await measured({ form: "main", label, tenant });
          expectAnswered({ runs, context: `main's ${label} on ${tenant.name}` });
        },
        CASE_TIMEOUT_MS,
      );
    });

    describe("when the catalogue's att-change/change runs on each tenant", () => {
      const label = "att-change/change";

      it(
        "answers on every tenant within the cap, its peaks printed beside main's",
        async () => {
          for (const tenant of [TENANTS.LARGE, TENANTS.BARE]) {
            const runs = await measured({ form: "catalogue", label, tenant });
            expectAnswered({ runs, context: `${label} on ${tenant.name}` });
          }
        },
        CASE_TIMEOUT_MS,
      );

      /** @scenario "att-change/change reads no more rows when the project has older history" */
      it(
        "reads within a tenth of the rows it reads on the tenant with no older history",
        async () => {
          const large = await measured({ form: "catalogue", label, tenant: TENANTS.LARGE });
          const bare = await measured({ form: "catalogue", label, tenant: TENANTS.BARE });
          expectAnswered({ runs: large, context: `${label} on LARGE` });
          expectAnswered({ runs: bare, context: `${label} on BARE` });
          expect(
            rowsDrift({ large, bare }),
            `${described(large)} against ${described(bare)}`,
          ).toBeLessThanOrEqual(HISTORY_TOLERANCE);
        },
        CASE_TIMEOUT_MS,
      );
    });
  });

  describe("when the tasks#1125 stock cost queries run on the tenant with older history", () => {
    it.each(COST_QUERIES)(
      "answers %s within the cap",
      async (label) => {
        const tenant = TENANTS.LARGE;
        const runs = await measurer.measured({ form: "catalogue", label, tenant, runs: 1 });
        expectAnswered({ runs, context: `${label} on LARGE` });
      },
      CASE_TIMEOUT_MS,
    );
  });

  /**
   * units runs under UNITS_LIMITS, a raised test cap, so its runs finish; production's cap is
   * unchanged. Tests run in order, so beforeAll's cap holds for all; afterAll restores LIMITS.
   * On LARGE the catalogue reads fewer rows than main.
   */
  describe("when the catalogue's att-change/units is measured under the raised test cap", () => {
    const label = "att-change/units";
    const unitsMeasured = ({ form, tenant }: { form: Form; tenant: TenantSeed }) =>
      unitsMeasurer.measured({ form, label, tenant, runs: RUNS });

    /** The restricted identity's own cap, read as it: the raised one, or the test fails. */
    const expectRaisedCap = async () => {
      const result = await executor.execute({
        sql: "SELECT toString(getSetting('max_memory_usage')) AS cap",
        tenantCapability: TENANTS.LARGE.keyHash,
        projectIds: [TENANTS.LARGE.tenantId],
      });
      expect(result.rows).toEqual([{ cap: String(UNITS_MEASURE_CAP_BYTES) }]);
    };

    beforeAll(async () => {
      await harness.applyAccessModel({
        views: VIEWS,
        sourceDatabase: harness.factDatabase,
        limits: UNITS_LIMITS,
      });
    }, 120_000);

    afterAll(async () => {
      await harness.applyAccessModel({
        views: VIEWS,
        sourceDatabase: harness.factDatabase,
        limits: LIMITS,
      });
    }, 120_000);

    /** @scenario "att-change/units reads no more rows when the project has older history" */
    it(
      "reads within a tenth of the rows it reads on the tenant with no older history",
      async () => {
        await expectRaisedCap();
        const large = await unitsMeasured({ form: "catalogue", tenant: TENANTS.LARGE });
        const bare = await unitsMeasured({ form: "catalogue", tenant: TENANTS.BARE });
        expectAnswered({ runs: large, context: `${label} on LARGE` });
        expectAnswered({ runs: bare, context: `${label} on BARE` });
        expect(
          rowsDrift({ large, bare }),
          `${described(large)} against ${described(bare)}`,
        ).toBeLessThanOrEqual(HISTORY_TOLERANCE);
      },
      CASE_TIMEOUT_MS,
    );

    it(
      "reads fewer rows than main's att-change/units on the tenant with older history",
      async () => {
        await expectRaisedCap();
        const catalogue = await unitsMeasured({ form: "catalogue", tenant: TENANTS.LARGE });
        const main = await unitsMeasured({ form: "main", tenant: TENANTS.LARGE });
        expectAnswered({ runs: catalogue, context: `${label} on LARGE` });
        expectAnswered({ runs: main, context: `main's ${label} on LARGE` });
        console.log(`catalogue: ${described(catalogue)}`);
        console.log(`main: ${described(main)}`);
        const context = `${described(catalogue)} against main ${described(main)}`;
        const catalogueMaxRows = Math.max(...catalogue.map((run) => run.rowsRead));
        const mainMinRows = Math.min(...main.map((run) => run.rowsRead));
        expect(catalogueMaxRows, context).toBeLessThan(mainMinRows);
      },
      CASE_TIMEOUT_MS,
    );
  });

  describe.skipIf(!SWEEP)("when older history grows to 4M traces, the window fixed", () => {
    const label = "att-change/change";
    const swept: (SweepCase & { pending: Promise<Run[]> })[] = [];
    let sweepSeedSeconds = Number.NaN;

    /** att-change/change as the file measures it, the others once; each kept for the table. */
    const sweepMeasured = (row: SweepCase) => {
      const pending = row.label === label ? measured(row) : measurer.measured({ ...row, runs: 1 });
      if (!swept.some((known) => known.pending === pending)) swept.push({ ...row, pending });
      return pending;
    };

    beforeAll(
      async () => {
        sweepSeedSeconds = await seedAttributionTenants({
          harness,
          tenants: SWEEP_ONLY_TENANTS,
        });
      },
      2 * SWEEP_SEED_BUDGET_SECONDS * 1000,
    );

    afterAll(async () => {
      const rows: SweepRow[] = [];
      for (const { pending, ...row } of swept) {
        rows.push({ ...row, runs: await pending.catch(() => []) });
      }
      const seconds = Number(sweepSeedSeconds.toFixed(1));
      console.log(
        `\nAttribution memory sweep: cap ${mib(ATTRIBUTION_MEMORY_CAP_BYTES)} MiB, ` +
          `window 250,000 traces, sweep seed ${seconds} s\n\n${sweepTable(rows)}\n`,
      );
    }, 120_000);

    it(`seeds the two larger histories within ${SWEEP_SEED_BUDGET_SECONDS} seconds`, () => {
      expect(sweepSeedSeconds).toBeLessThanOrEqual(SWEEP_SEED_BUDGET_SECONDS);
    });

    it(
      "refuses main's form with code 241 at the largest history",
      async () => {
        for (const tenant of SWEEP_TENANTS) {
          await sweepMeasured({ form: "main", label, tenant });
        }
        const runs = await sweepMeasured({ form: "main", label, tenant: TENANTS.HISTORY_4000K });
        for (const run of runs) {
          expect(run.exceptionCode, described(runs)).toBe(MEMORY_LIMIT_EXCEEDED);
        }
      },
      SWEEP_CASE_TIMEOUT_MS,
    );

    it(
      "answers the new form at every history size",
      async () => {
        for (const tenant of SWEEP_TENANTS) {
          const runs = await sweepMeasured({ form: "catalogue", label, tenant });
          expectAnswered({ runs, context: `${label} on ${tenant.name}` });
        }
      },
      SWEEP_CASE_TIMEOUT_MS,
    );

    it(
      "keeps the new form within a tenth of no older history at every size, lowest of three",
      async () => {
        const bare = await sweepMeasured({ form: "catalogue", label, tenant: TENANTS.BARE });
        expectAnswered({ runs: bare, context: `${label} on BARE` });
        for (const tenant of SWEEP_TENANTS) {
          const runs = await sweepMeasured({ form: "catalogue", label, tenant });
          expectAnswered({ runs, context: `${label} on ${tenant.name}` });
          const drift = Math.abs(lowest(runs) - lowest(bare)) / lowest(bare);
          const context = `${tenant.name}: ${described(runs)} against ${described(bare)}`;
          expect(drift, context).toBeLessThanOrEqual(HISTORY_TOLERANCE);
        }
      },
      SWEEP_CASE_TIMEOUT_MS,
    );

    it(
      "records att-table/passRates main against new, and main's att-change/units, on LARGE",
      async () => {
        const cases = [
          { label: "att-table/passRates", form: "main" },
          { label: "att-table/passRates", form: "catalogue" },
          { label: "att-change/units", form: "main" },
        ] as const;
        for (const row of cases) {
          const runs = await sweepMeasured({ ...row, tenant: TENANTS.LARGE });
          expect(runs, `${row.form}'s ${row.label}`).toHaveLength(1);
        }
      },
      SWEEP_CASE_TIMEOUT_MS,
    );
  });
});
