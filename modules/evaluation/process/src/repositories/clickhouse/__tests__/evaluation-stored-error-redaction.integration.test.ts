/** @vitest-environment node */
/** Spec: modules/evaluation/specs/evaluation-service.feature */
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
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { ownProof } from "../../../__tests__/support/authorization-proofs.fixture.ts";
import {
  deleteSeededTenantRows,
  startMigratedClickHouse,
} from "../../../__tests__/support/monitor-performance.fixtures.ts";
import { EvaluationStoredErrorRedactionService } from "../../../services/evaluation-stored-error-redaction.service.ts";
import { EvaluationRedactStoredErrorsTask } from "../../../tasks/evaluation-redact-stored-errors.task.ts";
import { ClickHouseEvaluationStoredErrorRepository } from "../clickhouse.evaluation-stored-error.repository.ts";
import { EvaluationRunClickHouseErasureRepository } from "../evaluation-run-erasure.repository.ts";
import { EvaluationRunClickHouseReadRepository } from "../evaluation-run-read.repository.ts";
import { authorizedClickHouseFor } from "./support/authorized-clickhouse.support.ts";

const TENANT = `${randomUUID()}-stored-error-redaction`;
const LEAKED = `Error code: 401 - Incorrect API key provided: sk-proj-${"abcdEFGH1234wxyz"}.`;
const T0 = Date.now() - 60 * 60 * 1000;

const time = (offsetMs: number): string =>
  new Date(T0 + offsetMs).toISOString().replace("T", " ").replace("Z", "");

function run(evaluationId: string, overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    ProjectionId: evaluationId,
    TenantId: TENANT,
    EvaluationId: evaluationId,
    Version: "2025-01-14",
    EvaluatorId: "evaluator_1",
    EvaluatorType: "langevals/llm_boolean",
    Status: "error",
    LastProcessedEventId: "event_1",
    ScheduledAt: time(0),
    CreatedAt: time(0),
    UpdatedAt: time(0),
    LastEventOccurredAt: time(0),
    _retention_days: 90,
    ...overrides,
  };
}

let ch: ClickHouseClient;

async function latest(evaluationId: string) {
  const result = await ch.query({
    query: `
      SELECT Error, ErrorDetails, LastAttemptError, Details, _retention_days AS retention,
        toUnixTimestamp64Milli(CreatedAt) AS createdAt
      FROM evaluation_runs FINAL
      WHERE TenantId = {tenantId:String} AND EvaluationId = {evaluationId:String}
    `,
    query_params: { tenantId: TENANT, evaluationId },
    format: "JSONEachRow",
  });
  const rows = (await result.json()) as Record<string, unknown>[];
  return rows[0];
}

const latestRows = () => Promise.all(["eval_leaked", "eval_timeout", "eval_judged"].map(latest));

