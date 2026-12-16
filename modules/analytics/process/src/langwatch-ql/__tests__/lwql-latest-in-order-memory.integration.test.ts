/**
 * @vitest-environment node
 * Small reads over a long history: traces by LIMIT 1 BY and by FINAL, trace_metrics, coding events.
 * @see modules/analytics/specs/lwql-latest-in-order-memory.feature
 */
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ClickHouseLangWatchQLExecutorRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-executor.repository.ts";
import {
  LangWatchQLExecutorRepository,
  type LangWatchQLExecutionRequest,
  type LangWatchQLExecutionResult,
} from "../../repositories/langwatch-ql-executor.repository.ts";
import { lwqlLogComment } from "../../rules/langwatch-ql-tenant-capability.rules.ts";
import { LangWatchQLFlooredReadService } from "../../services/langwatch-ql-floored-read.service.ts";
import {
  described,
  expectAnswered,
  median,
  mib,
  readQueryLogRun,
  type Run,
} from "./attribution-widgets-measurement.ts";
import {
  type LangWatchQLClickHouseHarness,
  selectRows,
  startLangWatchQLClickHouse,
} from "./lwql-clickhouse-harness.ts";
import { readingFinalTwins } from "./lwql-final-twins.ts";
import {
  HISTORY_DAYS,
  HISTORY_ROWS,
  latestAgentOf,
  latestCostOf,
  latestDurationOf,
  type LongHistoryTenant,
  longHistoryTenant,
  mapLongHistoryTenant,
  PAYLOAD_BYTES,
  provisionLongHistoryViews,
  RECENT_ROWS,
  recordIdOf,
  seedLongHistory,
  TENANT,
  traceIdOf,
  VIEWS,
  VIEWS_WITH_TRACES_AS_WRITTEN,
} from "./lwql-latest-in-order-memory-seed.ts";

const flooredRead = LangWatchQLFlooredReadService.create();

/** Runs of each read; the comparisons read their median peak. */
const RUNS = 3;
const CASE_TIMEOUT_MS = 120_000;
/** Each seeded row is written twice (lwql-latest-in-order-memory-seed.ts). */
const VERSIONS_PER_ROW = 2;
/** Made once per file run: system.query_log persists in a reused container. */
const INVOCATION = randomUUID().replaceAll("-", "");

const TRACE_SCALAR_READ = (view: string) =>
  `SELECT TraceId, TotalDurationMs FROM ${view} WHERE OccurredAt > now() - INTERVAL 1 DAY LIMIT 100`;
/** The prod repro's shape: one key of the Attributes map, which trace_metrics withholds. */
const TRACE_ATTRIBUTE_READ =
  "SELECT TraceId, Attributes['laze.agent.name'] AS Agent FROM traces " +
  "WHERE OccurredAt > now() - INTERVAL 1 DAY LIMIT 100";
const CODING_SCALAR_READ =
  "SELECT RecordId, CostUsd FROM coding_session_events " +
  "WHERE TimeUnixMs > now() - INTERVAL 1 DAY LIMIT 100";
const CODING_ATTRIBUTE_READ =
  "SELECT RecordId, Attributes['laze.agent.name'] AS Agent FROM coding_session_events " +
  "WHERE TimeUnixMs > now() - INTERVAL 1 DAY LIMIT 100";

type Row = Record<string, unknown>;
/** What a read must return: the latest version of each recent row, sorted by `key`. */
type Expected = { key: string; pick: (row: Row) => Row; rows: Row[] };

const RECENT = [...Array(RECENT_ROWS).keys()];
/** JSON quotes a 64-bit integer, so numbers are compared as numbers. */
const TRACE_SCALAR: Expected = {
  key: "TraceId",
  pick: (row) => ({ TraceId: row.TraceId, TotalDurationMs: Number(row.TotalDurationMs) }),
  rows: RECENT.map((t) => ({ TraceId: traceIdOf(t), TotalDurationMs: latestDurationOf(t) })),
};
const TRACE_ATTRIBUTE: Expected = {
  key: "TraceId",
  pick: (row) => ({ TraceId: row.TraceId, Agent: row.Agent }),
  rows: RECENT.map((t) => ({ TraceId: traceIdOf(t), Agent: latestAgentOf(t) })),
};
const CODING_SCALAR: Expected = {
  key: "RecordId",
  pick: (row) => ({ RecordId: row.RecordId, CostUsd: Number(row.CostUsd) }),
  rows: RECENT.map((t) => ({ RecordId: recordIdOf(t), CostUsd: latestCostOf(t) })),
};
const CODING_ATTRIBUTE: Expected = {
  key: "RecordId",
  pick: (row) => ({ RecordId: row.RecordId, Agent: row.Agent }),
  rows: RECENT.map((t) => ({ RecordId: recordIdOf(t), Agent: latestAgentOf(t) })),
};

