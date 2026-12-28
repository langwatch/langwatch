// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

import type { GatewaySpendByRequestTypeQuery } from "@langwatch/gateway-contract";

/** One budget bucket's enforced spend since a window opened, across these tenants. */
export type BudgetBucketSpendQuery = {
  tenantIds: string[];
  budgetId: string;
  bucketScopeId: string;
  fromMs: number;
};

/**
 * One request type's spend from `fromMs`, to `toMs` when given, across these tenants, cut at
 * `edgesMs` and at each UTC day start: a row at or after an edge falls in the stretch it opens.
 */
export type SpendSumsByRequestTypeQuery = {
  tenantIds: readonly string[];
  requestType: string;
  fromMs: number;
  toMs?: number;
  edgesMs: readonly number[];
};

/**
 * The confirmed, priced spend of one stretch on one UTC day, in integer nano-USD: `stretch` counts
 * the edges at or before its rows, `firstOccurredAtMs` is its oldest row's time.
 */
export type BillingGatewaySpendSum = Readonly<{
  stretch: number;
  firstOccurredAtMs: number;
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
   * One request type's confirmed spend above zero, summed per stretch between edges and per UTC
   * day, oldest first: what prepaid credits are allocated over (ADR-250 decision 4, ADR-252).
   */
  abstract findSpendSumsByRequestType(
    input: SpendSumsByRequestTypeQuery,
  ): Promise<BillingGatewaySpendSum[]>;
  /** The successful debits on one budget bucket, in integer nano-USD: what the gateway enforces. */
  abstract sumBudgetSpendNanoUsd(input: BudgetBucketSpendQuery): Promise<number>;
}
