/** @vitest-environment node */

/**
 * A capped suite run's held-back runs against the migrated ClickHouse (goose 00142), written
 * through `storeProjection` and read back through the sweep, batch and fold reads: the latest row
 * of each batch only, one tenant only. Uses LANGWATCH_TEST_CLICKHOUSE_URL if set, else a container.
 */
import { randomUUID } from "node:crypto";

import { type ClickHouseClient, createClient } from "@clickhouse/client";
import type { InsertRequest, QueryRequest } from "@langwatch/clickhouse-client";
import {
  idIndexedClientDouble,
  migrateTestClickHouseOnce,
  type ScriptedStatements,
  startTestClickHouseEndpoints,
} from "@langwatch/clickhouse-client/testing";
import { ClickHouseMigrateTask } from "@langwatch/clickhouse-migrations";
import { createTenantId } from "@langwatch/eventing";
import type { SuiteRunHeldBackRun, SuiteRunStateData } from "@langwatch/suite-contract";
import { nowInstant } from "@langwatch/time";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SUITE_ID_INDEXES } from "../clickhouse.suite-id-indexes.database.ts";
import { ClickHouseSuiteRunRepository } from "../clickhouse.suite-run.repository.ts";

const tenantId = `${randomUUID()}-held-back`;
const otherTenantId = `${randomUUID()}-held-back-other`;
const openBatch = `${tenantId}-open`;
const stoppedBatch = `${tenantId}-stopped`;
const finishedBatch = `${tenantId}-finished`;
const now = nowInstant().epochMilliseconds;

let ch: ClickHouseClient;
let repository: ClickHouseSuiteRunRepository;

function driver(client: ClickHouseClient): ScriptedStatements {
  return {
    async execute(request: QueryRequest) {
      const result = await client.query({
        query: request.sql,
        format: "JSONEachRow",
        ...(request.params === undefined ? {} : { query_params: request.params }),
        ...(request.settings === undefined ? {} : { clickhouse_settings: request.settings }),
      });
      return { rows: await result.json() };
    },
    async insert(request: InsertRequest) {
      await client.insert({
        table: request.table,
        values: request.rows,
        format: "JSONEachRow",
        ...(request.settings === undefined ? {} : { clickhouse_settings: request.settings }),
      });
    },
  };
}

function heldBack(
  batchRunId: string,
  scenarioRunId: string,
  closedStatus?: string,
): SuiteRunHeldBackRun {
  return {
    batchRunId,
    scenarioRunId,
    scenarioId: `scenario-${scenarioRunId}`,
    name: `Scenario ${scenarioRunId}`,
    targetType: "http",
    targetReferenceId: "agent_1",
    ...(closedStatus ? { closedStatus } : {}),
  };
}

/** Stores one row of a batch's fold, as the projection writes it. */
async function store({
  tenant,
  batchRunId,
  status,
  updatedAt,
  heldBackRuns,
}: {
  tenant: string;
  batchRunId: string;
  status: string;
  updatedAt: number;
  heldBackRuns: SuiteRunHeldBackRun[];
}): Promise<void> {
  const data: SuiteRunStateData = {
    SuiteRunId: `${batchRunId}-suite-run`,
    BatchRunId: batchRunId,
    ScenarioSetId: `${tenant}-set`,
    SuiteId: `${tenant}-suite`,
    Status: status,
    Total: 2,
    StartedCount: 0,
    CompletedCount: 0,
    FailedCount: 0,
    Progress: 0,
    PassRateBps: null,
    CreatedAt: now,
    UpdatedAt: updatedAt,
    LastEventOccurredAt: updatedAt,
    StartedAt: now,
    FinishedAt: status === "IN_PROGRESS" ? null : updatedAt,
    PassedCount: 0,
    GradedCount: 0,
    HeldBackRuns: heldBackRuns,
  };
  const tenantRef = createTenantId(tenant);
  await repository.storeProjection(
    {
      id: `${batchRunId}-projection`,
      aggregateId: batchRunId,
      tenantId: tenantRef,
      version: "2026-03-01",
      data,
    },
    { tenantId: tenantRef },
  );
}