/** The tenant whose history runs twice as far back at the same density, read the same way. */
const DOUBLED = longHistoryTenant("latest-in-order-memory-2x");
const TRACE_SCALAR_2X: Expected = {
  ...TRACE_SCALAR,
  rows: RECENT.map((t) => ({
    TraceId: traceIdOf(t, DOUBLED.tenantId),
    TotalDurationMs: latestDurationOf(t),
  })),
};
const TRACE_ATTRIBUTE_2X: Expected = {
  ...TRACE_ATTRIBUTE,
  rows: RECENT.map((t) => ({ TraceId: traceIdOf(t, DOUBLED.tenantId), Agent: latestAgentOf(t) })),
};

/**
 * A read's SQL as the caller writes it, given the FINAL twins' database, and its answer; sent
 * with traces as written, not to its always-on keyed floor, when `tracesAsWritten`, as `tenant`
 * (the shared seed's if absent).
 */
type Read = {
  sql: (twins: string) => string;
  expected: Expected;
  tracesAsWritten?: boolean;
  tenant?: LongHistoryTenant;
};

/** The FINAL reads name the `traces` twin; the rest are sent as the user writes them. */
const READS = {
  "traces (LIMIT 1 BY), scalar": {
    sql: () => TRACE_SCALAR_READ("traces"),
    expected: TRACE_SCALAR,
    tracesAsWritten: true,
  },
  "traces (FINAL), scalar": {
    sql: (twins: string) =>
      readingFinalTwins({ sql: TRACE_SCALAR_READ("traces"), database: twins }),
    expected: TRACE_SCALAR,
  },
  "trace_metrics, scalar": {
    sql: () => TRACE_SCALAR_READ("trace_metrics"),
    expected: TRACE_SCALAR,
  },
  "traces (LIMIT 1 BY), attribute": {
    sql: () => TRACE_ATTRIBUTE_READ,
    expected: TRACE_ATTRIBUTE,
    tracesAsWritten: true,
  },
  "traces (FINAL), attribute": {
    sql: (twins: string) => readingFinalTwins({ sql: TRACE_ATTRIBUTE_READ, database: twins }),
    expected: TRACE_ATTRIBUTE,
  },
  "traces (keyed floor), scalar": {
    sql: () => TRACE_SCALAR_READ("traces"),
    expected: TRACE_SCALAR,
  },
  "traces (keyed floor), attribute": {
    sql: () => TRACE_ATTRIBUTE_READ,
    expected: TRACE_ATTRIBUTE,
  },
  "traces (keyed floor, 2x history), scalar": {
    sql: () => TRACE_SCALAR_READ("traces"),
    expected: TRACE_SCALAR_2X,
    tenant: DOUBLED,
  },
  "traces (keyed floor, 2x history), attribute": {
    sql: () => TRACE_ATTRIBUTE_READ,
    expected: TRACE_ATTRIBUTE_2X,
    tenant: DOUBLED,
  },
  "coding_session_events, scalar": { sql: () => CODING_SCALAR_READ, expected: CODING_SCALAR },
  "coding_session_events, attribute": {
    sql: () => CODING_ATTRIBUTE_READ,
    expected: CODING_ATTRIBUTE,
  },
} as const satisfies Record<string, Read>;
type ReadLabel = keyof typeof READS;
const readOf = (label: ReadLabel): Read => READS[label];

const LABELS = Object.keys(READS) as ReadLabel[];
const TRACE_READS = LABELS.filter((label) => !label.startsWith("coding_session_events"));
const CODING_READS = LABELS.filter((label) => label.startsWith("coding_session_events"));

/**
 * Each one-day question on traces as shipped, against a read of it that the
 * history does not cost.
 */
