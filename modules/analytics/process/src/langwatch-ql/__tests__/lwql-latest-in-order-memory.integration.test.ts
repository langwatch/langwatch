/**
 * @vitest-environment node
 * Small reads over a long history: traces by LIMIT 1 BY and by FINAL, trace_metrics, coding events.
 * @see modules/analytics/specs/lwql-latest-in-order-memory.feature
 */
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ClickHouseLangWatchQLExecutorRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-executor.repository.ts";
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
  startLangWatchQLClickHouse,
} from "./lwql-clickhouse-harness.ts";
import { readingFinalTwins } from "./lwql-final-twins.ts";
import {
  HISTORY_ROWS,
  latestAgentOf,
  latestCostOf,
  latestDurationOf,
  PAYLOAD_BYTES,
  provisionLongHistoryViews,
  RECENT_ROWS,
  recordIdOf,
  seedLongHistory,
  TENANT,
  traceIdOf,
  VIEWS,
} from "./lwql-latest-in-order-memory-seed.ts";

const flooredRead = LangWatchQLFlooredReadService.create();

/** Runs of each read; the comparisons read their median peak. */
const RUNS = 3;
const CASE_TIMEOUT_MS = 120_000;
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

/** A read's SQL as the caller writes it, given the FINAL twins' database, and its answer. */
type Read = { sql: (twins: string) => string; expected: Expected };

/** The FINAL reads name the `traces` twin; the rest are sent as the user writes them. */
const READS = {
  "traces (LIMIT 1 BY), scalar": { sql: () => TRACE_SCALAR_READ("traces"), expected: TRACE_SCALAR },
  "traces (FINAL), scalar": {
    sql: (twins: string) =>
      readingFinalTwins({ sql: TRACE_SCALAR_READ("traces"), database: twins }),
    expected: TRACE_SCALAR,
  },
  "trace_metrics, scalar": {
    sql: () => TRACE_SCALAR_READ("trace_metrics"),
    expected: TRACE_SCALAR,
  },
  "traces (LIMIT 1 BY), attribute": { sql: () => TRACE_ATTRIBUTE_READ, expected: TRACE_ATTRIBUTE },
  "traces (FINAL), attribute": {
    sql: (twins: string) => readingFinalTwins({ sql: TRACE_ATTRIBUTE_READ, database: twins }),
    expected: TRACE_ATTRIBUTE,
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

const sortedBy = (key: string, rows: readonly Row[]) =>
  rows.toSorted((a, b) => String(a[key]).localeCompare(String(b[key])));

type Measured = { runs: Run[]; rows: readonly Row[] | undefined };

describe("given a project with six months of traces and coding-agent events, each written twice with KB payloads", () => {
  let harness: LangWatchQLClickHouseHarness;
  let executor: ClickHouseLangWatchQLExecutorRepository;
  let finalTwins: string;
  let seedSeconds = Number.NaN;
  let runCount = 0;
  const measurements = new Map<ReadLabel, Promise<Measured>>();

  /** One run as the service sends it: the floored read and the shipped executor, as the tenant. */
  async function runOnce(
    label: ReadLabel,
  ): Promise<{ run: Run; rows: readonly Row[] | undefined }> {
    runCount += 1;
    const projectIds = [`${TENANT.tenantId}-${INVOCATION}-run-${runCount}`];
    let rows: readonly Row[] | undefined;
    let refusal: string | undefined;
    try {
      const result = await flooredRead.execute({
        executor,
        request: {
          sql: readOf(label).sql(finalTwins),
          tenantCapability: TENANT.keyHash,
          projectIds,
        },
        database: harness.names.database,
        views: VIEWS,
      });
      rows = result.rows;
    } catch (error) {
      refusal = String((error as { code?: unknown } | null)?.code ?? error);
    }
    const run = await readQueryLogRun({ harness, comment: lwqlLogComment({ projectIds }) });
    return { run: refusal === undefined ? run : { ...run, refusal }, rows };
  }

  /** Each read runs RUNS times a file run, shared by every test; the first run's rows are kept. */
  function measured(label: ReadLabel): Promise<Measured> {
    const known = measurements.get(label);
    if (known) return known;
    const pending = (async () => {
      const runs: Run[] = [];
      let rows: readonly Row[] | undefined;
      for (let n = 0; n < RUNS; n++) {
        const result = await runOnce(label);
        runs.push(result.run);
        rows ??= result.rows;
      }
      return { runs, rows };
    })();
    measurements.set(label, pending);
    return pending;
  }

  beforeAll(async () => {
    harness = await startLangWatchQLClickHouse({
      suite: "latest-in-order-memory",
      facts: "migrated",
    });
    finalTwins = await provisionLongHistoryViews({ harness });
    seedSeconds = await seedLongHistory({ harness });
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
      },
    });
    await executor?.close();
    await harness?.stop();
  }, 120_000);

  describe("when one day of traces is read as provisioned, with FINAL and from trace_metrics", () => {
    /** @scenario "Small reads on latest-in-order views cost more than FINAL or trace_metrics over a long history" */
    it.each(TRACE_READS)(
      "%s returns the latest version of each recent trace",
      async (label) => {
        const { runs, rows } = await measured(label);
        expectAnswered({ runs, context: label });
        const { key, pick, rows: expected } = readOf(label).expected;
        expect(sortedBy(key, (rows ?? []).map(pick))).toEqual(sortedBy(key, expected));
      },
      CASE_TIMEOUT_MS,
    );

    /** @scenario "Small reads on latest-in-order views cost more than FINAL or trace_metrics over a long history" */
    it.each(["scalar", "attribute"] as const)(
      "peaks lower with FINAL than with LIMIT 1 BY on the %s read, median of three",
      async (question) => {
        const latest = await measured(`traces (LIMIT 1 BY), ${question}`);
        const final = await measured(`traces (FINAL), ${question}`);
        expect(
          median(final.runs),
          `FINAL ${described(final.runs)} against LIMIT 1 BY ${described(latest.runs)}`,
        ).toBeLessThan(median(latest.runs));
      },
      CASE_TIMEOUT_MS,
    );

    /** @scenario "Small reads on latest-in-order views cost more than FINAL or trace_metrics over a long history" */
    it(
      "peaks lower on trace_metrics than on traces with LIMIT 1 BY, median of three",
      async () => {
        const latest = await measured("traces (LIMIT 1 BY), scalar");
        const metrics = await measured("trace_metrics, scalar");
        expect(
          median(metrics.runs),
          `trace_metrics ${described(metrics.runs)} against LIMIT 1 BY ${described(latest.runs)}`,
        ).toBeLessThan(median(latest.runs));
      },
      CASE_TIMEOUT_MS,
    );
  });

  describe("when one day of coding_session_events is read", () => {
    /** @scenario "A small recent read on coding_session_events returns the latest versions over a long history" */
    it.each(CODING_READS)(
      "%s returns the latest version of each recent event",
      async (label) => {
        const { runs, rows } = await measured(label);
        expectAnswered({ runs, context: label });
        const { key, pick, rows: expected } = readOf(label).expected;
        expect(sortedBy(key, (rows ?? []).map(pick))).toEqual(sortedBy(key, expected));
      },
      CASE_TIMEOUT_MS,
    );
  });
});