function sweep(dryRun: boolean, saved: StoredErrorRedactionReport[]) {
  return EvaluationStoredErrorRedactionService.create({
    storedErrors: ClickHouseEvaluationStoredErrorRepository.create({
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

describe("given stored evaluation runs whose errors quote a provider key", () => {
  beforeAll(async () => {
    ch = await startMigratedClickHouse();
    await ch.insert({
      table: "evaluation_runs",
      format: "JSONEachRow",
      values: [
        run("eval_leaked", { Error: LEAKED, LastAttemptError: LEAKED }),
        run("eval_leaked", { Error: LEAKED, LastAttemptError: LEAKED, UpdatedAt: time(5000) }),
        run("eval_timeout", { Error: "The judge timed out" }),
        run("eval_judged", { Status: "processed", Details: "token count: 1234, all fine" }),
      ],
      clickhouse_settings: { async_insert: 0 },
    });
  }, 300_000);

  afterAll(async () => {
    if (ch) await deleteSeededTenantRows({ client: ch, tenantId: TENANT });
  });

  /** @scenario "Stored evaluator errors written before the fix are redacted by a background step" */
  it("rewrites only the leaked run, keeps its other columns, and changes nothing on a second run", async () => {
    const dryRunSaves: StoredErrorRedactionReport[] = [];
    await sweep(true, dryRunSaves);
    expect(dryRunSaves).toEqual([]);
    expect((await latest("eval_leaked"))!.Error).toBe(LEAKED);

    const first = await sweep(false, []);
    expect(first.rowsRewritten).toBeGreaterThan(0);

    const leaked = await latest("eval_leaked");
    expect(leaked!.Error).toBe("Error code: 401 - Incorrect API key provided: [redacted]");
    expect(leaked!.LastAttemptError).toBe(leaked!.Error);
    expect(leaked!.retention).toBe(90);
    expect(Number(leaked!.createdAt)).toBe(T0);
    expect((await latest("eval_timeout"))!.Error).toBe("The judge timed out");
    expect((await latest("eval_judged"))!.Details).toBe("token count: 1234, all fine");

    const stored = await latestRows();
    const second = await sweep(false, []);
    expect(second.rowsRewritten).toBe(0);
    expect(await latestRows()).toEqual(stored);
  });

  /** @scenario "A run erased while the cleanup rewrites it stays erased" */
  it("leaves nothing of a run whose trace is erased while its newer version is inserted", async () => {
    await ch.insert({
      table: "evaluation_runs",
      format: "JSONEachRow",
      values: [run("eval_erased", { Error: LEAKED, TraceId: "trace_erased" })],
      clickhouse_settings: { async_insert: 0 },
    });
    const client = vendorQueryClient({ vendor: ch, indexes: [] });
    const erasure = EvaluationRunClickHouseErasureRepository.create({
      resolveQueryClient: async () => client,
    });
    let erased = false;
    // The trace is erased while the copy is inserted: the delete misses the copy it races.
    const racing: Parameters<typeof ClickHouseEvaluationStoredErrorRepository.create>[0]["client"] =
      {
        query: (request) => client.query(request),
        command: (request) => client.command(request),
        mutate: (request) => client.mutate(request),
        insert: async (request) => {
          if (erased) return client.insert(request);
          erased = true;
          await erasure.eraseTraces({ tenantId: TENANT, traceIds: ["trace_erased"] });
          await ch.insert({
            table: "evaluation_runs",
            format: "JSONEachRow",
            values: [
              run("eval_erased", {
                Error: "Error code: 401 - Incorrect API key provided: [redacted]",
                TraceId: "trace_erased",
                UpdatedAt: time(1),
              }),
            ],
            clickhouse_settings: { async_insert: 0 },
          });
        },
      };
    const erasingAfterRead = ClickHouseEvaluationStoredErrorRepository.create({ client: racing });

    await EvaluationStoredErrorRedactionService.create({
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
    const result = await ch.query({
      query: `
        SELECT toString(count()) AS n FROM evaluation_runs
        WHERE TenantId = {tenantId:String} AND EvaluationId = 'eval_erased'
      `,
      query_params: { tenantId: TENANT },
      format: "JSONEachRow",
    });
    expect(await result.json()).toEqual([{ n: "0" }]);
  });

  it("does not count a row another writer put at the next version as its own copy", async () => {
    await ch.insert({
      table: "evaluation_runs",
      format: "JSONEachRow",
      values: [run("eval_raced", { Error: LEAKED })],
      clickhouse_settings: { async_insert: 0 },
    });
    const client = vendorQueryClient({ vendor: ch, indexes: [] });
    // The read version is gone by the copy's INSERT; a projection wrote the next one instead.
    const raced: Parameters<typeof ClickHouseEvaluationStoredErrorRepository.create>[0]["client"] =
      {
        query: (request) => client.query(request),
        command: (request) => client.command(request),
        mutate: (request) => client.mutate(request),
        insert: async () => {
          await ch.insert({
            table: "evaluation_runs",
            format: "JSONEachRow",
            values: [run("eval_raced", { Status: "processed", UpdatedAt: time(1) })],
            clickhouse_settings: { async_insert: 0 },
          });
        },
      };
    const repository = ClickHouseEvaluationStoredErrorRepository.create({ client: raced });

    const [week] = await repository.findWeeks({ tenantId: TENANT, afterWeek: 0 });
    const written = await repository.rewriteErrorTexts({
      tenantId: TENANT,
      week: week!,
      signal: new AbortController().signal,
      row: {
        key: "eval_raced",
        traceIds: [],
        version: String(T0),
        status: "error",
        error: "Error code: 401 - Incorrect API key provided: [redacted]",
        errorDetails: null,
        lastAttemptError: null,
        details: null,
      },
    });

    expect(written).toBe("replaced");
  });

  it("writes nothing when the step is cancelled while the rewrite checks its version", async () => {
    await ch.insert({
      table: "evaluation_runs",
      format: "JSONEachRow",
      values: [run("eval_cancelled", { Error: LEAKED })],
      clickhouse_settings: { async_insert: 0 },
    });
    const client = vendorQueryClient({ vendor: ch, indexes: [] });
    const cancel = new AbortController();
    const cancelling: Parameters<
      typeof ClickHouseEvaluationStoredErrorRepository.create
    >[0]["client"] = {
      query: async <Row>(request: Parameters<typeof client.query>[0]) => {
        const result = await client.query<Row>(request);
        cancel.abort();
        return result;
      },
      command: (request) => client.command(request),
      mutate: (request) => client.mutate(request),
      insert: (request) => client.insert(request),
    };
    const repository = ClickHouseEvaluationStoredErrorRepository.create({ client: cancelling });

    const reader = ClickHouseEvaluationStoredErrorRepository.create({ client });
    const [week] = await reader.findWeeks({ tenantId: TENANT, afterWeek: 0 });
    const rewrite = repository.rewriteErrorTexts({
      tenantId: TENANT,
      week: week!,
      signal: cancel.signal,
      row: {
        key: "eval_cancelled",
        traceIds: [],
        version: String(T0),
        status: "error",
        error: "Error code: 401 - Incorrect API key provided: [redacted]",
        errorDetails: null,
        lastAttemptError: null,
        details: null,
      },
    });

    await expect(rewrite).rejects.toMatchObject({ name: "AbortError" });
    expect((await latest("eval_cancelled"))!.Error).toBe(LEAKED);
  });

  /** @scenario "The stored-error cleanup's newer version keeps every other column of the row" */
  it("carries every other column of a fully filled row into its newer version", async () => {
    const stored = async () => {
      const result = await ch.query({
        query: `
          SELECT * EXCEPT (Error, ErrorDetails, LastAttemptError, Details, UpdatedAt)
          FROM evaluation_runs FINAL
          WHERE TenantId = {tenantId:String} AND EvaluationId = {key:String}
        `,
        query_params: { tenantId: TENANT, key: "eval_full" },
        format: "JSONEachRow",
        clickhouse_settings: { output_format_json_quote_64bit_integers: 1 },
      });
      return (await result.json()) as Record<string, unknown>[];
    };
    await ch.insert({
      table: "evaluation_runs",
      format: "JSONEachRow",
      values: [
        await filledTestRow({
          client: ch,
          table: "evaluation_runs",
          at: time(0),
          overrides: run("eval_full", { Error: LEAKED }),
        }),
      ],
      clickhouse_settings: { async_insert: 0 },
    });
    const before = await stored();

    const report = await sweep(false, []);

    const copy = await ch.query({
      query: `
        SELECT Error AS text, toString(toUnixTimestamp64Milli(UpdatedAt)) AS version
        FROM evaluation_runs FINAL
        WHERE TenantId = {tenantId:String} AND EvaluationId = {key:String}
      `,
      query_params: { tenantId: TENANT, key: "eval_full" },
      format: "JSONEachRow",
    });
    expect(report.rowsRewritten).toBeGreaterThan(0);
    expect(before).toHaveLength(1);
    expect(await copy.json()).toEqual([
      { text: "Error code: 401 - Incorrect API key provided: [redacted]", version: String(T0 + 1) },
    ]);
    expect(await stored()).toEqual(before);
  });

  /** @scenario "The stored-error cleanup rewrites an error text larger than a request URL may carry" */
  it("rewrites a leaked error text over a megabyte long", async () => {
    const long = `${"the judge kept retrying the call. ".repeat(40_000)}${LEAKED}`;
    await ch.insert({
      table: "evaluation_runs",
      format: "JSONEachRow",
      values: [run("eval_huge", { Error: long })],
      clickhouse_settings: { async_insert: 0 },
    });

    await sweep(false, []);

    const stored = (await latest("eval_huge"))!.Error as string;
    expect(stored).toBe(
      `${"the judge kept retrying the call. ".repeat(40_000)}${"Error code: 401 - Incorrect API key provided: [redacted]"}`,
    );
  });
});

const WEEKS_TENANT = `${randomUUID()}-stored-error-weeks`;
const DAY_MS = 24 * 60 * 60 * 1000;

describe("given a leaked run stored in two weeks", () => {
  const errors = async (evaluationId: string) => {
    const result = await ch.query({
      query: `
        SELECT Error FROM evaluation_runs FINAL
        WHERE TenantId = {tenantId:String} AND EvaluationId = {evaluationId:String}
        ORDER BY ScheduledAt
        SETTINGS do_not_merge_across_partitions_select_final = 1
      `,
      query_params: { tenantId: WEEKS_TENANT, evaluationId },
      format: "JSONEachRow",
    });
    return ((await result.json()) as { Error: string }[]).map((row) => row.Error);
  };
  const redacted = "Error code: 401 - Incorrect API key provided: [redacted]";

  afterAll(async () => {
    if (ch) await deleteSeededTenantRows({ client: ch, tenantId: WEEKS_TENANT });
  });

  /** @scenario "The stored-error cleanup redacts a run's newest version in each week it is stored in" */
  it("redacts both weeks, and keeps a copy that would tie with the other week's version", async () => {
    ch = await startMigratedClickHouse();
    const stored = (evaluationId: string, daysAgo: number, updatedMs: number) => ({
      ...run(evaluationId, {
        Error: LEAKED,
        ScheduledAt: time(-daysAgo * DAY_MS),
        UpdatedAt: time(updatedMs),
      }),
      TenantId: WEEKS_TENANT,
    });
    await ch.insert({
      table: "evaluation_runs",
      format: "JSONEachRow",
      values: [
        stored("eval_two_weeks", 21, 0),
        stored("eval_two_weeks", 0, 5000),
        stored("eval_tied", 21, 0),
        stored("eval_tied", 0, 1),
      ],
      clickhouse_settings: { async_insert: 0 },
    });

    const report = await sweep(false, []);

    expect(await errors("eval_two_weeks")).toEqual([redacted, redacted]);
    expect(await errors("eval_tied")).toEqual([LEAKED, redacted]);
    expect(report.keptRows).toEqual([{ tenantId: WEEKS_TENANT, key: "eval_tied" }]);
  });
});

const RETENTION_TENANT = `${randomUUID()}-stored-error-retention`;

describe("given a leaked run past its retention that ClickHouse has not deleted yet", () => {
  let client: ClickHouseClient;

  const daysAgo = (days: number): string => time(-days * 24 * 60 * 60 * 1000);

  /** The table is partitioned by `ScheduledAt`; retention counts from `UpdatedAt`. */
  const stored = (key: string, overrides: Record<string, unknown>) => ({
    ...run(key, { Error: LEAKED, _retention_days: 49, ...overrides }),
    TenantId: RETENTION_TENANT,
  });

  const expiredVersions = async () => {
    const result = await client.query({
      query: `
        SELECT count() AS n FROM evaluation_runs
        WHERE TenantId = {tenantId:String} AND EvaluationId = 'a_expired'
      `,
      query_params: { tenantId: RETENTION_TENANT },
      format: "JSONEachRow",
    });
    return Number(((await result.json()) as { n: string }[])[0]!.n);
  };

  const deleteRows = () =>
    client.command({
      query: "ALTER TABLE evaluation_runs DELETE WHERE TenantId = {tenantId:String}",
      query_params: { tenantId: RETENTION_TENANT },
      clickhouse_settings: { mutations_sync: "2" },
    });

  beforeAll(async () => {
    const [endpoint] = await startMigratedTestClickHouses({
      suite: "evaluation-stored-error-retention",
      names: ["schema"],
      environment: process.env,
    });
    if (!endpoint) throw new Error("No ClickHouse endpoint was provisioned");
    await reconcileTTL({ connectionUrl: endpoint.url, managedTables: ["evaluation_runs"] });
    client = createClient({ url: endpoint.url });
    // A migrated test database keeps expired rows; these tests need ClickHouse to delete them.
    await client.command({ query: "SYSTEM START TTL MERGES evaluation_runs" });
    // As between two merges: only a part whose every row has expired is dropped.
    await client.command({
      query:
        "ALTER TABLE evaluation_runs MODIFY SETTING ttl_only_drop_parts = 1, " +
        "max_bytes_to_merge_at_max_space_in_pool = 1, max_bytes_to_merge_at_min_space_in_pool = 1",
    });
  }, 300_000);

  beforeEach(async () => {
    await deleteRows();
    await client.insert({
      table: "evaluation_runs",
      format: "JSONEachRow",
      values: [
        stored("a_expired", {
          ScheduledAt: daysAgo(10),
          UpdatedAt: daysAgo(100),
          TraceId: "trace_1",
        }),
        stored("b_retained", {
          ScheduledAt: daysAgo(100),
          UpdatedAt: daysAgo(10),
          TraceId: "trace_1",
        }),
        // In the expired run's part, which ClickHouse would drop at once without it.
        stored("c_timeout", {
          ScheduledAt: daysAgo(10),
          UpdatedAt: daysAgo(10),
          Error: "timed out",
        }),
      ],
      clickhouse_settings: { async_insert: 0, date_time_input_format: "best_effort" },
    });
  });

  afterAll(async () => {
    if (!client) return;
    await client.command({ query: "SYSTEM STOP TTL MERGES evaluation_runs" });
    await deleteRows();
    await client.close();
  });

  type StoredErrorClient = Parameters<
    typeof ClickHouseEvaluationStoredErrorRepository.create
  >[0]["client"];

  const redact = (from: StoredErrorClient) =>
    EvaluationStoredErrorRedactionService.create({
      storedErrors: ClickHouseEvaluationStoredErrorRepository.create({ client: from }),
      traces: { findErasedTraceIds: async () => [] },
    }).redact({
      dryRun: false,
      signal: new AbortController().signal,
      resumeFrom: null,
      save: async () => undefined,
    });

  /** @scenario "The stored-error cleanup passes a run already past its retention" */
  it("counts the expired run as kept, and redacts the one after it", async () => {
    const queries = vendorQueryClient({ vendor: client, indexes: [] });
    // ClickHouse drops the expired copy in milliseconds; waiting for it makes the order certain.
    const dropping: StoredErrorClient = {
      query: (request) => queries.query(request),
      command: (request) => queries.command(request),
      mutate: (request) => queries.mutate(request),
      insert: async (request) => {
        await queries.insert(request);
        await expect.poll(expiredVersions, { timeout: 30_000 }).toBe(1);
      },
    };
    const report = await redact(dropping);

    const rows = await client.query({
      query: `
        SELECT EvaluationId AS id, Error AS error FROM evaluation_runs FINAL
        WHERE TenantId = {tenantId:String} ORDER BY id
      `,
      query_params: { tenantId: RETENTION_TENANT },
      format: "JSONEachRow",
    });
    expect(await rows.json()).toEqual([
      { id: "a_expired", error: LEAKED },
      { id: "b_retained", error: "Error code: 401 - Incorrect API key provided: [redacted]" },
      { id: "c_timeout", error: "timed out" },
    ]);
    expect(report.rowsRewritten).toBe(1);
    expect(report.keptRows).toEqual([{ tenantId: RETENTION_TENANT, key: "a_expired" }]);
  });

  /** @scenario "The stored-error task rewrites a run kept before its retention was raised" */
  it("rewrites the kept run with the operator's task once its retention is raised", async () => {
    const queries = vendorQueryClient({ vendor: client, indexes: [] });
    await redact(queries);
    await expect.poll(expiredVersions, { timeout: 30_000 }).toBe(1);
    await client.command({
      query:
        "ALTER TABLE evaluation_runs UPDATE _retention_days = 400 WHERE TenantId = {tenantId:String}",
      query_params: { tenantId: RETENTION_TENANT },
      clickhouse_settings: { mutations_sync: "2" },
    });
    const task = EvaluationRedactStoredErrorsTask.create({
      redaction: EvaluationStoredErrorRedactionService.create({
        storedErrors: ClickHouseEvaluationStoredErrorRepository.create({ client: queries }),
        traces: { findErasedTraceIds: async () => [] },
      }),
      projects: { findOrganizationIds: async () => [{ id: RETENTION_TENANT }] },
    });
    const errorAfter = async (...args: string[]) => {
      await task.run({ args: [...args, RETENTION_TENANT], signal: new AbortController().signal });
      const rows = await client.query({
        query: `
          SELECT Error AS error FROM evaluation_runs FINAL
          WHERE TenantId = {tenantId:String} AND EvaluationId = 'a_expired'
        `,
        query_params: { tenantId: RETENTION_TENANT },
        format: "JSONEachRow",
      });
      return rows.json();
    };

    expect(await errorAfter()).toEqual([{ error: LEAKED }]);
    expect(await errorAfter("--apply")).toEqual([
      { error: "Error code: 401 - Incorrect API key provided: [redacted]" },
    ]);
    expect(await errorAfter("--apply")).toEqual([
      { error: "Error code: 401 - Incorrect API key provided: [redacted]" },
    ]);
  });

  /** @scenario "The stored-error task deletes a run past its retention from ClickHouse" */
  it("deletes the expired run only with --delete-expired, and leaves the others as they were", async () => {
    await client.command({ query: "SYSTEM STOP TTL MERGES evaluation_runs" });
    const written = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    try {
      const task = EvaluationRedactStoredErrorsTask.create({
        redaction: EvaluationStoredErrorRedactionService.create({
          storedErrors: ClickHouseEvaluationStoredErrorRepository.create({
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
            SELECT EvaluationId AS id, Error AS error FROM evaluation_runs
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
      await client.command({ query: "SYSTEM START TTL MERGES evaluation_runs" });
    }
  });

  /** @scenario "Deleting an expired version of a run leaves its retained version" */
  it("deletes a key's expired version and keeps the retained one stored beside it", async () => {
    await client.command({ query: "SYSTEM STOP TTL MERGES evaluation_runs" });
    try {
      await deleteRows();
      for (const days of [49, 400]) {
        await client.insert({
          table: "evaluation_runs",
          format: "JSONEachRow",
          values: [
            stored("a_expired", {
              ScheduledAt: daysAgo(10),
              UpdatedAt: daysAgo(100),
              _retention_days: days,
            }),
          ],
          clickhouse_settings: { async_insert: 0, date_time_input_format: "best_effort" },
        });
      }
      const versions = async () => {
        const rows = await client.query({
          query: `
            SELECT toUInt32(_retention_days) AS days, toUInt32(toYearWeek(ScheduledAt)) AS week,
              toString(toUnixTimestamp64Milli(UpdatedAt)) AS version
            FROM evaluation_runs WHERE TenantId = {tenantId:String} ORDER BY days
          `,
          query_params: { tenantId: RETENTION_TENANT },
          format: "JSONEachRow",
        });
        return rows.json<{ days: number; week: number; version: string }>();
      };
      const both = await versions();
      expect(both.map(({ days }) => days)).toEqual([49, 400]);
      const [{ week } = { week: 0 }] = both;

      await ClickHouseEvaluationStoredErrorRepository.create({
        client: vendorQueryClient({ vendor: client, indexes: [] }),
      }).deleteExpiredRows({
        tenantId: RETENTION_TENANT,
        week,
        versions: both.map(({ version }) => ({ key: "a_expired", version })),
        nowSeconds: Math.floor(Date.now() / 1_000),
      });

      expect(await versions()).toEqual(both.slice(1));
    } finally {
      await client.command({ query: "SYSTEM START TTL MERGES evaluation_runs" });
    }
  });

  /** @scenario "A run the stored-error cleanup kept still opens and lists" */
  it("opens the kept run by its id, and lists it on its trace", async () => {
    await redact(vendorQueryClient({ vendor: client, indexes: [] }));
    await expect.poll(expiredVersions, { timeout: 30_000 }).toBe(1);
    const reads = EvaluationRunClickHouseReadRepository.create({
      clickhouse: authorizedClickHouseFor(client),
    });
    const authorization = ownProof({ projectId: RETENTION_TENANT });

    const opened = await reads.getByEvaluationId({
      authorization,
      evaluationId: "a_expired",
      retention: { findRetentionDays: async () => [49], getPlatformDefaultRetentionDays: () => 49 },
    });
    const onTrace = await reads.findTraceEvaluations({ authorization, traceIds: ["trace_1"] });

    expect(opened).toMatchObject({ evaluationId: "a_expired", status: "error", error: LEAKED });
    expect(new Map(onTrace.map((listed) => [listed.evaluationId, listed.error]))).toEqual(
      new Map([
        ["a_expired", LEAKED],
        ["b_retained", "Error code: 401 - Incorrect API key provided: [redacted]"],
      ]),
    );
  });

  /** @scenario "The stored-error cleanup passes a run already past its retention" */
  it("counts the expired run as kept while ClickHouse still holds its copy", async () => {
    await client.command({ query: "SYSTEM STOP TTL MERGES evaluation_runs" });
    try {
      const report = await redact(vendorQueryClient({ vendor: client, indexes: [] }));

      expect(await expiredVersions()).toBe(2);
      expect(report.rowsRewritten).toBe(1);
      expect(report.keptRows).toEqual([{ tenantId: RETENTION_TENANT, key: "a_expired" }]);
    } finally {
      await client.command({ query: "SYSTEM START TTL MERGES evaluation_runs" });
    }
  });
});

const PRIVATE_ORGANIZATION = privateRouteOrgId("stored-error-private");
const PRIVATE_TENANT = `${randomUUID()}-stored-error-private`;
const SHARED_TENANT = `${randomUUID()}-stored-error-shared`;
const GHOST_TENANT = `${randomUUID()}-stored-error-ghost`;

describe("given leaked runs on the shared instance and on an organization's private instance", () => {
  let shared: ClickHouseClient;
  let isolated: ClickHouseClient;
  let routed: ReturnType<typeof routedTestQueryClient>;

  const errorOn = async (client: ClickHouseClient, tenantId: string) => {
    const result = await client.query({
      query: `SELECT Error FROM evaluation_runs FINAL WHERE TenantId = {tenantId:String}`,
      query_params: { tenantId },
      format: "JSONEachRow",
    });
    return ((await result.json()) as { Error: string }[]).map((row) => row.Error);
  };

  beforeAll(async () => {
    const endpoints = await startMigratedTestClickHouses({
      suite: "evaluation-stored-error-placements",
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
        table: "evaluation_runs",
        format: "JSONEachRow",
        values: [{ ...run("eval_leaked", { Error: LEAKED }), TenantId: tenantId }],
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
  it("redacts the run on each instance, each in place", async () => {
    await EvaluationStoredErrorRedactionService.create({
      storedErrors: ClickHouseEvaluationStoredErrorRepository.create({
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

    const redacted = "Error code: 401 - Incorrect API key provided: [redacted]";
    expect(await errorOn(shared, SHARED_TENANT)).toEqual([redacted]);
    expect(await errorOn(isolated, PRIVATE_TENANT)).toEqual([redacted]);
    expect(await errorOn(shared, PRIVATE_TENANT)).toEqual([]);
  });

  it("redacts a private instance's run where no shared instance is configured", async () => {
    const tenantId = `${randomUUID()}-stored-error-private-only`;
    await isolated.insert({
      table: "evaluation_runs",
      format: "JSONEachRow",
      values: [{ ...run("eval_leaked", { Error: LEAKED }), TenantId: tenantId }],
      clickhouse_settings: { async_insert: 0, date_time_input_format: "best_effort" },
    });
    const privateUrl = routed.client.privateRoutes().get(PRIVATE_ORGANIZATION)!;
    const privateOnly = routedTestQueryClient({
      privateUrls: { [PRIVATE_ORGANIZATION]: privateUrl },
      directory: { organizationForTenant: async () => PRIVATE_ORGANIZATION },
    });

    try {
      await EvaluationStoredErrorRedactionService.create({
        storedErrors: ClickHouseEvaluationStoredErrorRepository.create({
          client: privateOnly.client,
          privateOrganizations: () => [...privateOnly.client.privateRoutes().keys()],
        }),
        traces: { findErasedTraceIds: async () => [] },
      }).redact({
        dryRun: false,
        signal: new AbortController().signal,
        resumeFrom: null,
        save: async () => undefined,
      });
    } finally {
      await privateOnly.close();
    }

    expect(await errorOn(isolated, tenantId)).toEqual([
      "Error code: 401 - Incorrect API key provided: [redacted]",
    ]);
  });

  /** @scenario "The stored-error cleanup passes a tenant whose project is gone" */
  it("passes a tenant no route reaches, names it, and redacts the others", async () => {
    const report = await EvaluationStoredErrorRedactionService.create({
      storedErrors: ClickHouseEvaluationStoredErrorRepository.create({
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
    expect(await errorOn(shared, SHARED_TENANT)).toEqual([
      "Error code: 401 - Incorrect API key provided: [redacted]",
    ]);
    expect(await errorOn(isolated, PRIVATE_TENANT)).toEqual([
      "Error code: 401 - Incorrect API key provided: [redacted]",
    ]);
    expect(await errorOn(shared, GHOST_TENANT)).toEqual([LEAKED]);
  });
});
