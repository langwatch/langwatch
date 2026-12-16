/**
 * @vitest-environment node
 * @integration
 * The cumulative increase read over the migrated ClickHouse schema.
 */
import { randomUUID } from "node:crypto";

import { vendorQueryClient } from "@langwatch/clickhouse-client/testing";
import { afterAll, beforeAll, describe, it } from "vitest";

import {
  CUMULATIVE_INCREASE_CASES,
  expectCumulativeIncreases,
} from "../repositories/__tests__/support/cumulative-increase.cases.ts";
import { LiveMetricRepositories } from "../repositories/live/live.metric.repositories.ts";
import type { MetricRepositories } from "../repositories/metric.repositories.ts";
import { type MigratedClickHouse, startMigratedClickHouse } from "./migrated-clickhouse.harness.ts";

const tag = randomUUID();
const HOUR_MS = 60 * 60 * 1000;

let endpoint: MigratedClickHouse | undefined;
let repositories: MetricRepositories;

beforeAll(async () => {
  endpoint = await startMigratedClickHouse();
  repositories = LiveMetricRepositories.create({
    clickhouse: vendorQueryClient({ vendor: endpoint.client, indexes: [] }),
  });
}, 300_000);

afterAll(async () => {
  for (const table of ["metric_data_points", "metric_usage_estimates", "metric_series"]) {
    await endpoint?.client.command({
      query: `ALTER TABLE ${table} DELETE WHERE startsWith(TenantId, {tag:String})`,
      query_params: { tag },
    });
  }
});

describe("given cumulative points in ClickHouse", () => {
  /** @scenario "ClickHouse answers the same cumulative increases as the memory store" */
  it.each(CUMULATIVE_INCREASE_CASES)("$name", async (testCase) => {
    await expectCumulativeIncreases({
      testCase,
      backend: repositories,
      periodStartMs: Math.floor(Date.now() / HOUR_MS) * HOUR_MS - 20 * HOUR_MS,
      tenantId: `${tag}-${CUMULATIVE_INCREASE_CASES.indexOf(testCase)}`,
    });
  });
});
