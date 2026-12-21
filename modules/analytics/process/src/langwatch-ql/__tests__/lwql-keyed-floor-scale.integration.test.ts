/**
 * @vitest-environment node
 * A 30-day read of one Attributes key on traces, over a history long enough that the view as
 * written is refused at the shipped 1 GB cap: through the keyed floor it answers, with the
 * view's own rows. Measured as the service sends it, under the shipped limits.
 * @see modules/analytics/specs/lwql-latest-in-order-memory.feature
 * @see modules/analytics/adrs/006-stock-widget-views-latest-in-order.md
 */
import { randomUUID } from "node:crypto";

import { DEFAULT_LWQL_RESOURCE_LIMITS } from "@langwatch/analytics-contract/langwatch-ql-limits";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ClickHouseLangWatchQLExecutorRepository } from "../../repositories/clickhouse/clickhouse.langwatch-ql-executor.repository.ts";
import { lwqlLogComment } from "../../rules/langwatch-ql-tenant-capability.rules.ts";
import { LangWatchQLFlooredReadService } from "../../services/langwatch-ql-floored-read.service.ts";
import {
  described,
  median,
  MEMORY_LIMIT_EXCEEDED,
  mib,
  readQueryLogRun,
  type Run,
} from "./attribution-widgets-measurement.ts";
import {
  type LangWatchQLClickHouseHarness,
  selectRows,
  startLangWatchQLClickHouse,
} from "./lwql-clickhouse-harness.ts";
import {
  HISTORY_DAYS,
  HISTORY_ROWS,
  PAYLOAD_BYTES,
  provisionLongHistoryViews,
  RECENT_ROWS,
  seedLongHistory,
  TENANT,
  VIEWS,
  VIEWS_WITH_TRACES_AS_WRITTEN,
} from "./lwql-latest-in-order-memory-seed.ts";

const flooredRead = LangWatchQLFlooredReadService.create();

/** Four times the shared seed's history: the view as written passes the cap reading it. */
const SCALE_HISTORY_ROWS = 4 * HISTORY_ROWS;
const RUNS = 3;
const CASE_TIMEOUT_MS = 300_000;
const INVOCATION = randomUUID().replaceAll("-", "");
const CAP = DEFAULT_LWQL_RESOURCE_LIMITS.maxMemoryUsageBytes;

/** The prod repro's question over 30 days, grouped so the answer stays under the row cap. */
const THIRTY_DAY_ATTRIBUTE_READ =
  "SELECT Attributes['laze.agent.name'] AS Agent, count() AS n FROM traces " +
  "WHERE OccurredAt >= now() - INTERVAL 30 DAY GROUP BY Agent";

type Measured = { runs: Run[]; refusals: string[] };

