/**
 * @vitest-environment node
 * @see modules/metric/specs/metric-processing.feature
 * The stored metric count over the migrated ClickHouse: it reads field names, never their text.
 */
import { randomBytes, randomUUID } from "node:crypto";

import { vendorQueryClient } from "@langwatch/clickhouse-client/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ClickHouseStoredMetricContentRepository } from "../repositories/clickhouse/clickhouse.stored-metric-content.repository.ts";
import {
  deleteMigratedTenantRows,
  type MigratedClickHouse,
  startMigratedClickHouse,
} from "./migrated-clickhouse.harness.ts";

const HOUR_MS = 60 * 60 * 1000;
const tenantId = `test-stored-metric-content-${randomUUID()}`;
const since = Date.now() - 48 * HOUR_MS;
const changedAt = since + 24 * HOUR_MS;

let endpoint: MigratedClickHouse | undefined;

function row({ keys, at }: { keys: string[]; at: number }) {
  return {
    TenantId: tenantId,
    PointId: randomBytes(32).toString("hex"),
    SeriesId: randomBytes(32).toString("hex"),
    ScopeName: "gemini-cli",
    MetricName: "gemini_cli.api.error.count",
    PointAttributeKeys: keys,
    TimeUnixMs: new Date(at).toISOString(),
    DedupVersion: "1",
  };
}

const resent = row({ keys: ["error.message", "model"], at: changedAt + HOUR_MS });

describe("given stored metric points with content fields", () => {
  beforeAll(async () => {
    endpoint = await startMigratedClickHouse();
    await endpoint.client.insert({
      table: "metric_data_points",
      values: [
        row({ keys: ["error.message"], at: since + HOUR_MS }),
        resent,
        resent,
        row({ keys: ["model"], at: changedAt + HOUR_MS }),
        row({ keys: ["error.message"], at: since - HOUR_MS }),
      ],
      format: "JSONEachRow",
    });
  }, 300_000);

  afterAll(async () => {
    if (!endpoint) return;
    const { client } = endpoint;
    await deleteMigratedTenantRows({ client, tenantId, tables: ["metric_data_points"] });
  });

  /** @scenario "Stored metric points are counted by the content fields they hold" */
  it("counts one project's points per scope, metric and held fields", async () => {
    if (!endpoint) throw new Error("No ClickHouse endpoint was provisioned");
    const repository = ClickHouseStoredMetricContentRepository.create(
      vendorQueryClient({ vendor: endpoint.client, indexes: [] }),
    );

    await expect(
      repository.countFieldGroups({
        tenantId,
        filter: { metricFields: ["error.message", "error_message"] },
        since,
        changedAt,
      }),
    ).resolves.toEqual([
      {
        signal: "metric",
        scopeName: "gemini-cli",
        recordName: "gemini_cli.api.error.count",
        fieldNames: ["error.message"],
        hasBody: false,
        records: 2,
        recordsSinceChange: 1,
        oldestAt: since + HOUR_MS,
      },
    ]);
  });
});