const COMPARISONS: readonly { shipped: ReadLabel; against: ReadLabel }[] = [
  { shipped: "traces (LIMIT 1 BY), scalar", against: "traces (FINAL), scalar" },
  { shipped: "traces (LIMIT 1 BY), attribute", against: "traces (FINAL), attribute" },
  { shipped: "traces (LIMIT 1 BY), scalar", against: "trace_metrics, scalar" },
];

const medianRowsRead = (runs: readonly Run[]): number =>
  runs.map((run) => run.rowsRead).toSorted((a, b) => a - b)[Math.floor(runs.length / 2)] ?? 0;
const medianBytesRead = (runs: readonly Run[]): number =>
  runs.map((run) => run.bytesRead).toSorted((a, b) => a - b)[Math.floor(runs.length / 2)] ?? 0;

/**
 * A bar `ratio` times a measured peak, never tighter than 8 MiB above it, over the peaks
 * ADR-006's 2026-12-11 amendment records under Measured.
 */
const allowed = (peak: number, ratio: number) => Math.max(peak * ratio, peak + 8 * 2 ** 20);

/**
 * Each question through the keyed floor: as the shared tenant, as the tenant with twice the
 * history, and the same read sent as written. `bytesBelow`: the share of the as-written read's
 * bytes the floor must stay under; a scalar read is mostly the key columns the key check reads.
 */
const KEYED_READS = [
  {
    question: "scalar",
    keyed: "traces (keyed floor), scalar",
    doubled: "traces (keyed floor, 2x history), scalar",
    asWritten: "traces (LIMIT 1 BY), scalar",
    bytesBelow: 1,
  },
  {
    question: "attribute",
    keyed: "traces (keyed floor), attribute",
    doubled: "traces (keyed floor, 2x history), attribute",
    asWritten: "traces (LIMIT 1 BY), attribute",
    bytesBelow: 0.5,
  },
] as const satisfies readonly {
  question: string;
  keyed: ReadLabel;
  doubled: ReadLabel;
  asWritten: ReadLabel;
  bytesBelow: number;
}[];

/** Keeps each statement it was handed, then runs it on the shipped executor. */
class RecordingExecutor extends LangWatchQLExecutorRepository {
  readonly sent: string[] = [];

  constructor(private readonly executor: LangWatchQLExecutorRepository) {
    super();
  }

  execute(request: LangWatchQLExecutionRequest): Promise<LangWatchQLExecutionResult> {
    this.sent.push(request.sql);
    return this.executor.execute(request);
  }
}

/**
 * Peak memory wobbles run to run; once #10227 lands the two sides sit within it.
 * Rows read is exact.
 */
const PEAK_NOISE_FACTOR = 1.1;

const sortedBy = ({ key, rows }: { key: string; rows: readonly Row[] }) =>
  rows.toSorted((a, b) => String(a[key]).localeCompare(String(b[key])));

type Measured = { runs: Run[]; rows: readonly Row[] | undefined; sent: readonly string[] };

