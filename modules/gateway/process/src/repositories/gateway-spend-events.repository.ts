import type {
  GatewaySpendDay,
  SpendBucket,
  SpendGroupByKey,
  GatewayUsageCount,
  GatewayDailyKeySpend,
  SpendEventRow,
  SpendFilters,
} from "@langwatch/gateway-contract";

import type { GatewaySpendState } from "../eventing/gateway-spend.projection.ts";

export interface SpendEventsPageCursor {
  occurredAtMs: number;
  gatewayRequestId: string;
}

export interface SpendSummaryRow {
  /**
   * The first grouping dimension's value, kept first so a consumer written
   * against the single-dimension surface keeps reading what it always did;
   * `group` is what tells two dimensions sharing one flat key apart.
   */
  key: string;
  /** Every grouping dimension by name, e.g. `{ model: "gpt-5-mini" }`. */
  group: Record<string, string>;
  /** Start of the time bucket in the requested zone, null when unbucketed. */
  bucketStart: string | null;
  eventCount: number;
  settledCount: number;
  tokensInput: number;
  tokensOutput: number;
  tokensCacheRead: number;
  tokensCacheWrite: number;
  tokensReasoning: number;
  /**
   * Image tokens billed on the input side, 0 when no row in the group used
   * one. Priced at its own rate and disjoint from tokensInput.
   */
  tokensInputImage: number;
  /**
   * Image tokens the answer was billed for, 0 when no row in the group
   * produced one. Priced at its own rate and disjoint from tokensOutput.
   */
  tokensOutputImage: number;
  /** Images the group's requests carried, 0 when none did. Display only: no rate prices it. */
  imageCount: number;
  costNanoUsd: number;
  costUsd: string;
}

/** One model's metered window total, named exactly as the ledger recorded it. */
export type GatewaySpendModelTotal = Omit<GatewaySpendDay, "day"> & { readonly model: string };

/** One virtual key's metered window total. The metered lane never groups by person. */
export type GatewaySpendVirtualKeyTotal = Omit<GatewaySpendDay, "day"> & {
  readonly virtualKeyId: string;
};

/** The metered window: every project tenant of one organization, inclusive UTC days. */
export type GatewaySpendWindow = {
  tenantIds: readonly string[];
  fromDay: string;
  toDay: string;
};

export abstract class GatewaySpendEventsRepository {
  abstract upsertFromFold(
    entries: {
      tenantId: string;
      gatewayRequestId: string;
      state: GatewaySpendState;
    }[],
  ): Promise<void>;

  abstract findForFold(input: {
    tenantId: string;
    gatewayRequestId: string;
  }): Promise<GatewaySpendState | null>;

  /** The requests with a stored version naming one of these traces, each once, for an erasure. */
  abstract findRequestIdsOfTraces(input: {
    tenantId: string;
    traceIds: readonly string[];
  }): Promise<string[]>;

  /** Which of these requests still hold an end user id, labels or metadata the caller sent. */
  abstract findRequestIdsHoldingCallerData(input: {
    tenantId: string;
    gatewayRequestIds: readonly string[];
  }): Promise<string[]>;

  /**
   * Clears the end user id, labels and metadata of these requests for a GDPR erasure (ADR-217),
   * on every stored version. Amounts, usage, keys and times stay, and a repeat changes nothing.
   */
  abstract clearCallerData(input: {
    tenantId: string;
    gatewayRequestIds: readonly string[];
  }): Promise<void>;

  /** A page of one tenant's events, newest first, without the keys in `excludingVirtualKeyIds`. */
  abstract readSpendEventsPage(input: {
    tenantId: string;
    fromMs: number;
    toMs: number;
    filters?: SpendFilters;
    cursor?: SpendEventsPageCursor;
    limit?: number;
    excludingVirtualKeyIds?: readonly string[];
  }): Promise<{ rows: SpendEventRow[]; nextCursor: SpendEventsPageCursor | null }>;

  abstract readSpendEventsAcrossTenants(input: {
    tenantIds: string[];
    statuses: string[];
    fromMs?: number;
    toMs?: number;
    cursor?: string | null;
    limit: number;
  }): Promise<{ rows: SpendEventRow[]; nextCursor: string | null }>;

  abstract findSpendEventAcrossTenants(input: {
    tenantIds: string[];
    gatewayRequestId: string;
    statuses: string[];
  }): Promise<SpendEventRow | null>;

  abstract walkSpendEvents(input: {
    tenantIds: string[];
    fromMs?: number;
    toMs?: number;
    cursor?: string | null;
    limit: number;
    filters?: SpendFilters;
    /** A caller that reads the whole history on purpose; the reason sits above its flag. */
    SKIP_COLD_SCAN_CHECK?: true;
  }): Promise<{ rows: SpendEventRow[]; nextCursor: string | null }>;

  abstract readSpendSummaries(input: {
    tenantIds: string[];
    groupBy: SpendGroupByKey[];
    bucket?: SpendBucket;
    timezone?: string;
    fromMs: number;
    toMs: number;
    cursor?: string | null;
    limit?: number;
    filters?: SpendFilters;
  }): Promise<{ rows: SpendSummaryRow[]; nextCursor: string | null }>;

  /**
   * The charged cost of every confirmed request of one request type across
   * these tenants, as integer nano-USD. Absent a window this is the whole
   * ledger, which is what a lifetime allowance reads.
   */
  abstract sumCostNanoUsdByRequestType(input: {
    tenantIds: string[];
    requestType: string;
    fromMs?: number;
    toMs?: number;
  }): Promise<number>;

  abstract readEndUserSpend(input: {
    tenantIds: string[];
    endUserId: string;
    fromMs: number;
    toMs: number;
    virtualKeyId?: string;
  }): Promise<{
    spendUsd: string;
    spendNanoUsd: number;
    requestCount: number;
    tokensInput: number;
    tokensOutput: number;
    tokensCacheRead: number;
    tokensCacheWrite: number;
    tokensReasoning: number;
    tokensInputImage: number;
    tokensOutputImage: number;
    imageCount: number;
  }>;

  /** Main's `sumDaysForOrganizationProjects`: the metered lane per UTC day, oldest first. */
  abstract sumDaysForOrganizationProjects(input: {
    tenantIds: readonly string[];
    fromDay: string;
    toDay: string;
  }): Promise<GatewaySpendDay[]>;

  /** Main's `sumWindowByModel`: the window's metered spend per model, money first, then name. */
  abstract sumWindowByModel(input: GatewaySpendWindow): Promise<GatewaySpendModelTotal[]>;

  /** Main's `sumWindowByVirtualKey`: the window's metered spend per key, money first, then id. */
  abstract sumWindowByVirtualKey(input: GatewaySpendWindow): Promise<GatewaySpendVirtualKeyTotal[]>;

  /** The usage report's figures: one row per request at its latest status. */
  abstract countUsage(input: {
    projectIds: readonly string[];
    since?: number;
  }): Promise<GatewayUsageCount>;

  /** Requests in `[since, until)` per project, UTC day, virtual key and provider row. */
  abstract findDailyKeySpend(input: {
    projectIds: readonly string[];
    since: number;
    until: number;
  }): Promise<GatewayDailyKeySpend[]>;
}
