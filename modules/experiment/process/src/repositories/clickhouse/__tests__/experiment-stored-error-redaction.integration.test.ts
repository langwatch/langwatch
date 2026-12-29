/** @vitest-environment node */
/** Spec: modules/experiment/specs/experiment-error-redaction.feature */
import { randomUUID } from "node:crypto";

import { type ClickHouseClient, createClient } from "@clickhouse/client";
import {
  filledTestRow,
  privateRouteOrgId,
  routedTestQueryClient,
  vendorQueryClient,
} from "@langwatch/clickhouse-client/testing";
import { reconcileTTL } from "@langwatch/clickhouse-migrations";
import { startMigratedTestClickHouses } from "@langwatch/clickhouse-migrations/testing";
import type { StoredErrorRedactionReport } from "@langwatch/evaluation-contract";
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaQueryGuard,
  type PrismaQueryContext,
  type PrismaQueryExecutor,
} from "@langwatch/prisma-client";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  deleteMigratedTenantRows,
  startMigratedClickHouse,
} from "../../../__tests__/migrated-clickhouse.harness.ts";
import { ExperimentStoredErrorRedactionService } from "../../../services/experiment-stored-error-redaction.service.ts";
import { ExperimentRedactStoredErrorsTask } from "../../../tasks/experiment-redact-stored-errors.task.ts";
import { MemoryExperimentWorkflowVersionRepository } from "../../memory/memory.experiment.repositories.ts";
import { ClickHouseExperimentRunRepository } from "../clickhouse.experiment-run.repository.ts";
import { ClickHouseExperimentStoredErrorRepository } from "../clickhouse.experiment-stored-error.repository.ts";

const TENANT = `${randomUUID()}-stored-error-redaction`;
const LEAKED = `AuthenticationError: invalid x-api-key sk-ant-api03-${"abcdEFGH1234"}wxyz`;
const REDACTED = "AuthenticationError: invalid x-api-key [redacted]";
const T0 = Date.now() - 60 * 60 * 1000;

class AllowTestQueries extends PrismaQueryGuard {
  execute(context: PrismaQueryContext, next: PrismaQueryExecutor): Promise<unknown> {
    return next(context.args);
  }
}

/** Passes a checkpoint through Postgres jsonb, as the upgrade ledger stores a step's report. */
async function throughLedgerJsonb(
  report: StoredErrorRedactionReport,
): Promise<StoredErrorRedactionReport> {
  const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is required for the checkpoint round trip");
  const connection = PrismaConnectionService.create({
    guard: new AllowTestQueries(),
    logger: createLogger("experiment-stored-error-redaction-integration"),
  }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }));
  try {
    const [row] = await connection.client.$queryRaw<{ report: StoredErrorRedactionReport }[]>`
      SELECT ${JSON.stringify(report)}::jsonb AS report`;
    return row!.report;
  } finally {
    await connection.client.$disconnect();
  }
}

const time = (offsetMs: number): string =>
  new Date(T0 + offsetMs).toISOString().replace("T", " ").replace("Z", "");

function item(projectionId: string, overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    ProjectionId: projectionId,
    TenantId: TENANT,
    RunId: "run_1",
    ExperimentId: "experiment_1",
    RowIndex: 0,
    TargetId: "target_1",
    ResultType: "evaluator",
    EvaluatorId: "evaluator_1",
    EvaluationStatus: "error",
    CreatedAt: time(0),
    OccurredAt: time(0),
    _retention_days: 90,
    ...overrides,
  };
}

let ch: ClickHouseClient;

async function latest(projectionId: string) {
  const result = await ch.query({
    query: `
      SELECT TargetError, EvaluationDetails, _retention_days AS retention
      FROM experiment_run_items FINAL
      WHERE TenantId = {tenantId:String} AND RunId = 'run_1' AND ProjectionId = {projectionId:String}
    `,
    query_params: { tenantId: TENANT, projectionId },
    format: "JSONEachRow",
  });
  const rows = (await result.json()) as Record<string, unknown>[];
  return rows[0];
}

const latestRows = () => Promise.all(["target_leaked", "judge_leaked", "judge_passed"].map(latest));

function sweep(dryRun: boolean, saved: StoredErrorRedactionReport[]) {
  return ExperimentStoredErrorRedactionService.create({
    storedErrors: ClickHouseExperimentStoredErrorRepository.create({
      client: vendorQueryClient({ vendor: ch, indexes: [] }),
    }),
    traces: { findErasedTraceIds: async () => [] },
  }).redact({
    dryRun,
    signal: new AbortController().signal,
    resumeFrom: null,
    save: async (report) => void saved.push(report),
  });
}