describe("given a project with six months of traces and coding-agent events, each written twice with KB payloads", () => {
  let harness: LangWatchQLClickHouseHarness;
  let executor: ClickHouseLangWatchQLExecutorRepository;
  let finalTwins: string;
  let seedSeconds = Number.NaN;
  let doubledSeedSeconds = Number.NaN;
  let runCount = 0;
  const measurements = new Map<ReadLabel, Promise<Measured>>();

  /** One run as the service sends it: the floored read and the shipped executor, as the tenant. */
  async function runOnce(
    label: ReadLabel,
  ): Promise<{ run: Run; rows: readonly Row[] | undefined; sent: readonly string[] }> {
    runCount += 1;
    const { tenant = TENANT, tracesAsWritten = false } = readOf(label);
    const projectIds = [`${tenant.tenantId}-${INVOCATION}-run-${runCount}`];
    const recording = new RecordingExecutor(executor);
    let rows: readonly Row[] | undefined;
    let refusal: string | undefined;
    try {
      const result = await flooredRead.execute({
        executor: recording,
        request: {
          sql: readOf(label).sql(finalTwins),
          tenantCapability: tenant.keyHash,
          projectIds,
        },
        database: harness.names.database,
        views: tracesAsWritten ? VIEWS_WITH_TRACES_AS_WRITTEN : VIEWS,
      });
      rows = result.rows;
    } catch (error) {
      refusal = String((error as { code?: unknown } | null)?.code ?? error);
    }
    const run = await readQueryLogRun({ harness, comment: lwqlLogComment({ projectIds }) });
    return { run: refusal === undefined ? run : { ...run, refusal }, rows, sent: recording.sent };
  }

  /** Each read runs RUNS times a file run, shared by every test; the first run's rows are kept. */
  function measured(label: ReadLabel): Promise<Measured> {
    const known = measurements.get(label);
    if (known) return known;
    const pending = (async () => {
      const runs: Run[] = [];
      let rows: readonly Row[] | undefined;
      let sent: readonly string[] = [];
      for (let n = 0; n < RUNS; n++) {
        const result = await runOnce(label);
        runs.push(result.run);
        rows ??= result.rows;
        sent = result.sent;
      }
      return { runs, rows, sent };
    })();
    measurements.set(label, pending);
    return pending;
  }

  /** Asserts a read answered and returned the latest version of each expected row. */
  async function expectLatestVersions({ label }: { label: ReadLabel }): Promise<void> {
    const { runs, rows } = await measured(label);
    expectAnswered({ runs, context: label });
    const { key, pick, rows: expected } = readOf(label).expected;
    expect(sortedBy({ key, rows: (rows ?? []).map(pick) })).toEqual(
      sortedBy({ key, rows: expected }),
    );
  }

  beforeAll(async () => {
    harness = await startLangWatchQLClickHouse({
      suite: "latest-in-order-memory",
      facts: "migrated",
    });
    finalTwins = await provisionLongHistoryViews({ harness });
    await mapLongHistoryTenant({ harness, tenant: DOUBLED });
    // The tenants' seeds write different rows, each insert its own parts, so they run side by side.
    [seedSeconds, doubledSeedSeconds] = await Promise.all([
      seedLongHistory({ harness }),
      seedLongHistory({
        harness,
        tenantId: DOUBLED.tenantId,
        historyRows: 2 * HISTORY_ROWS,
        historyDays: 2 * HISTORY_DAYS,
        tables: ["trace_summaries"],
      }),
    ]);
    executor = ClickHouseLangWatchQLExecutorRepository.create({
      connection: {
        ...harness.restrictedConnection(),
        database: harness.names.database,
        tenantSetting: harness.names.tenantSetting,
      },
    });
  }, 600_000);

  afterAll(async () => {
    const table: Record<string, unknown>[] = [];
    for (const [label, pending] of measurements) {
      const { runs } = await pending.catch(() => ({ runs: [] as Run[] }));
      table.push({
        read: label,
        medianPeakMiB: mib(median(runs)),
        peakMiBPerRun: runs.map((run) => mib(run.peakBytes)).join(" / "),
        readRows: runs.map((run) => run.rowsRead).join(" / "),
        readMiB: runs.map((run) => mib(run.bytesRead)).join(" / "),
        durationMs: runs.map((run) => run.durationMs).join(" / "),
        exceptionCode: [...new Set(runs.map((run) => run.exceptionCode))].join(", "),
      });
    }
    console.table(table);
    console.table({
      seed: {
        seconds: Number(seedSeconds.toFixed(1)),
        historyRows: HISTORY_ROWS,
        recentRows: RECENT_ROWS,
        versionsPerRow: 2,
        payloadBytes: PAYLOAD_BYTES,
        historyDays: HISTORY_DAYS,
      },
      doubled: {
        seconds: Number(doubledSeedSeconds.toFixed(1)),
        historyRows: 2 * HISTORY_ROWS,
        historyDays: 2 * HISTORY_DAYS,
        recentRows: RECENT_ROWS,
        versionsPerRow: 2,
        payloadBytes: PAYLOAD_BYTES,
      },
    });
    await executor?.close();
    await harness?.stop();
  }, 120_000);

  describe("when one day of traces is read as provisioned, with FINAL and from trace_metrics", () => {
    /** @scenario "Small reads on traces as provisioned, with FINAL and on trace_metrics are measured over a long history" */
    it.each(TRACE_READS)(
      "%s returns the latest version of each recent trace",
      (label) => expectLatestVersions({ label }),
      CASE_TIMEOUT_MS,
    );

    /** @scenario "Small reads on traces as provisioned, with FINAL and on trace_metrics are measured over a long history" */
    it.each(COMPARISONS)(
      "answers both $shipped and $against within the cap, so comparing them measures something",
      async ({ shipped, against }) => {
        expectAnswered({ runs: (await measured(shipped)).runs, context: shipped });
        expectAnswered({ runs: (await measured(against)).runs, context: against });
      },
      CASE_TIMEOUT_MS,
    );

    // langwatch/langwatch#10227 AC1, failing today: the fix flips `it.fails` to `it`. `it.fails`
    // passes on any throw, so the answered guard lives in the plain test above. A loop, not
    // `it.fails.each`: the feature-parity binder accepts one member after `it`.
    for (const { shipped, against } of COMPARISONS) {
      /** @scenario "A small read on traces as provisioned costs no more than FINAL or trace_metrics over a long history" */
      it.fails(
        `reads no more rows and peaks no more than 10% higher on ${shipped} than on ${against}, median of three`,
        async () => {
          const asShipped = (await measured(shipped)).runs;
          const baseline = (await measured(against)).runs;
          const context = `${shipped} ${described(asShipped)} against ${against} ${described(baseline)}`;
          expect(medianRowsRead(asShipped), context).toBeLessThanOrEqual(medianRowsRead(baseline));
          expect(median(asShipped), context).toBeLessThanOrEqual(
            median(baseline) * PEAK_NOISE_FACTOR,
          );
        },
        CASE_TIMEOUT_MS,
      );
    }
  });

  describe("when one day of traces is read through the keyed floor", () => {
    /** Uncompressed bytes a row of the key and time columns holds, from the parts on disk. */
    async function keyAndTimeBytesPerRow(): Promise<number> {
      const columns = await selectRows<{ bytes: string; rows: string }>(
        harness.admin,
        "SELECT sum(column_data_uncompressed_bytes) AS bytes, sum(rows) AS rows " +
          `FROM system.parts_columns WHERE database = '${harness.factDatabase}' ` +
          "AND table = 'trace_summaries' AND active " +
          "AND column IN ('TenantId', 'TraceId', 'OccurredAt') GROUP BY column",
      );
      return columns.reduce((total, { bytes, rows }) => total + Number(bytes) / Number(rows), 0);
    }

    /** @scenario "A small read on traces through the keyed floor costs its window, not its history" */
    it.each(KEYED_READS)(
      "sends the $question read to traces__floor and reads under $bytesBelow of the bytes it reads as written",
      async ({ keyed, asWritten, bytesBelow }) => {
        const floored = await measured(keyed);
        const written = await measured(asWritten);
        const context = `${keyed} ${described(floored.runs)} against ${asWritten} ${described(written.runs)}`;

        expect(floored.sent.at(-1), context).toContain("traces__floor(lwql_floor = ");
        expect(written.sent.at(-1), context).not.toContain("__floor");
        expect(medianBytesRead(floored.runs), context).toBeLessThan(
          medianBytesRead(written.runs) * bytesBelow,
        );
      },
      CASE_TIMEOUT_MS,
    );

    /** @scenario "A small read on traces through the keyed floor costs its window, not its history" */
    it.each(KEYED_READS)(
      "keeps the $question read's peak within 1.25x and its added bytes to the key and time columns at twice the history",
      async ({ keyed, doubled }) => {
        const once = (await measured(keyed)).runs;
        const twice = (await measured(doubled)).runs;
        expectAnswered({ runs: twice, context: doubled });
        const addedKeyAndTime = VERSIONS_PER_ROW * HISTORY_ROWS * (await keyAndTimeBytesPerRow());
        const growth = medianBytesRead(twice) - medianBytesRead(once);
        const context =
          `${keyed} ${described(once)} against ${doubled} ${described(twice)}; ` +
          `bytes read grew ${growth}, the added history's key and time columns hold ${Math.round(addedKeyAndTime)}`;

        expect(median(twice), context).toBeLessThanOrEqual(allowed(median(once), 1.25));
        expect(growth, context).toBeLessThanOrEqual(addedKeyAndTime * 1.1);
      },
      CASE_TIMEOUT_MS,
    );
  });

  describe("when one day of coding_session_events is read", () => {
    /** @scenario "A small recent read on coding_session_events returns the latest versions over a long history" */
    it.each(CODING_READS)(
      "%s returns the latest version of each recent event",
      (label) => expectLatestVersions({ label }),
      CASE_TIMEOUT_MS,
    );
  });
});