describe("given a project whose traces history is four times the shared long-history seed", () => {
  let harness: LangWatchQLClickHouseHarness;
  let executor: ClickHouseLangWatchQLExecutorRepository;
  let seedSeconds = Number.NaN;
  let runCount = 0;
  const measurements = new Map<"as written" | "keyed floor", Promise<Measured>>();
  const compared: Record<string, number>[] = [];

  function measured(form: "as written" | "keyed floor"): Promise<Measured> {
    const known = measurements.get(form);
    if (known) return known;
    const pending = (async () => {
      const runs: Run[] = [];
      const refusals: string[] = [];
      for (let n = 0; n < RUNS; n++) {
        runCount += 1;
        const projectIds = [`${TENANT.tenantId}-scale-${INVOCATION}-run-${runCount}`];
        try {
          await flooredRead.execute({
            executor,
            request: {
              sql: THIRTY_DAY_ATTRIBUTE_READ,
              tenantCapability: TENANT.keyHash,
              projectIds,
            },
            database: harness.names.database,
            views: form === "keyed floor" ? VIEWS : VIEWS_WITH_TRACES_AS_WRITTEN,
          });
        } catch (error) {
          refusals.push(String((error as { code?: unknown } | null)?.code ?? error));
        }
        runs.push(await readQueryLogRun({ harness, comment: lwqlLogComment({ projectIds }) }));
      }
      return { runs, refusals };
    })();
    measurements.set(form, pending);
    return pending;
  }

  beforeAll(async () => {
    harness = await startLangWatchQLClickHouse({
      suite: "keyed-floor-scale",
      facts: "migrated",
      server: "native-when-configured",
    });
    await provisionLongHistoryViews({ harness });
    seedSeconds = await seedLongHistory({
      harness,
      historyRows: SCALE_HISTORY_ROWS,
      tables: ["trace_summaries"],
    });
    executor = ClickHouseLangWatchQLExecutorRepository.create({
      connection: {
        ...harness.restrictedConnection(),
        database: harness.names.database,
        tenantSetting: harness.names.tenantSetting,
      },
    });
  }, 900_000);

  afterAll(async () => {
    const table: Record<string, unknown>[] = [];
    for (const [form, pending] of measurements) {
      const { runs, refusals } = await pending.catch(() => ({ runs: [] as Run[], refusals: [] }));
      table.push({
        form,
        medianPeakMiB: mib(median(runs)),
        peakMiBPerRun: runs.map((run) => mib(run.peakBytes)).join(" / "),
        readRows: runs.map((run) => run.rowsRead).join(" / "),
        readMiB: runs.map((run) => mib(run.bytesRead)).join(" / "),
        exceptionCode: [...new Set(runs.map((run) => run.exceptionCode))].join(", "),
        refusal: [...new Set(refusals)].join(", "),
      });
    }
    console.table(table);
    console.table(compared);
    console.table({
      seed: {
        seconds: Number(seedSeconds.toFixed(1)),
        tenantTraceSummaryRows: 2 * (RECENT_ROWS + SCALE_HISTORY_ROWS),
        historyRows: SCALE_HISTORY_ROWS,
        historyDays: HISTORY_DAYS,
        recentRows: RECENT_ROWS,
        versionsPerRow: 2,
        payloadBytes: PAYLOAD_BYTES,
        capMiB: mib(CAP),
      },
      "#10508 seed (the shared long-history seed)": {
        tenantTraceSummaryRows: 2 * (RECENT_ROWS + HISTORY_ROWS),
        historyRows: HISTORY_ROWS,
        historyDays: HISTORY_DAYS,
        recentRows: RECENT_ROWS,
        versionsPerRow: 2,
        payloadBytes: PAYLOAD_BYTES,
      },
    });
    await executor?.close();
    await harness?.stop();
  }, 120_000);

  /** @scenario "A 30-day Attributes read on traces the view cannot answer at the cap answers through the keyed floor" */
  it(
    "is refused at the shipped cap when sent as written, as on origin/main",
    async () => {
      const { runs, refusals } = await measured("as written");

      expect(refusals, described(runs)).toEqual(Array(RUNS).fill("query_memory_exceeded"));
      expect(
        runs.map((run) => run.exceptionCode),
        described(runs),
      ).toEqual(Array(RUNS).fill(MEMORY_LIMIT_EXCEEDED));
    },
    CASE_TIMEOUT_MS,
  );

  /** @scenario "A 30-day Attributes read on traces the view cannot answer at the cap answers through the keyed floor" */
  it(
    "answers through the keyed floor at under 0.8 of the cap",
    async () => {
      const { runs, refusals } = await measured("keyed floor");

      expect(refusals, described(runs)).toEqual([]);
      expect(median(runs), described(runs)).toBeLessThanOrEqual(0.8 * CAP);
    },
    CASE_TIMEOUT_MS,
  );

  /** @scenario "A 30-day Attributes read on traces the view cannot answer at the cap answers through the keyed floor" */
  it(
    "returns the view's own 30-day rows through the keyed floor",
    async () => {
      const database = harness.names.database;
      // One instant for both sides, so a row on the boundary cannot fall on one side only.
      const [{ start } = { start: "" }] = await selectRows<{ start: string }>(
        harness.admin,
        "SELECT toString(now64(3) - INTERVAL 30 DAY) AS start",
      );
      const bound = `toDateTime64('${start}', 3)`;
      const where = `WHERE TenantId = '${TENANT.tenantId}' AND OccurredAt >= ${bound}`;
      const twin = `SELECT TraceId, Attributes['laze.agent.name'] AS Agent FROM ${database}.traces__floor(lwql_floor = ${bound}) ${where}`;
      const view = `SELECT TraceId, Attributes['laze.agent.name'] AS Agent FROM ${database}.traces ${where}`;
      // The administrator has no 1 GB cap: the view as written is the reference here.
      const count = async (sql: string) => {
        const [row] = await selectRows<{ n: string }>(
          harness.admin,
          `SELECT count() AS n FROM (${sql}) SETTINGS max_threads = 2`,
        );
        return Number(row?.n);
      };
      const result = {
        twinRows: await count(twin),
        viewRows: await count(view),
        onlyTwin: await count(`${twin} EXCEPT ALL ${view}`),
        onlyView: await count(`${view} EXCEPT ALL ${twin}`),
      };
      compared.push({ ...result });

      expect(result.twinRows).toBeGreaterThan(RECENT_ROWS);
      expect(result).toEqual({
        twinRows: result.viewRows,
        viewRows: result.viewRows,
        onlyTwin: 0,
        onlyView: 0,
      });
    },
    CASE_TIMEOUT_MS,
  );
});