describe("given stored experiment results whose errors quote a provider key", () => {
  beforeAll(async () => {
    ({ client: ch } = await startMigratedClickHouse());
    await ch.insert({
      table: "experiment_run_items",
      format: "JSONEachRow",
      values: [
        item("target_leaked", { ResultType: "target", EvaluationStatus: "", TargetError: LEAKED }),
        item("judge_leaked", { EvaluationDetails: LEAKED }),
        item("judge_passed", {
          EvaluationStatus: "processed",
          EvaluationDetails: "token count: 1234, all fine",
        }),
      ],
      clickhouse_settings: { async_insert: 0 },
    });
  }, 300_000);

  afterAll(async () => {
    if (ch) {
      await deleteMigratedTenantRows({
        client: ch,
        tenantId: TENANT,
        tables: ["experiment_run_items"],
      });
    }
  });

  /** @scenario "Batch evaluation errors stored before the fix are redacted by a background step" */
  it("rewrites only the leaked results, keeps their retention, and changes nothing on a second run", async () => {
    const dryRunSaves: StoredErrorRedactionReport[] = [];
    await sweep(true, dryRunSaves);
    expect(dryRunSaves).toEqual([]);
    expect((await latest("target_leaked"))!.TargetError).toBe(LEAKED);

    const checkpoints: StoredErrorRedactionReport[] = [];
    const first = await sweep(false, checkpoints);
    expect(first.rowsRewritten).toBeGreaterThan(0);
    expect(checkpoints.length).toBeGreaterThan(0);
    expect(checkpoints.map((report) => JSON.stringify(report)).join("")).not.toContain("\\u0000");

    expect((await latest("target_leaked"))!.TargetError).toBe(REDACTED);
    expect((await latest("judge_leaked"))!.EvaluationDetails).toBe(REDACTED);
    expect((await latest("judge_leaked"))!.retention).toBe(90);
    expect((await latest("judge_passed"))!.EvaluationDetails).toBe("token count: 1234, all fine");

    const stored = await latestRows();
    const second = await sweep(false, []);
    expect(second.rowsRewritten).toBe(0);
    expect(await latestRows()).toEqual(stored);
  });

  /** @scenario "Batch evaluation errors stored before the fix are redacted by a background step" */
  it("leaves a result on its week's last millisecond as one row, since no copy could replace it", async () => {
    const boundary = await ch.query({
      query:
        "SELECT toString(toDateTime64(toStartOfWeek(now()), 3) - toIntervalMillisecond(1)) AS t",
      format: "JSONEachRow",
    });
    const [{ t }] = (await boundary.json()) as [{ t: string }];
    await ch.insert({
      table: "experiment_run_items",
      format: "JSONEachRow",
      values: [item("judge_boundary", { EvaluationDetails: LEAKED, OccurredAt: t })],
      clickhouse_settings: { async_insert: 0 },
    });

    const checkpoints: StoredErrorRedactionReport[] = [];
    const report = await sweep(false, checkpoints);
    const stored = await Promise.all(checkpoints.map(throughLedgerJsonb));

    const rows = await ch.query({
      query: `
        SELECT EvaluationDetails FROM experiment_run_items
        WHERE TenantId = {tenantId:String} AND ProjectionId = 'judge_boundary'
      `,
      query_params: { tenantId: TENANT },
      format: "JSONEachRow",
    });
    expect(report.rowsRewritten).toBe(0);
    expect(report.rowsKept).toBe(1);
    expect(await rows.json()).toEqual([{ EvaluationDetails: LEAKED }]);
    expect(stored).toEqual(checkpoints);
    expect(stored.at(-1)!.keptRows.map(({ key }) => key)).toEqual([
      expect.stringMatching(/\njudge_boundary$/),
    ]);
  });

  /** @scenario "A result erased while the cleanup rewrites it stays erased" */
  it("leaves nothing of a result whose trace is erased while its newer version is inserted", async () => {
    await ch.insert({
      table: "experiment_run_items",
      format: "JSONEachRow",
      values: [item("judge_erased", { EvaluationDetails: LEAKED, TraceId: "trace_erased" })],
      clickhouse_settings: { async_insert: 0 },
    });
    const client = vendorQueryClient({ vendor: ch, indexes: [] });
    let erased = false;
    // The trace is erased while the copy is inserted: the delete misses the copy it races.
    const racing: Parameters<typeof ClickHouseExperimentStoredErrorRepository.create>[0]["client"] =
      {
        query: (request) => client.query(request),
        command: (request) => client.command(request),
        mutate: (request) => client.mutate(request),
        insert: async (request) => {
          if (erased) return client.insert(request);
          erased = true;
          await ch.command({
            query:
              "ALTER TABLE experiment_run_items DELETE WHERE TenantId = {tenantId:String} " +
              "AND TraceId IN {traceIds:Array(String)}",
            query_params: { tenantId: TENANT, traceIds: ["trace_erased"] },
            clickhouse_settings: { mutations_sync: "2" },
          });
          await ch.insert({
            table: "experiment_run_items",
            format: "JSONEachRow",
            values: [
              item("judge_erased", {
                EvaluationDetails: REDACTED,
                TraceId: "trace_erased",
                OccurredAt: time(1),
              }),
            ],
            clickhouse_settings: { async_insert: 0 },
          });
        },
      };
    const erasingAfterRead = ClickHouseExperimentStoredErrorRepository.create({ client: racing });

    await ExperimentStoredErrorRedactionService.create({
      storedErrors: erasingAfterRead,
      traces: {
        findErasedTraceIds: async ({ traceIds }) =>
          erased ? traceIds.filter((traceId) => traceId === "trace_erased") : [],
      },
    }).redact({
      dryRun: false,
      signal: new AbortController().signal,
      resumeFrom: null,
      save: async () => undefined,
    });

    expect(erased).toBe(true);
    const rows = await ch.query({
      query: `
        SELECT toString(count()) AS n FROM experiment_run_items
        WHERE TenantId = {tenantId:String} AND ProjectionId = 'judge_erased'
      `,
      query_params: { tenantId: TENANT },
      format: "JSONEachRow",
    });
    expect(await rows.json()).toEqual([{ n: "0" }]);
  });

  /** @scenario "A result erased while the cleanup rewrites it stays erased" */
  it("leaves nothing of a judge's result whose cell's trace is erased while its copy is inserted", async () => {
    const cell = { RowIndex: 7, TargetId: "target_cell" };
    await ch.insert({
      table: "experiment_run_items",
      format: "JSONEachRow",
      values: [
        item("target_cell", {
          ...cell,
          ResultType: "target",
          EvaluationStatus: "",
          TraceId: "trace_cell",
        }),
        item("judge_cell", { ...cell, EvaluationDetails: LEAKED }),
      ],
      clickhouse_settings: { async_insert: 0 },
    });
    const client = vendorQueryClient({ vendor: ch, indexes: [] });
    let erased = false;
    // The cell's trace is erased while the copy is inserted, as eraseVerdicts deletes by cell.
    const racing: Parameters<typeof ClickHouseExperimentStoredErrorRepository.create>[0]["client"] =
      {
        query: (request) => client.query(request),
        command: (request) => client.command(request),
        mutate: (request) => client.mutate(request),
        insert: async (request) => {
          if (erased) return client.insert(request);
          erased = true;
          await ch.command({
            query:
              "ALTER TABLE experiment_run_items DELETE WHERE TenantId = {tenantId:String} " +
              "AND (TraceId = 'trace_cell' OR (RowIndex = 7 AND TargetId = 'target_cell'))",
            query_params: { tenantId: TENANT },
            clickhouse_settings: { mutations_sync: "2" },
          });
          await ch.insert({
            table: "experiment_run_items",
            format: "JSONEachRow",
            values: [
              item("judge_cell", { ...cell, EvaluationDetails: REDACTED, OccurredAt: time(1) }),
            ],
            clickhouse_settings: { async_insert: 0 },
          });
        },
      };

    await ExperimentStoredErrorRedactionService.create({
      storedErrors: ClickHouseExperimentStoredErrorRepository.create({ client: racing }),
      traces: {
        findErasedTraceIds: async ({ traceIds }) =>
          erased ? traceIds.filter((traceId) => traceId === "trace_cell") : [],
      },
    }).redact({
      dryRun: false,
      signal: new AbortController().signal,
      resumeFrom: null,
      save: async () => undefined,
    });

    expect(erased).toBe(true);
    const rows = await ch.query({
      query: `
        SELECT toString(count()) AS n FROM experiment_run_items
        WHERE TenantId = {tenantId:String} AND ProjectionId = 'judge_cell'
      `,
      query_params: { tenantId: TENANT },
      format: "JSONEachRow",
    });
    expect(await rows.json()).toEqual([{ n: "0" }]);
  });

  /** @scenario "Erasing an older result's trace leaves a newer result of another trace" */
  it("keeps a target's newer result of another trace, or of none, when the older one's trace is erased", async () => {
    const target = { ResultType: "target", EvaluationStatus: "" };
    const older = {
      ...target,
      TargetError: LEAKED,
      TraceId: "trace_older",
      OccurredAt: time(-14 * 24 * 60 * 60 * 1000),
    };
    await ch.insert({
      table: "experiment_run_items",
      format: "JSONEachRow",
      values: [
        item("target_rerun", older),
        item("target_rerun", { ...target, TraceId: "trace_newer" }),
        item("target_untraced", older),
        item("target_untraced", target),
      ],
      clickhouse_settings: { async_insert: 0 },
    });

    await ExperimentStoredErrorRedactionService.create({
      storedErrors: ClickHouseExperimentStoredErrorRepository.create({
        client: vendorQueryClient({ vendor: ch, indexes: [] }),
      }),
      traces: {
        findErasedTraceIds: async ({ traceIds }) =>
          traceIds.filter((traceId) => traceId === "trace_older"),
      },
    }).redact({
      dryRun: false,
      signal: new AbortController().signal,
      resumeFrom: null,
      save: async () => undefined,
    });

    const rows = await ch.query({
      query: `
        SELECT ProjectionId, ifNull(TraceId, '') AS TraceId FROM experiment_run_items
        WHERE TenantId = {tenantId:String}
          AND ProjectionId IN ('target_rerun', 'target_untraced')
        ORDER BY ProjectionId
      `,
      query_params: { tenantId: TENANT },
      format: "JSONEachRow",
    });
    expect(await rows.json()).toEqual([
      { ProjectionId: "target_rerun", TraceId: "trace_newer" },
      { ProjectionId: "target_untraced", TraceId: "" },
    ]);
  });

  /** @scenario "The stored-error cleanup's newer version keeps every other column of the row" */
  it("carries every other column of a fully filled row into its newer version", async () => {
    const stored = async () => {
      const result = await ch.query({
        query: `
          SELECT * EXCEPT (TargetError, EvaluationDetails, OccurredAt)
          FROM experiment_run_items FINAL
          WHERE TenantId = {tenantId:String} AND RunId = 'run_1' AND ProjectionId = {key:String}
        `,
        query_params: { tenantId: TENANT, key: "target_full" },
        format: "JSONEachRow",
        clickhouse_settings: { output_format_json_quote_64bit_integers: 1 },
      });
      return (await result.json()) as Record<string, unknown>[];
    };
    await ch.insert({
      table: "experiment_run_items",
      format: "JSONEachRow",
      values: [
        await filledTestRow({
          client: ch,
          table: "experiment_run_items",
          at: time(0),
          overrides: item("target_full", {
            RunId: "run_1",
            ResultType: "target",
            EvaluationStatus: "",
            TargetError: LEAKED,
          }),
        }),
      ],
      clickhouse_settings: { async_insert: 0 },
    });
    const before = await stored();

    const report = await sweep(false, []);

    const copy = await ch.query({
      query: `
        SELECT TargetError AS text, toString(toUnixTimestamp64Milli(OccurredAt)) AS version
        FROM experiment_run_items FINAL
        WHERE TenantId = {tenantId:String} AND RunId = 'run_1' AND ProjectionId = {key:String}
      `,
      query_params: { tenantId: TENANT, key: "target_full" },
      format: "JSONEachRow",
    });
    expect(report.rowsRewritten).toBeGreaterThan(0);
    expect(before).toHaveLength(1);
    expect(await copy.json()).toEqual([{ text: REDACTED, version: String(T0 + 1) }]);
    expect(await stored()).toEqual(before);
  });

  /** @scenario "The stored-error cleanup rewrites an error text larger than a request URL may carry" */
  it("rewrites a leaked error text over a megabyte long", async () => {
    const long = `${"the judge kept retrying the call. ".repeat(40_000)}${LEAKED}`;
    await ch.insert({
      table: "experiment_run_items",
      format: "JSONEachRow",
      values: [
        item("target_huge", { ResultType: "target", EvaluationStatus: "", TargetError: long }),
      ],
      clickhouse_settings: { async_insert: 0 },
    });

    await sweep(false, []);

    const stored = (await latest("target_huge"))!.TargetError as string;
    expect(stored).toBe(`${"the judge kept retrying the call. ".repeat(40_000)}${REDACTED}`);
  });
});

