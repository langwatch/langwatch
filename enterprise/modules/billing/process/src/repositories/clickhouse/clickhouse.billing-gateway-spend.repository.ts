// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

import type { ClickHouseQueryClient } from "@langwatch/clickhouse-client";
import {
  type GatewaySpendByRequestTypeQuery,
  parseSummedNanoUsd,
} from "@langwatch/gateway-contract";
import { z } from "zod";

import {
  type BillingGatewaySpendRow,
  BillingGatewaySpendRepository,
  type BudgetBucketSpendQuery,
  type SpendRowsByRequestTypeQuery,
} from "../billing-gateway-spend.repository.ts";

/** A spend row as ClickHouse renders it: 64-bit integers may arrive as strings. */
const spendRowSchema = z
  .object({
    GatewayRequestId: z.string(),
    OccurredAtMs: z.coerce.number().int(),
    CostNanoUsdText: z.coerce.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  })
  .transform(({ GatewayRequestId, OccurredAtMs, CostNanoUsdText }): BillingGatewaySpendRow => ({
    requestId: GatewayRequestId,
    occurredAtMs: OccurredAtMs,
    costNanoUsd: CostNanoUsdText,
  }));

/**
 * Gateway's `gateway_spend` and `gateway_budget_ledger_events` through its shares: one row per
 * request at its latest status, so each read is FINAL; the window bounds `OccurredAt` so month
 * partitions prune.
 */
export class ClickHouseBillingGatewaySpendRepository extends BillingGatewaySpendRepository {
  private constructor(private readonly clickhouse: ClickHouseQueryClient) {
    super();
  }

  static create(clickhouse: ClickHouseQueryClient): ClickHouseBillingGatewaySpendRepository {
    return new ClickHouseBillingGatewaySpendRepository(clickhouse);
  }

  isSpendSourceAvailable(): boolean {
    return true;
  }

  async sumSpendNanoUsdByRequestType({
    tenantIds,
    requestType,
    fromMs,
    toMs,
  }: GatewaySpendByRequestTypeQuery): Promise<number> {
    const [tenantId] = tenantIds;
    if (tenantId === undefined) return 0;
    const tenants = tenantIds.map((_, index) => `{tenant${index}:String}`).join(", ");
    const window = [
      fromMs === undefined ? "" : "AND OccurredAt >= fromUnixTimestamp64Milli({fromMs:Int64})",
      toMs === undefined ? "" : "AND OccurredAt < fromUnixTimestamp64Milli({toMs:Int64})",
    ];
    const { rows } = await this.clickhouse.query<{ CostNanoUSD: unknown }>({
      tenantId,
      tenantIds,
      table: "gateway_spend",
      sql: `
        SELECT sum(CostNanoUSD) AS CostNanoUSD
        FROM gateway_spend FINAL
        WHERE TenantId IN (${tenants})
          AND RequestType = {requestType:String}
          AND Status = 'confirmed'
          ${window.join("\n          ")}
      `,
      params: {
        ...Object.fromEntries(tenantIds.map((id, index) => [`tenant${index}`, id])),
        requestType,
        ...(fromMs === undefined ? {} : { fromMs }),
        ...(toMs === undefined ? {} : { toMs }),
      },
    });

    return parseSummedNanoUsd(rows[0]?.CostNanoUSD ?? 0);
  }

  async findSpendRowsByRequestType({
    tenantIds,
    requestType,
    fromMs,
    toMs,
  }: SpendRowsByRequestTypeQuery): Promise<BillingGatewaySpendRow[]> {
    const [tenantId] = tenantIds;
    if (tenantId === undefined) return [];
    const tenants = tenantIds.map((_, index) => `{tenant${index}:String}`).join(", ");
    const until =
      toMs === undefined ? "" : "AND OccurredAt < fromUnixTimestamp64Milli({toMs:Int64})";
    const { rows } = await this.clickhouse.query<unknown>({
      tenantId,
      tenantIds,
      table: "gateway_spend",
      sql: `
        SELECT
          GatewayRequestId,
          toString(toUnixTimestamp64Milli(OccurredAt)) AS OccurredAtMs,
          toString(CostNanoUSD) AS CostNanoUsdText
        FROM gateway_spend FINAL
        WHERE TenantId IN (${tenants})
          AND RequestType = {requestType:String}
          AND Status = 'confirmed'
          AND CostNanoUSD > 0
          AND OccurredAt >= fromUnixTimestamp64Milli({fromMs:Int64})
          ${until}
        ORDER BY OccurredAt, GatewayRequestId
      `,
      params: {
        ...Object.fromEntries(tenantIds.map((id, index) => [`tenant${index}`, id])),
        requestType,
        fromMs,
        ...(toMs === undefined ? {} : { toMs }),
      },
    });

    return spendRowSchema.array().parse(rows);
  }

  /** Gateway's floored budget read for one exact bucket: `Status = 'success'` since the floor. */
  async sumBudgetSpendNanoUsd({
    tenantIds,
    budgetId,
    bucketScopeId,
    fromMs,
  }: BudgetBucketSpendQuery): Promise<number> {
    const [tenantId] = tenantIds;
    if (tenantId === undefined) return 0;
    const tenants = tenantIds.map((_, index) => `{tenant${index}:String}`).join(", ");
    const { rows } = await this.clickhouse.query<{ AmountNanoUSD: unknown }>({
      tenantId,
      tenantIds,
      table: "gateway_budget_ledger_events",
      sql: `
        SELECT toString(sum(AmountNanoUSD)) AS AmountNanoUSD
        FROM gateway_budget_ledger_events FINAL
        WHERE TenantId IN (${tenants})
          AND Status = 'success'
          AND BudgetId = {budgetId:String}
          AND ScopeId = {bucketScopeId:String}
          AND OccurredAt >= fromUnixTimestamp64Milli({fromMs:Int64})
      `,
      params: {
        ...Object.fromEntries(tenantIds.map((id, index) => [`tenant${index}`, id])),
        budgetId,
        bucketScopeId,
        fromMs,
      },
    });

    return parseSummedNanoUsd(rows[0]?.AmountNanoUSD ?? 0);
  }
}