beforeAll(async () => {
  const [endpoint] = await startTestClickHouseEndpoints({
    suite: "suite-run-held-back",
    names: ["schema"],
    environment: process.env,
  });
  if (!endpoint) throw new Error("No ClickHouse endpoint was provisioned for the held-back suite");
  await migrateTestClickHouseOnce({
    url: endpoint.url,
    migrate: async () => {
      // CLICKHOUSE_CLUSTER switches every engine to its Replicated form, which needs a Keeper.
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
  ch = createClient({
    url: endpoint.url,
    clickhouse_settings: { date_time_input_format: "best_effort" },
  });
  repository = ClickHouseSuiteRunRepository.create({
    clickhouse: idIndexedClientDouble({ indexes: SUITE_ID_INDEXES, driver: driver(ch) }),
    defaultRetentionDays: () => 30,
  });

  // An open capped run: its newer row has dropped the run that started.
  await store({
    tenant: tenantId,
    batchRunId: openBatch,
    status: "IN_PROGRESS",
    updatedAt: now,
    heldBackRuns: [heldBack(openBatch, "run_1"), heldBack(openBatch, "run_2")],
  });
  await store({
    tenant: tenantId,
    batchRunId: openBatch,
    status: "IN_PROGRESS",
    updatedAt: now + 1_000,
    heldBackRuns: [heldBack(openBatch, "run_2")],
  });
  // A stopped run: its newest row finished, its run never queued closed as cancelled.
  await store({
    tenant: tenantId,
    batchRunId: stoppedBatch,
    status: "IN_PROGRESS",
    updatedAt: now,
    heldBackRuns: [heldBack(stoppedBatch, "run_3")],
  });
  await store({
    tenant: tenantId,
    batchRunId: stoppedBatch,
    status: "FAILURE",
    updatedAt: now + 1_000,
    heldBackRuns: [heldBack(stoppedBatch, "run_3", "CANCELLED")],
  });
  await store({
    tenant: tenantId,
    batchRunId: finishedBatch,
    status: "SUCCESS",
    updatedAt: now,
    heldBackRuns: [],
  });
  // The same batch id under another tenant, still open.
  await store({
    tenant: otherTenantId,
    batchRunId: stoppedBatch,
    status: "IN_PROGRESS",
    updatedAt: now + 2_000,
    heldBackRuns: [heldBack(stoppedBatch, "run_other")],
  });
  // storeProjection inserts asynchronously; the reads below need the rows on disk.
  await ch.exec({ query: "SYSTEM FLUSH ASYNC INSERT QUEUE" });
}, 120_000);

afterAll(async () => {
  if (!ch) return;
  for (const name of ["suite_runs", "suite_runs_id_index"]) {
    await ch.exec({
      query: `ALTER TABLE ${name} DELETE WHERE TenantId IN ({tenantIds:Array(String)})`,
      query_params: { tenantIds: [tenantId, otherTenantId] },
    });
  }
  await ch.close();
});

describe("a capped suite run's held-back runs in ClickHouse", () => {
  describe("when the open runs are swept", () => {
    /** @scenario "A capped suite run lists the runs it has not queued yet" */
    it("returns only the open run, its latest held-back list parsed back", async () => {
      const open = await repository.findOpenRuns({ tenantId });

      expect(open.map((run) => run.BatchRunId)).toEqual([openBatch]);
      expect(open[0]?.HeldBackRuns).toEqual([heldBack(openBatch, "run_2")]);
    });
  });

  describe("when a run view reads one set's open runs", () => {
    /** @scenario "A capped suite run lists the runs it has not queued yet" */
    it("returns that set's open run started in the window, and nothing for another set", async () => {
      const ofSet = await repository.findOpenRunsOfSet({
        tenantId,
        scenarioSetId: `${tenantId}-set`,
        startedAfterMs: now - 60_000,
      });
      const ofOtherSet = await repository.findOpenRunsOfSet({
        tenantId,
        scenarioSetId: `${otherTenantId}-set`,
        startedAfterMs: now - 60_000,
      });
      const beforeWindow = await repository.findOpenRunsOfSet({
        tenantId,
        scenarioSetId: `${tenantId}-set`,
        startedAfterMs: now + 60_000,
      });

      expect(ofSet.map((run) => run.BatchRunId)).toEqual([openBatch]);
      expect(ofSet[0]?.HeldBackRuns).toEqual([heldBack(openBatch, "run_2")]);
      expect(ofOtherSet).toEqual([]);
      expect(beforeWindow).toEqual([]);
    });
  });

  describe("when a stopped run's batch is read", () => {
    /** @scenario "A stopped capped suite run keeps listing the runs it never queued" */
    it("returns the newest row of that batch and tenant only, keeping each closed status", async () => {
      const runs = await repository.findRunsOfBatches({ tenantId, batchRunIds: [stoppedBatch] });

      expect(runs).toHaveLength(1);
      expect(runs[0]?.Status).toBe("FAILURE");
      expect(runs[0]?.HeldBackRuns).toEqual([heldBack(stoppedBatch, "run_3", "CANCELLED")]);
    });

    /** @scenario "A run delivered just as its suite run is stopped is refused, not started" */
    it("keeps the closed status on the fold read a delivery falls back to", async () => {
      const projection = await repository.findProjection(stoppedBatch, {
        tenantId: createTenantId(tenantId),
      });

      expect(projection?.data.HeldBackRuns).toEqual([heldBack(stoppedBatch, "run_3", "CANCELLED")]);
    });
  });
});