const RETENTION_TENANT = `${randomUUID()}-stored-error-retention`;

describe("given a leaked result past its retention that ClickHouse has not deleted yet", () => {
  let client: ClickHouseClient;

  const stored = (key: string, retentionDays: number) => ({
    ...item(key, {
      ResultType: "target",
      EvaluationStatus: "",
      TargetError: LEAKED,
      OccurredAt: time(-100 * 24 * 60 * 60 * 1000),
      _retention_days: retentionDays,
    }),
    TenantId: RETENTION_TENANT,
  });

  const expiredVersions = async () => {
    const result = await client.query({
      query: `
        SELECT count() AS n FROM experiment_run_items
        WHERE TenantId = {tenantId:String} AND ProjectionId = 'a_expired'
      `,
      query_params: { tenantId: RETENTION_TENANT },
      format: "JSONEachRow",
    });
    return Number(((await result.json()) as { n: string }[])[0]!.n);
  };

  const deleteRows = () =>
    client.command({
      query: "ALTER TABLE experiment_run_items DELETE WHERE TenantId = {tenantId:String}",
      query_params: { tenantId: RETENTION_TENANT },
      clickhouse_settings: { mutations_sync: "2" },
    });

  beforeAll(async () => {
    const [endpoint] = await startMigratedTestClickHouses({
      suite: "experiment-stored-error-retention",
      names: ["schema"],
      environment: process.env,
    });
    if (!endpoint) throw new Error("No ClickHouse endpoint was provisioned");
    await reconcileTTL({ connectionUrl: endpoint.url, managedTables: ["experiment_run_items"] });
    client = createClient({ url: endpoint.url });
    // A migrated test database keeps expired rows; these tests need ClickHouse to delete them.
    await client.command({ query: "SYSTEM START TTL MERGES experiment_run_items" });
    // As between two merges: only a part whose every row has expired is dropped.
    await client.command({
      query:
        "ALTER TABLE experiment_run_items MODIFY SETTING ttl_only_drop_parts = 1, " +
        "max_bytes_to_merge_at_max_space_in_pool = 1, max_bytes_to_merge_at_min_space_in_pool = 1",
    });
  }, 300_000);

  beforeEach(async () => {
    await deleteRows();
    await client.insert({
      table: "experiment_run_items",
      format: "JSONEachRow",
      values: [
        stored("a_before", 400),
        { ...stored("a_expired", 49), RowIndex: 1, TraceId: "trace_expired" },
        { ...stored("b_retained", 400), RowIndex: 2, TraceId: "trace_retained" },
      ],
      clickhouse_settings: { async_insert: 0, date_time_input_format: "best_effort" },
    });
  });

  afterAll(async () => {
    if (!client) return;
    await client.command({ query: "SYSTEM STOP TTL MERGES experiment_run_items" });
    await deleteRows();
    await client.close();
  });

  type StoredErrorClient = Parameters<
    typeof ClickHouseExperimentStoredErrorRepository.create
  >[0]["client"];

  /** ClickHouse drops the expired copy in milliseconds; waiting for it makes the order certain. */
  const dropping = (): StoredErrorClient => {
    const queries = vendorQueryClient({ vendor: client, indexes: [] });
    return {
      query: (request) => queries.query(request),
      command: (request) => queries.command(request),
      mutate: (request) => queries.mutate(request),
      insert: async (request) => {
        await queries.insert(request);
        await expect.poll(expiredVersions, { timeout: 30_000 }).toBe(1);
      },
    };
  };

  const redact = ({
    from = dropping(),
    rows = ClickHouseExperimentStoredErrorRepository.create({ client: from }),
    resumeFrom = null,
    saved = [],
    erased = [],
  }: {
    from?: StoredErrorClient;
    rows?: ClickHouseExperimentStoredErrorRepository;
    resumeFrom?: unknown;
    saved?: StoredErrorRedactionReport[];
    erased?: string[];
  }) =>
    ExperimentStoredErrorRedactionService.create({
      storedErrors: rows,
      traces: {
        findErasedTraceIds: async ({ traceIds }) => traceIds.filter((id) => erased.includes(id)),
      },
    }).redact({
      dryRun: false,
      signal: new AbortController().signal,
      resumeFrom,
      save: async (report) => void saved.push(report),
    });

  const storedErrors = async () => {
    const rows = await client.query({
      query: `
        SELECT ProjectionId AS id, TargetError AS error FROM experiment_run_items FINAL
        WHERE TenantId = {tenantId:String} ORDER BY id
      `,
      query_params: { tenantId: RETENTION_TENANT },
      format: "JSONEachRow",
    });
    return rows.json();
  };

  /** @scenario "The stored-error cleanup passes a result already past its retention" */
  it("counts the expired result as kept, and redacts the one after it", async () => {
    const report = await redact({ from: dropping() });

    expect(await storedErrors()).toEqual([
      { id: "a_before", error: REDACTED },
      { id: "a_expired", error: LEAKED },
      { id: "b_retained", error: REDACTED },
    ]);
    expect(report.rowsRewritten).toBe(2);
    expect(report.keptRows).toEqual([{ tenantId: RETENTION_TENANT, key: "run_1\na_expired" }]);
  });

  /** @scenario "The stored-error cleanup passes a result already past its retention" */
  it("counts the expired result as kept while ClickHouse still holds its copy", async () => {
    await client.command({ query: "SYSTEM STOP TTL MERGES experiment_run_items" });
    try {
      const report = await redact({ from: vendorQueryClient({ vendor: client, indexes: [] }) });

      expect(await expiredVersions()).toBe(2);
      expect(report.rowsRewritten).toBe(2);
      expect(report.keptRows).toEqual([{ tenantId: RETENTION_TENANT, key: "run_1\na_expired" }]);
    } finally {
      await client.command({ query: "SYSTEM START TTL MERGES experiment_run_items" });
    }
  });

  /** @scenario "The stored-error task rewrites a result kept before its retention was raised" */
  it("rewrites the kept result with the operator's task once its retention is raised", async () => {
    const queries = vendorQueryClient({ vendor: client, indexes: [] });
    await redact({ from: queries });
    await expect.poll(expiredVersions, { timeout: 30_000 }).toBe(1);
    await client.command({
      query:
        "ALTER TABLE experiment_run_items UPDATE _retention_days = 400 WHERE TenantId = {tenantId:String}",
      query_params: { tenantId: RETENTION_TENANT },
      clickhouse_settings: { mutations_sync: "2" },
    });
    const task = ExperimentRedactStoredErrorsTask.create({
      redaction: ExperimentStoredErrorRedactionService.create({
        storedErrors: ClickHouseExperimentStoredErrorRepository.create({ client: queries }),
        traces: { findErasedTraceIds: async () => [] },
      }),
      projects: { findOrganizationIds: async () => [{ id: RETENTION_TENANT }] },
    });
    const errorAfter = async (...args: string[]) => {
      await task.run({ args: [...args, RETENTION_TENANT], signal: new AbortController().signal });
      const rows = await client.query({
        query: `
          SELECT TargetError AS error FROM experiment_run_items FINAL
          WHERE TenantId = {tenantId:String} AND ProjectionId = 'a_expired'
        `,
        query_params: { tenantId: RETENTION_TENANT },
        format: "JSONEachRow",
      });
      return rows.json();
    };

    expect(await errorAfter()).toEqual([{ error: LEAKED }]);
    expect(await errorAfter("--apply")).toEqual([{ error: REDACTED }]);
    expect(await errorAfter("--apply")).toEqual([{ error: REDACTED }]);
  });

  /** @scenario "The stored-error task deletes a result past its retention from ClickHouse" */
  it("deletes the expired result only with --delete-expired, and leaves the others as they were", async () => {
    await client.command({ query: "SYSTEM STOP TTL MERGES experiment_run_items" });
    const written = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    try {
      const task = ExperimentRedactStoredErrorsTask.create({
        redaction: ExperimentStoredErrorRedactionService.create({
          storedErrors: ClickHouseExperimentStoredErrorRepository.create({
            client: vendorQueryClient({ vendor: client, indexes: [] }),
          }),
          traces: { findErasedTraceIds: async () => [] },
        }),
        projects: { findOrganizationIds: async () => [{ id: RETENTION_TENANT }] },
      });
      const keysAfter = async (...args: string[]) => {
        await task.run({ args: [...args, RETENTION_TENANT], signal: new AbortController().signal });
        const rows = await client.query({
          query: `
            SELECT ProjectionId AS id, TargetError AS error FROM experiment_run_items
            WHERE TenantId = {tenantId:String} ORDER BY id
          `,
          query_params: { tenantId: RETENTION_TENANT },
          format: "JSONEachRow",
        });
        return rows.json<{ id: string; error: string }>();
      };

      const stored = await keysAfter();
      expect(stored.map(({ id }) => id)).toContain("a_expired");
      expect(await keysAfter("--delete-expired")).toEqual(
        stored.filter(({ id }) => id !== "a_expired"),
      );
      const outcomes = written.mock.calls
        .map(([line]) => String(line))
        .filter((line) => line.startsWith('{"projectId"'))
        .map((line) => JSON.parse(line) as unknown);
      expect(outcomes).toMatchObject([
        { deleteExpired: false, rowsDeleted: 0, before: { pastRetention: 1, deletable: 1 } },
        {
          deleteExpired: true,
          rowsDeleted: 1,
          before: { pastRetention: 1 },
          after: { pastRetention: 0, deletable: 0 },
        },
      ]);
    } finally {
      written.mockRestore();
      await client.command({ query: "SYSTEM START TTL MERGES experiment_run_items" });
    }
  });

  /** @scenario "Deleting an expired version of a result leaves its retained version" */
  it("deletes a key's expired version and keeps the retained one stored beside it", async () => {
    await client.command({ query: "SYSTEM STOP TTL MERGES experiment_run_items" });
    try {
      await deleteRows();
      for (const days of [49, 400]) {
        await client.insert({
          table: "experiment_run_items",
          format: "JSONEachRow",
          values: [stored("a_expired", days)],
          clickhouse_settings: { async_insert: 0, date_time_input_format: "best_effort" },
        });
      }
      const versions = async () => {
        const rows = await client.query({
          query: `
            SELECT toUInt32(_retention_days) AS days, toUInt32(toYearWeek(OccurredAt)) AS week,
              toString(toUnixTimestamp64Milli(OccurredAt)) AS version
            FROM experiment_run_items WHERE TenantId = {tenantId:String} ORDER BY days
          `,
          query_params: { tenantId: RETENTION_TENANT },
          format: "JSONEachRow",
        });
        return rows.json<{ days: number; week: number; version: string }>();
      };
      const both = await versions();
      expect(both.map(({ days }) => days)).toEqual([49, 400]);
      const [{ week } = { week: 0 }] = both;

      await ClickHouseExperimentStoredErrorRepository.create({
        client: vendorQueryClient({ vendor: client, indexes: [] }),
      }).deleteExpiredRows({
        tenantId: RETENTION_TENANT,
        week,
        versions: both.map(({ version }) => ({ key: "run_1\na_expired", version })),
        nowSeconds: Math.floor(Date.now() / 1_000),
      });

      expect(await versions()).toEqual(both.slice(1));
    } finally {
      await client.command({ query: "SYSTEM START TTL MERGES experiment_run_items" });
    }
  });

  /** @scenario "The stored-error task keeps an expired result on its week's edge until a clean version exists" */
  it("deletes an expired result on its week's edge only once a clean version exists", async () => {
    await client.command({ query: "SYSTEM STOP TTL MERGES experiment_run_items" });
    try {
      const boundary = await client.query({
        query: `
          SELECT toDateTime64(toStartOfWeek(now() - INTERVAL 100 DAY), 3) AS next,
            toString(next - toIntervalMillisecond(1)) AS edge, toString(next) AS after
        `,
        format: "JSONEachRow",
      });
      const [week] = await boundary.json<{ edge: string; after: string }>();
      const put = (occurredAt: string, error: string) =>
        client.insert({
          table: "experiment_run_items",
          format: "JSONEachRow",
          values: [{ ...stored("a_expired", 49), OccurredAt: occurredAt, TargetError: error }],
          clickhouse_settings: { async_insert: 0 },
        });
      const service = ExperimentStoredErrorRedactionService.create({
        storedErrors: ClickHouseExperimentStoredErrorRepository.create({
          client: vendorQueryClient({ vendor: client, indexes: [] }),
        }),
        traces: { findErasedTraceIds: async () => [] },
      });
      const run = { tenantId: RETENTION_TENANT, signal: new AbortController().signal };
      await deleteRows();
      await put(week!.edge, LEAKED);

      expect(await service.survey(run)).toMatchObject({ weekEdge: 1, deletable: 0 });
      const onDeleted = vi.fn();
      await service.deleteExpired({ ...run, onDeleted });
      expect(onDeleted).not.toHaveBeenCalled();
      expect(await expiredVersions()).toBe(1);

      await put(week!.after, REDACTED);
      expect(await service.survey(run)).toMatchObject({ weekEdge: 1, deletable: 1 });
      await service.deleteExpired({ ...run, onDeleted });
      expect(onDeleted.mock.calls).toEqual([[1]]);
      expect(await storedErrors()).toEqual([{ id: "a_expired", error: REDACTED }]);
    } finally {
      await client.command({ query: "SYSTEM START TTL MERGES experiment_run_items" });
    }
  });

  /** @scenario "A run with an expired result the stored-error cleanup kept still opens and lists" */
  it("opens the run with the kept result among the others, and lists it", async () => {
    const finished = time(-100 * 24 * 60 * 60 * 1000);
    await client.insert({
      table: "experiment_runs",
      format: "JSONEachRow",
      values: [
        {
          TenantId: RETENTION_TENANT,
          RunId: "run_1",
          ExperimentId: "experiment_1",
          Total: 3,
          Progress: 3,
          Targets: "[]",
          CreatedAt: finished,
          UpdatedAt: finished,
        },
      ],
      clickhouse_settings: { async_insert: 0, date_time_input_format: "best_effort" },
    });
    await redact({});
    const reads = ClickHouseExperimentRunRepository.create({
      workflowVersions: MemoryExperimentWorkflowVersionRepository.create(),
      resolveClient: async () => ({
        query: (input) =>
          client.query({
            query: input.query.replace(/\{\{idBound:[^}]*\}\}/g, ""),
            query_params: input.query_params,
            format: "JSONEachRow",
          }) as never,
      }),
      tupleParam: (values) => ClickHouseExperimentRunRepository.tupleParam(values),
      telemetry: ClickHouseExperimentRunRepository.loggedTelemetry(),
    });
    const experiment = { projectId: RETENTION_TENANT, experimentId: "experiment_1" };

    const opened = await reads.findRun({ ...experiment, runId: "run_1" });
    const listed = await reads.listPage({ ...experiment, page: 1, pageSize: 10 });

    expect(new Map(opened?.dataset.map((cell) => [cell.index, cell.error]))).toEqual(
      new Map([
        [0, REDACTED],
        [1, LEAKED],
        [2, REDACTED],
      ]),
    );
    expect(listed.runs.map((listedRun) => listedRun.runId)).toEqual(["run_1"]);
  });

  /** @scenario "The stored-error cleanup finishes from a checkpoint stopped at an expired result" */
  it("finishes from the checkpoint a run saved when the expired result stopped it", async () => {
    // The earlier release never learned that a row had expired, so it stopped at this one.
    const current = dropping();
    const unaware: StoredErrorClient = {
      ...current,
      query: async <Row>(request: Parameters<StoredErrorClient["query"]>[0]) => {
        const result = await current.query<Row>(request);
        const rows = result.rows.map((row) => ({ ...row, pastRetention: 0 }));
        return { ...result, rows };
      },
    };
    const saved: StoredErrorRedactionReport[] = [];
    await expect(redact({ from: unaware, saved })).rejects.toMatchObject({
      code: "stored_error_row_kept_changing",
      at: { tenantId: RETENTION_TENANT, key: "run_1\na_expired" },
    });
    const checkpoint = await throughLedgerJsonb(saved.at(-1)!);
    expect(checkpoint.position).toMatchObject({ afterKey: "run_1\na_before" });

    const report = await redact({ from: current, resumeFrom: checkpoint });

    expect(report.position).toBeNull();
    expect(report.afterTenantId).toBe(RETENTION_TENANT);
    expect(report.rowsRewritten).toBe(2);
    expect(report.keptRows).toEqual([{ tenantId: RETENTION_TENANT, key: "run_1\na_expired" }]);
    expect(await storedErrors()).toEqual([
      { id: "a_before", error: REDACTED },
      { id: "a_expired", error: LEAKED },
      { id: "b_retained", error: REDACTED },
    ]);
  });

  /** @scenario "The stored-error cleanup deletes an expired result whose trace was erased" */
  it("deletes the expired result of an erased trace, and nothing else", async () => {
    // The erasure is seen once the page is written, so the step has kept the expired result.
    const outcomes: string[] = [];
    const storedErrorRows = ClickHouseExperimentStoredErrorRepository.create({
      client: dropping(),
    });
    const rewrite = storedErrorRows.rewriteErrorTexts.bind(storedErrorRows);
    storedErrorRows.rewriteErrorTexts = async (params) => {
      const outcome = await rewrite(params);
      outcomes.push(`${params.row.projectionId} ${outcome}`);
      return outcome;
    };

    const report = await redact({ rows: storedErrorRows, erased: ["trace_expired"] });

    expect(outcomes).toEqual(["a_before written", "a_expired kept", "b_retained written"]);
    expect(report.keptRows).toEqual([]);
    expect(await storedErrors()).toEqual([
      { id: "a_before", error: REDACTED },
      { id: "b_retained", error: REDACTED },
    ]);
  });
});

