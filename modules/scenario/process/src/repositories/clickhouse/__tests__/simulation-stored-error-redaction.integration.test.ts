/** @vitest-environment node */
/** Spec: modules/scenario/specs/scenario-error-redaction.feature */
import { randomUUID } from "node:crypto";

import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { DEFAULT_CLICKHOUSE_SETTINGS } from "@langwatch/clickhouse-client";
import {
  filledTestRow,
  migrateTestClickHouseOnce,
  privateRouteOrgId,
  routedTestQueryClient,
  startTestClickHouseEndpoints,
  vendorQueryClient,
} from "@langwatch/clickhouse-client/testing";
import { ClickHouseMigrateTask, reconcileTTL } from "@langwatch/clickhouse-migrations";
import { startMigratedTestClickHouses } from "@langwatch/clickhouse-migrations/testing";
import type { StoredErrorRedactionReport } from "@langwatch/evaluation-contract";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { SimulationStoredErrorRedactionService } from "../../../services/simulation-stored-error-redaction.service.ts";
import { ScenarioRedactStoredErrorsTask } from "../../../tasks/scenario-redact-stored-errors.task.ts";
import { ClickHouseSimulationStoredErrorRepository } from "../clickhouse.simulation-stored-error.repository.ts";
import { SimulationClickHouseRepository } from "../simulation-clickhouse.repository.ts";
import { scenarioClickHouseOver } from "./simulation-clickhouse-rows.fixture.ts";

const TENANT = `${randomUUID()}-stored-error-redaction`;
const LEAKED = `Error code: 401 - Incorrect API key provided: sk-proj-${"abcdEFGH1234wxyz"}.`;
const REDACTED = "Error code: 401 - Incorrect API key provided: [redacted]";
const T0 = Date.now() - 60 * 60 * 1000;

const time = (offsetMs: number): string =>
  new Date(T0 + offsetMs).toISOString().replace("T", " ").replace("Z", "");

function run(scenarioRunId: string, overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    ProjectionId: scenarioRunId,
    TenantId: TENANT,
    ScenarioRunId: scenarioRunId,
    ScenarioId: "scenario_1",
    BatchRunId: "batch_1",
    ScenarioSetId: "set_1",
    Version: "v1",
    Status: "ERROR",
    StartedAt: time(0),
    CreatedAt: time(0),
    UpdatedAt: time(0),
    _retention_days: 90,
    ...overrides,
  };
}

let ch: ClickHouseClient;

/** A ClickHouse endpoint on the shipped migrations, without the cluster engines. */
async function startMigratedClickHouse(): Promise<ClickHouseClient> {
  const [endpoint] = await startTestClickHouseEndpoints({
    suite: "scenario-stored-error-redaction",
    names: ["schema"],
    environment: process.env,
  });
  if (!endpoint) throw new Error("No ClickHouse endpoint was provisioned");
  await migrateTestClickHouseOnce({
    url: endpoint.url,
    migrate: async () => {
      const previousCluster = process.env.CLICKHOUSE_CLUSTER;
      delete process.env.CLICKHOUSE_CLUSTER;
      try {
        await ClickHouseMigrateTask.createFromConfig({
          config: { buildTime: false, sharedUrl: endpoint.url, privateEndpoints: [] },
        }).execute();
      } finally {
        if (previousCluster !== undefined) process.env.CLICKHOUSE_CLUSTER = previousCluster;
      }
    },
  });
  return createClient({
    url: endpoint.url,
    clickhouse_settings: { ...DEFAULT_CLICKHOUSE_SETTINGS, date_time_input_format: "best_effort" },
  });
}

async function latest(scenarioRunId: string) {
  const result = await ch.query({
    query: `
      SELECT Error, Reasoning AS reasoning, \`Evaluations.Details\` AS details, _retention_days AS retention
      FROM simulation_runs FINAL
      WHERE TenantId = {tenantId:String} AND ScenarioRunId = {scenarioRunId:String}
    `,
    query_params: { tenantId: TENANT, scenarioRunId },
    format: "JSONEachRow",
  });
  const rows = (await result.json()) as Record<string, unknown>[];
  return rows[0];
}

