// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/** @vitest-environment node */
/**
 * Billing's summed spend read on a real ClickHouse: the stretches prepaid credits are allocated over.
 * @see enterprise/modules/billing/specs/credits.feature
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import {
  startTestClickHouseEndpoints,
  vendorQueryClient,
} from "@langwatch/clickhouse-client/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ClickHouseBillingGatewaySpendRepository } from "../clickhouse.billing-gateway-spend.repository.ts";

const TENANT = `billing-spend-rows-${Math.random().toString(36).slice(2, 10)}`;
const BASE_MS = Date.UTC(2026, 11, 1, 12);

/** The `gateway_spend` columns this read touches, with the shipped types (migration 00067). */
const CREATE_TABLE = `
  CREATE TABLE gateway_spend (
    TenantId String, GatewayRequestId String,
    RequestType LowCardinality(String) DEFAULT '',
    Status LowCardinality(String),
    CostNanoUSD Int64 DEFAULT 0, OccurredAt DateTime64(3),
    EventTimestamp UInt64
  ) ENGINE = ReplacingMergeTree(EventTimestamp)
  PARTITION BY toYYYYMM(OccurredAt)
  ORDER BY (TenantId, GatewayRequestId)
`;

function row({
  requestId,
  atMs,
  costNanoUsd,
  status = "confirmed",
}: {
  requestId: string;
  atMs: number;
  costNanoUsd: number;
  status?: string;
}) {
  return {
    TenantId: TENANT,
    GatewayRequestId: requestId,
    RequestType: "pii_redaction",
    Status: status,
    CostNanoUSD: costNanoUsd,
    OccurredAt: new Date(atMs),
    EventTimestamp: atMs,
  };
}

let client: ClickHouseClient;
let repository: ClickHouseBillingGatewaySpendRepository;

beforeAll(async () => {
  const [endpoint] = await startTestClickHouseEndpoints({
    suite: "billing-gateway-spend-rows",
    names: ["shared"],
    environment: process.env,
  });
  client = createClient({
    url: endpoint!.url,
    clickhouse_settings: { date_time_input_format: "best_effort" },
  });
  await client.command({ query: "DROP TABLE IF EXISTS gateway_spend SYNC" });
  await client.command({ query: CREATE_TABLE });
  repository = ClickHouseBillingGatewaySpendRepository.create(
    vendorQueryClient({ vendor: client, indexes: [] }),
  );
}, 180_000);

afterAll(async () => {
  await client?.close();
});

describe("ClickHouseBillingGatewaySpendRepository on ClickHouse", () => {
  describe("given priced, free and unconfirmed pii_redaction rows", () => {
    /** @scenario "Billing sums priced spend between allocation edges on ClickHouse" */
    it("sums only the priced confirmed rows in the window, one sum per stretch, oldest first", async () => {
      await client.insert({
        table: "gateway_spend",
        format: "JSONEachRow",
        values: [
          row({ requestId: "c-priced", atMs: BASE_MS + 3_000, costNanoUsd: 4_000_000 }),
          row({ requestId: "b-priced", atMs: BASE_MS + 2_000, costNanoUsd: 2_500_000 }),
          row({ requestId: "a-priced", atMs: BASE_MS + 1_000, costNanoUsd: 1_000_000 }),
          row({ requestId: "free", atMs: BASE_MS + 1_500, costNanoUsd: 0 }),
          row({ requestId: "admitted", atMs: BASE_MS + 1_600, costNanoUsd: 9, status: "admitted" }),
          row({ requestId: "after-window", atMs: BASE_MS + 9_000, costNanoUsd: 7 }),
        ],
      });

      await expect(
        repository.findSpendSumsByRequestType({
          tenantIds: [TENANT],
          requestType: "pii_redaction",
          fromMs: BASE_MS,
          toMs: BASE_MS + 5_000,
          edgesMs: [BASE_MS, BASE_MS + 2_500, BASE_MS + 5_000],
        }),
      ).resolves.toEqual([
        { stretch: 1, firstOccurredAtMs: BASE_MS + 1_000, costNanoUsd: 3_500_000 },
        { stretch: 2, firstOccurredAtMs: BASE_MS + 3_000, costNanoUsd: 4_000_000 },
      ]);
    });
  });

  describe("given priced rows on two UTC days inside one stretch", () => {
    /** @scenario "Billing sums priced spend between allocation edges on ClickHouse" */
    it("answers one sum per day, oldest first", async () => {
      const nextDayMs = Date.UTC(2026, 11, 2, 1);
      await client.insert({
        table: "gateway_spend",
        format: "JSONEachRow",
        values: [
          row({ requestId: "day-1", atMs: BASE_MS + 20_000, costNanoUsd: 1_000 }),
          row({ requestId: "day-2", atMs: nextDayMs, costNanoUsd: 2_000 }),
        ],
      });

      await expect(
        repository.findSpendSumsByRequestType({
          tenantIds: [TENANT],
          requestType: "pii_redaction",
          fromMs: BASE_MS + 10_000,
          toMs: nextDayMs + 1,
          edgesMs: [BASE_MS + 10_000],
        }),
      ).resolves.toEqual([
        { stretch: 1, firstOccurredAtMs: BASE_MS + 20_000, costNanoUsd: 1_000 },
        { stretch: 1, firstOccurredAtMs: nextDayMs, costNanoUsd: 2_000 },
      ]);
    });
  });
});
