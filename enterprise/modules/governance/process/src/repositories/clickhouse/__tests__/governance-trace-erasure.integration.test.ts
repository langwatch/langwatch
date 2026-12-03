// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

/**
 * @vitest-environment node
 * @see modules/trace/specs/trace-removal.feature
 * Governance's part of a GDPR erasure (ADR-217) over the migrated ClickHouse: an erased trace's
 * OCSF events and KPI rows go; a kept trace's and another project's stay.
 */
import { randomUUID } from "node:crypto";

import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { DEFAULT_CLICKHOUSE_SETTINGS } from "@langwatch/clickhouse-client";
import {
  migrateTestClickHouseOnce,
  startTestClickHouseEndpoints,
  vendorQueryClient,
} from "@langwatch/clickhouse-client/testing";
import { ClickHouseMigrateTask } from "@langwatch/clickhouse-migrations";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ClickHouseRollupErasureRepository } from "../clickhouse.rollup-erasure.repository.ts";

const clickHouseUrl =
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL;

const tag = randomUUID();
const project = `test-governance-erasure-${tag}`;
const otherProject = `test-governance-erasure-other-${tag}`;
const erased = `${tag}-erased`;
const kept = `${tag}-kept`;

let clickHouse: ClickHouseClient;
let repository: ClickHouseRollupErasureRepository;

interface Seeded {
  tenantId: string;
  traceId: string;
}

const now = (): string => new Date().toISOString();

const ocsfEvent = ({ tenantId, traceId }: Seeded) => ({
  TenantId: tenantId,
  EventId: `${tenantId}:${traceId}:event`,
  TraceId: traceId,
  EventTime: now(),
});

const kpi = ({ tenantId, traceId }: Seeded) => ({
  TenantId: tenantId,
  SourceId: "source",
  HourBucket: now(),
  TraceId: traceId,
  LastEventOccurredAt: now(),
});

const TABLES = ["governance_ocsf_events", "governance_kpis"] as const;

async function countOf({ table, tenantId, traceId }: Seeded & { table: string }): Promise<number> {
  const result = await clickHouse.query({
    query: `SELECT toString(count()) AS total FROM ${table} WHERE TenantId = {tenantId:String} AND TraceId = {traceId:String}`,
    query_params: { tenantId, traceId },
    format: "JSONEachRow",
  });
  const [row] = await result.json<{ total: string }>();
  return Number(row?.total ?? 0);
}

const rowsOf = async (seeded: Seeded): Promise<number[]> =>
  Promise.all(TABLES.map((table) => countOf({ table, ...seeded })));

async function startMigratedClickHouse(): Promise<ClickHouseClient> {
  const [provisioned] = await startTestClickHouseEndpoints({
    suite: "analytics-migrated",
    names: ["schema"],
    environment: process.env,
  });
  if (!provisioned) throw new Error("No ClickHouse endpoint was provisioned for the schema suite");
  await migrateTestClickHouseOnce({
    url: provisioned.url,
    migrate: async () => {
      const previousCluster = process.env.CLICKHOUSE_CLUSTER;
      delete process.env.CLICKHOUSE_CLUSTER;
      try {
        await ClickHouseMigrateTask.createFromConfig({
          config: { buildTime: false, sharedUrl: provisioned.url, privateEndpoints: [] },
        }).execute();
      } finally {
        if (previousCluster !== undefined) process.env.CLICKHOUSE_CLUSTER = previousCluster;
      }
    },
  });
  return createClient({
    url: provisioned.url,
    clickhouse_settings: { ...DEFAULT_CLICKHOUSE_SETTINGS, date_time_input_format: "best_effort" },
  });
}

describe.skipIf(!clickHouseUrl)("erasing governance's rows of traces (real ClickHouse)", () => {
  beforeAll(async () => {
    clickHouse = await startMigratedClickHouse();
    repository = ClickHouseRollupErasureRepository.create(
      vendorQueryClient({ vendor: clickHouse, indexes: [] }),
    );
    const seeded: Seeded[] = [
      { tenantId: project, traceId: erased },
      { tenantId: project, traceId: kept },
      { tenantId: otherProject, traceId: erased },
    ];
    await clickHouse.insert({
      table: "governance_ocsf_events",
      values: seeded.map(ocsfEvent),
      format: "JSONEachRow",
    });
    await clickHouse.insert({
      table: "governance_kpis",
      values: seeded.map(kpi),
      format: "JSONEachRow",
    });
  }, 600_000);

  afterAll(async () => {
    await clickHouse?.close();
  });

  /** @scenario The background job erases the trace's rows from storage */
  it("erases the trace's OCSF events and KPI rows, and keeps every other trace's", async () => {
    expect(await rowsOf({ tenantId: project, traceId: erased })).toEqual([1, 1]);

    await repository.eraseTraces({ tenantId: project, traceIds: [erased] });

    expect(await rowsOf({ tenantId: project, traceId: erased })).toEqual([0, 0]);
    expect(await rowsOf({ tenantId: project, traceId: kept })).toEqual([1, 1]);
    expect(await rowsOf({ tenantId: otherProject, traceId: erased })).toEqual([1, 1]);
  });

  it("treats a repeat as a no-op", async () => {
    await repository.eraseTraces({ tenantId: project, traceIds: [erased] });

    expect(await rowsOf({ tenantId: project, traceId: erased })).toEqual([0, 0]);
    expect(await rowsOf({ tenantId: project, traceId: kept })).toEqual([1, 1]);
  });
});