const latestRows = () => Promise.all(["run_failed", "run_judged"].map(latest));

function sweep(dryRun: boolean, saved: StoredErrorRedactionReport[]) {
  return SimulationStoredErrorRedactionService.create({
    storedErrors: ClickHouseSimulationStoredErrorRepository.create({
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

describe("given stored scenario runs whose errors quote a provider key", () => {
  beforeAll(async () => {
    ch = await startMigratedClickHouse();
    await ch.insert({
      table: "simulation_runs",
      format: "JSONEachRow",
      values: [
        run("run_failed", { Error: LEAKED, Reasoning: LEAKED }),
        run("run_judged", {
          Status: "FAILED",
          "Evaluations.EvaluatorId": ["evaluator_1", "evaluator_2"],
          "Evaluations.Name": ["judge", "tone"],
          "Evaluations.Status": ["error", "passed"],
          "Evaluations.Required": [1, 0],
          "Evaluations.Passed": [null, 1],
          "Evaluations.Score": [null, null],
          "Evaluations.Label": ["", ""],
          "Evaluations.Details": [LEAKED, "token count: 1234, all fine"],
          "Evaluations.CostAmount": [null, null],
          "Evaluations.CostCurrency": ["", ""],
          "Evaluations.InputsJson": ["", ""],
        }),
      ],
      clickhouse_settings: { async_insert: 0 },
    });
  }, 300_000);

  afterAll(async () => {
    if (!ch) return;
    await ch.command({
      query: "ALTER TABLE simulation_runs DELETE WHERE TenantId = {tenantId:String}",
      query_params: { tenantId: TENANT },
    });
    await ch.close();
  });

  /** @scenario "Scenario errors stored before the fix are redacted by a background step" */
  it("rewrites the run error and the errored judge's details only, and nothing on a second run", async () => {
    const dryRunSaves: StoredErrorRedactionReport[] = [];
    await sweep(true, dryRunSaves);
    expect(dryRunSaves).toEqual([]);
    expect((await latest("run_failed"))!.Error).toBe(LEAKED);

    const first = await sweep(false, []);
    expect(first.rowsRewritten).toBeGreaterThan(0);

    expect((await latest("run_failed"))!.Error).toBe(REDACTED);
    expect((await latest("run_failed"))!.reasoning).toBe(REDACTED);
    expect((await latest("run_failed"))!.retention).toBe(90);
    expect((await latest("run_judged"))!.details).toEqual([
      REDACTED,
      "token count: 1234, all fine",
    ]);

    const stored = await latestRows();
    const second = await sweep(false, []);
    expect(second.rowsRewritten).toBe(0);
    expect(await latestRows()).toEqual(stored);
  });

  /** @scenario "A run erased while the cleanup rewrites it stays erased" */
  it("leaves nothing of a run erased while its newer version is inserted", async () => {
    await ch.insert({
      table: "simulation_runs",
      format: "JSONEachRow",
      values: [run("run_erased", { Error: LEAKED, TraceIds: ["trace_erased"] })],
      clickhouse_settings: { async_insert: 0 },
    });
    const client = vendorQueryClient({ vendor: ch, indexes: [] });
    let erased = false;
    // The trace is erased while the copy is inserted: the delete misses the copy it races.
    const racing: Parameters<typeof ClickHouseSimulationStoredErrorRepository.create>[0]["client"] =
      {
        query: (request) => client.query(request),
        command: (request) => client.command(request),
        mutate: (request) => client.mutate(request),
        insert: async (request) => {
          if (erased) return client.insert(request);
          erased = true;
          await ch.command({
            query:
              "ALTER TABLE simulation_runs DELETE WHERE TenantId = {tenantId:String} " +
              "AND ScenarioRunId IN {runIds:Array(String)}",
            query_params: { tenantId: TENANT, runIds: ["run_erased"] },
            clickhouse_settings: { mutations_sync: "2" },
          });
          await ch.insert({
            table: "simulation_runs",
            format: "JSONEachRow",
            values: [
              run("run_erased", {
                Error: REDACTED,
                TraceIds: ["trace_erased"],
                UpdatedAt: time(1),
              }),
            ],
            clickhouse_settings: { async_insert: 0 },
          });
        },
      };
    const erasingAfterRead = ClickHouseSimulationStoredErrorRepository.create({ client: racing });

    await SimulationStoredErrorRedactionService.create({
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
        SELECT toString(count()) AS n FROM simulation_runs
        WHERE TenantId = {tenantId:String} AND ScenarioRunId = 'run_erased'
      `,
      query_params: { tenantId: TENANT },
      format: "JSONEachRow",
    });
    expect(await rows.json()).toEqual([{ n: "0" }]);
  });

  /** @scenario "A run a newer writer replaced while the cleanup wrote it is read again" */
  it("redacts the newer version another writer put after the copy", async () => {
    await ch.insert({
      table: "simulation_runs",
      format: "JSONEachRow",
      values: [run("run_raced", { Error: LEAKED })],
      clickhouse_settings: { async_insert: 0 },
    });
    const client = vendorQueryClient({ vendor: ch, indexes: [] });
    let raced = false;
    // A metrics writer carries the stored error into a newer version just after the copy.
    const racing: Parameters<typeof ClickHouseSimulationStoredErrorRepository.create>[0]["client"] =
      {
        query: (request) => client.query(request),
        command: (request) => client.command(request),
        mutate: (request) => client.mutate(request),
        insert: async (request) => {
          await client.insert(request);
          if (raced) return;
          raced = true;
          await ch.insert({
            table: "simulation_runs",
            format: "JSONEachRow",
            values: [run("run_raced", { Error: LEAKED, UpdatedAt: time(5) })],
            clickhouse_settings: { async_insert: 0 },
          });
        },
      };

    await SimulationStoredErrorRedactionService.create({
      storedErrors: ClickHouseSimulationStoredErrorRepository.create({ client: racing }),
      traces: { findErasedTraceIds: async () => [] },
    }).redact({
      dryRun: false,
      signal: new AbortController().signal,
      resumeFrom: null,
      save: async () => undefined,
    });

    expect(raced).toBe(true);
    expect((await latest("run_raced"))!.Error).toBe(REDACTED);
  });

  /** @scenario "The stored-error cleanup's newer version keeps every other column of the row" */
  it("carries every other column of a fully filled row into its newer version", async () => {
    const stored = async () => {
      const result = await ch.query({
        query: `
          SELECT * EXCEPT (Error, Reasoning, \`Evaluations.Details\`, UpdatedAt)
          FROM simulation_runs FINAL
          WHERE TenantId = {tenantId:String} AND ScenarioRunId = {key:String}
        `,
        query_params: { tenantId: TENANT, key: "run_full" },
        format: "JSONEachRow",
        clickhouse_settings: { output_format_json_quote_64bit_integers: 1 },
      });
      return (await result.json()) as Record<string, unknown>[];
    };
    await ch.insert({
      table: "simulation_runs",
      format: "JSONEachRow",
      values: [
        await filledTestRow({
          client: ch,
          table: "simulation_runs",
          at: time(0),
          overrides: run("run_full", { Error: LEAKED }),
        }),
      ],
      clickhouse_settings: { async_insert: 0 },
    });
    const before = await stored();

    const report = await sweep(false, []);

    const copy = await ch.query({
      query: `
        SELECT Error AS text, toString(toUnixTimestamp64Milli(UpdatedAt)) AS version
        FROM simulation_runs FINAL
        WHERE TenantId = {tenantId:String} AND ScenarioRunId = {key:String}
      `,
      query_params: { tenantId: TENANT, key: "run_full" },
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
      table: "simulation_runs",
      format: "JSONEachRow",
      values: [run("run_huge", { Error: long })],
      clickhouse_settings: { async_insert: 0 },
    });

    await sweep(false, []);

    const stored = (await latest("run_huge"))!.Error as string;
    expect(stored).toBe(`${"the judge kept retrying the call. ".repeat(40_000)}${REDACTED}`);
  });
});

const WEEKS_TENANT = `${randomUUID()}-stored-error-weeks`;
const DAY_MS = 24 * 60 * 60 * 1000;

describe("given a leaked run stored in two weeks", () => {
  let client: ClickHouseClient;

  const errors = async (scenarioRunId: string) => {
    const result = await client.query({
      query: `
        SELECT Error FROM simulation_runs FINAL
        WHERE TenantId = {tenantId:String} AND ScenarioRunId = {scenarioRunId:String}
        ORDER BY StartedAt
        SETTINGS do_not_merge_across_partitions_select_final = 1
      `,
      query_params: { tenantId: WEEKS_TENANT, scenarioRunId },
      format: "JSONEachRow",
    });
    return ((await result.json()) as { Error: string }[]).map((row) => row.Error);
  };

  beforeAll(async () => {
    client = await startMigratedClickHouse();
  }, 300_000);

  afterAll(async () => {
    if (!client) return;
    await client.command({
      query: "ALTER TABLE simulation_runs DELETE WHERE TenantId = {tenantId:String}",
      query_params: { tenantId: WEEKS_TENANT },
    });
    await client.close();
  });

  /** @scenario "The stored-error cleanup redacts a run's newest version in each week it is stored in" */
  it("redacts both weeks, and keeps a copy that would tie with the other week's version", async () => {
    const stored = (scenarioRunId: string, daysAgo: number, updatedMs: number) => ({
      ...run(scenarioRunId, {
        Error: LEAKED,
        StartedAt: time(-daysAgo * DAY_MS),
        UpdatedAt: time(updatedMs),
      }),
      TenantId: WEEKS_TENANT,
    });
    await client.insert({
      table: "simulation_runs",
      format: "JSONEachRow",
      values: [
        stored("run_two_weeks", 21, 0),
        stored("run_two_weeks", 0, 5000),
        stored("run_tied", 21, 0),
        stored("run_tied", 0, 1),
      ],
      clickhouse_settings: { async_insert: 0 },
    });

    const report = await SimulationStoredErrorRedactionService.create({
      storedErrors: ClickHouseSimulationStoredErrorRepository.create({
        client: vendorQueryClient({ vendor: client, indexes: [] }),
      }),
      traces: { findErasedTraceIds: async () => [] },
    }).redact({
      dryRun: false,
      signal: new AbortController().signal,
      resumeFrom: null,
      save: async () => undefined,
    });

    expect(await errors("run_two_weeks")).toEqual([REDACTED, REDACTED]);
    expect(await errors("run_tied")).toEqual([LEAKED, REDACTED]);
    expect(report.keptRows).toEqual([{ tenantId: WEEKS_TENANT, key: "run_tied" }]);
  });
});

const RETENTION_TENANT = `${randomUUID()}-stored-error-retention`;

describe("given a leaked run past its retention that ClickHouse has not deleted yet", () => {
  let client: ClickHouseClient;

  const stored = (key: string, retentionDays: number) => ({
    ...run(key, {
      Verdict: "failure",
      Error: LEAKED,
      StartedAt: time(-100 * DAY_MS),
      _retention_days: retentionDays,
    }),
    TenantId: RETENTION_TENANT,
  });

  const expiredVersions = async () => {
    const result = await client.query({
      query: `
        SELECT count() AS n FROM simulation_runs
        WHERE TenantId = {tenantId:String} AND ScenarioRunId = 'a_expired'
      `,
      query_params: { tenantId: RETENTION_TENANT },
      format: "JSONEachRow",
    });
    return Number(((await result.json()) as { n: string }[])[0]!.n);
  };

  const deleteRows = () =>
    client.command({
      query: "ALTER TABLE simulation_runs DELETE WHERE TenantId = {tenantId:String}",
      query_params: { tenantId: RETENTION_TENANT },
      clickhouse_settings: { mutations_sync: "2" },
    });

  beforeAll(async () => {
    const [endpoint] = await startMigratedTestClickHouses({
      suite: "scenario-stored-error-retention",
      names: ["schema"],
      environment: process.env,
    });
    if (!endpoint) throw new Error("No ClickHouse endpoint was provisioned");
    await reconcileTTL({ connectionUrl: endpoint.url, managedTables: ["simulation_runs"] });
    client = createClient({ url: endpoint.url });
    // A migrated test database keeps expired rows; these tests need ClickHouse to delete them.
    await client.command({ query: "SYSTEM START TTL MERGES simulation_runs" });
    // As between two merges: only a part whose every row has expired is dropped.
    await client.command({
      query:
        "ALTER TABLE simulation_runs MODIFY SETTING ttl_only_drop_parts = 1, " +
        "max_bytes_to_merge_at_max_space_in_pool = 1, max_bytes_to_merge_at_min_space_in_pool = 1",
    });
  }, 300_000);

  beforeEach(async () => {
    await deleteRows();
    await client.insert({
      table: "simulation_runs",
      format: "JSONEachRow",
      values: [stored("a_expired", 49), stored("b_retained", 400)],
      clickhouse_settings: { async_insert: 0, date_time_input_format: "best_effort" },
    });
  });

  afterAll(async () => {
    if (!client) return;
    await client.command({ query: "SYSTEM STOP TTL MERGES simulation_runs" });
    await deleteRows();
    await client.close();
  });

  type StoredErrorClient = Parameters<
    typeof ClickHouseSimulationStoredErrorRepository.create
  >[0]["client"];

  const redact = (from: StoredErrorClient) =>
    SimulationStoredErrorRedactionService.create({
      storedErrors: ClickHouseSimulationStoredErrorRepository.create({ client: from }),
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
        SELECT ScenarioRunId AS id, Error AS error FROM simulation_runs FINAL
        WHERE TenantId = {tenantId:String} ORDER BY id
      `,
      query_params: { tenantId: RETENTION_TENANT },
      format: "JSONEachRow",
    });
    expect(await rows.json()).toEqual([
      { id: "a_expired", error: LEAKED },
      { id: "b_retained", error: REDACTED },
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
        "ALTER TABLE simulation_runs UPDATE _retention_days = 400 WHERE TenantId = {tenantId:String}",
      query_params: { tenantId: RETENTION_TENANT },
      clickhouse_settings: { mutations_sync: "2" },
    });
    const task = ScenarioRedactStoredErrorsTask.create({
      redaction: SimulationStoredErrorRedactionService.create({
        storedErrors: ClickHouseSimulationStoredErrorRepository.create({ client: queries }),
        traces: { findErasedTraceIds: async () => [] },
      }),
      projects: { findOrganizationIds: async () => [{ id: RETENTION_TENANT }] },
    });
    const errorAfter = async (...args: string[]) => {
      await task.run({ args: [...args, RETENTION_TENANT], signal: new AbortController().signal });
      const rows = await client.query({
        query: `
          SELECT Error AS error FROM simulation_runs FINAL
          WHERE TenantId = {tenantId:String} AND ScenarioRunId = 'a_expired'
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

  /** @scenario "The stored-error task deletes a run past its retention from ClickHouse" */
  it("deletes the expired run only with --delete-expired, and leaves the others as they were", async () => {
    await client.command({ query: "SYSTEM STOP TTL MERGES simulation_runs" });
    const written = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    try {
      const task = ScenarioRedactStoredErrorsTask.create({
        redaction: SimulationStoredErrorRedactionService.create({
          storedErrors: ClickHouseSimulationStoredErrorRepository.create({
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
            SELECT ScenarioRunId AS id, Error AS error FROM simulation_runs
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
      await client.command({ query: "SYSTEM START TTL MERGES simulation_runs" });
    }
  });

  /** @scenario "Deleting an expired version of a run leaves its retained version" */
  it("deletes a key's expired version and keeps the retained one stored beside it", async () => {
    await client.command({ query: "SYSTEM STOP TTL MERGES simulation_runs" });
    try {
      await deleteRows();
      for (const days of [49, 400]) {
        await client.insert({
          table: "simulation_runs",
          format: "JSONEachRow",
          values: [stored("a_expired", days)],
          clickhouse_settings: { async_insert: 0, date_time_input_format: "best_effort" },
        });
      }
      const versions = async () => {
        const rows = await client.query({
          query: `
            SELECT toUInt32(_retention_days) AS days, toUInt32(toYearWeek(StartedAt)) AS week,
              toString(toUnixTimestamp64Milli(UpdatedAt)) AS version
            FROM simulation_runs WHERE TenantId = {tenantId:String} ORDER BY days
          `,
          query_params: { tenantId: RETENTION_TENANT },
          format: "JSONEachRow",
        });
        return rows.json<{ days: number; week: number; version: string }>();
      };
      const both = await versions();
      expect(both.map(({ days }) => days)).toEqual([49, 400]);
      const [{ week } = { week: 0 }] = both;

      await ClickHouseSimulationStoredErrorRepository.create({
        client: vendorQueryClient({ vendor: client, indexes: [] }),
      }).deleteExpiredRows({
        tenantId: RETENTION_TENANT,
        week,
        versions: both.map(({ version }) => ({ key: "a_expired", version })),
        nowSeconds: Math.floor(Date.now() / 1_000),
      });

      expect(await versions()).toEqual(both.slice(1));
    } finally {
      await client.command({ query: "SYSTEM START TTL MERGES simulation_runs" });
    }
  });

  /** @scenario "A run the stored-error cleanup kept still opens and lists" */
  it("opens the kept run by its id, and lists it in its set", async () => {
    await redact(vendorQueryClient({ vendor: client, indexes: [] }));
    await expect.poll(expiredVersions, { timeout: 30_000 }).toBe(1);
    const reads = SimulationClickHouseRepository.create(scenarioClickHouseOver(client));

    const opened = await reads.findScenarioRunData({
      projectId: RETENTION_TENANT,
      scenarioRunId: "a_expired",
    });
    const listed = await reads.listRunDataForScenarioSet({
      projectId: RETENTION_TENANT,
      scenarioSetId: "set_1",
    });

    expect(opened).toMatchObject({ scenarioRunId: "a_expired", results: { error: LEAKED } });
    expect(listed.runs.map((listedRun) => listedRun.scenarioRunId).toSorted()).toEqual([
      "a_expired",
      "b_retained",
    ]);
  });

  /** @scenario "The stored-error cleanup passes a run already past its retention" */
  it("counts the expired run as kept while ClickHouse still holds its copy", async () => {
    await client.command({ query: "SYSTEM STOP TTL MERGES simulation_runs" });
    try {
      const report = await redact(vendorQueryClient({ vendor: client, indexes: [] }));

      expect(await expiredVersions()).toBe(2);
      expect(report.rowsRewritten).toBe(1);
      expect(report.keptRows).toEqual([{ tenantId: RETENTION_TENANT, key: "a_expired" }]);
    } finally {
      await client.command({ query: "SYSTEM START TTL MERGES simulation_runs" });
    }
  });
});

const PRIVATE_ORGANIZATION = privateRouteOrgId("stored-error-private");
const PRIVATE_TENANT = `${randomUUID()}-stored-error-private`;
const SHARED_TENANT = `${randomUUID()}-stored-error-shared`;
const GHOST_TENANT = `${randomUUID()}-stored-error-ghost`;

describe("given leaked scenario runs on the shared instance and on an organization's private instance", () => {
  let shared: ClickHouseClient;
  let isolated: ClickHouseClient;
  let routed: ReturnType<typeof routedTestQueryClient>;

  const errorOn = async (client: ClickHouseClient, tenantId: string) => {
    const result = await client.query({
      query: `SELECT Error FROM simulation_runs FINAL WHERE TenantId = {tenantId:String}`,
      query_params: { tenantId },
      format: "JSONEachRow",
    });
    return ((await result.json()) as { Error: string }[]).map((row) => row.Error);
  };

  beforeAll(async () => {
    const endpoints = await startMigratedTestClickHouses({
      suite: "scenario-stored-error-placements",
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
        table: "simulation_runs",
        format: "JSONEachRow",
        values: [{ ...run("run_failed", { Error: LEAKED }), TenantId: tenantId }],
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
    await SimulationStoredErrorRedactionService.create({
      storedErrors: ClickHouseSimulationStoredErrorRepository.create({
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
    const report = await SimulationStoredErrorRedactionService.create({
      storedErrors: ClickHouseSimulationStoredErrorRepository.create({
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
