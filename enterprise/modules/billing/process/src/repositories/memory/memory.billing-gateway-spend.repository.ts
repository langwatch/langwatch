// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

import type { GatewaySpendByRequestTypeQuery } from "@langwatch/gateway-contract";

import {
  BillingGatewaySpendRepository,
  type BillingGatewaySpendSum,
  type BudgetBucketSpendQuery,
  type SpendSumsByRequestTypeQuery,
} from "../billing-gateway-spend.repository.ts";
import type { MemoryBillingStore } from "./memory.billing.store.ts";

const DAY_MS = 86_400_000;

/** The ClickHouse read's twin over the store's ledger rows. */
export class MemoryBillingGatewaySpendRepository extends BillingGatewaySpendRepository {
  private constructor(private readonly store: MemoryBillingStore) {
    super();
  }

  static create(store: MemoryBillingStore): MemoryBillingGatewaySpendRepository {
    return new MemoryBillingGatewaySpendRepository(store);
  }

  isSpendSourceAvailable(): boolean {
    return this.store.spendSourceAvailable;
  }

  async sumSpendNanoUsdByRequestType({
    tenantIds,
    requestType,
    fromMs,
    toMs,
  }: GatewaySpendByRequestTypeQuery): Promise<number> {
    const tenants = new Set(tenantIds);

    return this.store.gatewaySpend
      .filter(
        (row) =>
          tenants.has(row.tenantId) &&
          row.requestType === requestType &&
          row.status === "confirmed" &&
          (fromMs === undefined || row.occurredAtMs >= fromMs) &&
          (toMs === undefined || row.occurredAtMs < toMs),
      )
      .reduce((total, row) => total + row.costNanoUsd, 0);
  }

  async findSpendSumsByRequestType({
    tenantIds,
    requestType,
    fromMs,
    toMs,
    edgesMs,
  }: SpendSumsByRequestTypeQuery): Promise<BillingGatewaySpendSum[]> {
    const tenants = new Set(tenantIds);
    const sums = new Map<
      string,
      { stretch: number; firstOccurredAtMs: number; costNanoUsd: number }
    >();
    for (const row of this.store.gatewaySpend) {
      const counted =
        tenants.has(row.tenantId) &&
        row.requestType === requestType &&
        row.status === "confirmed" &&
        row.costNanoUsd > 0 &&
        row.occurredAtMs >= fromMs &&
        (toMs === undefined || row.occurredAtMs < toMs);
      if (!counted) continue;
      const stretch = edgesMs.filter((edge) => edge <= row.occurredAtMs).length;
      const key = `${stretch}:${Math.floor(row.occurredAtMs / DAY_MS)}`;
      const sum = sums.get(key);
      sums.set(key, {
        stretch,
        firstOccurredAtMs: Math.min(sum?.firstOccurredAtMs ?? row.occurredAtMs, row.occurredAtMs),
        costNanoUsd: (sum?.costNanoUsd ?? 0) + row.costNanoUsd,
      });
    }
    return [...sums.values()].toSorted(
      (a, b) => a.stretch - b.stretch || a.firstOccurredAtMs - b.firstOccurredAtMs,
    );
  }

  async sumBudgetSpendNanoUsd({
    tenantIds,
    budgetId,
    bucketScopeId,
    fromMs,
  }: BudgetBucketSpendQuery): Promise<number> {
    const tenants = new Set(tenantIds);

    return this.store.budgetLedger
      .filter(
        (row) =>
          tenants.has(row.tenantId) &&
          row.budgetId === budgetId &&
          row.scopeId === bucketScopeId &&
          row.status === "success" &&
          row.occurredAtMs >= fromMs,
      )
      .reduce((total, row) => total + row.amountNanoUsd, 0);
  }
}
