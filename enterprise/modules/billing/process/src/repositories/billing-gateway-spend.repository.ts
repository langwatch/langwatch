// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

import type { GatewaySpendByRequestTypeQuery } from "@langwatch/gateway-contract";

/** One budget bucket's enforced spend since a window opened, across these tenants. */
export type BudgetBucketSpendQuery = {
  tenantIds: string[];
  budgetId: string;
  bucketScopeId: string;
  fromMs: number;
};

/** One request type's spend from `fromMs`, to `toMs` when given, across these tenants. */
export type SpendRowsByRequestTypeQuery = {
  tenantIds: readonly string[];
  requestType: string;
  fromMs: number;
  toMs?: number;
};

/** One confirmed, priced request in gateway's spend ledger, in integer nano-USD. */
export type BillingGatewaySpendRow = Readonly<{
  requestId: string;
  occurredAtMs: number;
  costNanoUsd: number;
}>;

/**
 * Gateway's spend ledger and budget ledger, read through the shares gateway declares with billing
 * (round 37 D5; C3a D5).
 * Spec: enterprise/modules/billing/specs/billing.feature
 */
export abstract class BillingGatewaySpendRepository {
  /** False only where no ledger is composed; a caller then reads no spend rather than zero. */
  abstract isSpendSourceAvailable(): boolean;
  /** One request type's confirmed spend across these tenants, in integer nano-USD. */
  abstract sumSpendNanoUsdByRequestType(input: GatewaySpendByRequestTypeQuery): Promise<number>;
  /**
   * One request type's confirmed rows with a cost above zero, ordered by (OccurredAt, request id):
   * what prepaid credits are allocated over (ADR-250 decision 3).
   */
  abstract findSpendRowsByRequestType(
    input: SpendRowsByRequestTypeQuery,
  ): Promise<BillingGatewaySpendRow[]>;
  /** The successful debits on one budget bucket, in integer nano-USD: what the gateway enforces. */
  abstract sumBudgetSpendNanoUsd(input: BudgetBucketSpendQuery): Promise<number>;
}
