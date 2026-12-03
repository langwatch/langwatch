// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

/**
 * @vitest-environment node
 * @see modules/trace/specs/trace-removal.feature
 * Governance's part of a GDPR erasure (ADR-217) over the migrated ClickHouse: an erased trace's
 * OCSF events go, its spend stays; a kept trace's and another project's rows stay.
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
import { nowInstant, Temporal } from "@langwatch/time";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ClickHouseAnomalySpendRepository } from "../clickhouse.anomaly-spend.repository.ts";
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

const SPEND_USD = 0.25;
const HOUR_MS = 3_600_000;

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
  SpendUsd: SPEND_USD,
  LastEventOccurredAt: now(),
});

async function ocsfEventsOf({ tenantId, traceId }: Seeded): Promise<number> {
  const result = await clickHouse.query({
    query: `SELECT toString(count()) AS total FROM governance_ocsf_events WHERE TenantId = {tenantId:String} AND TraceId = {traceId:String}`,
    query_params: { tenantId, traceId },
    format: "JSONEachRow",
  });
  const [row] = await result.json<{ total: string }>();
  return Number(row?.total ?? 0);
}

/** The project's spend as the spend-spike evaluator reads it. */
async function spendOf(tenantId: string): Promise<number> {
  const at = nowInstant().epochMilliseconds;
  const { currentSpend } = await ClickHouseAnomalySpendRepository.create(
    async () => clickHouse,
  ).findSpendTotals({
    tenantId,
    windowStart: Temporal.Instant.fromEpochMilliseconds(at - 2 * HOUR_MS),
    windowEnd: Temporal.Instant.fromEpochMilliseconds(at + HOUR_MS),
    baselineStart: Temporal.Instant.fromEpochMilliseconds(at - 3 * HOUR_MS),
    sourceFilter: { type: "all" },
  });
  return currentSpend;
}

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

  /** @scenario "A governance trace deleted forever loses its OCSF event and keeps its spend" */
  it("erases the trace's OCSF event, and keeps its spend and every other trace's event", async () => {
    expect(await ocsfEventsOf({ tenantId: project, traceId: erased })).toBe(1);
    expect(await spendOf(project)).toBe(2 * SPEND_USD);

    await repository.eraseTraces({ tenantId: project, traceIds: [erased] });

    expect(await ocsfEventsOf({ tenantId: project, traceId: erased })).toBe(0);
    expect(await ocsfEventsOf({ tenantId: project, traceId: kept })).toBe(1);
    expect(await ocsfEventsOf({ tenantId: otherProject, traceId: erased })).toBe(1);
    expect(await spendOf(project)).toBe(2 * SPEND_USD);
  });

  /** @scenario "A governance trace deleted forever loses its OCSF event and keeps its spend" */
  it("counts the spend once after a repeated erasure", async () => {
    await repository.eraseTraces({ tenantId: project, traceIds: [erased] });

    expect(await ocsfEventsOf({ tenantId: project, traceId: erased })).toBe(0);
    expect(await spendOf(project)).toBe(2 * SPEND_USD);
  });
});