const PRIVATE_ORGANIZATION = privateRouteOrgId("stored-error-private");
const PRIVATE_TENANT = `${randomUUID()}-stored-error-private`;
const SHARED_TENANT = `${randomUUID()}-stored-error-shared`;
const GHOST_TENANT = `${randomUUID()}-stored-error-ghost`;

describe("given leaked results on the shared instance and on an organization's private instance", () => {
  let shared: ClickHouseClient;
  let isolated: ClickHouseClient;
  let routed: ReturnType<typeof routedTestQueryClient>;

  const errorOn = async (client: ClickHouseClient, tenantId: string) => {
    const result = await client.query({
      query: `SELECT TargetError AS Error FROM experiment_run_items FINAL WHERE TenantId = {tenantId:String}`,
      query_params: { tenantId },
      format: "JSONEachRow",
    });
    return ((await result.json()) as { Error: string }[]).map((row) => row.Error);
  };

  beforeAll(async () => {
    const endpoints = await startMigratedTestClickHouses({
      suite: "experiment-stored-error-placements",
      names: ["shared", "private"],
      environment: process.env,
    });
    const [sharedUrl, privateUrl] = endpoints.map((endpoint) => endpoint.url);
    if (!sharedUrl || !privateUrl) throw new Error("Two ClickHouse endpoints were not provisioned");
    shared = createClient({ url: sharedUrl });
    isolated = createClient({ url: privateUrl });
    routed = routedTestQueryClient({
      sharedUrl,
      privateUrls: { [PRIVATE_ORGANIZATION]: privateUrl },
      directory: {
        organizationForTenant: async (tenantId) => {
          // A tenant whose project is gone has no organisation to route by.
          if (tenantId === GHOST_TENANT) return null;
          return tenantId === PRIVATE_TENANT ? PRIVATE_ORGANIZATION : "organization-shared";
        },
      },
    });
    for (const [client, tenantId] of [
      [shared, SHARED_TENANT],
      [isolated, PRIVATE_TENANT],
      [shared, GHOST_TENANT],
    ] as const) {
      await client.insert({
        table: "experiment_run_items",
        format: "JSONEachRow",
        values: [{ ...item("target_leaked", { TargetError: LEAKED }), TenantId: tenantId }],
        clickhouse_settings: { async_insert: 0, date_time_input_format: "best_effort" },
      });
    }
  }, 300_000);

  afterAll(async () => {
    const closed = await Promise.allSettled([routed?.close(), shared?.close(), isolated?.close()]);
    const failed = closed.find((result) => result.status === "rejected");
    if (failed) throw failed.reason;
  });

  /** @scenario "The stored-error cleanup reaches tenants on a private ClickHouse instance" */
  it("redacts the result on each instance, each in place", async () => {
    await ExperimentStoredErrorRedactionService.create({
      storedErrors: ClickHouseExperimentStoredErrorRepository.create({
        client: routed.client,
        privateOrganizations: () => [...routed.client.privateRoutes().keys()],
      }),
      traces: { findErasedTraceIds: async () => [] },
    }).redact({
      dryRun: false,
      signal: new AbortController().signal,
      resumeFrom: null,
      save: async () => undefined,
    });

    expect(await errorOn(shared, SHARED_TENANT)).toEqual([REDACTED]);
    expect(await errorOn(isolated, PRIVATE_TENANT)).toEqual([REDACTED]);
    expect(await errorOn(shared, PRIVATE_TENANT)).toEqual([]);
  });

  /** @scenario "The stored-error cleanup passes a tenant whose project is gone" */
  it("passes a tenant no route reaches, names it, and redacts the others", async () => {
    const report = await ExperimentStoredErrorRedactionService.create({
      storedErrors: ClickHouseExperimentStoredErrorRepository.create({
        client: routed.client,
        privateOrganizations: () => [...routed.client.privateRoutes().keys()],
      }),
      traces: { findErasedTraceIds: async () => [] },
    }).redact({
      dryRun: false,
      signal: new AbortController().signal,
      resumeFrom: null,
      save: async () => undefined,
    });

    expect(report.tenantsSkipped).toBe(1);
    expect(report.skippedTenants).toEqual([GHOST_TENANT]);
    expect(await errorOn(shared, SHARED_TENANT)).toEqual([REDACTED]);
    expect(await errorOn(isolated, PRIVATE_TENANT)).toEqual([REDACTED]);
    expect(await errorOn(shared, GHOST_TENANT)).toEqual([LEAKED]);
  });
});
